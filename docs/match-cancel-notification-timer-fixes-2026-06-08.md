# 매칭 캔슬·알림·수락 타이머 분석 및 수정 (2026-06-08)

> 트리거: 특정 매칭이 왜 캔슬됐는지 분석 요청 → 운영 DB(`spots`) 추적 + 코드 분석 과정에서
> 알림·last_login_at·수락 타이머의 구조적 문제 5건을 발견하고 수정·배포함.
> 운영 서버: `ec2-user@43.203.165.114` (`~/spots-server`, tsx 런타임, DB `spots`).

---

## 1. 사건 분석 — 매칭 캔슬 추적

입력 ID `062b0c30-8abf-45e5-acbb-e4c3abd1c33c`는 **match가 아니라 `match_requests`(일반 매칭 요청)** ID였다.
이 요청자(B)와 상대(A) 사이에 매치가 2건 만들어졌고 둘 다 CANCELLED.

### 등장인물
| | 닉네임 | user_id | sports_profile | 기기 |
|---|---|---|---|---|
| A | 9urim | `c1aebe5b-2426-4dc9-b0fc-b68df17c6a8f` | `48a76006-…` | iOS |
| B | 브윅견 | `68252909-9114-4427-ba90-57a81ea4f2e8` | `9ad11110-…` | Android |

### 타임라인 (UTC / KST = +9)
```
07:52:05  [자동매칭 offer] A의 요청에 B가 후보 → Match #1(69dbee67, auto)
          → B에게 AUTO_MATCH_OFFER 푸시
07:52:30  B가 25초만에 거절 → Match #1 CANCELLED, A에게 MATCH_REJECTED
─────────────────────────────────────────────────
07:53:05  B가 새 일반요청(062b0c30) 생성 → 즉시 A와 재매칭 → Match #2(3e1e353a, 일반)
07:53:06  양쪽 MATCH_PENDING_ACCEPT 푸시 (수락 만료 08:03:05 = +10분)
07:53:11  B가 6초만에 수락 → B에게 MATCH_WAITING_OPPONENT
          ⏳ A 무응답…
08:03:05  만료 → A 미응답 타임아웃 → Match #2 CANCELLED
08:03:06  양쪽 MATCH_ACCEPT_TIMEOUT 푸시 → A 성공 / B 실패(토큰 사망)
```

### 푸시 로그 (`push_logs` 실측)
모든 매칭 푸시가 양쪽에 정상 발송됨. **마지막 취소 알림만 B에게 전송 실패**(`failure_count=1`).
→ B의 `device_tokens.is_active`가 `08:03:06`(실패 푸시 시각)에 `false`로 자동 전환됨
  = FCM이 "토큰 무효(unregistered)" 응답 → 서버가 자동 비활성화. **유저가 끈 게 아님.**

### 캔슬 원인 (확정)
**상대 A(9urim)가 매칭 순간 앱을 보고 있지 않아 10분 무응답 타임아웃.**
- A는 휴면이 아니라 활동 유저(당일 `15:38 KST`에 앱 사용). `last_login_at` 착시로 처음엔 휴면으로 오판함(아래 2-②).
- `user_activity_logs`: A는 `06:38 UTC(15:38 KST)`에 `app_open`/`home`까지 진입 후 정지. 매칭(`07:52~08:03 UTC`)은 그로부터 1시간+ 뒤라 화면 진입 기록 0.
- 시스템·푸시는 정상. A가 그 순간 앱 밖에 있었고 푸시를 눌러 들어오지 않았을 뿐.

---

## 2. 발견된 문제

| # | 문제 | 원인 |
|---|---|---|
| ① | 매칭 성사 알림이 "매칭 알림" 토글 하나로 전부 꺼짐 | 모든 `MATCH_*`/`AUTO_MATCH_*`가 `matchFound` 토글에 매핑(`notification.service.ts` `TYPE_TO_SETTING`). 토글 OFF 시 `send()`가 silent return |
| ② | 어드민 "최근 접속"이 며칠 전으로 박제 | `last_login_at`은 "마지막 토큰 발급" 시점. access 토큰 7일(`JWT_ACCESS_EXPIRES_IN=7d`)이 살아있는 동안 refresh가 안 일어나 갱신 안 됨 |
| ③ | (오해 주의) `device_tokens.is_active=false` | 유저 설정이 아니라 FCM 토큰 무효 시 서버가 자동 비활성화 |
| ④ | 자동매칭 후보(B) 수락 타이머가 너무 짧음 | `AUTO_OFFER_TIMEOUT_MS=2분`이 **매칭 생성 시점부터** 카운트. 푸시 지연+콜드스타트(~30초) 차감 → 유저는 1분 30초만 봄. 요청자(A)는 10분인데 비대칭 |
| ⑤ | 일반매칭 한쪽 수락해도 상대 시간 안 늘어남 | 양쪽 acceptance가 생성 시점부터 동일 10분 고정. 한쪽이 일찍 수락해도 상대는 남은 시간 그대로 |

---

## 3. 적용한 수정

### ① 매칭 성사 핵심 알림 강제발송 — ✅ 운영 반영
`server/src/modules/notifications/notification.service.ts`
```js
// TYPE_TO_SETTING 아래 추가
const ALWAYS_SEND_TYPES = new Set<NotificationType>([
  'AUTO_MATCH_OFFER', 'MATCH_PENDING_ACCEPT', 'MATCH_ACCEPTED', 'MATCH_BOTH_ACCEPTED',
]);
// send() 차단 조건
if (settings && settingKey && !ALWAYS_SEND_TYPES.has(payload.type) && !settings[settingKey]) return;
```
→ 유저가 "매칭 알림" 토글을 꺼도 **매칭 성사 4종은 무조건 발송.** 채팅/점수/커뮤니티는 그대로 끌 수 있음.

### ② last_login_at = 마지막 접속으로 통일 — ✅ 운영 반영 + 동작 검증 완료
`server/src/shared/middleware/auth.middleware.ts`
```js
// 인증 요청 시 하루 1회(Redis TTL 1일 throttle) last_login_at 갱신. 기존 syncDevicePlatform과 동일 패턴
async function touchLastActive(userId: string) {
  const cacheKey = `last_active:${userId}`;
  if (await redis.get(cacheKey)) return;
  await AppDataSource.getRepository(User).update({ id: userId }, { lastLoginAt: new Date() });
  await redis.set(cacheKey, '1', 'EX', 86400);
}
// authenticate 내 일반 유저 검증 후: void touchLastActive(user.id);
```
→ 앱 켜면(인증 API 호출) 그날 첫 1회 `last_login_at` 갱신. 토큰 만료와 무관하게 실제 접속 반영.
검증: 토큰 발급해 `GET /v1/notifications/settings` 호출 → 대상 유저 `last_login_at` 즉시 갱신 확인.

### 어드민 라벨 "최근 접속" → "마지막 접속" — 📝 코드만 (정식 배포 때)
- `admin/src/pages/users/UserListPage.tsx` (컬럼 title)
- `admin/src/components/UserDetailBody.tsx` (Descriptions label)
> 어드민은 working tree에 자동매칭 미배포 변경이 다수라, 라벨만 따로 배포하지 않고 정식 배포 때 함께 내보냄.

### ④ 자동매칭 후보 2분 → 10분 — ✅ 운영 반영 (.env)
`~/spots-server/.env`
```
AUTO_OFFER_TIMEOUT_MS=600000   # 후보(B) 수락시한 2분→10분 (요청자 A와 동일)
```
- 코드(`auto-match.service.ts:24`)가 `process.env.AUTO_OFFER_TIMEOUT_MS`를 직접 읽음. `dotenv/config`(`env.ts:1`)가 restart 때 재로딩. **코드·앱 무수정.**
- trade-off: 후보 무응답 시 다음 후보 회전이 2분→10분으로 느려짐(성사율↑ / 회전↓). 길면 5분(`300000`)으로 조정 가능.

### ⑤ 일반매칭 한쪽 수락 시 상대 +5분 연장 — ✅ 운영 반영
`server/src/modules/matching/matching.service.ts` `acceptMatch()`
- 한쪽이 수락하고 상대가 미응답이며 `autoMatched=false`이면 → 상대 `MatchAcceptance.expiresAt += 5분`
- 동시에 `accept-timeout` BullMQ delay job을 늘어난 시한으로 **재등록**
  (핸들러 `handleAcceptTimeout`이 `expires_at`을 재확인하므로, job을 갱신 안 하면 원래 10분 시점 실행 후 영영 안 캔슬됨)
```js
// 트랜잭션 변수
let extendedExpiresMs = 0;
// 상대 미수락 분기
if (opponentAcc?.accepted !== true) {
  if (opponentAcc && !lockedMatch.autoMatched) {
    const newExpiresAt = new Date(opponentAcc.expiresAt.getTime() + 5*60*1000);
    await manager.update(MatchAcceptance, opponentAcc.id, { expiresAt: newExpiresAt });
    extendedExpiresMs = newExpiresAt.getTime();
  }
  return;
}
// 트랜잭션 후 (한 명 수락 경로)
if (extendedExpiresMs > 0) {
  const jobId = `accept-timeout-${matchId}`;
  const existing = await this.matchAcceptTimeoutQueue.getJob(jobId);
  if (existing) {
    const data = existing.data;
    await existing.remove();
    await this.matchAcceptTimeoutQueue.add('accept-timeout', data,
      { delay: Math.max(0, extendedExpiresMs - Date.now()), jobId });
  }
}
```

---

## 4. 배포 절차 및 주의사항

이 서버는 **tsx 런타임**이라 빌드 불필요 → 소스 파일 교체 + pm2 restart로 핀포인트 배포 가능.

### 표준 핀포인트 배포 (서버)
```bash
KEY=~/WebProject2/match/spots-key.pem ; H=ec2-user@43.203.165.114
# 1) 안전 체크: 운영 파일 md5 == 로컬 HEAD base md5  (다르면 운영에 모르는 변경 → 중단)
git show HEAD:server/.../file.ts | md5
ssh -i $KEY $H 'md5sum ~/spots-server/.../file.ts'
# 2) 전송 + md5 재검증
scp -i $KEY server/.../file.ts $H:~/spots-server/.../file.ts
ssh -i $KEY $H 'md5sum ~/spots-server/.../file.ts'   # 로컬 전송본과 일치 확인
# 3) restart (알림/매칭 관련은 4개 전부)
ssh -i $KEY $H 'cd ~/spots-server && pm2 restart match-api match-worker match-queue match-auto-queue --update-env'
# 4) 검증: health 200 + 부팅 로그(listening, 에러 없음)
ssh -i $KEY $H 'sleep 7; curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/health; pm2 logs match-api --lines 20 --nostream'
```
> health가 `000`이면 restart 직후 포트 바인딩 전 — 5~7초 후 재확인하면 200.

### ⚠️ `matching.service.ts` 핀포인트 시 필수 주의
working tree에 **미배포 기능 2개가 섞여 있음**:
- **핀 접근 제약 검증**(종목/연령 제한, `checkPinEligibility`) — `league_pin_access_feature` (미배포, Nginx 수동설정 필요)
- **pastGames**(과거 경기 목록)

→ working 파일을 통째로 배포하면 미완성 기능이 운영에 유출됨.
**반드시 `HEAD base + 해당 패치만` 추출해 배포:**
```bash
git show HEAD:server/src/modules/matching/matching.service.ts > /tmp/deploy.ts
# /tmp/deploy.ts 에 필요한 패치만 적용 → diff 로 패치만 들어갔는지 확인 후 전송
diff <(git show HEAD:server/src/modules/matching/matching.service.ts) /tmp/deploy.ts
```

### env 변경
`.env` 수정 후에도 동일하게 4개 프로세스 restart(`dotenv/config`가 재로딩). 백업: `cp .env .env.bak.*`.

---

## 5. 검증

- **타입체크**: `cd server && npx tsc --noEmit` — 기존 Fastify 타입 프로바이더/`@types/pg` 에러는 무관(런타임 tsx). 수정 파일만 격리 확인.
- **last_login_at touch**: 토큰 발급(`jose`, secret=`JWT_SECRET`, issuer `sportsmatch`, `type:access`) → `GET /v1/notifications/settings` → DB `last_login_at` 갱신 확인 (완료).
- **앱 직접 확인 (권장)**:
  - 자동매칭: 매칭 받으면 수락 타이머 ~10분 시작
  - 일반매칭: 한쪽 수락 → 상대 화면 타이머 +5분 증가

---

## 6. 남은 작업 / 후속

- [ ] 어드민 라벨 "마지막 접속" — 자동매칭 정식 배포 때 함께 반영
- [ ] (선택) 자동매칭 후보 타이머 근본 개선: "후보가 수락화면 진입 시점부터 카운트 + 생성+N분 hard cap" (앱+서버 변경 필요)
- [ ] (선택) 일반매칭 연장 시 수락 리마인더(`accept-reminder`) job도 함께 밀기 — 현재는 원래 시각 기준이라 "1분 남음"이 일찍 올 수 있음(무해)
- [ ] (선택) `device_tokens` 토큰 조기 사망 대응(특히 Android 신규기기) — 앱 토큰 재등록/갱신 흐름 점검

---

## 참고: 주요 테이블·상수

- `matches`(status: PENDING_ACCEPT/CHAT/CONFIRMED/COMPLETED/CANCELLED/DISPUTED, `auto_matched`, `cancelled_by`)
- `match_requests`(status: WAITING/MATCHED/CANCELLED/EXPIRED, `is_auto`, `auto_state`)
- `auto_match_offers`(status: OFFERED/B_ACCEPTED/B_REJECTED/B_TIMEOUT/A_CONFIRMED/A_REJECTED/VOIDED)
- `match_acceptances`(`accepted` null/true/false, `expires_at`) — 수락 타이머의 실제 기준
- `push_logs`(target/success/failure_count, `skip_reason`) — 7일 보관
- `notification_settings`(matchFound, matchRequest, chatMessage, … / do_not_disturb_*)
- `device_tokens`(`is_active` — FCM 무효 시 서버 자동 false)
- 타이머: `AUTO_OFFER_TIMEOUT_MS`(후보, 기본2분→운영10분), `AUTO_CONFIRM_TIMEOUT_MS`(요청자 확인 10분), `ACCEPT_TIMEOUT_MS`(일반매칭 10분)
