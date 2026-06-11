# 이의제기 · 차단 시스템 설계

> 경기 결과 이의제기(Dispute)와 유저 차단(UserBlock)의 데이터 모델·처리 흐름·UI를 정리한다. 이의제기는 "관리자 중재로 게임 결과를 확정/무효화"하는 경로이고, 차단은 "단방향 1:1 관계로 매칭·번개·커뮤니티에서 상호 제외"하는 경로다.
>
> 상태/기준일: **2026-06-11 (코드 기준)**. 운영 중. 아래 내용은 실제 소스에서 확인된 동작만 기술하며, 코드에서 확인하지 못한 부분은 `(코드 확인 필요)`로 표기한다.

---

## 1. 개요

| 구분 | 이의제기 (Dispute) | 차단 (UserBlock) |
|------|--------------------|------------------|
| 목적 | 확정된 경기 결과에 대한 이의 → 관리자 중재 | 특정 유저와의 노출·매칭·접촉 차단 |
| 관계 | 신고자(reporter) → 매칭(match) 1건 | blocker → blocked, 단방향 1:1 |
| 처리 주체 | 어드민(MODERATOR 이상) | 유저 본인 (셀프 서비스) |
| 결과 효과 | 게임 결과 유지/수정/무효 확정 | 매칭·번개·커뮤니티에서 상호 제외 |

두 시스템은 서로 직접적인 코드 의존이 없다. 한 문서에 묶은 이유는 모두 "결과/관계에 대한 사후 조치"라는 점뿐이다.

---

## 2. 이의제기 — 데이터 모델

엔티티: `server/src/entities/dispute.entity.ts`

```ts
@Entity('disputes')
@Unique('uq_disputes_match_reporter', ['matchId', 'reporterId'])
export class Dispute {
  id: string;                 // uuid PK
  matchId: string;            // 대상 매칭
  reporterId: string;         // 이의 제기자 (= 신고자)
  title: string;              // varchar(200)
  content: string;            // text
  imageUrls: string[];        // text[] 기본 '{}', 최대 3장
  phoneNumber: string | null; // varchar(20)
  status: string;             // 'PENDING' | 'IN_PROGRESS' | 'RESOLVED' (기본 PENDING)
  adminReply: string | null;  // 관리자 답변
  resolvedBy: string | null;  // 처리한 어드민 userId
  createdAt: Date;
  updatedAt: Date;
  reporter: User;             // ManyToOne (reporter_id)
}
```

핵심 제약:

- `@Unique(['matchId', 'reporterId'])` — **한 신고자는 한 매칭당 1건만** 이의제기 가능 (`dispute.entity.ts:13`).
- `status`는 enum 컬럼이 아니라 `varchar(20)` + 기본값 `'PENDING'`이며, 코드 주석상 허용값은 `PENDING / IN_PROGRESS / RESOLVED` (`dispute.entity.ts:36-37`).
- 게임 점수·승자 같은 결과 데이터는 Dispute가 아니라 `games` / `matches` 테이블에 저장되며, 이의제기 처리 시점에 그쪽을 갱신한다(아래 §4).

---

## 3. 이의제기 — API 및 흐름

라우트: `server/src/modules/disputes/disputes.routes.ts` (prefix `/v1`, `app.ts:363`)

| 메서드 | 경로 | 권한 | 설명 |
|--------|------|------|------|
| POST | `/disputes` | 로그인 | 이의 제기 접수 (`disputes.routes.ts:55`) |
| GET | `/disputes` | 로그인 | 내 이의 목록(페이지네이션) (`:127`) |
| GET | `/disputes/:id` | 로그인 | 내 이의 상세 — `reporterId` 일치 시만 (`:167`) |
| GET | `/admin/disputes` | MODERATOR+ | 전체 목록 + 매칭/게임/상대 정보 (`:202`) |
| PATCH | `/admin/disputes/:id` | MODERATOR+ | 상태 변경 + 게임 결과 확정 (`:314`) |

### 3.1 접수 (POST /disputes)

요청 스키마 (`disputes.routes.ts:10-16`):

```ts
{ matchId: uuid, title: 1~200자, content: 1자+, imageUrls?: url[]≤3, phoneNumber?: ≤20자 }
```

처리 순서 (`disputes.routes.ts:65-123`):

1. `matchId`로 매칭 존재 확인 → 없으면 404.
2. `(matchId, reporterId)` 중복 확인 → 있으면 409 `COMMON_006` "이미 이의제기를 했습니다. 경기당 1회만 가능합니다."
3. `status='PENDING'`으로 저장.
4. 텔레그램 관리자 알림 발송(`sendAdminAlert`) — 닉네임/매칭ID/제목/내용 앞 500자.

> **이의제기 기한(deadline):** 서버 라우트에는 **별도의 기한 검증 로직이 없다.** `match` 존재와 1회 제한만 검사한다(`disputes.routes.ts:69-90`). 즉 기한은 **클라이언트(앱) UI에서만 게이팅**된다 — 앱은 매칭 상태가 `COMPLETED`일 때만 "이의 제기" 버튼을 노출한다(`app/lib/screens/matching/match_detail_screen.dart:639`). 따라서 "N일 이내" 같은 시간 기반 기한은 **현재 코드에 존재하지 않는다.**

### 3.2 어드민 목록 (GET /admin/disputes)

- 기본 Dispute 목록을 페이징 조회하고, `reporter`(id/nickname/email)를 조인한다 (`disputes.routes.ts:216-228`).
- 이후 `matchId` 집합으로 **raw SQL 배치 조회**(`disputes.routes.ts:234-264`)하여 각 건에 매칭/게임/양측 정보를 붙인다:
  - 매칭: `sportType`, `status`
  - 양측(requester/opponent): `profileId`, `userId`, `nickname`, `claimedResult`(주장한 결과), `score`
  - 게임: `gameId`, `resultStatus`, `winnerProfileId`
- `status` 쿼리(`PENDING|IN_PROGRESS|RESOLVED`)로 필터 가능.

---

## 4. 이의제기 — 처리(resolution)와 게임 점수 되돌림

PATCH `/admin/disputes/:id` 입력 스키마 (`disputes.routes.ts:29-45`):

```ts
{
  status: 'IN_PROGRESS' | 'RESOLVED',
  adminReply?: string,
  resolution?: {
    action: 'KEEP_ORIGINAL' | 'MODIFY_RESULT' | 'VOID_GAME',
    winnerProfileId?: uuid,        // MODIFY_RESULT 시 필수
    requesterScore?: int≥0,
    opponentScore?: int≥0,
  }
}
```

`resolution`은 `status === 'RESOLVED'`일 때만 의미를 가진다. RESOLVED + resolution이 함께 오면 게임 결과를 확정한다(`disputes.routes.ts:343-397`).

### 4.1 resolution.action 종류별 효과

| action | games.result_status | games 기타 | matches.status | 점수(ELO/Glicko) |
|--------|---------------------|------------|----------------|------------------|
| `KEEP_ORIGINAL` | `VERIFIED` (+ `verifiedAt`) | 변경 없음 | `COMPLETED` (+ `completedAt`) | **재계산/반영 없음** |
| `MODIFY_RESULT` | `VERIFIED` (+ `verifiedAt`) | `winnerProfileId`, `requesterScore`, `opponentScore` 갱신 | `COMPLETED` (+ `completedAt`) | **재계산/반영 없음** |
| `VOID_GAME` | `VOIDED` | 변경 없음 | `CANCELLED` | **재계산/반영 없음** |

- `MODIFY_RESULT`인데 `winnerProfileId`가 없으면 400 "MODIFY_RESULT 시 winnerProfileId가 필요합니다." (`disputes.routes.ts:366-374`).
- `VOID_GAME`은 트랜잭션으로 게임 `VOIDED` + 매칭 `CANCELLED`을 함께 처리한다 (`disputes.routes.ts:356-364`).
- 어느 분기든 마지막에 Dispute 자체를 갱신한다: `status`, `adminReply`(미지정 시 기존 유지), `resolvedBy`(RESOLVED일 때 처리 어드민 id) (`disputes.routes.ts:399-403`).

### 4.2 게임 점수 "되돌림"에 대한 정확한 동작 — 주의

> **중요:** 이의제기 처리 라우트는 `games`/`matches`의 **컬럼만 직접 UPDATE**하며, **랭킹 점수(ELO/Glicko)를 재계산하거나 이전 반영분을 롤백하지 않는다.**

근거:

- 점수 반영은 경기 결과 합의 시점에 `GamesService.applyEloChanges()`에서 한 번 일어난다 (`server/src/modules/games/games.service.ts:407-410, 664-`). 합의 시 `RankingEntry`/`SportsProfile`/Glicko/핀 랭킹 캐시 등이 갱신된다.
- 반면 dispute의 `PATCH /admin/disputes/:id`는 `applyEloChanges`나 그 역연산을 **호출하지 않는다.** `gameRepo.update(...)` / `matchRepo.update(...)`만 수행한다(§4.1 표). 따라서:
  - `MODIFY_RESULT`로 승자를 바꿔도 `games.winner_profile_id`/`*_score`만 바뀔 뿐, **이미 반영된 글리코 점수는 자동으로 재계산되지 않는다.**
  - `VOID_GAME`으로 무효화해도 **이미 반영된 점수가 자동 환원되지 않는다.**
- 즉 "게임 점수 되돌림"은 데이터(결과 레코드) 레벨의 정정이며, **레이팅(점수) 자동 롤백은 코드상 구현되어 있지 않다.** 점수 환원이 필요하면 별도 관리자 도구(예: `admin-games-ext.routes.ts` — 점수 보정)가 있는지 `(코드 확인 필요)`.

> **상태 전이 정합성 메모:** dispute 처리는 게임이 이미 `VERIFIED/COMPLETED`인 상황(이의 제기 가능 조건)을 가정한다. 어드민 목록 응답이 게임의 `resultStatus`를 같이 내려주므로(§3.2) 관리자가 현재 상태를 보고 판단한다.

---

## 5. 차단 — 데이터 모델

엔티티: `server/src/entities/user-block.entity.ts`

```ts
@Entity('user_blocks')
@Unique(['blockerId', 'blockedId'])
export class UserBlock {
  id: string;          // uuid PK
  blockerId: string;   // 차단한 사람
  blockedId: string;   // 차단당한 사람
  blocker: User;       // ManyToOne (blocker_id)
  blocked: User;       // ManyToOne (blocked_id)
  createdAt: Date;
}
```

- **단방향 레코드, 1:1(쌍 유니크):** `@Unique(['blockerId','blockedId'])`로 같은 방향 중복을 막는다. A→B 와 B→A 는 별개 레코드.
- 하지만 **효과는 양방향**으로 동작한다. 대부분의 소비 쿼리가 `blocker_id = me OR blocked_id = me` 형태로 "내가 차단했거나 / 나를 차단한" 상대 모두를 제외한다(§7).

### 5.1 차단 API

라우트: `server/src/modules/users/blocks.routes.ts` (prefix `/v1`, `app.ts:334`)

| 메서드 | 경로 | 설명 |
|--------|------|------|
| POST | `/users/blocks` | `{ blockedUserId }` 차단 (`blocks.routes.ts:11`) |
| DELETE | `/users/blocks/:userId` | 차단 해제 (`:43`) |
| GET | `/users/blocks` | 내 차단 목록 (`:59`) |

동작 세부:

- **자기 자신 차단 불가** → 400 VALIDATION_ERROR (`blocks.routes.ts:26-28`).
- 대상 유저 없으면 404 USER_NOT_FOUND.
- **이미 차단된 경우 멱등** — 새로 만들지 않고 200 "이미 차단된 유저입니다." (`:33-36`).
- 신규 차단 시 201, 목록은 `blocked` 유저의 `id/nickname/profileImageUrl/blockedAt`만 내려준다 (`:71-77`).

> 어드민이 유저 삭제 시 `user_blocks`의 관련 레코드(blocker/blocked 어느 쪽이든)를 정리한다 (`server/src/modules/admin/admin-users-ext.routes.ts:299`).

---

## 6. 차단 — 양방향 조회 패턴

차단 효과는 모듈마다 약간씩 다른 SQL로 구현되어 있다. 의미는 동일하다(나/상대 양방향).

| 모듈 | 위치 | 패턴 |
|------|------|------|
| 매칭(수동) | `matching.service.ts:819-823` | `NOT EXISTS` 양방향 서브쿼리 |
| 자동매칭 후보 | `auto-match.service.ts:546-550` | `NOT EXISTS` 양방향 서브쿼리 |
| 자동매칭 페어링 | `auto-match.service.ts:319-324` | 후보군 내 차단쌍 `Set`으로 사전 적재 |
| 번개 목록 | `open-room.service.ts:293-299` | `CASE WHEN ...` 으로 상대 id 추출 |
| 번개 상세 입장 | `open-room.service.ts:859-867` | `_isBlocked(a,b)` COUNT 양방향 |
| 핀/커뮤니티 | `pins.service.ts:631-638` | `UNION` 양방향 id 목록 |

대표 예시 (수동 매칭, `matching.service.ts:819-823`):

```sql
AND NOT EXISTS (
  SELECT 1 FROM user_blocks ub
  WHERE (ub.blocker_id = $3::uuid AND ub.blocked_id = mr.requester_id)
     OR (ub.blocker_id = mr.requester_id AND ub.blocked_id = $3::uuid)
)
```

---

## 7. 차단이 각 영역에 미치는 제외 효과

### 7.1 매칭 (수동)

`matching.service.ts:819-823` — 매칭 후보 검색 SQL에서 `user_blocks`에 양방향 쌍이 있으면 해당 `match_requests`를 후보에서 **제외**한다. 결과적으로 차단 관계인 두 유저는 서로의 수동 매칭 후보로 잡히지 않는다.

### 7.2 자동매칭

두 지점에서 차단을 거른다:

- **후보 수집 단계:** `auto-match.service.ts:546-550` — 자동매칭 후보 조회 SQL의 `NOT EXISTS`로 차단 상대(양방향)를 제외.
- **페어링 단계:** `loadExcludedPairs()`(`auto-match.service.ts:310-349`)가 대상 유저군의 차단쌍을 한 번에 모아 `blockedUserPairs: Set`을 만들고, 페어 후보를 만들 때 `blockedUserPairs.has(pairKey(x,y))`면 건너뛴다(`auto-match.service.ts:286`). (같은 함수가 7일 페어 쿨다운·24시간 내 대전 중복도 함께 제외)

### 7.3 번개(오픈룸)

- **목록:** `listRooms()`가 먼저 양방향 차단 상대 목록(`blockedUserIds`)을 구하고, 방장(`host_user_id`)이 그 목록에 있으면 방을 목록에서 제외한다 (`open-room.service.ts:293-324`).
- **상세 입장:** `getRoom()`에서 방장과 `_isBlocked`면 **404 "번개를 찾을 수 없습니다."**로 위장 응답하여 입장 자체를 막는다 (`open-room.service.ts:368-379, 859-867`). 즉 차단 상대가 만든 방은 존재 자체를 숨긴다.

### 7.4 채팅

- `grep` 결과 채팅 모듈(`chat.service.ts`, `chat.gateway.ts`)에는 **`user_blocks` 기반 필터가 없다.** `chat.gateway.ts:220-224`의 `ROOM_BLOCKED`는 **채팅방 자체의 `status='BLOCKED'`**를 막는 것으로, 유저 차단(UserBlock)과 무관하다.
- 매칭/번개 단계에서 차단 상대가 이미 걸러지므로 두 사람이 같은 방에 묶일 일이 사실상 없다는 전제로 보인다. **채팅 메시지 레벨의 차단 필터링은 코드에 없음** (별도 메시지 숨김이 필요한지는 `(코드 확인 필요)`).

### 7.5 핀 / 커뮤니티(게시물·댓글)

`pins.service.ts` — `getBlockedUserIds(viewerId)`(양방향 UNION, `:631-638`)로 차단 id 목록을 만든 뒤:

- **게시물 목록:** `post.authorId NOT IN (:blockedIds)`로 작성자 제외 (`pins.service.ts:256-266`).
- **게시물 상세:** 작성자가 차단 목록에 있으면 노출 차단 (`:360-361`).
- **댓글 목록:** `comment.authorId NOT IN (:blockedIds)` (`:591-609`).
- **대댓글(replies):** 메모리에서 `c.replies` 중 차단 작성자 항목을 추가 필터 (`:615-618`).

### 7.6 효과 요약표

| 영역 | 차단 시 효과 | 근거 |
|------|--------------|------|
| 수동 매칭 | 후보에서 상호 제외 | `matching.service.ts:819` |
| 자동 매칭 | 후보 수집·페어링 양쪽에서 제외 | `auto-match.service.ts:286, 546` |
| 번개 목록 | 차단 상대 방장 방 숨김 | `open-room.service.ts:322` |
| 번개 입장 | 404로 입장 차단 | `open-room.service.ts:375` |
| 채팅 | **필터 없음** | (코드상 부재) |
| 커뮤니티 게시물 | 차단 작성자 글 숨김 | `pins.service.ts:265` |
| 커뮤니티 댓글/대댓글 | 차단 작성자 댓글 숨김 | `pins.service.ts:608, 617` |

---

## 8. Flutter(앱) 화면

### 8.1 이의제기

| 화면/파일 | 역할 |
|-----------|------|
| `app/lib/screens/disputes/create_dispute_screen.dart` | 접수 폼 — 제목/내용/사진(최대 3장) |
| `app/lib/screens/disputes/dispute_list_screen.dart` | 내 이의 내역 + 상세 바텀시트(관리자 답변 표시) |
| `app/lib/repositories/dispute_repository.dart` | `createDispute` / `getMyDisputes` / `getDispute` |

- **진입점:** 매칭 상세에서 매칭 상태가 `COMPLETED`일 때만 "이의 제기" 버튼 노출 → `/disputes/create?matchId=...` (`match_detail_screen.dart:638-647`).
- 접수 폼은 `matchId`를 받아 제목/내용 필수 검증 후 `POST /disputes` 호출, 이미지는 `uploadGameProofs`로 업로드 후 URL만 첨부 (`create_dispute_screen.dart:67-101`).
- 폰번호 입력 UI는 폼 화면에 없으나 레포지토리·서버는 `phoneNumber`를 지원함(어드민이 연락처 확인용) (`dispute_repository.dart:11-25`, `DisputeListPage.tsx:303-307`).
- 목록 상태 배지: `PENDING→대기(주황)`, `IN_PROGRESS→처리중(파랑)`, `RESOLVED→완료(초록)` (`dispute_list_screen.dart:180-196`).
- 상세 바텀시트는 제목/내용 + (있으면) "관리자 답변" 박스를 표시 (`dispute_list_screen.dart:299-339`).

### 8.2 차단

| 화면/파일 | 역할 |
|-----------|------|
| `app/lib/repositories/block_repository.dart` | `blockUser` / `unblockUser` / `getBlockedUsers` |
| `app/lib/screens/profile/blocked_users_screen.dart` | 차단 목록 + 해제(unblock) |
| `app/lib/screens/profile/settings_screen.dart` | 설정 → "차단 목록" 진입 (`:149`) |

차단 트리거 지점:

- 매칭 상세에서 상대 차단 — 확인 다이얼로그 "차단하면 해당 유저와 더 이상 매칭되지 않습니다." 후 `blockUser(opponentId)` (`match_detail_screen.dart:330-348`).
- 커뮤니티 게시물 상세에서 작성자 차단 — `blockUser(authorId)` (`post_detail_screen.dart:433`).
- 해제는 차단 목록 화면에서 `unblockUser(user.id)` (`blocked_users_screen.dart:168`).

---

## 9. 어드민 화면

파일: `admin/src/pages/disputes/DisputeListPage.tsx`, API 타입: `admin/src/api/disputes.api.ts`

- 제목 "이의 신청 처리 큐". 상태 필터(전체/대기/처리중/완료)와 `PENDING` 건수 경고 배너 제공 (`DisputeListPage.tsx:209-247`).
- 목록 컬럼: 종목 / 요청자(UserLink) / 상대방(요청자 기준 반대편 계산) / 사유(title) / 상태 / 신청일 / 증빙 수 / 검토 버튼 (`:124-203`). `RESOLVED` 건은 검토 버튼 비활성화.
- **검토 모달:**
  - 매칭 참가자(요청자/상대방)의 주장 결과(`claimedResult`)·점수, 현재 승자, 첨부 이미지 미리보기 표시 (`:309-387`).
  - 처리 상태: `IN_PROGRESS`(검토중) / `RESOLVED`(완료 — 게임 결과도 확정) (`:400-417`).
  - `RESOLVED` 선택 + 매칭정보 존재 시 "게임 결과 확정" 섹션 노출, action 라디오:
    - `KEEP_ORIGINAL` — 기존 결과 유지(VERIFIED)
    - `MODIFY_RESULT` — 승자 지정 + 양측 점수 입력
    - `VOID_GAME` — 경기 무효(양측 점수 변동 없음) (`:429-490`)
  - 관리자 답변(`adminReply`, 최대 1000자)은 신청자에게 노출 (`:494-502`).
- 제출 시 `PATCH /admin/disputes/:id`로 `{ status, adminReply, resolution? }` 전송 (`disputes.api.ts:85-88`). `resolution`은 `RESOLVED` + 매칭정보가 있을 때만 포함하고, `MODIFY_RESULT`일 때만 `winnerProfileId`/점수를 함께 보냄 (`DisputeListPage.tsx:111-120`).

> 어드민 측에는 **차단(UserBlock) 전용 관리 화면이 없다.** 어드민은 유저 삭제 시 차단 레코드를 정리하는 정도로만 관여한다(§5.1, `admin-users-ext.routes.ts:299`). 별도 차단 관리 UI 필요 여부는 제품 결정 사항.

---

## 10. 확인되지 않은/주의 사항

- **이의제기 시간 기반 기한 없음** — 서버는 1회 제한만, 클라이언트는 `COMPLETED` 상태 게이팅만 한다(§3.1).
- **점수(레이팅) 자동 롤백 없음** — dispute 처리는 결과 레코드만 정정한다(§4.2). 무효/수정 시 글리코 환원 도구 존재 여부는 `(코드 확인 필요)`.
- **채팅 레벨 차단 필터 부재** — 메시지 단위 숨김이 의도된 정책인지 `(코드 확인 필요)`.
- 차단 멱등 처리(중복 POST 200)와 단방향 레코드/양방향 효과의 조합은 의도된 설계로 보이나, 정책 문서화 여부는 `(코드 확인 필요)`.
