# 2:2 팀 매칭 (Team 2v2) 설계

> 상태: **v1.1 — Phase 1(MVP) 구현 완료** (2026-07-06). 서버 운영 배포 완료(추가 전용 변경, 기존 앱 호환), 앱은 TestFlight 업로드.
> 서버 통합 테스트: `server/tests/team-2v2.test.ts` (25/25 PASS). 전제: 휴면 팀 도메인 재활성화 — §0 진단 참조.

## 0. 현황 진단 — 팀 기능은 이미 있다, 그러나 죽어 있다

팀 도메인은 최초 커밋부터 앱·서버 양쪽에 존재하지만, 핵심 연결부 3곳이 끊겨 한 번도 사용된 적이 없다.

| 영역 | 존재하는 것 | 근거 |
|---|---|---|
| 서버 | 엔티티 9개(team, team-member, team-match, team-match-request, team-chat-room(+member/message), team-post(+comment)) + `modules/teams/` 25개 라우트 + 어드민 12개 라우트, app.ts 정식 배선 | `server/src/entities/team*.ts`, `server/src/modules/teams/teams.routes.ts` |
| 앱 | `screens/team/` 화면 12개 + `team_provider` + `team_repository` + `models/team.dart`, go_router Branch 3(마이 탭)에 `/teams` 라우팅 완료 | `app/lib/config/router.dart:406-466` |
| DB | 운영 `teams` 4행 / `team_members` 4행, **그 외 팀 테이블 전부 0행** | 로컬 spots DB 실측 |

**끊긴 지점 (이번 작업의 본체):**

1. **앱 진입점 부재** — `profile_screen.dart`의 `_ProfileMenu` 어디에도 팀 메뉴가 없어 딥링크 없이는 도달 불가.
2. **매치 성사 파이프라인 부재** — `TeamMatchRequest`(신청)를 `TeamMatch`(매치)로 전환하는 수락 로직이 서버에 없음. `new TeamMatch / teamMatchRepo.save` 전체 grep 0건. `confirmTeamMatch`·`submitTeamResult`는 존재하지 않는 레코드를 전제로 한 도달 불가 코드.
3. **알림 미배선** — `TeamNotificationType` 6종이 정의만 있고 호출 0건 (`shared/types/index.ts:191`).

**추가 발견 결함 (구현 시 함께 수정):**

4. **채팅 인가 구멍** — `chat.gateway.ts`의 `assertRoomParticipant`가 1:1 매치 2인만 검사하고, 매치 없는 방(팀방)은 무검증 통과 (chat.gateway.ts:117-124).
5. **결과 단독 제출** — `submitTeamResult`(teams.service.ts:693)는 한쪽 팀 리더가 점수를 입력하면 상대 확인 없이 즉시 COMPLETED + 팀 점수 반영. 1:1의 양측 대조 원칙 위배, 어뷰징 가능.

## 1. 확정 정책

| 항목 | 결정 | 비고 |
|---|---|---|
| 매칭 방식 | **수동만 (MVP)** — 팀이 신청을 올리면 다른 팀이 보고 수락 | 자동매칭 팀 버전은 Phase 2 |
| 팀 점수 | **팀 고유 점수** — 기존 `team_score`(시작 1000, 승 +25 / 패 -15 / 하한 0) 유지 | 개인 점수 미반영. 레이팅 고도화는 Phase 2 |
| 종목 | **전 종목, 가위바위보·팔씨름 제외** | sport_config로 원격 제어 (§4.7) |
| 팀 규모 | **2~4명** (min 2, max 4) — 기존 클럽형(3~11) 기본값 교체 | `min_members`/`max_members`가 팀별 컬럼이라 전환 용이 |
| 출전 명단 | **미지정** — 매치는 팀 대 팀, 로스터 중 2명이 출전 | 점수가 팀 단위라 누가 뛰든 동일. 명단 지정은 불채택(복잡도만 증가) |
| 1인 다팀 | **종목당 1팀 (확정, 2026-07-06)** — 다른 종목이면 복수 팀 가능 | "내 팀" UX 단순화 + 셀프매치 어뷰징 축소 |
| 기존 데이터 | 운영 teams 4행은 사용 이력 0 — max_members 4로 클램프(멤버 최대 4명이라 안전) 또는 정리 | |

## 2. 유저 플로우 / 상태 머신

```
팀 생성(주장=CAPTAIN, 팀 채팅방 자동 개설)
  │
  ├─ 멤버 초대(닉네임 검색 → 푸시 → 수락) / 공개팀 가입(is_recruiting)
  ▼
2:2 매치 신청  ─ 주장/부주장이 날짜·시간대·장소·반경·메시지 등록
  │              TeamMatchRequest(status=WAITING, expires_at)
  ▼
상대 팀 탐색  ─ 주변 팀들이 "받은 신청" 목록에서 조회 (같은 종목 + 반경 내)
  │
  ▼ 상대 팀 주장/부주장 수락 (동시 수락은 row lock으로 1팀만)
TeamMatch 생성(status=CHAT) + 매치 채팅방(양팀 전원, 최대 8인) + 양팀 푸시
  │
  ▼ 채팅으로 일정 조율 → 한쪽 리더 확정
CONFIRMED (confirmTeamMatch — 기존 코드 재사용)
  │
  ▼ 경기 후 한쪽 리더 점수 제출 → 상대 팀 리더 확인 (신규: 맞대조)
COMPLETED + 팀 점수/전적 반영        (불일치 시 DISPUTED → 어드민)
```

- `TeamMatchRequest.status`: 기존 `MatchRequestStatus`(WAITING/MATCHED/CANCELLED/EXPIRED) 재사용.
- `TeamMatch.status`: 기존 `MatchStatus`(CHAT/CONFIRMED/COMPLETED/CANCELLED/DISPUTED) 재사용.
- 신청은 특정 팀 지정이 아닌 **공개 브로드캐스트** 모델(현 스키마 그대로) — 받은 신청 목록에서 선착 수락.

## 3. 데이터 모델 변경 (기존 대비 diff)

`synchronize: true`라 마이그레이션 파일은 불필요. 기존 행 보정 SQL 1회만.

| 대상 | 변경 | 이유 |
|---|---|---|
| `teams` | `min_members` default 3→**2**, `max_members` default 11→**4** + 기존 4행 클램프 UPDATE | 2:2 재포지셔닝 |
| `team_matches` | `result_submitted_by_team_id uuid null`, `result_home_score/result_away_score` 제출값 보관(제출→확인 2단계) | §4.4 결과 맞대조 |
| **신규** `team_invites` | id, team_id, inviter_user_id, invitee_user_id, status(PENDING/ACCEPTED/DECLINED/EXPIRED), created_at, responded_at, UNIQUE(team_id, invitee_user_id, status=PENDING) | 초대 플로우 |
| `app_versions.sport_config` | 종목별 `team: false` 플래그 (가위바위보·팔씨름) | §4.7, 기존 원격제어 패턴 |
| 그 외 | TeamMatchRequest / TeamChatRoom(+member) / TeamMember **변경 없음** — 현 스키마로 충분 | room_type(TEAM/TEAM_MATCH), 팀별 min/max 이미 존재 |

## 4. 서버 작업

### 4.1 매치 성사 파이프라인 (신규 — 핵심)

`POST /teams/:teamId/match-requests/:requestId/accept` (수락 팀 주장/부주장 전용)

트랜잭션으로:
1. 요청을 `SELECT ... FOR UPDATE` — WAITING 아니면 409 (동시 수락 방지, 1:1 acceptMatch 후속작업과 동일 패턴)
2. 가드: 같은 종목, 반경 내, 수락팀 ACTIVE 멤버 ≥ 2, **양팀 멤버 겹침 없음**(셀프매치 차단), 자기 팀 신청 아님
3. 요청 WAITING→MATCHED
4. `TeamMatch` 생성 (home=신청팀, away=수락팀, status=CHAT, desired_date/time_slot/location 승계)
5. 매치 채팅방 생성 (`team_chat_rooms` room_type=TEAM_MATCH) + 양팀 ACTIVE 멤버 전원 등록
6. 양팀 전원 푸시 (`TEAM_MATCH_FOUND`)

부속:
- `GET /teams/:teamId/match-requests/nearby` — 내 팀 종목·반경 내 WAITING 요청 목록 (받은 신청 둘러보기). 정렬: 거리순.
- 만료: 조회 시 `expires_at` 필터 + 기존 워커 패턴으로 EXPIRED 전환(신청 팀에 알림). MVP는 조회 필터만으로도 동작.

### 4.2 팀 초대 (신규)

- `POST /teams/:teamId/invites` — 주장/부주장, 닉네임 검색 기반. 가드: 정원(4), 대상이 같은 종목 팀에 이미 소속(종목당 1팀), 중복 PENDING 초대.
- `POST /me/team-invites/:inviteId/accept | decline`, `GET /me/team-invites`
- 수락 시 기존 `joinTeam` 트랜잭션 재사용(정원 재검증) + 팀 채팅방 멤버 추가.
- **종목당 1팀 검증은 공통 가드 1곳으로** — `createTeam` / `joinTeam`(공개팀 직접 가입) / 초대 수락 3경로가 모두 거치도록 구현 (같은 종목 ACTIVE 팀 소속 여부 체크).
- 초대 만료 7일. 기존 `joinTeam`(공개팀 직접 가입)도 그대로 유지.

### 4.3 팀 채팅방 라이프사이클

- 팀 생성 시 상시 팀방(room_type=TEAM) 자동 개설 — 현재 개설 코드 존재 여부 구현 시 확인, 없으면 `createTeam` 트랜잭션에 추가.
- 멤버 합류/탈퇴/추방 시 `team_chat_room_members` 동기화.
- 매치방은 §4.1에서 성사 시 개설, 매치 종료(COMPLETED/CANCELLED) 후에도 열람 가능(1:1 정책 따름).

### 4.4 결과 맞대조로 변경 (기존 결함 수정)

현행 단독 제출 → **제출 + 상대 확인** 2단계로:
1. 한쪽 리더 `submitTeamResult` → 제출값 보관, `result_status=PROOF_UPLOADED`, 상대 팀 리더 푸시 (`TEAM_RESULT_SUBMITTED`)
2. 상대 리더 확인 API(신규 `POST /teams/matches/:id/confirm-result`) → 일치 확인 시 COMPLETED + 점수/전적 반영 (현행 ±25/-15 로직 이동)
3. 이의 시 DISPUTED → 어드민 처리(기존 admin-teams 점수수정 라우트 활용)
4. 상대 무응답 타임아웃(72h, 1:1 result-deadline 워커 패턴) → 자동 확정

### 4.5 채팅 인가 수정 (보안)

`chat.gateway.ts` `assertRoomParticipant` / `JOIN_ROOM`: 매치 2인 검사에 더해 **팀방이면 `team_chat_room_members` 조회로 검증**. 현재는 팀방이 무검증 통과 — 팀 기능 오픈 전 반드시 수정 (WS 전수조사 때 SEND_MESSAGE 인가 수정과 같은 축).

### 4.6 알림 배선 (정의만 있는 타입 활성화 + 추가)

| 시점 | 타입 | 대상 |
|---|---|---|
| 초대 수신 | `TEAM_INVITED` (신규) | 초대 대상 |
| 멤버 합류 | `TEAM_MEMBER_JOINED` | 팀 전원 |
| 매치 성사 | `TEAM_MATCH_FOUND` | 양팀 전원 |
| 결과 제출됨 | `TEAM_RESULT_SUBMITTED` | 상대 팀 리더 |
| 신청 만료 | (기존 만료 패턴) | 신청 팀 리더 |

`NotificationService.send` 패턴 재사용. 앱 딥링크 매핑(`/teams/...`) 동반 (§5.4).
`TEAM_MATCH_REQUEST_RECEIVED`(주변 팀에 신규 신청 알림)는 스팸성 우려로 MVP 제외.

### 4.7 종목 제한

`sport_config`(JSONB, 이미 DB 원격제어)에 종목별 `team` 허용 플래그. 가위바위보·팔씨름만 `false`. 서버는 팀 생성·매치 신청 시 검증, 앱은 종목 칩에서 필터.

## 5. 앱 작업

### 5.1 팀 화면 배치 (진입점) — 단계적 2곳

| 단계 | 위치 | 내용 |
|---|---|---|
| 1차 (MVP) | **마이 탭 프로필 메뉴** "활동 설정" 섹션 | `_ProfileMenu`에 "팀 (2:2 매칭)" 항목 1줄 — 라우트가 이미 Branch 3에 있어 탭 전환 없이 push 진입. 최소 변경으로 즉시 개통 |
| 2차 | **홈 화면 유도 카드** | `AutoMatchPromoCard` 패턴 재사용: 무팀 유저 → "친구와 팀 짜고 2:2 대결" 유도 카드, 팀 보유 유저 → 내 팀 요약 칩(팀명·점수·진행중 매치). 홈이 이미 9+섹션으로 길어 카드 1장, 조건부 렌더링 |

하단 탭 추가 불가(NavigationBar 변경 금지). 주석 처리된 번개 탭 슬롯 재활용도 비추천(복구 예정 자리).

### 5.2 기존 12개 화면 점검·수정

| 화면 | 작업 |
|---|---|
| `create_team` | 인원 min/max 입력 제거·2~4 고정, 종목 칩에서 팀 비허용 종목 필터 |
| `team_home` | 무팀/유팀 분기 확인, 초대함 진입 추가 |
| `team_detail` / `team_manage` | 팀 점수·전적 노출 확인, **멤버 초대 버튼** 추가 |
| `nearby_teams` | "주변 팀" + **"받은 신청" 탭** 추가 (§4.1 nearby API 연동, 수락 버튼) |
| `team_match_request` | 기존 폼 재사용 (종목은 팀 종목 고정) |
| `team_match_list` / `team_match_detail` | 상태머신 연동(CHAT/CONFIRMED/COMPLETED), 확정·결과 제출·**결과 확인(맞대조)** 버튼 |
| `team_chat` | 기존 채팅 인프라 공유 확인됨 — 매치방(8인) 표시 대응 |
| `team_board` 계열 3개 | 그대로 (MVP 범위 외, 있는 그대로 노출) |

### 5.3 신규 화면 (2개)

- **멤버 초대**: 닉네임 검색 → 초대 발송 (team_manage에서 진입)
- **받은 초대함**: 수락/거절 (푸시 딥링크 + team_home 진입점)

### 5.4 소켓·딥링크

- `socket_service.dart` 기존 Stream 패턴으로 팀 이벤트 스트림 추가(매치 성사·결과 제출), 재연결 시 팀방 재입장은 기존 `_joinedRooms` 추적 재사용.
- 푸시 딥링크: `TEAM_INVITED` → 초대함, `TEAM_MATCH_FOUND` → team_match_detail, `TEAM_RESULT_SUBMITTED` → 결과 확인.
- 컨벤션: 기존 4종 세트(screens/providers/repositories/models) 패턴 유지 — team 도메인이 이미 이 구조.

## 6. 팀 점수

- 시작 1000, 승 +25 / 패 -15(하한 0) / 무 변동 없음 — **기존 구현 유지** (반영 시점만 §4.4 맞대조 이후로 이동).
- 팀 상세에 점수 + 전적(승/무/패) 노출. 점수 히스토리 테이블·팀 랭킹은 Phase 2.

## 7. 엣지 케이스 (테스트 필수)

1. 두 팀이 같은 신청을 동시 수락 → row lock으로 한 팀만 성사, 나머지 409
2. 멤버 2명 미만 팀의 매치 신청 → 차단. 성사 후 탈퇴로 1명이 되면 → 매치 유지(팀 단위), 채팅으로 조율 (자동취소 안 함)
3. 양팀에 겹치는 멤버 → 수락 차단 (셀프매치 어뷰징)
4. 팀 해산 → 진행중 신청 CANCELLED + 진행중 매치 CANCELLED + 상대 팀 알림
5. 주장 탈퇴 → 부주장 자동 승계, 없으면 최고참. 기존 `leaveTeam` 로직 확인·보강
6. 결과 불일치(이의) → DISPUTED → 어드민 (기존 점수수정 라우트)
7. 결과 확인 무응답 72h → 자동 확정
8. 초대: 만료 7일 / 중복 PENDING 차단 / 수락 시점 정원 초과 → 실패 처리
9. 신청 expires_at 경과 → EXPIRED + 알림, 목록 미노출
10. 팀 비허용 종목(가위바위보·팔씨름)으로 생성/신청 시도 → 서버 검증 거부
11. user_blocks(개인 차단) — 팀전 최대 8인 조합이라 **MVP 미적용** (명시적 스코프 아웃, Phase 2 검토)
12. 채팅 인가: 비멤버가 팀방 room_id로 JOIN/SEND 시도 → 거부 (§4.5 수정 검증)

## 8. 구현 단계

**Phase 1 (MVP)**
1. 서버: 성사 파이프라인(§4.1) + 결과 맞대조(§4.4) + 채팅 인가(§4.5) → 검증: 통합 테스트(동시수락·맞대조·인가)
2. 서버: 초대(§4.2) + 알림 배선(§4.6) + 인원 2~4·종목 제한(§4.7) → 검증: API 테스트
3. 앱: 프로필 메뉴 진입점 + 기존 화면 연동 수정(§5.2) + 신규 초대 화면(§5.3) → 검증: 빌드 + 화면 도달
4. E2E: **시뮬 4대 = 정확히 2:2 인원.** 팀A(2명) 생성·초대 → 팀B(2명) → 신청 → 수락 → 채팅 → 확정 → 결과 맞대조 → 점수 확인. 기존 staging E2E 절차(docs/staging-e2e-manual-test.md) 재사용

**Phase 2 (반응 보고)**
- 홈 유도 카드(§5.1 2차) + 활성화 캠페인
- 팀 점수 히스토리·팀 랭킹
- 팀 자동매칭(1:1 auto-match 패턴 이식)
- 개인 점수 연동, user_blocks 팀 적용

**배포**: 1:1 auto-match와 동일 원칙 — 서버는 staging 검증 후, 앱 동반 릴리스 시점에 운영 오픈. `sport_config`/버전 토글로 게이팅 가능.

## 9. 미해결 / 결정 필요

- 기존 운영 teams 4행: 테스트 데이터로 보이면 정리 후 오픈
- 매치방 인원: 양팀 전원(최대 8) vs 리더만(2~4) — 초안은 전원
- 팀 게시판 노출 범위 (MVP는 있는 그대로, 홍보 안 함)
- 신청 expires_at 기본값 (초안: 7일)
