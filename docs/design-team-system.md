# 팀(Team) 시스템 설계

> 한 줄 요약: 사용자가 **팀을 만들고 가입·역할을 관리**하고, 팀 게시판·팀 채팅을 운영하며, 팀 간 매칭 요청을 보내 **팀 ELO 점수**로 전적을 쌓는 기능. 단, 매칭 요청을 실제 경기로 **자동 페어링하는 로직과 채팅방 자동 생성은 현재 구현되어 있지 않다**(아래 §6 참조).
>
> 상태/기준일: **2026-06-11 (코드 기준)**. 서버(`server/src/modules/teams`), 앱(`app/lib/screens/team`), 어드민(`admin/src/pages/teams`) 실제 코드를 직접 확인하여 작성. 추측 없이 코드에서 확인된 사실만 기재하며, 미확인 부분은 "(코드 확인 필요)"로 표기.
>
> 관련: [roadmap.md](./roadmap.md), [design-matching.md](./design-matching.md)

---

## 1. 구성 요소 / 코드 위치

| 영역 | 파일 |
|------|------|
| 서버 라우트 | `server/src/modules/teams/teams.routes.ts` |
| 서버 서비스 | `server/src/modules/teams/teams.service.ts` |
| 서버 검증 스키마(zod) | `server/src/modules/teams/teams.schema.ts` |
| 어드민 라우트 | `server/src/modules/admin/admin-teams.routes.ts` |
| 엔티티 | `server/src/entities/team*.entity.ts` (9개) |
| 앱 화면 | `app/lib/screens/team/*.dart` (12개) |
| 앱 라우트 | `app/lib/config/router.dart:146`~`158`, `:405`~`585` |
| 어드민 페이지 | `admin/src/pages/teams/{TeamListPage,TeamDetailPage,TeamMatchListPage}.tsx` |

### 1.1 엔티티 9종

| 엔티티 | 테이블 | 비고 |
|--------|--------|------|
| `Team` | `teams` | `teamScore` 기본 1000, `home_point` geography(Point,4326), slug unique |
| `TeamMember` | `team_members` | `Unique(teamId, userId)`, role / status |
| `TeamMatchRequest` | `team_match_requests` | `location_point` geography, `radiusKm` 기본 20, `expiresAt` |
| `TeamMatch` | `team_matches` | `homeTeamId`/`awayTeamId`, `chatRoomId`(unique), `teamMatchRequestId`(unique) |
| `TeamChatRoom` | `team_chat_rooms` | `room_type` 기본 `TEAM_MATCH`, `teamMatchId`(unique) |
| `TeamChatRoomMember` | `team_chat_room_members` | (코드 확인 필요 — 본 작업에서 엔티티 본문 미열람) |
| `TeamChatMessage` | `team_chat_messages` | sender 관계 |
| `TeamPost` | `team_posts` | category(NOTICE/SCHEDULE/FREE), isPinned |
| `TeamPostComment` | `team_post_comments` | `parentId` 자기참조(대댓글 1단계) |

> 스키마는 별도 SQL 마이그레이션 파일이 아니라 TypeORM 엔티티 기반(`server/src/migrations`·`*.sql` 에 team 정의 없음 확인). 컬럼 정의는 엔티티 데코레이터가 사실상의 단일 출처다.

### 1.2 관련 enum (`server/src/entities/enums.ts`)

| enum | 값 |
|------|-----|
| `TeamRole` | `CAPTAIN`, `VICE_CAPTAIN`, `MEMBER` (`enums.ts:192`) |
| `TeamStatus` | `ACTIVE`, `INACTIVE`, `DISBANDED` (`enums.ts:198`) |
| `TeamMemberStatus` | `ACTIVE`, `INACTIVE`, `BANNED` (`enums.ts:204`) |
| `TeamPostCategory` | `NOTICE`, `SCHEDULE`, `FREE` (`enums.ts:210`) |
| `MatchStatus`(공용) | `PENDING_ACCEPT`, `CHAT`, `CONFIRMED`, `COMPLETED`, `CANCELLED`, `DISPUTED` (`enums.ts:68`) |
| `MatchRequestStatus`(공용) | `WAITING`, `MATCHED`, `CANCELLED`, `EXPIRED` |
| `GameResultStatus`(공용) | `PENDING`, `PROOF_UPLOADED`, `VERIFIED`, `DISPUTED`, `VOIDED`, `DRAW_AUTO` |

---

## 2. 팀 CRUD

| 동작 | API | 권한 | 서비스 |
|------|-----|------|--------|
| 생성 | `POST /teams` | 본인인증(`requireVerified`) | `createTeam` (`teams.service.ts:51`) |
| 상세 | `GET /teams/:id` | 인증 | `getTeam` (`:126`) |
| 수정 | `PATCH /teams/:id` | **CAPTAIN** | `updateTeam` (`:156`) |
| 해산 | `DELETE /teams/:id` | **CAPTAIN** | `disbandTeam` (`:188`) |
| 검색 | `GET /teams/search` | 인증 | `searchTeams` (`:199`) |
| 주변 팀 | `GET /teams/nearby` | 인증 | `getNearbyTeams` (`:253`) |

- **생성 트랜잭션**: 팀 row + 생성자를 `CAPTAIN`/`ACTIVE` 멤버로 동시 등록. `currentMembers=1`, `isRecruiting=TRUE`, `status='ACTIVE'`로 시작 (`teams.service.ts:55`~`117`).
- **slug**: 팀명 소문자화·공백→`-`·`[^a-z0-9가-힣-]` 제거 후 30자 컷 + suffix를 붙임. suffix는 `Date.now().toString(36)`(타임스탬프를 36진수로 변환)의 **마지막 6자**(`.slice(-6)`)이며, 변환 결과 길이에 따라 잘리는 값이지 항상 6자 고정인 필드는 아니다 (`generateSlug`, `:34`~`44`).
- **위치 좌표**: `latitude`/`longitude`가 들어오면 `home_point`를 PostGIS raw SQL(`ST_GeogFromText`)로 저장, 없으면 일반 TypeORM 저장 (`:58`~`102`).
- **검증**(`createTeamSchema`, `teams.schema.ts:8`): 이름 2~50자, `minMembers` 기본 3·`maxMembers` 기본 11(둘 다 2~50), `minMembers <= maxMembers` refine.
- **해산**은 hard delete가 아니라 `status='DISBANDED'` + `isRecruiting=false` 소프트 처리 (`:188`). 해산된 팀 상세 조회는 `TEAM_DISBANDED` 에러 (`getTeam`, `:134`).

### 2.1 검색 / 주변 팀

- `searchTeams`: `status='ACTIVE'`만, `q`는 `name`·`activityRegion` ILIKE, 커서 기반 페이지네이션(`createdAt < cursor`, limit 기본 20). 점수·전적 컬럼을 함께 select (`:199`~`247`).
- `getNearbyTeams`: PostGIS `ST_DWithin(home_point, point, radiusMeters)` + `ST_Distance` 정렬, `radiusKm` 기본 20(→미터 변환), **LIMIT 50 고정**, `home_point IS NOT NULL` 인 ACTIVE 팀만. `sportType` 옵션 필터 (`:253`~`345`).

---

## 3. 팀원 관리 (가입·역할·추방·탈퇴)

| 동작 | API | 권한 | 서비스 |
|------|-----|------|--------|
| 멤버 목록 | `GET /teams/:id/members` | 인증 | `getTeamMembers` (`:351`) |
| 가입 신청 | `POST /teams/:id/members/join` | 인증 | `joinTeam` (`:366`) |
| 추방 | `POST /teams/:id/members/:userId/kick` | **CAPTAIN** | `kickMember` (`:422`) |
| 역할 변경 | `PATCH /teams/:id/members/:userId/role` | **CAPTAIN** | `changeRole` (`:454`) |
| 탈퇴 | `DELETE /teams/:id/members/me` | 본인 | `leaveTeam` (`:492`) |

### 3.1 가입 신청 (`joinTeam`)

엔드포인트 이름은 "신청"이지만 **승인 절차가 없는 즉시 가입**이다. 조건 통과 시 곧바로 `ACTIVE` `MEMBER`로 등록되고 `currentMembers + 1` (`:394`~`413`).

가드 순서 (`:366`~`392`):
1. 팀 존재 / `DISBANDED` 아님
2. `isRecruiting === true` (아니면 `TEAM_FULL`, "현재 팀원을 모집하고 있지 않습니다.")
3. `currentMembers < maxMembers` (아니면 `TEAM_FULL`)
4. 기존 멤버 레코드 존재 시: `BANNED`이면 `TEAM_NOT_MEMBER`("추방된 사용자"), 그 외엔 `TEAM_ALREADY_MEMBER`

### 3.2 역할 / 캡틴 양도 (`changeRole`)

- 호출자는 **CAPTAIN**만 (`assertCaptain`).
- 자기 자신 역할 변경 금지 — 양도는 "다른 멤버를 CAPTAIN으로 지정"하라는 메시지로 차단 (`:457`).
- `dto.role === 'CAPTAIN'` (양도)일 때만 **트랜잭션**: 기존 캡틴 → `MEMBER`, 대상 → `CAPTAIN` (`:474`~`481`).
- 그 외(`VICE_CAPTAIN` 임명/해임, `MEMBER` 강등)는 대상 멤버 role 단순 업데이트 (`:484`).
- 입력 검증: `changeRoleSchema = { role: TeamRole }` (`teams.schema.ts:45`).

### 3.3 추방 / 탈퇴

- **추방**(`kickMember`): CAPTAIN만, 자기 자신 추방 금지(탈퇴 API 안내), 대상은 `status='BANNED'` 처리 + `currentMembers - 1` (트랜잭션) (`:422`~`448`). BANNED는 §3.1대로 재가입 불가.
- **탈퇴**(`leaveTeam`): 본인이 ACTIVE 멤버여야 하고, **CAPTAIN은 양도 전 탈퇴 불가**(`TEAM_CAPTAIN_CANNOT_LEAVE`). 일반 멤버는 `status='INACTIVE'` + `currentMembers - 1` (`:492`~`518`).

> 추방=`BANNED`, 탈퇴=`INACTIVE` 로 상태가 구분된다.

### 3.4 권한 헬퍼 (`teams.service.ts:1041`~)

| 헬퍼 | 통과 조건 | 실패 에러 |
|------|-----------|-----------|
| `assertTeamExists` | 팀 존재 | `TEAM_NOT_FOUND` |
| `assertTeamMember` | ACTIVE 멤버 | `TEAM_NOT_MEMBER` |
| `assertCaptain` | ACTIVE & role=CAPTAIN | `TEAM_NOT_MEMBER` / `TEAM_NOT_CAPTAIN` |
| `assertCaptainOrViceCaptain` | ACTIVE & CAPTAIN\|VICE_CAPTAIN | `TEAM_NOT_MEMBER` / `TEAM_INSUFFICIENT_PERMISSION` |
| `isTeamLeader` | ACTIVE & CAPTAIN\|VICE_CAPTAIN (bool 반환) | — |

---

## 4. 팀 매칭

| 동작 | API | 권한 | 서비스 |
|------|-----|------|--------|
| 요청 생성 | `POST /team-matches/requests` | CAPTAIN/VICE | `createTeamMatchRequest` (`:524`) |
| 요청 취소 | `DELETE /team-matches/requests/:id` | CAPTAIN/VICE | `cancelTeamMatchRequest` (`:589`) |
| 목록 | `GET /team-matches?teamId=` | 팀 멤버 | `getTeamMatches` (`:613`) |
| 상세 | `GET /team-matches/:id` | 참여 팀 멤버 | `getTeamMatch` (`:632`) |
| 확정 | `PATCH /team-matches/:id/confirm` | 양 팀 중 한쪽 리더 | `confirmTeamMatch` (`:664`) |
| 결과 입력 | `POST /team-matches/:id/result` | 양 팀 중 한쪽 리더 | `submitTeamResult` (`:693`) |

### 4.1 매칭 요청 생성 (`createTeamMatchRequest`)

- 권한: `assertCaptainOrViceCaptain`.
- `sportType`은 팀의 종목을 그대로 사용(요청 본문이 아니라 `team.sportType`) (`:553`).
- `expiresAt`: `desiredDate` 있으면 그날 23:59:59Z, 없으면 **+7일** (`:529`).
- `location_point`는 좌표가 있으면 PostGIS raw SQL로 저장 (`:535`~`563`).
- 검증(`createTeamMatchRequestSchema`, `teams.schema.ts:53`): `desiredDate`(YYYY-MM-DD), `desiredTimeSlot`(TimeSlot), `radiusKm` 1~100 기본 20, `message` ≤500.
- 생성 결과는 `status='WAITING'`. **여기서 흐름이 끝난다** — 상대 팀 탐색·페어링은 일어나지 않음(§6).

> 앱의 요청 화면(`team_match_request_screen.dart:96`)은 `desiredDate`/`desiredTimeSlot`/`locationName`/`radiusKm`/`message`를 보내고, 성공 토스트는 "팀 매칭 요청을 보냈습니다!"로 끝난다. 상대 매칭 결과를 폴링하거나 대기 상태를 추적하는 로직은 화면에 없음.
>
> (정정) 이전에는 앱이 `scheduledDate`/`timeSlot`/`venueName`을 보내 서버 스키마(`desiredDate`/`desiredTimeSlot`/`locationName`)와 필드명이 어긋나 해당 값이 통째로 누락되던 버그가 있었으나 **수정됨** — 현재는 서버 스키마와 동일한 필드명으로 전송한다.

### 4.2 PostGIS 거리 게이트 — 실제 위치

거리 기반 탐색이 코드에 실제로 존재하는 곳은 **`getNearbyTeams`의 `ST_DWithin` 한 곳뿐**이다(§2.1). 즉 "주변 팀 둘러보기" 용도의 거리 필터다. **매칭 요청(`team_match_requests`)을 거리로 매칭하는 게이트는 구현되어 있지 않다.** 요청에는 `location_point`/`radiusKm`이 저장되지만, 이를 소비해 상대 요청과 매칭하는 코드 경로가 없음(전체 서버 grep으로 확인).

### 4.3 확정 / 결과 / ELO 점수

- **확정**(`confirmTeamMatch`): 양 팀 중 한쪽의 CAPTAIN/VICE면 허용. `status='CHAT'`일 때만 가능 → `CONFIRMED` + `confirmedAt` (`:664`~`687`).
- **결과 입력**(`submitTeamResult`): 양 팀 중 한쪽 리더, `status`가 `CONFIRMED` 또는 `CHAT`일 때 (`:693`~`765`).
  - 승자 판정: 점수 비교로 `winnerTeamId` 결정, 동점이면 null(무승부).
  - 매치: `homeScore`/`awayScore`/`winnerTeamId`, `resultStatus='PROOF_UPLOADED'`, `status='COMPLETED'`, `completedAt` 설정.
  - **팀 전적·점수 갱신(트랜잭션)**:

    | 결과 | 승팀 | 패팀 |
    |------|------|------|
    | 승부남 | `wins+1`, `teamScore + 25` | `losses+1`, `teamScore = GREATEST(team_score - 15, 0)` |
    | 무승부 | 양 팀 `draws+1` | (점수 변동 없음) |

  - `venueLocation`은 좌표가 오면 별도 raw SQL로 업데이트.

> ⚠️ **"ELO" 표기에 대한 정정**: 코드의 점수 갱신은 ELO 공식이 아니라 **고정 가산/감산(승 +25 / 패 -15, 0 하한)**이다(`:740`~`747`). 개인 매칭의 `applyEloChanges` 같은 레이팅 계산은 팀 점수에 적용되지 않는다. roadmap의 "팀 ELO 점수 반영(개인 매칭과 동일 로직)"은 현재 코드와 다르다.

---

## 5. 팀 게시판 / 팀 채팅

### 5.1 게시판

| 동작 | API | 권한 | 서비스 |
|------|-----|------|--------|
| 목록 | `GET /teams/:id/posts` | 인증 | `getTeamPosts` (`:836`) |
| 작성 | `POST /teams/:id/posts` | 팀 멤버 (NOTICE는 CAPTAIN/VICE) | `createTeamPost` (`:871`) |
| 상세 | `GET /teams/:id/posts/:postId` | 인증 | `getTeamPost` (`:900`) |
| 수정 | `PATCH /teams/:id/posts/:postId` | 작성자 (isPinned는 CAPTAIN/VICE) | `updateTeamPost` (`:943`) |
| 삭제 | `DELETE /teams/:id/posts/:postId` | 작성자 또는 CAPTAIN | `deleteTeamPost` (`:978`) |
| 댓글 작성 | `POST /teams/:id/posts/:postId/comments` | 팀 멤버 | `createTeamPostComment` (`:998`) |

- **카테고리**: `NOTICE`/`SCHEDULE`/`FREE`. **NOTICE 작성은 CAPTAIN/VICE_CAPTAIN만** (`createTeamPost`, `:875`). 작성 검증은 먼저 `assertTeamMember` → NOTICE면 추가로 `assertCaptainOrViceCaptain`.
- **정렬**: `isPinned DESC, createdAt DESC` (`:855`). 고정(`isPinned`) 변경은 CAPTAIN/VICE만 가능(수정 시, `:956`).
- **대댓글 depth = 1단계 고정**: 댓글 상세는 `parentId IS NULL`(루트)과 `parentId IS NOT NULL`(대댓글)을 따로 조회해 부모에 `replies`로 붙임 (`getTeamPost`, `:911`~`936`). 작성 시 부모 댓글이 이미 대댓글이면(`parentComment.parentId` 존재) `COMMENT_DEPTH_EXCEEDED`("대댓글에는 답글을 달 수 없습니다.")로 차단 (`createTeamPostComment`, `:1017`).
- 수정은 작성자 본인만(`TEAM_POST_NOT_AUTHOR`), 삭제는 작성자가 아니면 CAPTAIN 권한 필요(`:987`).

### 5.2 팀 채팅

| 동작 | API | 권한 | 서비스 |
|------|-----|------|--------|
| 방 목록 | `GET /team-chat-rooms` | 인증(본인 참여 방) | `getTeamChatRooms` (`:771`) |
| 메시지 목록 | `GET /team-chat-rooms/:id/messages` | 방 참여자 | `getTeamChatMessages` (`:790`) |

- 방 목록: 본인이 멤버(`TeamChatRoomMember`)인 `ACTIVE` 방을 `lastMessageAt DESC`로 조회, 멤버/유저/팀 join (`:771`~`784`).
- 메시지: 방 존재·참여(`TeamChatRoomMember`) 확인 후 커서 페이지네이션(limit 기본 50, max 100). 미참여 시 `CHAT_NOT_PARTICIPANT` (`:790`~`830`).
- **메시지 전송 REST 엔드포인트는 라우트에 없음**. roadmap의 `GET/POST /team-chat-rooms/:id/messages` 중 **POST는 미구현**(조회 GET만 존재). 전송은 WebSocket/소켓 게이트웨이를 쓰는지 (코드 확인 필요 — 본 작업 범위에서 소켓 핸들러 미확인).

---

## 6. roadmap 대비 구현 현황 정정 (invite / dispute / 페어링)

`docs/roadmap.md` v2.0 명세(라인 38~64)와 실제 코드 대조 결과:

| roadmap 항목 | 실제 구현 | 근거 |
|--------------|-----------|------|
| `POST /teams/:id/members/invite` (팀 초대) | ❌ **미구현** | 라우트·서비스에 invite 경로 없음. 가입은 `join`(즉시 가입)만 존재 (`teams.routes.ts`) |
| `POST /team-matches/:id/dispute` (팀 매치 이의제기) | ❌ **미구현** | dispute 라우트·서비스 없음. `MatchStatus.DISPUTED` enum 값은 있으나 팀 매치에서 진입 경로 없음 |
| `DELETE /teams/:id/members/:userId` (roadmap 표기) | △ 경로 다름 | 실제는 `POST /teams/:id/members/:userId/kick` |
| 매칭 요청 → **PostGIS 반경 내 상대 팀 탐색** → 수락 | ❌ **미구현** | 요청은 `WAITING`으로만 생성. 상대 탐색·수락 코드 없음 (§4.2) |
| 수락 시 **단체 채팅방 자동 생성** | ❌ **미구현** | `team_matches`/`team_chat_rooms` 에 INSERT 하는 코드가 서버 전체에 **없음**(grep 확인). `TeamMatch`/`TeamChatRoom`은 조회·수정만 됨 |
| 팀 ELO 점수(개인과 동일 로직) | △ **다름** | 고정 +25/-15 가산제 (§4.3) |
| 팀 게시판(공지/일정/자유) | ✅ 구현 | §5.1 |
| 역할 관리(CAPTAIN/VICE/MEMBER) | ✅ 구현 | §3 |

### 6.1 핵심 공백 — "요청 ~ 경기" 사이가 비어 있음

현재 코드 경로를 끝까지 따라가면:

```
[요청 생성] team_match_requests(status=WAITING)  ──X──>  team_matches  ──X──>  team_chat_rooms
   createTeamMatchRequest()                  (페어링 없음)           (자동 생성 없음)
```

- `team_matches`/`team_chat_rooms`/`team_chat_room_members` 에 **행을 만드는 코드가 어디에도 없다**(서버 전체 grep: INSERT/`.save()`/`.create()` 부재).
- 팀 매칭 전용 워커/스케줄러도 없다(`server/src/workers/` 에 team 관련 파일 없음).
- 따라서 `confirmTeamMatch`/`submitTeamResult`/`getTeamChatMessages` 등 "그 이후" 로직은 **현재 데이터가 채워지지 않으면 도달 불가능한 코드**다. 즉 팀 매칭의 후반부는 골격만 존재하고 진입 경로(페어링/방 생성)가 미연결 상태.

> 실서비스에서 팀 매치가 만들어지는 경로가 위 외에 있는지(예: 운영 DB 직접 주입, 별도 미배포 브랜치) 여부는 (코드 확인 필요) — 본 main 브랜치 코드 기준으로는 생성 경로가 없다.

---

## 7. 어드민

`server/src/modules/admin/admin-teams.routes.ts` (UI: `admin/src/pages/teams/`).

| API | 권한(AdminRole) | 동작 |
|-----|-----------------|------|
| `GET /admin/team-matches` | MODERATOR | 팀 매치 목록(status/sportType 필터, 페이지네이션) |
| `GET /admin/teams` | MODERATOR | 팀 목록(search/sportType/status) |
| `GET /admin/teams/:id` | MODERATOR | 팀 상세 |
| `GET /admin/teams/:teamId/members` | MODERATOR | 멤버 목록 |
| `GET /admin/teams/:teamId/matches` | MODERATOR | 해당 팀 매치(최대 50) |
| `GET /admin/teams/:teamId/posts` | MODERATOR | 게시글(최대 50) |
| `PATCH /admin/teams/:teamId/suspend` | ADMIN | `status=INACTIVE` |
| `PATCH /admin/teams/:teamId/activate` | ADMIN | `status=ACTIVE` |
| `PATCH /admin/teams/:teamId/disband` | SUPER_ADMIN | `status=DISBANDED` |
| `DELETE /admin/teams/:teamId/members/:userId` | ADMIN | 강제 탈퇴(=`BANNED`) + `current_members - 1` |
| `PATCH /admin/teams/:teamId/score` | ADMIN | 팀 점수 직접 수정 |
| `DELETE /admin/teams/:teamId/posts/:postId` | ADMIN | 게시글 삭제 |

> 어드민 `TeamMatchListPage.tsx`의 상태 표기는 `SCHEDULED/IN_PROGRESS/COMPLETED/CANCELLED/DISPUTED`, 결과 표기는 `HOME_WIN/AWAY_WIN/DRAW/VOIDED`를 쓴다. 이는 **서버 `MatchStatus`(`PENDING_ACCEPT/CHAT/CONFIRMED/...`)·`GameResultStatus`와 일치하지 않는다** — 어드민 UI가 서버 enum과 어긋난 라벨 맵을 갖고 있음(매치 데이터가 실제로 채워지지 않으므로 현재는 드러나지 않는 불일치).

---

## 8. 앱 화면 / 라우트

`app/lib/config/router.dart` 의 팀 라우트(`:405`~`585`):

| 경로 | 화면 |
|------|------|
| `/teams` | `TeamHomeScreen` |
| `/teams/create` | `CreateTeamScreen` |
| `/teams/nearby` | `NearbyTeamsScreen` (PostGIS 주변 팀) |
| `/teams/:id` | `TeamDetailScreen` |
| `/teams/:id/manage` | `TeamManageScreen` (역할/추방 등 관리) |
| `/teams/:id/match/request` | `TeamMatchRequestScreen` |
| `/teams/:id/matches` | `TeamMatchListScreen` |
| `/teams/:id/board`, `/board/write`, `/board/:postId` | 게시판 목록/작성/상세 |
| `/team-matches/:id` | `TeamMatchDetailScreen` |
| `/team-chats/:roomId` | `TeamChatScreen` |

- 앱은 위 서버 API를 그대로 호출하며, 별도의 클라이언트측 매칭 로직은 없다. 매칭 요청 화면은 요청 전송까지만 담당(§4.1).

---

## 9. 요약 / 후속 과제

- **동작하는 부분**: 팀 CRUD, 즉시 가입, 역할/캡틴 양도, 추방/탈퇴, 주변 팀(PostGIS), 게시판(NOTICE 권한·대댓글 1단계), 채팅 조회, 어드민 관리.
- **명세 대비 미구현/불일치 (코드 확정)**:
  1. 팀 매칭 **페어링(요청→매치) 부재**, **채팅방 자동 생성 부재** → 매칭 후반부 코드 미연결.
  2. **invite(초대)·dispute(이의제기) 엔드포인트 부재**.
  3. 팀 점수는 **ELO가 아니라 고정 +25/-15**.
  4. 채팅 **메시지 전송 REST(POST) 부재**(전송 경로는 소켓 여부 코드 확인 필요).
  5. 어드민 매치 상태/결과 **라벨이 서버 enum과 불일치**.
