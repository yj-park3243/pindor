# 커뮤니티(게시판·댓글) 시스템 설계

> 핀(지역)별 스포츠 게시판 — 게시글/댓글/대댓글/좋아요, 차단·신고 연동, 어드민 모더레이션(블라인드/삭제).
>
> **상태/기준일: 2026-06-11 (코드 기준)**. 운영 중. 모든 라우트는 `pins` 모듈에 통합되어 있으며 별도 `community` 모듈은 없다.

---

## 1. 개요

커뮤니티는 **핀(`pins`) 단위 게시판**으로 구현되어 있다. 게시판은 독립 모듈이 아니라 핀 모듈
(`server/src/modules/pins/`) 안에 게시글/댓글/좋아요 라우트가 함께 들어 있다. 게시판은
다시 **종목(`sportType`)별로 분기**되어, 한 핀 안에서 골프/당구/테니스 등 종목마다 사실상
별도의 글 목록을 본다.

- 핀 1개 × 종목 1개 = 게시판 1개 (앱에서 핀 상세 진입 후 종목 탭으로 전환)
- 글쓰기/댓글/좋아요는 `requireVerified` 미들웨어를 거치지만, env `REQUIRE_VERIFIED_ENABLED`가
  `true`가 아니면 우회된다 (App Store 심사 대응으로 임시 비활성, `require-verified.middleware.ts:15`).
- 신고는 공용 `Report`(`/v1/reports`), 차단은 공용 `user_blocks`(`/v1/blocks`)를 재사용한다.

> 참고: 별도의 **팀 게시판**(`team_posts`, `team_post_comments`)이 존재하나 이 문서 범위 밖이다.
> 본 문서는 핀 게시판(`posts`/`comments`)만 다룬다.

---

## 2. DB 모델

엔티티는 `server/src/entities/` 아래 4개다.

### 2.1 `posts` — 게시글 (`post.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid (PK) | |
| `pin_id` | uuid | 소속 핀 (`@ManyToOne Pin`) |
| `author_id` | uuid | 작성자 (`@ManyToOne User`) |
| `title` | varchar(100) | |
| `content` | text | |
| `category` | enum `PostCategory` | 기본 `GENERAL` |
| `view_count` | int | 기본 0, 상세 조회 시 +1 |
| `like_count` | int | 기본 0, 좋아요 토글 시 ±1 |
| `comment_count` | int | 기본 0, 댓글 생성 시 +1 (삭제 시 어드민 경로에서만 -1) |
| `sport_type` | varchar(30) | 기본 `'GOLF'` — 종목별 게시판 분기 키 |
| `is_deleted` | boolean | 소프트 삭제 / 블라인드 공용 플래그 (§6.3 참고) |
| `created_at` / `updated_at` | timestamptz | |

- 인덱스: `@Index(['pinId', 'isDeleted', 'createdAt'])` (`post.entity.ts:19`)
- 관계: `images` (1:N `PostImage`), `likes` (1:N `PostLike`), `comments` (1:N `Comment`)

`PostCategory` enum (`enums.ts:153`):

```ts
enum PostCategory { GENERAL, MATCH_SEEK, REVIEW, NOTICE }
```

> 표시 라벨은 클라이언트/어드민이 자체 매핑한다. 앱: 일반 / 상대 구함 / 후기 / 공지
> (`post.dart:113`). 어드민: 일반 / 매칭 구인 / 후기 / 공지 (`PostListPage.tsx:36`).
> **라벨 불일치 주의** — `MATCH_SEEK`을 앱은 "상대 구함", 어드민은 "매칭 구인"으로 표기한다.

### 2.2 `comments` — 댓글/대댓글 (`comment.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid (PK) | |
| `post_id` | uuid | `@ManyToOne Post`, `onDelete: CASCADE` |
| `author_id` | uuid | `@ManyToOne User` |
| `parent_id` | uuid nullable | 대댓글이면 부모 댓글 id (자기참조) |
| `content` | text | |
| `is_deleted` | boolean | 소프트 삭제 |
| `created_at` / `updated_at` | timestamptz | |

- 자기참조: `parent` (`@ManyToOne Comment`) / `replies` (`@OneToMany Comment`)
- **대댓글 깊이는 2단계로 고정**: 부모(`parent_id IS NULL`)에만 답글 가능. 대댓글에 답글을
  달면 `COMMENT_DEPTH_EXCEEDED` 에러 (`pins.service.ts:521-533`).

### 2.3 `post_likes` — 좋아요 (`post-like.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid (PK) | |
| `post_id` | uuid | `onDelete: CASCADE` |
| `user_id` | uuid | |
| `created_at` | timestamptz | |

- `@Unique(['postId', 'userId'])` — 유저당 게시글 1회만 좋아요 (`post-like.entity.ts:14`)

### 2.4 `post_images` — 첨부 이미지 (`post-image.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid (PK) | |
| `post_id` | uuid | `onDelete: CASCADE` |
| `image_url` | text | |
| `sort_order` | int | 기본 0 |
| `created_at` | timestamptz | |

- 서버 스키마상 최대 5장(`createPostSchema`의 `.max(5)`), 앱 UI는 4장으로 제한
  (`create_post_screen.dart:41`) — **불일치**. 정식 클라이언트는 앱뿐이므로 **실질 제한은 앱의
  4장**이고, 서버 5장은 그보다 느슨한 상한일 뿐이다.

---

## 3. API 엔드포인트 (앱용)

모든 라우트는 `pinsRoutes`에 `/v1` prefix로 등록된다 (`app.ts:340`). 따라서 실제 경로는
`/v1/pins/...` 이다. 모두 `fastify.authenticate` 필요.

| 메서드 | 경로 | 미들웨어 | 설명 | 근거 |
|--------|------|----------|------|------|
| GET | `/pins/:pinId/posts` | auth | 게시글 목록 (커서 페이지네이션) | `pins.routes.ts:171` |
| POST | `/pins/:pinId/posts` | auth + `requireVerified` | 게시글 작성 (201) | `pins.routes.ts:197` |
| GET | `/pins/:pinId/posts/:postId` | auth | 게시글 상세 (조회수 +1) | `pins.routes.ts:219` |
| PATCH | `/pins/:pinId/posts/:postId` | auth + `requireVerified` | 게시글 수정 (작성자만) | `pins.routes.ts:251` |
| DELETE | `/pins/:pinId/posts/:postId` | auth + `requireVerified` | 게시글 삭제 (소프트, 작성자만) | `pins.routes.ts:284` |
| POST | `/pins/:pinId/posts/:postId/comments` | auth + `requireVerified` | 댓글/대댓글 작성 (201) | `pins.routes.ts:315` |
| GET | `/pins/:pinId/posts/:postId/comments` | auth | 댓글 목록 (대댓글 중첩) | `pins.routes.ts:351` |
| DELETE | `/pins/:pinId/posts/:postId/comments/:commentId` | auth + `requireVerified` | 댓글 삭제 (소프트, 작성자만) | `pins.routes.ts:388` |
| POST | `/pins/:pinId/posts/:postId/like` | auth + `requireVerified` + rate-limit | 좋아요 토글 | `pins.routes.ts:421` |

### 3.1 목록 쿼리 / 작성 DTO (`pins.schema.ts`)

```ts
// GET /pins/:pinId/posts 쿼리
listPostsQuerySchema = {
  category?: PostCategory,
  sportType?: SportType,
  search?: string(<=100),   // title/content/author.nickname ILIKE
  cursor?: string,          // createdAt ISO, 그보다 과거 글 반환
  limit: number(1~50) = 20,
}

// POST /pins/:pinId/posts 바디
createPostSchema = {
  title: string(1~100),
  content: string(1~2000),
  category: PostCategory = GENERAL,
  sportType?: SportType,
  imageUrls?: string[url](<=5),
}

// POST .../comments 바디
createCommentSchema = { content: string(1~500), parentId?: uuid }
```

### 3.2 목록 응답 형태

`getPosts`(`pins.service.ts:248`)는 다음을 가공해 반환한다:

- 최신순(`createdAt DESC`), 커서 = 마지막 항목의 `createdAt`, `hasMore` 플래그
- 대표 이미지 1장만 조인 (`images.sortOrder = 0`)
- `commentCount`는 `is_deleted=false` 댓글만 별도 집계해 덮어씀
- `author`에 해당 유저의 **최고 점수 종목 tier**를 주입 (`sports_profiles` 조회)

응답 메타: `{ success, data: items, meta: { cursor, hasMore } }`

### 3.3 상세 응답 (`getPost` `pins.service.ts:342`)

- `isDeleted=false`, `pinId` 일치 글만. 없으면 `POST_NOT_FOUND`.
- 차단 관계면 동일하게 404 처리 (§5).
- 조회수 원자적 +1, `commentCount`(미삭제) / `likeCount` 재집계, `isLiked`(viewer 기준), `author.tier` 주입.

### 3.4 댓글 목록 (`getComments` `pins.service.ts:582`)

- `parentId IS NULL` 최상위 댓글만 가져오고 `replies`를 중첩 조인 (대댓글 함께 반환)
- 정렬: 댓글 `createdAt ASC`, 대댓글도 `createdAt ASC`
- 커서/limit 지원 (기본 20, 최대 100) — 단 **앱 클라이언트는 커서·limit 없이 호출**
  (`community_provider.dart:85`)하므로 한 번에 최대 21개 묶음만 받는다 (코드 확인 필요: 댓글이
  많은 글의 추가 로딩 UI는 클라에 없음).
- 차단 사용자 댓글/대댓글 필터링 (§5).

### 3.5 좋아요 토글 (`toggleLike` `pins.service.ts:670`)

- `post_likes` UNIQUE 기준으로 존재하면 삭제+`like_count-1`, 없으면 생성+`like_count+1` (트랜잭션)
- 응답: `{ liked: boolean, likeCount: number }`
- rate-limit 적용: `likeRateLimitConfig` (`pins.routes.ts:425`)

### 3.6 댓글 알림 (현재 비활성)

`createComment`는 게시글 작성자에게 `COMMUNITY_REPLY` 푸시를 보내는 코드가 있으나
(`pins.service.ts:560`), `this.notificationService`가 있을 때만 동작한다. **라우트에서는
`new PinsService()`를 인자 없이 생성**(`pins.routes.ts:19`)하므로 `notificationService`가
`undefined` → **실제 댓글 푸시는 발송되지 않는다**. (`COMMUNITY_REPLY` 타입 자체는
`shared/types/index.ts:86`, `notification.service.ts:43`에 정의되어 있음.)

---

## 4. 핀 기반 게시판 구조

### 4.1 종목 분기

- 게시글은 `sport_type` 컬럼으로 종목을 구분한다 (기본 `GOLF`).
- 앱 `PinBoardScreen`은 `activeSports()` 목록으로 **종목 탭**을 만들고, 유저의 기본 종목
  (`sportPreferenceProvider`)을 초기 탭으로 선택한다 (`pin_board_screen.dart:48`).
- 탭 전환 = `sportType` 변경 → 목록 쿼리 키(`PostListKey`) 변경 → 해당 종목 글만 재조회.
- 글 작성/상세 진입 시 현재 탭의 `sportType`을 쿼리스트링으로 전달
  (`/pins/:pinId/board/posts/create?sportType=...`).

### 4.2 작성 권한

- **현재 코드상 게시판 작성에 핀 참여(매칭 완료) 조건은 걸려 있지 않다.** auth +
  (env에 따른) `requireVerified` 만 통과하면 누구나 작성 가능.
- 단, `shared/middleware/pin-board-access.ts`에 "해당 핀에서 1회 이상 매칭 완료한 유저만
  작성" 로직(`requirePinParticipation`)이 **정의되어 있으나 어디에도 등록되어 있지 않다(미사용
  데드 코드)**. (`grep` 결과 사용처 없음.)

### 4.3 핀 접근 제약과의 관계

핀 자체에는 종목/연령 제약(`allowed_sports`, `min_age`, `max_age`)이 있고
`checkPinEligibility`로 검증되지만(`pins.service.ts:763`, design-pin-access-control.md),
**게시판 작성/조회 라우트에서는 이 검증을 호출하지 않는다** (홈그라운드 등록·매칭에서만 사용).

---

## 5. 차단·신고 연동

### 5.1 차단(Block)

- 차단 데이터는 공용 `user_blocks` 테이블. 게시판 조회 시 **양방향 차단**(내가 차단했거나 나를
  차단한 유저)을 모두 제외한다 (`getBlockedUserIds` `pins.service.ts:631`):

```sql
SELECT blocked_id FROM user_blocks WHERE blocker_id = $viewer
UNION
SELECT blocker_id FROM user_blocks WHERE blocked_id = $viewer
```

- 적용 지점:
  - 목록: 차단 작성자 글 `NOT IN` 필터 (`pins.service.ts:265`)
  - 상세: 차단 작성자 글이면 `POST_NOT_FOUND`(404)로 위장 (`pins.service.ts:359`)
  - 댓글: 차단 작성자 댓글/대댓글 모두 제외 (`pins.service.ts:608-621`)
- 앱: 게시글/댓글 작성자 메뉴(`...`)에서 "차단하기" → `blockRepositoryProvider.blockUser`
  호출 후 게시판/홈 미리보기 캐시 무효화 (`post_detail_screen.dart:422-451`).

### 5.2 신고(Report)

- 게시판은 **전용 신고 엔드포인트가 없고** 공용 `POST /v1/reports`를 재사용
  (`reports.routes.ts:51`).
- `ReportTargetType` enum에 `POST`, `COMMENT` 포함 (`enums.ts:160`):

```ts
enum ReportTargetType { USER, POST, COMMENT, GAME_RESULT, CHAT }
```

- 앱: 작성자 메뉴 "신고하기" → `showReportBottomSheet(targetType: 'POST' | 'COMMENT',
  targetId)` (`post_detail_screen.dart:209,299,417`).
- 신고 접수 시 동작(`reports.routes.ts`): 레코드 저장 → 7일 내 서로 다른 신고자 3건 이상이면
  자동 제재(단, **자동 정지는 `targetType === USER`에만 적용**, POST/COMMENT는 누적 집계만
  하고 자동 제재 없음, `reports.routes.ts:87`) → 텔레그램 관리자 알림.

---

## 6. 어드민 모더레이션

### 6.1 서버 라우트 (`admin-posts.routes.ts`, prefix `/v1`)

| 메서드 | 경로 | 최소 권한 | 설명 |
|--------|------|----------|------|
| GET | `/admin/posts` | MODERATOR | 게시글 목록 (category/pinId/search, 페이지네이션) |
| GET | `/admin/posts/:id` | MODERATOR | 게시글 상세 (author/pin 조인) |
| GET | `/admin/posts/:postId/comments` | MODERATOR | 게시글 댓글 목록 (전체, createdAt ASC) |
| DELETE | `/admin/posts/:id` | ADMIN | 게시글 삭제 (소프트, `is_deleted=true`) |
| PATCH | `/admin/posts/:id/blind` | MODERATOR | 게시글 블라인드 |
| PATCH | `/admin/posts/:id/unblind` | MODERATOR | 게시글 블라인드 해제 |
| DELETE | `/admin/posts/:postId/comments/:commentId` | ADMIN | 댓글 삭제 (소프트 + `comment_count-1`) |
| PATCH | `/admin/posts/:postId/comments/:commentId/blind` | MODERATOR | 댓글 블라인드 |

권한 enum: `AdminRole { SUPER_ADMIN, ADMIN, MODERATOR }` (`enums.ts:186`). `requireAdmin(role)`
은 해당 등급 이상을 요구.

### 6.2 어드민 UI (`admin/src/pages/posts/PostListPage.tsx`)

- 검색(제목/작성자), 카테고리 필터, "삭제된 글 포함" 토글, 페이지네이션(20개)
- 컬럼: 핀 / 카테고리 / 제목(+블라인드·삭제 태그) / 작성자 / 조회·좋아요·댓글 / 작성일 / 액션
- 액션: 블라인드 토글, 삭제 (둘 다 `ConfirmAction`으로 사유 입력)
- 상세 모달: 본문 + 첨부 이미지 미리보기
- API: `admin/src/api/posts.api.ts`, 훅: `admin/src/hooks/usePosts.ts`
  - `posts.api.ts`에는 `blindComment`(`PATCH .../comments/:id/blind`)도 정의되어 있으나
    `PostListPage.tsx`에는 댓글 모더레이션 UI가 보이지 않는다 (코드 확인 필요: 댓글 관리 화면
    별도 존재 여부).

### 6.3 블라인드 = 삭제 (구현 주의)

- **`Post`/`Comment` 엔티티에는 `is_blinded` 컬럼이 없다** (`grep` 결과 서버 전체에 부재).
- 따라서 "블라인드" 라우트는 실제로 `is_deleted`를 토글하는 것으로 구현됨:
  - 게시글 blind = `update(id, { isDeleted: true })` (`admin-posts.routes.ts:264`)
  - 게시글 unblind = `update(id, { isDeleted: false })` (`admin-posts.routes.ts:298`)
  - 댓글 blind = `update(id, { isDeleted: true })` (`admin-posts.routes.ts:175`)
- 어드민 프론트(`PostListPage.tsx`)는 `record.isBlinded`를 참조해 태그/버튼을 분기한다.
  서버는 이제 목록(`GET /admin/posts`)·상세(`GET /admin/posts/:id`) 응답에 `isBlinded`를
  `isDeleted` 값으로 매핑해 내려준다 (`admin-posts.routes.ts:56,212`). 따라서 프론트의
  `isBlinded` 참조는 채워지며, 이전의 서버-프론트 필드 부재 불일치는 해소됐다.
- 단, **블라인드와 삭제는 여전히 같은 `is_deleted` 플래그를 공유하며 서로 구분되지 않는다.**
  `isBlinded`는 별도 상태가 아니라 `isDeleted`를 그대로 매핑한 값일 뿐이므로, 화면상
  "블라인드된 글"과 "삭제된 글"을 구분할 수단은 없다.
- 유저 측 소프트 삭제와 어드민 블라인드/삭제가 모두 `is_deleted=true`로 수렴하므로,
  앱 목록/상세 쿼리(`isDeleted=false` 필터)에서 셋 다 동일하게 사라진다.

### 6.4 댓글 삭제 시 카운트 처리 (비대칭)

- **어드민 댓글 삭제**: 트랜잭션으로 `is_deleted=true` + `comment_count-1`
  (`admin-posts.routes.ts:127`).
- **유저 댓글 삭제**(`softDeleteComment` `pins.service.ts:645`): `content`를
  "삭제된 댓글입니다."로 바꾸고 `is_deleted=true`로만 처리, **`comment_count`는 감소시키지
  않는다.** 다만 목록/상세의 표시 댓글 수는 매번 `is_deleted=false`로 재집계하므로 표시값은
  정확하고, `posts.comment_count` 컬럼만 실제보다 클 수 있다.

---

## 7. Flutter 화면

| 화면 | 파일 | 역할 |
|------|------|------|
| `PinBoardScreen` | `app/lib/screens/community/pin_board_screen.dart` | 핀 게시판 목록, 종목 탭, 검색, 12개마다 네이티브 광고, 글쓰기 버튼 |
| `PostDetailScreen` | `app/lib/screens/community/post_detail_screen.dart` | 게시글 본문/이미지, 좋아요, 댓글·대댓글, 신고/차단 메뉴, 작성자 본인 삭제 |
| `CreatePostScreen` | `app/lib/screens/community/create_post_screen.dart` | 제목/내용/이미지(최대 4장) 작성, 업로드 후 `createPost` |

라우팅 (`app/lib/config/router.dart:591`, `_rootNavigatorKey` — 바텀 네비 없음):

- `/pins/:pinId/board` → `PinBoardScreen`
  - `posts/create?sportType=...` → `CreatePostScreen`
  - `posts/:postId?sportType=...` → `PostDetailScreen`
- `/pins/:pinId/posts/:postId` → `PostDetailScreen` (독립 경로, 딥링크/푸시용)

상태관리 (`app/lib/providers/community_provider.dart`):

- `CommunityRepository` — REST 호출 래퍼
- `postListProvider` (family `PostListKey{pinId, category, sportType, search}`) —
  커서 기반 무한스크롤 + 좋아요 낙관적 업데이트(`toggleLikeOptimistic`)
- `postDetailProvider` / `commentsProvider` (family `PostDetailKey`)
- `latestPostsProvider` — 홈 화면 미리보기용 최신 3개 (`home_screen.dart:154,634`에서 사용)

모델 (`app/lib/models/post.dart`): `PinPost`(`author`/`images` 두 응답 형태 모두 파싱),
`Comment`(`replies` 중첩, `isReply` getter).

UI 주요 동작:
- 좋아요: 목록에서 낙관적 토글 후 실패 시 롤백 (`community_provider.dart:238`)
- 댓글 작성: `_replyTarget` 지정 시 대댓글로 전송 (`post_detail_screen.dart:79`)
- 신고/차단: 작성자 액션 시트(`_showAuthorActionSheet`) → `report` 또는 `block`
- 본인 글/댓글: 삭제 가능, 타인 글: 신고 버튼 노출 (`post_detail_screen.dart:156`)

---

## 8. 알려진 불일치 / 확인 필요 사항

코드를 읽으며 확인된 서버-클라이언트 또는 스키마 간 불일치:

1. **블라인드 컬럼 부재** — 서버에 `is_blinded` 없음. blind=삭제로 구현. 어드민 목록/상세
   응답은 `isBlinded`(= `isDeleted`)를 내려주므로 프론트 참조는 채워지나, 블라인드와 삭제는
   여전히 같은 `is_deleted` 플래그를 공유해 구분되지 않는다 (§6.3).
2. **이미지 첨부 한도** — 서버 5장 / 앱 UI 4장. 실질 제한은 앱의 4장 (§2.4).
3. **카테고리 라벨** — `MATCH_SEEK`을 앱 "상대 구함" / 어드민 "매칭 구인" (§2.1).
4. **댓글 푸시 미발송** — 라우트에서 `notificationService` 미주입 → `COMMUNITY_REPLY` 무효 (§3.6).
5. **유저 댓글 삭제 시 `comment_count` 미감소** — 표시값은 재집계로 보정되나 컬럼은 부정확 (§6.4).
6. **작성 권한 미들웨어 미사용** — `requirePinParticipation`은 정의만 되어 있고 미등록 (§4.2).
7. **앱 댓글 페이지네이션 미사용** — 서버는 커서 지원, 앱은 무인자 호출 (§3.4, 코드 확인 필요:
   댓글 많은 글의 추가 로딩 동작).
