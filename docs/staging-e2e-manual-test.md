# Staging E2E 수동 매칭 테스트 가이드

> **시뮬레이터 4대로 staging에서 매칭(일반/자동) → 수락/거절 → 채팅 전 과정을 수동 검증하는 방법.**
> 매칭/E2E 테스트 요청을 받으면 **이 문서부터 읽고** 시작한다. (2026-06-08 작성, 실제 검증 완료)

---

## 0. 핵심 요약 (먼저 알아둘 것)

- **staging IP는 가변**이다. `bash scripts/staging.sh status`로 현재 IP 확인 → 모든 ssh/`STAGING_EC2`에 그 IP 사용.
- **staging DB**: RDS `spots-db...rds.amazonaws.com:5432/spots_staging` (staging EC2와 43.203 공유). 접속은 EC2 ssh 후 `cd spots-server && source .env` → `$DATABASE_URL`.
- **idb는 iOS 26.4 시뮬에서 화면 하단 탭(수락/거절/매칭요청하기 버튼)이 안 먹힌다.** → cliclick + AXRaise 우회 (§4). 상단 탭/스와이프는 idb로 됨.
- **테스트 계정 admin**: `admin_accounts`에 `claude-e2e` / `ClaudeE2E2026!` (staging API 전용. staging admin **웹은 없음** — admin.pins.kr은 운영 API임).
- **군산역 핀 id**: `4043f7db-9d52-434e-a5b4-e202e982110a` (매칭 테스트 기준 핀).

---

## 1. staging 기동

```bash
cd /Users/yongju/WebProject2/match
bash scripts/staging.sh start    # EC2(i-0d39d5726a423cd3c) 시작 + Route53(api-staging.pins.kr) 갱신
```

- EC2 부팅 후 **pm2가 자동 복원 안 될 수 있다**(502). 그럴 땐 ssh로 복원:
  ```bash
  IP=$(bash scripts/staging.sh status | grep -i 'IP' | grep -oE '[0-9.]+' | head -1)
  ssh -i ~/WebProject2/match/spots-key.pem ec2-user@$IP "cd spots-server && pm2 resurrect"
  ```
- health 확인(DNS 전파 전엔 `--resolve`로 우회):
  ```bash
  curl -s --resolve api-staging.pins.kr:443:$IP -o /dev/null -w "%{http_code}\n" https://api-staging.pins.kr/health
  ```

## 2. 시뮬레이터 4대 로그인

시뮬 `match`/`match2`/`match3`/`match4`가 Booted 상태여야 한다 (`sim-control` 스킬로 부팅).
앱 미설치면 빌드본 설치: `xcrun simctl install <udid> app/build/ios/iphonesimulator/Runner.app`

```bash
# 현재 staging IP 지정 필수 (기본값은 옛 IP)
STAGING_EC2=ec2-user@<현재IP> bash scripts/e2e_login_devices.sh staging match match2 match3 match4
```
- firebase signUp → `/auth/firebase/signup`으로 user 자동 생성, 본인인증 우회(`setup_step=4`+`is_verified`), GOLF 프로필 + 군산역 홈그라운드, `flutter run --dart-define=TEST_MODE=true ...`로 토큰 주입 자동 로그인.
- 검증: `/tmp/e2e_staging_<device>.png` / `.log`.

## 3. 매칭 테스트 (서버 API로 트리거)

> 앱 버튼 직접 클릭은 idb 하단 버그(§4)로 불안정 → **API로 매칭을 트리거하고 앱 화면 전환으로 검증**하는 게 안정적.

**토큰 생성** (staging EC2에서, JWT_SECRET 사용):
```bash
ssh -i ~/WebProject2/match/spots-key.pem ec2-user@<IP> 'bash -s' << 'EOF'
cd spots-server && set -a && source .env && set +a
DB=$(echo $DATABASE_URL | cut -d'?' -f1); PORT=${PORT:-3000}; PIN=4043f7db-9d52-434e-a5b4-e202e982110a
mktoken() { node --input-type=module -e "import {SignJWT} from 'jose'; const s=new TextEncoder().encode(process.env.JWT_SECRET); console.log(await new SignJWT({userId:'$1',email:'t',type:'access'}).setProtectedHeader({alg:'HS256'}).setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+3600).setIssuer('sportsmatch').sign(s))"; }

# (A) 일반매칭: 2명이 요청 → 워커 페어링 → PENDING_ACCEPT
psql "$DB" -t -A -c "SELECT id FROM users ORDER BY created_at DESC LIMIT 2" | while read u; do
  TOK=$(mktoken "$u")
  curl -s -X POST "http://localhost:$PORT/v1/matches/requests" -H "Authorization: Bearer $TOK" -H "Content-Type: application/json" \
    -d "{\"sportType\":\"GOLF\",\"pinId\":\"$PIN\",\"requestType\":\"SCHEDULED\",\"desiredDate\":\"$(date +%F)\",\"minOpponentScore\":800,\"maxOpponentScore\":1200,\"genderPreference\":\"ANY\"}" -w " req: %{http_code}\n" -o /dev/null
done
sleep 8
# (B) 수락: PENDING_ACCEPT 매칭의 양쪽 user accept → CHAT 승격
psql "$DB" -t -A -F'|' -c "SELECT m.id, rp.user_id, op.user_id FROM matches m JOIN sports_profiles rp ON rp.id=m.requester_profile_id JOIN sports_profiles op ON op.id=m.opponent_profile_id WHERE m.status='PENDING_ACCEPT'" | while IFS='|' read mid u1 u2; do
  for u in $u1 $u2; do TOK=$(mktoken "$u"); curl -s -X POST "http://localhost:$PORT/v1/matches/$mid/accept" -H "Authorization: Bearer $TOK" -w " accept: %{http_code}\n" -o /dev/null; done
done
psql "$DB" -c "SELECT status,count(*) FROM matches WHERE created_at>now()-interval '3 min' GROUP BY status;"
EOF
```
- **거절**: accept 대신 `POST /v1/matches/$mid/reject` → CANCELLED.
- **자동매칭**: `notification_settings.auto_match_enabled=true`로 켜면 워커가 페어링. ⚠️ **앱 재시작 후엔 DB만으론 풀 재등록이 안 됨** + `auto_match_daily_limit`(기본 3) 소진 주의. 안정적 검증은 일반매칭 권장.
- 응답: req `201`, accept `200`, 결과 `CHAT` 1 = 성사. (앱에선 VS 대결 화면 + "채팅" 버튼)

## 4. ⭐ idb 하단 버튼 우회 (cliclick + AXRaise) — 앱 버튼 직접 클릭이 필요할 때

idb-companion 1.1.8 + iOS 26.4 시뮬은 **화면 하단 탭이 미전달**된다. 화면 좌표로 직접 클릭한다.

```bash
# 시뮬화면 영역(AXGroup) 조회 → 창 활성화(AXRaise) → cliclick. (cliclick·손쉬운 사용 권한 필요)
sim_tap() {  # 사용법: sim_tap <창이름substr> <스크린샷px_x> <스크린샷px_y>
  local win=$1 px=$2 py=$3
  local p=$(osascript -e "tell application \"System Events\" to tell process \"Simulator\" to tell (first UI element of (first window whose name contains \"$win\") whose role is \"AXGroup\") to set pp to position
    return ((item 1 of pp) as text) & \",\" & ((item 2 of pp) as text)" 2>/dev/null)
  local gx=${p%,*} gy=${p#*,}
  osascript -e "tell application \"System Events\" to tell process \"Simulator\" to perform action \"AXRaise\" of (first window whose name contains \"$win\")"
  sleep 0.5
  cliclick c:$((gx + px/3)),$((gy + py/3))   # density 3 (스크린샷 px ÷ 3 = points)
}
# 예: 수락 버튼이 스크린샷에서 (884, 2399)px → sim_tap match3 884 2399
```
- 손쉬운 사용 권한: 시스템 설정 > 개인정보 보호 > **손쉬운 사용**에 실행 터미널 앱(예: Zed) 허용 (osascript/cliclick 둘 다 필요).
- 텍스트 입력(`idb ui text`)도 iOS 26에서 에러 → 입력은 `osascript ... keystroke`로 대체.
- **검증됨**: 채팅 버튼 클릭으로 채팅방 진입 성공. (단 버튼 좌표는 시뮬 기종별 px가 달라 매번 스크린샷에서 확인할 것)

## 5. 정리 (테스트 전후)

```bash
ssh -i ~/WebProject2/match/spots-key.pem ec2-user@<IP> 'bash -s' << 'EOF'
cd spots-server && set -a && source .env && set +a; DB=$(echo $DATABASE_URL | cut -d'?' -f1)
P4="(SELECT id FROM users ORDER BY created_at DESC LIMIT 4)"
PROF="(SELECT id FROM sports_profiles WHERE user_id IN $P4)"
# 진행 매칭/요청 전부 CANCELLED (잔존 CHAT이 다음 요청에서 409를 유발하므로 반드시 정리)
psql "$DB" -c "UPDATE matches SET status='CANCELLED' WHERE status::text NOT IN ('CANCELLED','COMPLETED','EXPIRED') AND (requester_profile_id IN $PROF OR opponent_profile_id IN $PROF);"
psql "$DB" -c "UPDATE match_requests SET status='CANCELLED' WHERE status::text NOT IN ('CANCELLED','EXPIRED') AND requester_id IN $P4;"
psql "$DB" -c "UPDATE notification_settings SET auto_match_enabled=false WHERE user_id IN $P4;"
# (선택) 계정 이름을 시뮬 순서대로 보기 좋게 — match1~4 (로그인순)
psql "$DB" -c "WITH sub AS (SELECT id, created_at FROM users ORDER BY created_at DESC LIMIT 4), r AS (SELECT id, row_number() OVER (ORDER BY created_at ASC) rn FROM sub) UPDATE users u SET nickname='match'||r.rn FROM r WHERE u.id=r.id;"
EOF
```
- 닉네임 변경 후 앱은 **재시작해야 반영**됨: `xcrun simctl terminate <udid> kr.pins && xcrun simctl launch <udid> kr.pins`
- 테스트 종료 후 staging 내리기: `bash scripts/staging.sh stop`

## 6. 트러블슈팅

| 증상 | 원인 / 해결 |
|---|---|
| health 502 | pm2 미복원 → `ssh ... pm2 resurrect` |
| 매칭요청 `409` | 해당 user에 잔존 CHAT/PENDING 매칭 있음 → §5 강제 CANCELLED 후 재요청 |
| 자동매칭 페어링 0 | 앱 재시작 후 풀 미등록 / `auto_match_daily_limit` 소진 → 일반매칭으로 검증 |
| 앱 하단 버튼 idb로 안 눌림 | iOS 26 + idb 1.1.8 버그 → §4 cliclick+AXRaise |
| `WAITING_OPPONENT` enum 에러 | MatchStatus에 없는 값 — SQL에서 빼라 |
| 계정 이름이 "골퍼xxxx" | §5 닉네임 match1~4 변경 + 앱 재시작 |
| admin 화면(Playwright) staging 불가 | staging admin 웹 미배포 → admin 동작은 API로(claude-e2e 토큰) |
