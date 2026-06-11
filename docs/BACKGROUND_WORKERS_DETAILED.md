# 백그라운드 워커·주기작업 상세

> Spots 서버의 모든 백그라운드 워커와 주기작업(setInterval / setTimeout 재귀 / BullMQ delayed·repeat 잡)을 한눈에 정리한다.
> 어떤 PM2 프로세스가 어떤 워커를 띄우는지, 각 잡의 큐·이름·delay·주기까지 코드 기준으로 기술한다.

> **상태 / 기준일:** 2026-06-11 (코드 기준). 근거는 `server/src/workers/*`, `server/ecosystem.config.cjs`, `server/src/server.ts`, `server/src/modules/matching/auto-match.service.ts` 의 `file:line` 인용.

---

## 1. 큰 그림 — 4개 PM2 프로세스

`server/ecosystem.config.cjs` 는 4개의 PM2 앱을 정의한다. 모두 `tsx` 인터프리터로 실행하고 `autorestart: true`, `max_restarts: 10` 이다.

| 프로세스 | script | env | 역할 |
|---|---|---|---|
| `match-api` | `src/server.ts` | `PORT=3000` | API 서버 + 대부분의 BullMQ 워커 + setInterval/cron 스케줄러 |
| `match-worker` | `src/workers/push.worker.ts` | — | 푸시 발송 전용 (`send-push` 큐) |
| `match-queue` | `src/workers/matching-queue.worker.ts` | `STANDALONE_WORKER=true` | 자동매칭(즉시매칭 fallback) 페어링 큐 (`matching-process`) |
| `match-auto-queue` | `src/workers/auto-match.worker.ts` | `STANDALONE_WORKER=true` | 추천형 자동매칭 offer/timeout 워커 + 페어링 루프 |

근거: `ecosystem.config.cjs:3-75`.

### 1.1 어느 프로세스가 어떤 워커를 띄우나

BullMQ `new Worker(...)` 는 **모듈을 import 하는 순간 side-effect 로 생성**된다. 따라서 "그 모듈을 어느 프로세스가 import 하느냐" 가 곧 "어느 프로세스가 그 워커를 돌리느냐" 다.

- `match-api` 는 `src/server.ts` 부팅 시 여러 워커 모듈을 동적 import 한다 (`server.ts:744-846`). 이 import 들이 각 모듈 최상단의 `new Worker(...)` 를 깨운다.
- `matching-queue.worker.ts` 는 예외다: 이 파일의 BullMQ Worker 와 setInterval 폴링은 `STANDALONE_WORKER === 'true'` 가드 안에만 있다(`matching-queue.worker.ts:757`). `match-api` 는 이 모듈에서 **함수 `processMatchingQueue` / `triggerMatchingProcess` 만** 가져다 쓰고, BullMQ Worker 는 띄우지 않는다. 실제 큐 워커는 `match-queue` 프로세스에서만 동작한다.
- `push.worker.ts` 와 `auto-match.worker.ts` 의 standalone 실행부도 각각 별도 프로세스(`match-worker`, `match-auto-queue`)에서만 깨어난다. `server.ts` 는 이 둘을 import 하지 않는다(확인됨).

> **주의:** `match-accept-timeout` / `match-expiry` / `ranking-refresh` / `result-deadline` / `game-auto-resolve` / `notification-campaign` / `open-room` 워커는 `match-api` 프로세스 안에서 돈다. 즉 BullMQ 잡 처리와 HTTP 서빙이 같은 프로세스를 공유한다.

---

## 2. setInterval / setTimeout 기반 주기작업

### 2.1 `match-api` 안에서 도는 주기작업 (`server.ts:806-847`)

부팅 시 한 블록(`server.ts:809-847`)에서 등록한다.

| 작업 | 주기 | 구현 | 근거 |
|---|---|---|---|
| 만료된 매칭요청 정리 (`processExpiredMatchRequests`) | 5분 (`setInterval`) | WAITING+expired 100건을 `match-expiry` 큐에 bulk enqueue | `server.ts:817`, `match-expiry.worker.ts:97-124` |
| 결과입력 기한 임박 스캔 (`scheduleDeadlineWarnings`) | 1시간 (`setInterval`) | 3~4h 후 마감 게임을 찾아 `result-deadline` delayed 잡 등록 | `server.ts:820`, `result-deadline.worker.ts:106-138` |
| 전체 랭킹 갱신 트리거 | 1시간 (`setInterval`) | `ranking-refresh` 큐에 `refresh-all` enqueue | `server.ts:823-825` |
| 매칭 큐 폴링 (`processMatchingQueue`) | **동적**: WAITING 있으면 10초, 없으면 60초 (`setTimeout` 재귀) | `match-api` 자체의 페어링 폴링 (큐 워커와 별개의 백업) | `server.ts:827-838` |
| 경기결과 자동확정 백업 폴링 (`processAutoResolveGames`) | 5분 (`setInterval`) | 3일 무입력→무승부, 3분 단측→채택. BullMQ delayed 잡이 메인, 이건 백업 | `server.ts:842`, `auto-resolve.worker.ts:15-89` |
| 리그 라이프사이클 (`runLeagueLifecycle`) | 5분 (`setInterval`) | SCHEDULED→ACTIVE→ENDED→ARCHIVED 전이 + 시작/마감/종료/수상 푸시 | `server.ts:846`, `league-lifecycle.worker.ts:61-129` |

> `processMatchingQueue` 폴링은 `match-api`(`server.ts:829-838`)와 `match-queue`(`matching-queue.worker.ts:776-782`) **양쪽**에 존재한다. 두 프로세스가 같은 함수를 호출하지만, 함수 내부 트랜잭션이 `status='WAITING'` 재확인 + 사이클 내 `matchedRequestIds` 추적으로 중복 매칭을 방어한다(`matching-queue.worker.ts:507-523`, `471-472`).

### 2.2 서버 자원 메트릭 수집 (`match-api`)

`registerServerMetricsCron()` 이 두 개의 타이머를 건다(`server-metrics.worker.ts:187-225`).

| 작업 | 주기 | 비고 |
|---|---|---|
| `collectServerMetrics` | 부팅 30초 후 1회 + 이후 5분 (`setInterval`) | CPU/메모리/디스크/DB연결/Redis메모리/pm2 jlist 를 `server_metrics` 에 적재 |
| `runServerMetricsCleanup` | 매일 1회 (KST 03:30 = UTC 18:30) | 30일 초과 row DELETE |

근거: `server-metrics.worker.ts:13-14`(상수), `199-201`, `203-220`.

### 2.3 추천형 자동매칭 페어링 루프 (`match-auto-queue`)

`auto-match.worker.ts` 의 standalone 실행부가 `setTimeout` 재귀로 페어링 루프를 돈다.

| 작업 | 주기 | 근거 |
|---|---|---|
| `AutoMatchService.runPairing()` | `AUTO_PAIRING_INTERVAL_MS` (기본 **10분**, env 로 단축 가능) | `auto-match.worker.ts:18-22`, `78-87` |

> staging E2E 에서는 `AUTO_PAIRING_INTERVAL_MS` env 로 단축한다(`auto-match.worker.ts:19`).

### 2.4 매칭 큐 fallback 폴링 (`match-queue`)

`matching-queue.worker.ts` standalone 모드는 이벤트 누락 대비 60초 폴링을 둔다.

| 작업 | 주기 | 근거 |
|---|---|---|
| `processMatchingQueue` fallback | 60초 고정 (`setInterval`) + 부팅 직후 1회 | `matching-queue.worker.ts:776-782` |

---

## 3. 매일 1회 cleanup / 일배치 잡 (`setTimeout` 재귀 패턴, 전부 `match-api`)

모두 동일 패턴: 다음 실행 시각을 UTC 기준으로 계산해 1차 `setTimeout`, 이후 `setTimeout(scheduleNext, 24h)` 로 24시간 반복. **BullMQ 가 아니라 프로세스 내 타이머**라 `match-api` 재시작 시 다음 실행시각이 재계산된다.

| 워커 | 실행 시각 (KST / UTC) | 동작 | 근거 |
|---|---|---|---|
| `noshow-cleanup` | 02:00 / 17:00 | 7일 초과 PENDING/INSUFFICIENT 신고 자동 REJECTED + 만료된 `match_request_ban_until` 해제 | `noshow-cleanup.worker.ts:65-88` |
| `push-log-cleanup` | 02:30 / 17:30 | `push_logs` 7일 초과 DELETE | `push-log-cleanup.worker.ts:32-54` |
| `activity-log-cleanup` | 03:00 / 18:00 | `user_activity_logs` 7일 초과 DELETE | `activity-log-cleanup.worker.ts:24-51` |
| `server-metrics` cleanup | 03:30 / 18:30 | `server_metrics` 30일 초과 DELETE (위 2.2) | `server-metrics.worker.ts:203-220` |
| `pin-boost-increment` | 04:30 / 19:30 | `pin_user_count_boost.boost` 에 핀당 +1~+2 랜덤 가산 | `pin-boost-increment.worker.ts:23-50` |

> 시각이 30분~1시간 간격으로 엇갈려 배치된 건 동시 부하 분산 의도다(각 파일 주석 참조).

등록 위치: `server.ts:751-786` (`registerNoshowCleanupCron` / `registerPushLogCleanupCron` / `registerActivityLogCleanupCron` / `registerPinBoostIncrementCron` / `registerServerMetricsCron`).

---

## 4. BullMQ 큐·잡 카탈로그

### 4.1 큐 ↔ 워커 ↔ 프로세스 매핑

| 큐 이름 | 잡 종류 (job name) | 처리 워커 파일 | 띄우는 프로세스 | concurrency |
|---|---|---|---|---|
| `send-push` | (단일) | `push.worker.ts` | `match-worker` | 10 |
| `matching-process` | `process` | `matching-queue.worker.ts` (standalone) | `match-queue` | 1 (limiter max 1 / 2s) |
| `auto-match-offer-next` | (단일) | `auto-match.worker.ts` | `match-auto-queue` | 4 |
| `auto-match-offer-timeout` | (단일) | `auto-match.worker.ts` | `match-auto-queue` | 4 |
| `auto-match-confirm-timeout` | (단일) | `auto-match.worker.ts` | `match-auto-queue` | 4 |
| `match-accept-timeout` | `accept-timeout`, `accept-reminder`, `delayed-match` | `match-accept-timeout.worker.ts` | `match-api` | 5 |
| `match-expiry` | `expire-match` | `match-expiry.worker.ts` | `match-api` | 5 |
| `ranking-refresh` | `refresh-all`, `refresh-pin` | `ranking-refresh.worker.ts` | `match-api` | 2 |
| `result-deadline` | `check-deadline` | `result-deadline.worker.ts` | `match-api` | 5 |
| `game-auto-resolve` | (단일) | `game-auto-resolve.worker.ts` | `match-api` | 5 |
| `notification-campaign` | `ranking-snapshot`, `rank-drop`, `inactive-2d`, `new-user-nudge` | `notification-campaign.worker.ts` | `match-api` | 1 |
| `open-room` | `OPEN_ROOM_CLOSE`, `OPEN_ROOM_END`, `OPEN_ROOM_REMIND` | `open-room.worker.ts` | `match-api` | 3 |

근거(워커별 `new Worker(...)` 와 concurrency):
- `push.worker.ts:35-168`
- `matching-queue.worker.ts:761-770`
- `auto-match.worker.ts:40-65`
- `match-accept-timeout.worker.ts:49-92`
- `match-expiry.worker.ts:30-91`
- `ranking-refresh.worker.ts:28-42`
- `result-deadline.worker.ts:16-100`
- `game-auto-resolve.worker.ts:15-34`
- `notification-campaign.worker.ts:443-468`
- `open-room.worker.ts:189-225`

> `match-accept-timeout` 큐 enqueue 는 두 곳에서도 일어난다: 워커가 만든 매치(`matching-queue.worker.ts:735`)와 즉시매칭(`matching.service.ts:1034`). 큐만 생성하고 Worker side-effect 는 피하려 `matching-queue.worker.ts` 는 큐 객체만 따로 만든다(`matching-queue.worker.ts:732-735`).

### 4.2 delayed 잡의 delay 값

| 잡 | delay | 출처 상수 (기본값) | 근거 |
|---|---|---|---|
| `match-accept-timeout` / `accept-timeout` | `ACCEPT_TIMEOUT_MS` (기본 **10분**) | `process.env.ACCEPT_TIMEOUT_MS` | `match-accept-timeout.worker.ts:23-26`, enqueue `matching-queue.worker.ts:699`·`matching.service.ts:1044` |
| `match-accept-timeout` / `accept-reminder` (중간) | `ACCEPT_TIMEOUT_MS / 2` (라벨 "5분") | — | `match-accept-timeout.worker.ts:27`, `251` |
| `match-accept-timeout` / `accept-reminder` (종료직전) | `ACCEPT_TIMEOUT_MS * 0.9` (라벨 "1분") | — | `match-accept-timeout.worker.ts:28`, `252` |
| `auto-match-offer-timeout` | `AUTO_OFFER_TIMEOUT_MS` (기본 **2분**) | `process.env.AUTO_OFFER_TIMEOUT_MS` | `auto-match.service.ts:25-28`, `749-752` |
| `auto-match-confirm-timeout` | `AUTO_CONFIRM_TIMEOUT_MS` (기본 **10분**) | `process.env.AUTO_CONFIRM_TIMEOUT_MS` | `auto-match.service.ts:30-33`, `808-811` |
| `result-deadline` / `check-deadline` | `마감시각 - now - 3h` (마감 3시간 전 발사) | — | `result-deadline.worker.ts:130-136` |
| `game-auto-resolve` | 게임 큐 등록 시점에 3분 (한쪽만 입력 후) | (코드 확인 필요 — delay 는 `game-auto-resolve.queue.ts` enqueue 측) | `game-auto-resolve.worker.ts:11`(주석) |
| `match-expiry` / `expire-match` | delay 없음 (배치가 만료분만 bulk 등록) | — | `match-expiry.worker.ts:118-123` |

> `delayed-match`(점수차 50~150/150+ 지연매칭) 잡도 `match-accept-timeout` 큐를 쓴다. 처리 분기는 `match-accept-timeout.worker.ts:67-75`·`136-317`. enqueue 측 delay 는 (코드 확인 필요 — 본 문서 범위인 `workers/*`·ecosystem 밖, 매칭 서비스에서 등록).

### 4.3 repeat(cron) 잡 — 알림 캠페인 (`match-api`)

`registerCampaignCronJobs()` 가 `notification-campaign` 큐에 BullMQ `repeat.pattern`(cron) 잡 4개를 등록한다(`notification-campaign.worker.ts:482-509`).

| jobId | job name | cron (기본) | KST | 동작 |
|---|---|---|---|---|
| `cron-ranking-snapshot` | `ranking-snapshot` | `0 15 * * *` (`CAMPAIGN_SNAPSHOT_CRON`) | 00:00 | 핀 랭킹 스냅샷 저장 |
| `cron-rank-drop` | `rank-drop` | `0 9 * * *` (`CAMPAIGN_DAILY_CRON`) | 18:00 | 순위 하락 알림 |
| `cron-inactive-2d` | `inactive-2d` | `0 9 * * *` | 18:00 | 2일 비활성 유저 넛지 |
| `cron-new-user-nudge` | `new-user-nudge` | `0 9 * * *` | 18:00 | 첫 매칭 전 신규 유저 넛지 |

근거: cron 상수 `notification-campaign.worker.ts:15-16`, 등록 `482-504`. concurrency 1 로 순차 처리(`466`), 같은 18:00 잡들은 등록 순서대로 실행된다(`483-484` 주석).

---

## 5. 워커별 상세

### 5.1 `push.worker.ts` — `send-push` 큐 (프로세스: `match-worker`)

푸시 발송 전담. 처리 순서(`push.worker.ts:40-154`):
1. Firebase 미설정 → skip + `push_logs` 기록
2. DND(방해금지) 시간 + 비예외 타입 → skip (`isDndExempt` 예외는 매칭 수락 흐름 알림)
3. 채팅 메시지(`CHAT_MESSAGE`/`CHAT_IMAGE`) 인데 해당 방 접속 중(`user_active_room:{userId}`) → skip
4. 활성 디바이스 토큰 조회, 없으면 skip
5. 미읽음 수로 iOS badge 계산
6. FCM `sendEachForMulticast` 발송 → `push_logs` 기록 → 만료 토큰(`registration-token-not-registered`) 비활성화

에러 시 throw 하여 BullMQ 재시도(`push.worker.ts:162`). `push_logs` 보관은 §3 의 `push-log-cleanup`(7일).

### 5.2 `matching-queue.worker.ts` — `matching-process` 큐 (프로세스: `match-queue`)

핵심 페어링 엔진. `processMatchingQueue()`(`matching-queue.worker.ts:374-719`) 가 본체.

- **대상:** `status='WAITING'`, `is_auto=false`, `auto_state ∉ (OFFERING, REQUESTER_CONFIRM)`, 미만료, `match_request_ban_until` 미차단 (`matching-queue.worker.ts:417-423`).
- **그룹 키:** `(sportType, RANKED|CASUAL)`. 핀ID 는 그룹 키에서 제외하고, 핀 center 거리(`MATCH_RADIUS_M`)는 페어 단계에서 검사(`458-469`, `233-239`).
- **페어링:** min-cost 그리디(`findOptimalPairs`, `211-335`). 비용 = 레이팅차 × 대기할인 + 매너보정(+최근상대 +9999, 배치 ×0.5). 성별/나이 호환·시간대·날짜·차단·동적 MMR 범위 게이트 적용.
- **매칭 성사 시:** ChatRoom + Match(`PENDING_ACCEPT`) + MatchAcceptance 2건 생성, 두 MatchRequest 를 `MATCHED` 로, 시스템 메시지 삽입(`525-606`), 양측 `MATCH_PENDING_ACCEPT` 알림을 **워커가 NotificationService 로 직접** 발송(pub/sub 유실 방지, `627-643`), `match_lifecycle` 실시간 이벤트 publish, 텔레그램 관리자 알림, `accept-timeout` 잡 등록(`690-700`).

> 알림을 직접 발송하도록 바꾼 이유: 예전엔 Redis `system_notification` pub/sub 으로 던지고 `match-api` 가 구독해 보냈으나, `match-api` 재시작 순간 메시지가 유실됐다(`matching-queue.worker.ts:360-364`).

### 5.3 `auto-match.worker.ts` — 추천형 자동매칭 (프로세스: `match-auto-queue`)

`startAutoMatchWorkers()`(`auto-match.worker.ts:39-93`) 가 3개 워커 + 페어링 루프를 띄운다.

| 큐 | 핸들러 | 의미 |
|---|---|---|
| `auto-match-offer-next` | `svc.offerNext(requestId)` | 다음 후보(B)에게 제안 |
| `auto-match-offer-timeout` | `svc.handleOfferTimeout(matchId)` | B 응답 타임아웃 → 다음 후보 |
| `auto-match-confirm-timeout` | `svc.handleConfirmTimeout(matchId)` | A 최종확인 타임아웃 → 취소·후보 해제 |

워커 프로세스엔 소켓 서버(io)가 없어 `NotificationService(null, ...)` 로 주입 — FCM 푸시 + DB 알림은 정상, 소켓 즉시알림만 생략되고 앱은 폴링 fallback(`auto-match.worker.ts:30-34`). 페어링 루프는 §2.3.

### 5.4 `match-accept-timeout.worker.ts` — `match-accept-timeout` 큐 (프로세스: `match-api`)

job name 으로 3분기(`match-accept-timeout.worker.ts:58-89`):
- `accept-reminder`: 아직 `PENDING_ACCEPT` 면 리마인더 알림 publish (`98-130`)
- `delayed-match`: 양측 WAITING 확인 후 Match 생성 + accept-timeout/리마인더 잡 등록 + 알림 (`136-317`)
- `accept-timeout`: 만료 시 조건부 `PENDING_ACCEPT→CANCELLED`. 미응답자 matchRequest CANCELLED + (수락자 있으면) displayScore −5 패널티, 수락자는 WAITING 복구 + displayScore +5 보상, 알림 publish (`323-545`). `affected===0` 이면 그 사이 성사된 매치이므로 전부 skip(`369-377`).

### 5.5 `match-expiry.worker.ts` — `match-expiry` 큐 (프로세스: `match-api`)

`expire-match` 잡: WAITING + 만료된 요청을 `EXPIRED` 로, `MATCH_EXPIRED` 알림 publish(`match-expiry.worker.ts:71-88`). 진행 중 자동매칭(OFFERING/REQUESTER_CONFIRM)은 grace(`AUTO_INFLIGHT_GRACE_MS`, 기본 5분) 내면 가로채지 않고, 초과 좀비면 `AutoMatchService.expireRequest` 로 동반 종결(`53-69`). 배치 `processExpiredMatchRequests` 는 §2.1(5분).

### 5.6 `ranking-refresh.worker.ts` — `ranking-refresh` 큐 (프로세스: `match-api`)

- `refresh-all`(§2.1, 1시간): 종목별 전국 랭킹(상위 500) Redis 갱신 + 활성 핀 × 4종목을 `refresh-pin` 잡으로 100건씩 bulk enqueue(`ranking-refresh.worker.ts:198-244`).
- `refresh-pin`: 핀별 점수(`ranking_entries.score`) 기준 상위 100 재정렬 → Redis rebuild + `ranking_entries` upsert/삭제 + 핀 `userCount` 갱신(`48-192`).

종목 상수: `['GOLF', 'BILLIARDS', 'TENNIS', 'TABLE_TENNIS']`(`209`).

### 5.7 `result-deadline.worker.ts` — `result-deadline` 큐 (프로세스: `match-api`)

`check-deadline` 잡: 마감 3시간 이내 → 임박 알림, 마감 초과 → 게임 `VOIDED` + 매치 `CANCELLED` + 경고 알림(`result-deadline.worker.ts:59-97`). 스캔 배치 `scheduleDeadlineWarnings` 는 §2.1(1시간).

### 5.8 `auto-resolve.worker.ts` / `game-auto-resolve.worker.ts` — 경기결과 자동확정

| 경로 | 트리거 | 규칙 |
|---|---|---|
| `auto-resolve.worker.ts` `processAutoResolveGames` | setInterval 5분 (백업 폴링, §2.1) | (a) 양측 3일 무입력 → DRAW (b) 한쪽 입력 후 3분 경과 → 단측 결과 채택 (`auto-resolve.worker.ts:15-89`) |
| `game-auto-resolve.worker.ts` `game-auto-resolve` 큐 | BullMQ delayed 잡 (메인) | 한쪽 입력 후 3분 경과 → `resolveGameWithSingleResult` (`game-auto-resolve.worker.ts:15-34`) |

폴링은 delayed 잡 누락 대비 백업이다(`auto-resolve.worker.ts:12` 주석).

### 5.9 `league-lifecycle.worker.ts` — 리그 상태머신 (프로세스: `match-api`, setInterval 5분)

`runLeagueLifecycle()`(`league-lifecycle.worker.ts:61-129`): SCHEDULED→ACTIVE(시작 푸시), ACTIVE 마감 24h 전 1회 임박 푸시(`deadlineNotifiedAt` 플래그), 종료 시 순위/winner 확정 + 종료·수상 푸시, ENDED 30일 경과 → ARCHIVED. 행 수가 적어 BullMQ 대신 setInterval 폴링(`league-lifecycle.worker.ts:6-8` 주석).

### 5.10 `notification-campaign.worker.ts` — repeat cron 캠페인 (프로세스: `match-api`)

§4.3 참조. 4종 잡을 cron 으로 돌리며 concurrency 1 순차 처리.

### 5.11 `open-room.worker.ts` — `open-room` 큐 (프로세스: `match-api`)

오픈 매칭 룸 delayed 잡: `OPEN_ROOM_CLOSE`(모집 마감), `OPEN_ROOM_END`(경기 종료 + 매너평가 푸시), `OPEN_ROOM_REMIND`(마감 30분 전 방장 알림). 소켓 emit + 멤버 푸시(`open-room.worker.ts:75-225`). enqueue 측 delay 는 (코드 확인 필요 — `queues/open-room-queue.ts`).

### 5.12 `server-metrics.worker.ts` — 자원 수집 (프로세스: `match-api`)

§2.2 참조. setInterval 5분 수집 + 매일 cleanup. BullMQ 미사용.

### 5.13 `thumbnail.worker.ts` — 썸네일 생성 (주기작업 아님)

`generateThumbnail(key)` 는 BullMQ 워커도, 주기작업도 아니다. 업로드 라우트에서 fire-and-forget 으로 호출되는 일반 함수다(`uploads.routes.ts:74`). S3 원본 다운로드 → sharp 리사이즈(width 300, q80) → `_thumb` 키 업로드(`thumbnail.worker.ts:19-61`). `match-api` 요청 처리 중 비동기 실행되므로 본 문서의 "워커/주기작업" 분류에는 해당하지 않는다.

---

## 6. 참고 — env 로 조정되는 타이밍 상수

| env | 기본값 | 영향 | 근거 |
|---|---|---|---|
| `ACCEPT_TIMEOUT_MS` | 10분 | 수락 타임아웃 + 리마인더 비율 | `match-accept-timeout.worker.ts:23` |
| `AUTO_OFFER_TIMEOUT_MS` | 2분 | 자동매칭 후보 응답 타임아웃 | `auto-match.service.ts:25` |
| `AUTO_CONFIRM_TIMEOUT_MS` | 10분 | 자동매칭 요청자 최종확인 타임아웃 | `auto-match.service.ts:30` |
| `AUTO_PAIRING_INTERVAL_MS` | 10분 | 추천형 자동매칭 페어링 루프 주기 | `auto-match.worker.ts:19` |
| `AUTO_INFLIGHT_GRACE_MS` | 5분 | 진행중 자동요청 만료 유예 | `match-expiry.worker.ts:17` |
| `CAMPAIGN_DAILY_CRON` | `0 9 * * *` | 알림 캠페인 일배치 cron | `notification-campaign.worker.ts:15` |
| `CAMPAIGN_SNAPSHOT_CRON` | `0 15 * * *` | 랭킹 스냅샷 cron | `notification-campaign.worker.ts:16` |
| `MATCH_WAIT_WINDOW_MIN` / `MATCH_WAIT_RATIO_BOOST` | 30분 / 1.0 | 매칭 대기 윈도우·MMR 팽창 가속(테스트용) | `matching-queue.worker.ts:100-107` |

> staging E2E 에서는 위 타임아웃·주기를 짧게 오버라이드해 검증한다(각 파일 주석 참조).
