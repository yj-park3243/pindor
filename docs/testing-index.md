# 테스트 인벤토리 & 실행 가이드

> 기능별 자동 테스트가 어디에 있고 어떻게 돌리는지의 단일 색인. (2026-07-09 작성)
> 시뮬레이터 E2E 절차·트러블슈팅은 [staging-e2e-manual-test.md](staging-e2e-manual-test.md) 참조.

## 빠른 참조 — "이 기능 테스트 있어?"

| 기능 | 서버 테스트 | 앱/시뮬 E2E |
|---|---|---|
| 1:1 매칭 (신청→수락→채팅→결과→점수) | `npm run test:all` (시드+매칭 6시나리오+경기플로우) | `run_scenario_1~19*.sh`, `matching_e2e_test.dart`, `matching_4device_test.dart` |
| 1:1 엣지 (거절/타임아웃/노쇼/몰수/분쟁/무승부) | `matching-service-integration.test.ts` (15케이스) | `run_scenario_4_forfeit / accept_timeout / noshow_pending_ban / draw_auto / reject*` |
| 자동매칭 (제안/페어링/일일한도/쿨다운) | `auto-match-pairing.test.ts`, `auto-match-multi-target.test.ts` | `run_scenario_auto_match*.sh` 3종, **match-e2e 스킬(원커맨드)** |
| 인접 핀 7km 매칭 | `adjacent-pin-matching.test.ts` | — |
| **팀 2:2 매칭** (생성/초대/신청/수락/채팅/맞대조) | `team-2v2.test.ts` (31케이스, 동시성 포함) + `team-2v2-api.test.ts` (24, HTTP) | **`run_scenario_team_2v2.sh` (원커맨드)** |
| 채팅/웹소켓 | — | `run_scenario_6_chat / chat_image / messages_read / unread_clear / ws.sh`, `tool/socket_chat_e2e.dart` |
| 매칭 제약 (성별/나이/점수/차단) | `matching-service-integration.test.ts` 일부 | `run_all_constraints_api.sh`, `matching_constraints_test.dart` |

## 서버 테스트 (`server/`)

로컬 개발 DB(spots) + Redis 전제. `.env` 로드됨.

| 명령 | 내용 | 전제 |
|---|---|---|
| `npm run test:all` | 시드(100명) → 1:1 매칭 6시나리오 → 경기 플로우 13스텝. **2026-07-14 현행 계약으로 전면 현행화**(pinId 필수·디바이스토큰 가드·PENDING_ACCEPT 수락창·confirm-met 전제·결과 맞제출 대조·배치단계 점수캡 100·배치 중 점수 비공개 → DB 검증). 이전의 "통과"는 exit 0 마스킹이었음 — 이제 실패가 exit code로 전파됨 | 로컬 서버 실행 중 (`npx tsx src/server.ts`) |
| `npx tsx tests/team-2v2.test.ts` | 팀 2:2 서비스 통합 31케이스 — 성사 파이프라인·맞대조·초대·**동시성 레이스 6종**·주장 승계 | DB만 (서버 불필요) |
| `npx tsx tests/team-2v2-api.test.ts` | 팀 2:2 HTTP 24케이스 — 라우트/zod/인증/인가(IDOR)/PII | 로컬 서버 실행 중 |
| `npx tsx tests/matching-service-integration.test.ts` | 1:1 매칭 서비스 15케이스 | DB만 |
| `npx tsx tests/adjacent-pin-matching.test.ts` | 인접 핀 7km 3경로 | DB만 |
| `npx tsx tests/auto-match-pairing.test.ts` | 자동매칭 백그라운드 페어링 상태머신 | DB+Redis |
| `npx tsx tests/auto-match-multi-target.test.ts` | 핀×종목 복수구독 D6/D7 | DB+Redis |

> ⚠️ **알려진 로컬 실패 (기능 회귀 아님)**: `matching-service-integration`(4건)·`adjacent-pin-matching`(3건)·`auto-match-*`(일부)는 로컬 DB 데이터 드리프트로 실패하며, **HEAD 커밋 기준으로도 동일하게 실패함을 확인**(2026-07-09). 기능 검증은 staging E2E(match-e2e 스킬)가 그린임. 로컬 그린화가 필요하면 케이스별 시드 격리 보강 필요.

## 앱 시뮬레이터 E2E (`app/`)

staging 기반. 대부분 `scripts/_staging_lifecycle.sh`를 source 해 **staging 자동 기동/종료**.

| 명령 | 내용 |
|---|---|
| `bash run_scenario_team_2v2.sh` | **팀 2:2 전 과정** — 시뮬 2대(match/match3) 자동 부팅, 계정(team1~4) 자동 확보, role A(진입점/팀생성/초대/신청) → B(신청함 수락/팀채팅 소켓/확정/결과제출) → A2(결과승인/점수검증) 3연속 실행 + 스크린샷/DB 교차검증 + 정리. 옵션: `TEAM2V2_DEPLOY=1`(서버 배포), `STAGING_KEEP_ALIVE=1` |
| `run_scenario_1.sh` ~ `run_scenario_19_*.sh` | 1:1 시나리오별 (정상결과/노쇼/분쟁/몰수/타임아웃/거절쿨다운/채팅/알림/게시판/랭킹/안전/차단/점수차/나이/성별/친선 등) |
| `run_scenario_auto_match.sh` / `_reject` / `_wait` | 자동매칭 제안 수락/거절/대기 |
| `run_all_scenarios.sh`, `run_match4_scenarios.sh` | 묶음 실행 |
| match-e2e 스킬 ("매칭 테스트 돌려") | 자동매칭 전체를 EC2 기동부터 리포트까지 원커맨드 |

### 팀 2:2 통합테스트 직접 실행 (러너 없이)

`integration_test/team_2v2_test.dart` — role A/B/A2를 dart-define으로 선택. 토큰은 staging EC2에서 mktoken(jose)으로 발급. 자세한 인자는 `run_scenario_team_2v2.sh`의 `run_role` 참조.

**작성 시 주의 (이번에 검증된 함정들):**
- 좌표 탭(idb 하단·cliclick·osascript click) 전부 불안정 — **위젯 트리 구동만 신뢰** (`GoRouter.go` + finder).
- `ElevatedButton.icon` 등 `.icon` 생성자는 private 서브클래스라 `find.byType(OutlinedButton)`에 안 걸림 → `find.ancestor(of: find.text(라벨), matching: byWidgetPredicate(w is ButtonStyleButton))`.
- ListView 하단 버튼은 **지연 빌드**라 스크롤 전엔 트리에 없음 → 스크롤 루프 후 onPressed 직접 호출.
- 홈 진입 마커는 네비 라벨이 아니라 본문 텍스트('오늘 대결 나가고 싶다!').
- `pumpAndSettle` 금지(광고/소켓으로 hang) — 폴링 `pump`.
- AppToast dismiss의 `_overlay != null` 디버그 어서션은 무시 처리 필요 (기존 코드 quirk).

## 검증 이력 (팀 2:2, 2026-07-09)

- 서버 31+24 케이스 그린, 32-에이전트 적대 검수로 결함 19건 수정 후 재검증.
- 시뮬 실기기 E2E role A/B/A2 전부 PASS — 스크린샷 `app/test_screenshots/team2v2_*/`.
