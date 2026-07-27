# 자동 추천 매칭 (Auto-Match) 설계

> 상태: **설계 초안 v1** — 흐름 합의 후 구현 착수
> 제약: **운영 배포 금지. staging에서만 검증. 다음 앱 배포 시점에 운영 동반 릴리스.**

## 1. 개요

대기열(WAITING)에 상대가 없을 때, 사용자가 매칭을 "올려두면" 시스템이 같은 핀·종목·비슷한 점수의
후보들을 **자동으로 한 명씩 돌면서** 매칭 의사를 묻는다. 후보가 수락하면 요청자에게 최종 확인을 받고
성사시킨다. 일반(ranked) / 친선(casual) 모두 지원한다(**능동 자동매칭 요청 경로에 한함** — §5.1 백그라운드 페어링은 항상 일반전으로만 묶음).

- **요청자(A)**: 매칭을 올리고 기다림. 후보를 직접 고르지 않음. "B가 수락함 → 최종 매칭할래?" 확인만.
- **후보(B)**: "제안 대기"를 켜두면 다른 사람의 자동매칭 후보 풀에 노출됨. 제안이 오면 수락/거절.

## 2. 흐름 (상태 머신)

```
A 자동매칭 시작 (auto MatchRequest, status=WAITING, auto=true)
        │
        ▼
   [SEARCHING] ──후보 1명 선택──▶ [OFFERING] B에게 제안(푸시 + accept 화면)
        ▲                              │
        │  B 거절/타임아웃(2분)          │ B 수락
        └──────────────────────────────┤
                                        ▼
                            [REQUESTER_CONFIRM] A에게 최종확인(푸시 + 매칭 상세, 타임아웃 10분)
                                        │
                        ┌───────────────┴───────────────┐
                     A 수락                            A 거절
                        ▼                                │
                  [MATCHED] → CHAT(채팅방 생성)           └─▶ [SEARCHING] 다음 후보
                                        
   후보 소진 / expiresAt 경과 → [EXPIRED] A에게 "상대 못 찾음" 알림
```

후보 선택 조건(기존 `tryAutoMatch` SQL 재사용 + 확장):
> 아래 점수범위·친선 분리 조건은 **능동 자동매칭 요청 경로(A의 `/matches/auto/start` → `createOffer`)에만** 적용된다.
> **백그라운드 페어링(`createPairOffer`)은 미적용** — 점수범위는 `min=0 / max=99999` 고정, `isCasual=false` 고정이며,
> 상대 근접성은 §5.1의 점수차 단계 cap(`[250, 600, ∞]`)으로만 좁힌다.
- 같은 `pin_id`, 같은 `sport_type`
- 점수 범위 내 (`ABS(score - A.score)` 근접순), 친선이면 범위 ±600
- `is_casual` 일치 (일반/친선 분리)
- 차단(`user_blocks`) 양방향 제외, 성별/나이 양방향 필터
- **신규**: 후보의 `auto_match_enabled = true` AND 현재 시각이 후보의 요일·시간대 내
- **신규**: 이 요청에서 이미 제안/거절한 후보 제외 (`auto_match_offers`)
- 후보가 이미 다른 PENDING_ACCEPT/CHAT 매칭 보유 시 제외
- 마지막 접속(`users.last_login_at`) 7일 초과 유저 제외 — 백그라운드 페어링(`_runPairing`)·후보 선정(`pickCandidate`) 공통 (2026-07-02)

## 3. 데이터 모델 변경

### 3.1 유저 매칭 설정 (B의 "제안 대기")
`notification_settings`에 컬럼 추가 (기존 `do_not_disturb_*` 시각 패턴 재사용) 또는 신규 소형 테이블.

| 컬럼 | 타입 | 기본 | 의미 |
|---|---|---|---|
| `auto_match_enabled` | bool | **`false`** | 제안 대기 on/off |
| `auto_match_schedule` | jsonb | `null` | 요일별 시간대. 예: `{"mon":[["19:00","22:00"]], "sat":[["09:00","12:00"]]}` |
| `auto_match_daily_limit` | int | `3` | 유저별 하루 수신 제안 상한(`0` = 무제한). 시스템 상한 `AUTO_OFFER_DAILY_CAP`(기본 10)과 함께 적용. 카운트는 first(제안 수신, `auto_match_offers`) + second(페어링 최종확인측, `match_requests.pair_generated`) 합산 — KST 달력일 기준 (2026-07-02) |

> **기본값 OFF (opt-in).** 마이그레이션 시 기존 유저 전원 `false`, 컬럼 default 도 `false`.
> 따라서 배포 직후 후보 풀은 비어 있음 → **§7.1 활성화 유도 UI가 후보 풀 형성의 핵심.**
> 시간대를 **요일별**로 받으므로 단일 `start/end` 컬럼이 아니라 jsonb로 둔다.
> `null`이면 "항상 활성"(enabled=true인 동안 24시간).

### 3.2 자동매칭 요청 (A)
기존 `match_requests` 재사용 + 플래그.

| 컬럼 | 타입 | 의미 |
|---|---|---|
| `is_auto` | bool | 자동매칭 요청 여부 |
| `auto_state` | enum | `SEARCHING / OFFERING / REQUESTER_CONFIRM / MATCHED / EXPIRED` |

### 3.3 제안 이력 (신규 테이블 `auto_match_offers`)
재노출 방지 + 추적 + 디버깅/분석.

| 컬럼 | 타입 | 의미 |
|---|---|---|
| `id` | uuid | PK |
| `request_id` | uuid | A의 자동매칭 요청 |
| `candidate_profile_id` | uuid | 제안 대상(B) |
| `match_id` | uuid? | B 수락 시 생성된 Match |
| `status` | enum | `OFFERED / B_ACCEPTED / B_REJECTED / B_TIMEOUT / A_CONFIRMED / A_REJECTED` |
| `offered_at` / `responded_at` | timestamptz | |

### 3.4 Match
| 컬럼 | 타입 | 의미 |
|---|---|---|
| `auto_matched` | bool | 자동매칭 경로로 생성 → **거절 패널티 스킵 분기에 사용** |

## 4. API

| 메서드 | 경로 | 설명 |
|---|---|---|
| `POST` | `/matches/auto/start` | A가 자동매칭 시작 (sport, pin, isCasual, 점수범위 등). 워커 타진 시작 |
| `GET` | `/matches/auto/status` | A의 현재 타진 상태(진행/거절수/상태) 조회 |
| `POST` | `/matches/auto/cancel` | A가 자동매칭 중단 |
| `PATCH` | `/me/auto-match-settings` | 제안 대기 on/off + 요일·시간대 |
| `POST` | `/matches/{id}/accept` · `/reject` | **기존 재사용**. B 응답 / A 최종확인. `auto_matched`면 -5점 스킵 |

- B 수락 시: A에게 최종확인용 Match를 `PENDING_ACCEPT(auto_matched=true)`로 만들고 푸시 + 매칭 상세 딥링크.
- A 최종 수락 시: 기존 "양측 수락 → CHAT 진입" 로직 재사용(채팅방·Game 생성).
- A 거절 / B 타임아웃: offer 종료, 워커가 다음 후보로.

## 5. 워커 / 스케줄러

전용 워커 `auto-match.worker.ts` + BullMQ 3큐(`auto-match-offer-next` / `auto-match-offer-timeout` / `auto-match-confirm-timeout`).

- **타진 잡**: A 요청별로 "후보 1명 선택 → offer 생성 → B 푸시 → B 응답 타임아웃 잡(기본 2분) 등록".
- **B 응답 타임아웃 잡**: B 무응답 시 offer를 `B_TIMEOUT` 처리 → 다음 후보 타진 재트리거. 대기 시간 기본 **2분**(`AUTO_OFFER_TIMEOUT_MS`).
- **A 최종확인 타임아웃 잡**: B 수락 후 A가 기한 내 미확인 시 매칭 취소·후보 해제. 대기 시간 기본 **10분**(`AUTO_CONFIRM_TIMEOUT_MS`, B 수락 시점부터).
- **만료 잡**: A 요청 `expiresAt` 경과 또는 후보 소진 시 `EXPIRED` + 알림.
- 동시성: 페어링 사이클은 Postgres advisory lock 으로 직렬화 — 두 A가 같은 B를 동시에 잡는 것 방지. B가 응답 전 다른 매칭 성사 시 offer 무효화.

### 5.1 백그라운드 페어링 스케줄러

양쪽 다 제안대기 ON 인 대기자를 핀·종목별로 모아 점수 가까운 순으로 페어링한다(`runPairing`).

> **점수범위·친선 미적용**: 백그라운드 페어링이 생성하는 1회성 요청(`createPairOffer`)은 점수범위를
> `minOpponentScore=0 / maxOpponentScore=99999` 로 고정하고 `isCasual=false`(항상 일반전)로 둔다.
> 따라서 §2의 "점수 범위 제약 / 친선 분리"는 이 경로에 적용되지 않으며, 상대 근접성은 아래 점수차 단계 cap 으로만 좁힌다.

- **주기**: 기본 **10분**(`AUTO_PAIRING_INTERVAL_MS`). setTimeout 재귀로 중첩 실행 방지.
- **운영시간**: KST **09–22시** 에만 페어링(새벽 알림 방지). `AUTO_PAIRING_IGNORE_SCHEDULE=true` 면 가드 우회(staging E2E 용).
- **빈도 게이트**: 운영시간 내라도 매 사이클이 아니라 dice(0~130)가 7/11/19 일 때만 페어(≈2.3%). 제안이 과하게 가는 것 방지.
- **점수차 단계 확장**: 가까운 쌍부터 묶도록 `[250, 600, ∞]` 단계로 cap 을 넓혀 가며 페어. 가까운 상대 우선, 없으면 넓혀서라도 성사(미페어 방지).
- **재페어 쿨다운**: 같은 두 사람은 기본 **7일**(`AUTO_PAIR_COOLDOWN_DAYS`) 내 다시 묶이지 않음. 24시간 내 대전한 쌍도 제외.
- 거리 게이트: 양쪽 favorite_pin center 간 거리가 `MATCH_RADIUS_M` 초과면 페어 불가(인접 핀 매칭).

### 5.2 주요 env 변수

| env | 기본값 | 의미 |
|---|---|---|
| `AUTO_OFFER_TIMEOUT_MS` | 2분 | 후보(B) 제안 응답 대기 |
| `AUTO_CONFIRM_TIMEOUT_MS` | 10분 | 요청자(A) 최종확인 대기(B 수락 후부터) |
| `AUTO_OFFER_DAILY_CAP` | 10 | 후보 1인당 하루 수신 제안 상한(무한 타진 방지) |
| `AUTO_PAIR_COOLDOWN_DAYS` | 7 | 같은 두 사람 재페어 쿨다운 |
| `AUTO_PAIRING_INTERVAL_MS` | 10분 | 백그라운드 페어링 주기 |
| `AUTO_PAIRING_IGNORE_SCHEDULE` | (미설정) | `true` 면 운영시간·빈도 게이트 우회 |

## 6. 알림 (기존 타입 재사용/추가)

| 시점 | 타입 | 대상 |
|---|---|---|
| B에게 제안 | `AUTO_MATCH_OFFER` (신규) | B — "○○님과 매칭할래요?" + accept 화면 |
| B 수락 → A 확인 | `MATCH_PENDING_ACCEPT` (기존) | A — 매칭 상세 딥링크 |
| 성사 | `MATCH_BOTH_ACCEPTED` (기존) | 양측 |
| 후보 못 찾음 | `AUTO_MATCH_NO_RESULT` (신규) | A |

## 7. 앱 화면

| 화면 | 작업 |
|---|---|
| **홈** | OFF 유저: **활성화 유도 프로모 카드(§7.1)**. ON 유저: 차분한 "자동매칭 켜짐 · 탐색 중" 상태칩 + 끄기 |
| **설정** | 제안 대기 on/off + **요일별 시간대** 선택 UI (신규) |
| **자동매칭 시작** | "오늘 대결" / quick_match 진입 시 대기자 없으면 자동매칭 시작 + 진행 상태 표시 |
| **B 제안 수신** | 기존 `match_accept_screen.dart` **재사용** (수락/거절 + 카운트다운) |
| **A 최종 확인** | 기존 매칭 상세/수락 화면 **재사용** |

## 7.1 활성화 유도 (Activation) — 기본 OFF 대응

기본값이 OFF라 유저가 모르면 영원히 안 켬 → 후보 풀이 안 생김. 그래서 **눈에 띄게 알리고, 원탭으로 켜게** 한다.

**(a) 홈 프로모 카드 (OFF 유저에게만)**
```
┌──────────────────────────────────────┐
│ ✨NEW                                  │
│  🔥 가만히 있어도 매칭이 와요          │
│                                        │
│  비슷한 실력의 상대를 시스템이 대신     │
│  찾아 물어봐요. 당신은 수락만 누르면 끝! │
│                                        │
│        [  ⚡ 한 번에 켜기  ]            │ ← 그라데이션 버튼
└──────────────────────────────────────┘
```
- 그라데이션 배경 + `NEW` 뱃지 + 살짝 펄스/글로우 애니메이션으로 시선 유도.
- **원탭 활성화**: "한 번에 켜기" → `auto_match_enabled=true`, `schedule=null`(항상)로 즉시 ON. 시간대 등 세부는 나중에 설정에서. **마찰 0.**
- 켜면 카드 → "자동매칭 켜짐 · 상대 찾는 중" 상태칩으로 전환(또는 카드 dismiss).

**(b) 1회성 소개 시트 (최초 진입 시 1번)**
- 바텀시트: 일러스트 + 3줄 설명(올린다 → 시스템이 묻는다 → 수락만) + `지금 켜기` / `나중에`.
- `지금 켜기` = (a)와 동일 원탭 ON. `나중에` 누르면 홈 프로모 카드로 계속 노출.
- 본 적 있으면 다시 안 띄움(로컬 플래그).

**(c) 상태별 UI 분기**
| 상태 | 홈 표시 |
|---|---|
| OFF | 화려한 프로모 카드 (a) + 최초 1회 시트 (b) |
| ON · 탐색 안 함 | "자동매칭 켜짐" 차분한 상태칩 |
| ON · 탐색 중 | "상대 찾는 중…" 진행 표시 + 거절/진행 카운트 |

> 카피·컬러는 시안 후 확정. 목표: **"이게 뭔지 3초 안에 이해 + 한 번 탭으로 ON."**

## 8. 점수 / 패널티 정책

- A 최종 거절, B 거절 **둘 다 점수 패널티 없음** (`auto_matched` 분기로 `-5` 스킵).
- 성사 후 실제 경기 결과는 **기존대로 glicko2 반영**.
- 악용 방지: A 거절은 패널티 대신 재노출 차단으로만. **B에게 가는 제안 일일 횟수 상한**(시스템 기본 1인당 **10회/일** = `AUTO_OFFER_DAILY_CAP`, 유저별 `auto_match_daily_limit` 기본 **3**)으로 무한 타진 방지.

## 9. 엣지 케이스 (테스트에서 반드시 확인)

1. A 시작 → B 거절 → C 수락 → A 수락 → 채팅 성사 (정상)
2. A 시작 → B 수락 → A 거절 → C로 계속
3. B 무응답(2분) → 다음 후보
4. 모든 후보 거절/소진 → "상대 못 찾음"
5. 제안 대기 OFF인 사람은 후보 제외
6. 요일·시간대 밖이면 후보 제외 (자정 넘는 구간 22:00~02:00 포함)
7. 점수 범위 밖 제외 / 친선 넓은 범위 동작
8. 일반 vs 친선 **교차 매칭 안 됨**
9. 차단/성별/나이 양방향 필터
10. 거절 시 점수 안 깎임 검증 (A·B)
11. 동시성: 두 A가 같은 B를 동시 타진 → 한쪽만
12. B 수락 직전 B가 다른 매칭 성사 → offer 무효화, A에게 다음 후보
13. A가 자동매칭 중 앱 종료/재접속 → 상태 복원
14. B에게 제안 일일 상한 초과 시 후보 제외

## 10. 테스트 계획 (staging, 멀티 에뮬레이터)

- **구성**: 안드 에뮬레이터 4대 = A 1 + 후보 B/C/D 3. staging(api-staging.pins.kr) 연결.
- **기반**: 기존 `patrol_test/` · `integration_test/` · `run_scenario_*.sh` 패턴 확장. 신규 `run_scenario_auto_match_*.sh`.
- **자동화**: 시나리오별 단계 캡처(스크린샷) + 화면 녹화(영상). 4대 동시 제어 스크립트.
- **산출물**: 시나리오 9장 엣지 전부 + 스크린샷/영상 + 발견된 이상상황 리포트(`docs/auto-match-test-report.md`).
- 점수 변화·offer 상태는 staging DB 조회로 교차 검증.

## 11. 배포 전략

- 작업 브랜치: `feat/auto-match` (main 직접 금지).
- **서버**: staging만 배포. 운영은 `/app-version` 토글(기존 `VersionCheckService` 패턴)로 `autoMatchEnabled` 게이팅 → 운영에 코드가 올라가도 꺼진 상태 유지 가능.
- **앱**: 다음 앱 배포 시점에 main 머지 + 운영 토글 ON 동반.
- 운영 배포 금지 원칙: 검증 완료 + 사용자 승인 전까지 운영 반영 없음.

## 12. 미해결/추후 결정

- 순차 타진(2분 타임아웃) vs 동시 N명 타진 — 초기엔 순차, 체감 느리면 전환 검토.
- 제안 수신 일일 상한 값 미세조정 — 현재 시스템 기본 `AUTO_OFFER_DAILY_CAP=10`, 유저별 `auto_match_daily_limit` 기본 3.
- 홈 토글과 설정 토글의 상태 동기화 방식(provider invalidate).
