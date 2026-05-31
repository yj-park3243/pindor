# 4 디바이스 매칭 시나리오 E2E

iOS 시뮬레이터 4대(`match`/`match2`/`match3`/`match4` = 역할 A/B/C/D)로 매칭의
**요청 → 거절 재큐 → 재매칭 → 수락** 흐름을 실제 UI 조작으로 검증한다.

## 구조

```
호스트 오케스트레이터 (run_match4_scenarios.sh)
   │  ① 유저 4명 API 셋업(가입·본인인증 우회·프로필·위치·핀)
   │  ② 코디네이션 서버(:9998) 기동
   │  ③ 4 디바이스 flutter drive 직렬 빌드+실행 (OOM 방지)
   │  ④ 시나리오별 명령 순차 발행 + API/DB로 매칭 성사·상태 검증
   │  ⑤ 시나리오 사이 DB 리셋 / 종료 시 유저 정리
   ▼
코디네이션 서버 (scripts/match4_coord_server.py, :9998)
   POST /set    호스트→ 명령 발행 (REQUEST/ACCEPT/REJECT/MET/RESULT_*/HOME/DONE)
   GET  /cmd    디바이스→ 현재 명령 폴링 (seq 단조 증가)
   POST /ack    디바이스→ 완료 보고
   GET  /shot   디바이스→ 호스트가 simctl 스크린샷
   ▲
각 디바이스 (integration_test/matching_4device_test.dart
            → flows/remote_control_flow.dart)
   토큰 주입 → 앱 실행 → 홈 도달 → 명령 루프(폴링→UI 동작→스크린샷→ack)
```

**핵심 설계**: 8개 시나리오를 디바이스별로 하드코딩하지 않고, *호스트가 순서를
제어하는 범용 remote-control 플로우* 하나로 커버한다. 앱은 1번만 띄우고 세션을
유지하며, 시나리오 사이에는 DB로 4명의 상태(매칭/요청/거절카운트/쿨다운/recent)를
리셋한다.

## 실행

```bash
cd app

# 전체 (기본: staging)
bash run_match4_scenarios.sh

# 일부만
SCENARIOS="s2 s4" bash run_match4_scenarios.sh

# 하니스 스모크 (2 디바이스만 빌드 — 빠른 검증)
SCENARIOS="smoke" DEVICES="A B" bash run_match4_scenarios.sh

# 운영 (주의)
API_URL=https://api.pins.kr/v1 STAGING_EC2=ec2-user@43.203.165.114 bash run_match4_scenarios.sh
```

전제: `match`/`match2`/`match3`/`match4` 시뮬레이터 존재, staging SSH 키
(`spots-key.pem`), `jq`/`curl`/`python3`. 1회 풀런 ≈ 빌드 4회(직렬) + 시나리오 ≈ 30~40분.

## 시나리오

| 키           | 내용 | 검증 경로 |
|--------------|------|-----------|
| `smoke`      | A+B 요청→수락 (하니스 검증) | UI |
| `s2`         | A요청→B요청→**A거절**→C요청→**B거절**→D요청→C+D수락 | UI + DB |
| `s4`         | A요청→B요청→**B거절**→C요청→**C거절**→D요청→A+D수락 (A 지속) | UI + DB |
| `s3_auto`    | 자동매칭: A시작→후보 순차제안→거절→거절→수락 | UI + API |
| `s_batch`    | A·B·C·D 동시요청 → 2쌍 동시 매칭(1명씩 아님) | UI + DB |
| `s_fullcycle`| 거절체인→A+D성사→만남확인→결과→VERIFIED→점수 | UI + API |
| `s_recent`   | 즉시매칭(quick-match)은 recent 회피 미적용 검증 | UI + DB |
| `s_mode`     | A·B(랭크 UI) vs C·D(친선 API) 격리 | UI + API + DB |
| `s_cooldown` | A 5회 연속 거절 → 6번째 요청 쿨다운 차단 | UI + API |

## 매칭 도메인 메모 (테스트 설계 근거)

- **거절**: 거절자 요청 `CANCELLED`(큐 제거), 상대 요청 `WAITING` 복귀(재매칭),
  거절자 -5점 + 누적 5회부터 쿨다운(15/30/60분).
- **순차 투입 결정성**: 요청을 1개씩 넣고 성사를 확인하면, 결정 시점 풀에 호환 요청이
  2개뿐이라 페어가 유일하게 결정된다(점수 무관).
- **즉시매칭(`tryAutoMatch`)**: 모든 요청이 거치는 즉시 페어링 경로. `recentOpponent`를
  **기록도 회피도 하지 않는다**. recent 24h 회피는 워커(`findOptimalPairs` +9999) 전용 →
  비슷한 점수의 두 유저는 1회 매칭 후에도 즉시 재매칭된다(= `s_recent`가 검증하는 실제 동작).
- **자동매칭 제안 알림**은 `AUTO_MATCH_OFFER` 타입(후보) → 푸시 딥링크 자동이동 대상이
  아니므로, 오케스트레이터가 `ACCEPT|<matchId>`/`REJECT|<matchId>`로 수락 화면을 직접 연다.
