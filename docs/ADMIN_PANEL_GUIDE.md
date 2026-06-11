# 어드민 패널 가이드

> Spots 운영자용 React 어드민 패널(PINDOR Admin)의 페이지·라우트·권한·API 매핑을 코드 기준으로 정리한 문서.

> 상태/기준일: **2026-06-11 (코드 기준)** — `feat/auto-match` 브랜치
> 근거: `admin/src/*`, `server/src/modules/admin/*`

---

## 1. 개요

- **프론트엔드**: React + Ant Design (`admin/`), 라우팅은 `react-router-dom`.
- **백엔드**: Node/Fastify + TypeORM. 모든 어드민 API는 `/v1/admin/*` 프리픽스로 노출 (`server/src/app.ts:328` `V1_PREFIX = '/v1'`, 동 파일 343~371행에서 어드민 라우트 등록).
- **인증**: 별도 `admin_accounts` 테이블 기반. 일반 유저(`users`)와 분리된 독립 계정 체계 (`server/src/modules/admin/admin.middleware.ts:7`).
- **레이아웃**: 좌측 사이드바 9그룹 메뉴 구조 (`admin/src/layouts/AdminLayout.tsx:51`).

---

## 2. 권한 등급 (Role)

서버 enum `AdminRole` (`server/src/entities/enums.ts:186`):

| 등급 | 값 | 라벨 (UI) | 색상 |
|------|-----|-----------|------|
| 슈퍼 어드민 | `SUPER_ADMIN` | 슈퍼 어드민 | red |
| 어드민 | `ADMIN` | 어드민 | orange |
| 모더레이터 | `MODERATOR` | 모더레이터 | blue |

- UI 라벨/색상: `admin/src/config/constants.ts:134` `ADMIN_ROLE_CONFIG`.
- `admin_accounts` 엔티티 컬럼: `username`, `passwordHash`, `role`(기본값 `ADMIN`), `isActive` (`server/src/entities/admin-account.entity.ts:16,19,24,28`).

### 2.1 권한 위계 검증 방식

서버 미들웨어 `requireAdmin(minRole)` (`server/src/modules/admin/admin.middleware.ts:10`):

```ts
const roleOrder = [MODERATOR, ADMIN, SUPER_ADMIN];   // 인덱스 = 권한 강도
if (roleOrder.indexOf(account.role) < roleOrder.indexOf(minRole)) -> 403
```

- 토큰의 `userId`로 `admin_accounts`를 조회하고, **계정이 없거나 `isActive=false`면 403** (`ADMIN_ACCESS_DENIED`).
- 요청 처리 후 `request.adminRole`에 실제 등급을 주입.
- 사용 패턴: `onRequest: [fastify.authenticate, requireAdmin(AdminRole.XXX)]`.

### 2.2 프론트엔드 가드

`admin/src/App.tsx`:

- `RequireAuth` (37행): 비로그인 시 `/login` 리다이렉트.
- `RequireRole` (47행): `roles` 배열에 현재 등급이 없으면 `/dashboard`로 리다이렉트.
- **설정 메뉴 3종(`/settings/*`)만 `RequireRole roles={['SUPER_ADMIN','ADMIN']}` 으로 감쌈** (152~176행).
- 사이드바에서도 `MODERATOR`에게는 "설정" 그룹 메뉴 자체를 숨김 (`admin/src/layouts/AdminLayout.tsx:140` `if (!isModerator)`).

> 주의: 프론트의 `RequireRole`은 설정 페이지에만 적용된다. 그 외 페이지의 세부 액션(예: 핀 생성, 계정 삭제)에 대한 실질적 접근 제어는 **서버의 `requireAdmin` 최소 등급**이 단일 기준이다.

---

## 3. 페이지 · 라우트 목록

라우트 상수: `admin/src/config/routes.ts`. 라우트→컴포넌트 매핑: `admin/src/App.tsx`. 메뉴 그룹: `admin/src/layouts/AdminLayout.tsx`.

| 메뉴 그룹 | 화면 | 경로 | 컴포넌트 |
|-----------|------|------|----------|
| (단독) | 대시보드 | `/dashboard` | `DashboardPage` |
| 사용자 | 사용자 목록 | `/users` | `UserListPage` |
| 사용자 | 사용자 상세 | `/users/:id` | `UserDetailPage` |
| 사용자 | 스포츠 프로필 | `/profiles` | `ProfileListPage` |
| 매칭/경기 | 매칭 요청 | `/match-requests` | `MatchRequestListPage` |
| 매칭/경기 | 매칭 관리 | `/matches` | `MatchListPage` |
| 매칭/경기 | 경기 결과 | `/games`, `/games/:id`, `/games/review` | `GameListPage` / `GameReviewPage` |
| 매칭/경기 | 랭킹 | `/rankings` | `RankingPage` |
| 팀 | 팀 목록 | `/teams`, `/teams/:id` | `TeamListPage` / `TeamDetailPage` |
| 팀 | 팀 매칭 | `/team-matches` | `TeamMatchListPage` |
| 컨텐츠 | 핀 관리 | `/pins` | `PinListPage` |
| 컨텐츠 | 리그/대회 | `/leagues` | `LeaguePage` |
| 컨텐츠 | 게시판 관리 | `/posts` | `PostListPage` |
| 운영/CS | 신고 처리 | `/reports` | `ReportListPage` |
| 운영/CS | 경기 이의 신청 | `/games/review` | `GameReviewPage` |
| 운영/CS | 이의 제기 | `/disputes` | `DisputeListPage` |
| 운영/CS | 노쇼 신고 | `/noshow-reports` | `NoshowReportPage` |
| 운영/CS | 문의 관리 | `/inquiries` | `InquiryListPage` |
| 공지/알림 | 공지사항 | `/notices` | `NoticeListPage` |
| 공지/알림 | 푸시 발송 | `/notifications` | `NotificationSendPage` |
| 분석 | 통계/분석 | `/statistics` | `StatisticsPage` |
| 분석 | 사용자 행동 분석 | `/screen-analytics` | `ScreenAnalyticsPage` |
| 분석 | 랜딩 방문 | `/landing-stats` | `LandingStatsPage` |
| 설정* | 어드민 계정 | `/settings/accounts` | `AdminAccountPage` |
| 설정* | 시스템 설정 | `/settings/system` | `SystemSettingsPage` |
| 설정* | 버전 체크 로그 | `/settings/version-logs` | `VersionCheckLogsPage` |

`*` 설정 그룹: `SUPER_ADMIN`/`ADMIN`만 접근 가능, `MODERATOR`에게는 메뉴 숨김.

> 노쇼 신고 메뉴에는 `useNoshowPendingCount()` 결과로 미처리 건수 Badge가 표시된다 (`admin/src/layouts/AdminLayout.tsx:55`).

---

## 4. 콘텐츠 블라인드/삭제 처리 방식

게시판(`Post`)·댓글(`Comment`)의 블라인드·삭제는 **모두 `isDeleted` 불리언 컬럼 기반**이다. 별도의 `isBlinded` 컬럼은 **서버 엔티티에 존재하지 않는다**.

근거 엔티티:
- `server/src/entities/post.entity.ts:52` — `is_deleted` 컬럼만 존재.
- `server/src/entities/comment.entity.ts:31` — `is_deleted` 컬럼만 존재.

서버 동작 (`server/src/modules/admin/admin-posts.routes.ts`):

| 동작 | 엔드포인트 | 처리 |
|------|-----------|------|
| 게시글 블라인드 | `PATCH /admin/posts/:id/blind` | `isDeleted = true` (264행) |
| 게시글 블라인드 해제 | `PATCH /admin/posts/:id/unblind` | `isDeleted = false` (298행) |
| 게시글 삭제(소프트) | `DELETE /admin/posts/:id` | `isDeleted = true` (236행) |
| 댓글 블라인드 | `PATCH /admin/posts/:postId/comments/:commentId/blind` | `isDeleted = true` (175행) |
| 댓글 삭제(소프트) | `DELETE /admin/posts/:postId/comments/:commentId` | `isDeleted = true` + `comment_count - 1` (128행) |

핵심:
- **블라인드와 소프트 삭제는 서버 저장 상태가 동일**(`isDeleted=true`)하다. 차이는 "블라인드"가 `unblind`로 되돌릴 수 있는 의미로 쓰인다는 점뿐이며, 데이터상 구분 플래그는 없다.
- 프론트엔드 타입 `PinPost.isBlinded` (`admin/src/types/pin.ts:52`)는 **선언만 있고 서버가 채워주지 않는 값**이다. 즉 화면의 "블라인드/삭제됨" 태그 구분은 서버 데이터로 신뢰성 있게 보장되지 않는다. **(코드 확인 필요: 프론트가 `isBlinded`를 실제로 어떻게 채우는지/표시 일관성)**
- 권한: 블라인드/언블라인드는 `MODERATOR` 이상, **실제 삭제(DELETE)는 `ADMIN` 이상** (`admin-posts.routes.ts:94, 218`).

---

## 5. 대시보드 · 통계 · 스크린 애널리틱스

### 5.1 대시보드

두 가지 대시보드 엔드포인트가 공존한다.

**(A) `GET /admin/dashboard`** — `requireAdmin(ADMIN)` (`admin.routes.ts:86`)
- `AdminService.getDashboard()` (`admin.service.ts:22`).
- 반환: `summary{totalUsers, activeUsers, newSignups, matchesCreated, matchesCompleted, pendingReports}`, `matchSuccessRate`.
- `activeUsers` = 최근 30일 내 로그인한 `ACTIVE` 유저.

**(B) `GET /admin/dashboard/metrics`** — `requireAdmin(MODERATOR)` (`admin-dashboard.routes.ts:9`)
- 현재 프론트 대시보드가 사용하는 종합 지표(원시 SQL 다수, KST 기준 집계).
- 반환 구조:

```
cumulative { totalUsers, autoMatchUsers, verifiedUsers, completedGames }
realtime   { activeUsers(24h), activeMatchRequests, ongoingMatches, pendingResultVerifications }
today      { newSignups, matchesCreated, matchesCompleted, reportsReceived }
activity   { wau(7d), mau(30d) }
charts     { dauTrend[30d], signupTrend[30d], matchSuccessRate,
             regionHeatmap(빈 배열 — 추후 구현), scoreDistribution.buckets, sportDistribution }
```

- `autoMatchUsers` = `notification_settings.auto_match_enabled = true` 카운트 (`admin-dashboard.routes.ts:62`).
- `regionHeatmap.points`는 빈 배열로 고정 (286행, "추후 구현" 주석).

**(C) `GET /admin/dashboard/realtime`** — `requireAdmin(MODERATOR)` (`admin-dashboard.routes.ts:297`)
- `realtime` 4개 지표만 단독 반환 (실시간 폴링용).

### 5.2 통계/분석

| 엔드포인트 | 최소 등급 | 요약 | 근거 |
|-----------|-----------|------|------|
| `GET /admin/statistics/overview` | MODERATOR | 통계/분석 페이지 종합 데이터 | `admin-statistics.routes.ts:26` |
| `GET /admin/analytics/dashboard` | MODERATOR | 앱 사용자 분석 대시보드 | `admin-analytics.routes.ts:11` |
| `GET /admin/error-logs` | MODERATOR | 앱 에러 로그 목록 | `admin-error-logs.routes.ts:10` |

### 5.3 스크린 애널리틱스 (사용자 행동 분석)

`server/src/modules/admin/admin-screen-analytics.routes.ts` — 전부 `requireAdmin(MODERATOR)`:

| 엔드포인트 | 요약 | 근거 |
|-----------|------|------|
| `GET /admin/analytics/screen-views` | 화면별 PV/UV 분석 | 24행 |
| `GET /admin/analytics/funnel` | 매칭 요청 퍼널 분석 | 119행 |
| `GET /admin/analytics/homeground-funnel` | 홈그라운드 설정 진입/완료/이탈 깔때기 | 211행 |

프론트(`admin/src/pages/screen-analytics/ScreenAnalyticsPage.tsx`)는 화면별 PV/UV 순위, 매칭 요청 퍼널 단계별 전환, 상위 페이지 일별 추이를 시각화한다.

---

## 6. 주요 관리 기능별 API 매핑

모든 경로 앞에 `/v1` 프리픽스가 붙는다. "최소 등급"은 서버 `requireAdmin(...)` 기준.

### 6.1 인증 (`admin.routes.ts`, `admin-settings.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| POST | `/admin/auth/login` | (없음) | 어드민 로그인. `password`를 SHA-256 해시 후 `admin_accounts`와 비교, JWT 토큰쌍 발급 (`admin.routes.ts:15`) |
| GET | `/admin/auth/me` | MODERATOR | 내 어드민 정보 (`admin.routes.ts:62`) |
| POST | `/admin/auth/logout` | MODERATOR | 로그아웃 (`admin-settings.routes.ts:32`) |
| POST | `/admin/auth/refresh` | (없음) | 토큰 갱신 (`admin-settings.routes.ts:44`) |

### 6.2 사용자 관리 (`admin.routes.ts`, `admin-users-ext.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/users` | MODERATOR | 사용자 목록 (상태·검색·인증·성별·플랫폼·로그인수단·관심핀·가입일 필터) |
| GET | `/admin/users/:id` | MODERATOR | 사용자 상세 |
| GET | `/admin/users/:id/games` | MODERATOR | 사용자 경기 목록 |
| GET | `/admin/users/:id/matches` | MODERATOR | 사용자 매칭 목록 |
| PATCH | `/admin/users/:id/suspend` | MODERATOR | 정지 → `status=SUSPENDED` (`admin.service.ts:173`) |
| PATCH | `/admin/users/:id/activate` | MODERATOR | 활성화 → `status=ACTIVE` |
| PATCH | `/admin/users/:id/unsuspend` | MODERATOR | 정지 해제 |
| PATCH | `/admin/users/:id/status` | ADMIN | 상태 변경 |
| PATCH | `/admin/users/:id/verify` | ADMIN | 휴대폰 인증 수동 처리/해제 |
| DELETE | `/admin/users/:id` | SUPER_ADMIN | 소프트 삭제 |
| DELETE | `/admin/users/:id/hard` | SUPER_ADMIN | 완전 삭제(hard) |
| POST | `/admin/users/:id/grant-admin` | SUPER_ADMIN | 어드민 권한 부여 (`admin.routes.ts:331`) |

### 6.3 스포츠 프로필 (`admin-profiles.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/sports-profiles` | MODERATOR | 프로필 목록 |
| GET | `/admin/sports-profiles/:id` | MODERATOR | 프로필 상세 |
| GET | `/admin/sports-profiles/:id/score-history` | MODERATOR | 점수 이력 |
| POST | `/admin/sports-profiles/:id/score-adjust` | ADMIN | 점수 수동 조정 |
| PATCH | `/admin/sports-profiles/:id/verify` | ADMIN | 인증 상태 변경 |

### 6.4 매칭/경기 (`admin-matches.routes.ts`, `admin.routes.ts`, `admin-games-ext.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/match-requests` | MODERATOR | 매칭 요청 목록 |
| GET | `/admin/matches` | MODERATOR | 매치 목록 |
| GET | `/admin/matches/:id` | MODERATOR | 매치 상세 |
| GET | `/admin/matches/:id/messages` | MODERATOR | 매칭 채팅방 메시지 조회 |
| PATCH | `/admin/matches/:id/force-cancel` | ADMIN | 매치 강제 취소 |
| PATCH | `/admin/matches/:id/force-complete` | ADMIN | 매치 강제 완료 |
| GET | `/admin/games` | MODERATOR | 경기 목록 |
| GET | `/admin/games/:id` | MODERATOR | 경기 상세 |
| GET | `/admin/games/disputed` | ADMIN | 이의 신청 경기 목록 (`admin.routes.ts:225`) |
| GET | `/admin/games/disputes` | ADMIN | 이의 신청 경기 목록(ext) (`admin-games-ext.routes.ts:14`) |
| POST | `/admin/games/:id/resolve-dispute` | ADMIN | 이의 신청 처리 — `KEEP_ORIGINAL`/`MODIFY_RESULT`/`VOID_GAME` (`admin.routes.ts:241`, `admin.service.ts:262`) |
| PATCH | `/admin/games/:gameId/void` | ADMIN | 경기 무효 처리 |
| PATCH | `/admin/games/:gameId/resolve` | ADMIN | 이의 제기 경기 결과 확정(점수 반영) |

> `resolve-dispute`의 처리 분기: `VOID_GAME`→game `VOIDED`+match `CANCELLED`(트랜잭션), `MODIFY_RESULT`→점수 갱신 후 `VERIFIED`, `KEEP_ORIGINAL`→그대로 `VERIFIED` (`admin.service.ts:282~298`).

### 6.5 랭킹 (`admin-rankings.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/rankings` | MODERATOR | 전체 랭킹 |
| GET | `/admin/rankings/pins/:pinId` | MODERATOR | 핀별 랭킹 |
| GET | `/admin/rankings/anomalies` | ADMIN | 이상 랭킹 목록 |
| PATCH | `/admin/rankings/anomalies/:id/resolve` | ADMIN | 이상 랭킹 확인 처리 |
| POST | `/admin/rankings/season-reset` | SUPER_ADMIN | 시즌 초기화 |

### 6.6 핀 관리 (`admin.routes.ts`, `admin-pins-ext.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/pins` | ADMIN | 핀 목록 (raw SQL, `ST_X/ST_Y`로 좌표 직렬화; 정렬 화이트리스트 `userCount`/`createdAt`) (`admin.service.ts:305`) |
| GET | `/admin/pins/:id` | ADMIN | 핀 상세 |
| GET | `/admin/pins/:id/stats` | ADMIN | 핀 통계 |
| PATCH | `/admin/pins/:id/activate` | ADMIN | 핀 활성화 (`admin.routes.ts:310`) |
| PATCH | `/admin/pins/:id/deactivate` | ADMIN | 핀 비활성화 (`admin-pins-ext.routes.ts:327`) |
| POST | `/admin/pins` | SUPER_ADMIN | 핀 생성 |
| PATCH | `/admin/pins/:id` | SUPER_ADMIN | 핀 수정 |

### 6.7 리그/대회 (`admin-leagues.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/leagues` | ADMIN | 리그 목록 |
| GET | `/admin/leagues/:id` | ADMIN | 리그 상세 + 순위 |
| POST | `/admin/leagues` | SUPER_ADMIN | 리그 생성 |
| PATCH | `/admin/leagues/:id` | SUPER_ADMIN | 리그 수정(시작 전) |
| POST | `/admin/leagues/:id/publish` | SUPER_ADMIN | 리그 공개 |
| POST | `/admin/leagues/:id/start` | SUPER_ADMIN | 리그 시작 |
| POST | `/admin/leagues/:id/end` | SUPER_ADMIN | 리그 종료 |
| DELETE | `/admin/leagues/:id` | SUPER_ADMIN | 리그 삭제 |

### 6.8 게시판 (`admin-posts.routes.ts`)

4장 참조. 목록/상세/댓글 조회는 MODERATOR, 블라인드(블/언블)는 MODERATOR, 삭제(DELETE)는 ADMIN.

### 6.9 팀 (`admin-teams.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/team-matches`, `/admin/teams`, `/admin/teams/:id` | MODERATOR | 팀 매칭/목록/상세 |
| GET | `/admin/teams/:teamId/members`, `/matches`, `/posts` | MODERATOR | 멤버·매치·게시글 목록 |
| PATCH | `/admin/teams/:teamId/suspend`, `/activate`, `/score` | ADMIN | 팀 정지/활성화/점수 수정 |
| DELETE | `/admin/teams/:teamId/members/:userId` | ADMIN | 멤버 강제 탈퇴 |
| DELETE | `/admin/teams/:teamId/posts/:postId` | ADMIN | 팀 게시글 삭제 |
| PATCH | `/admin/teams/:teamId/disband` | SUPER_ADMIN | 팀 해산 |

### 6.10 신고/이의/노쇼 (운영/CS)

| 메서드 | 경로 | 최소 등급 | 설명 | 근거 |
|--------|------|-----------|------|------|
| GET | `/admin/reports` | MODERATOR | 신고 목록 (status/targetType 필터) | `admin.routes.ts:182` |
| GET | `/admin/reports/:id` | MODERATOR | 신고 상세(대상 엔티티 포함) | `admin-reports-ext.routes.ts:10` |
| PATCH | `/admin/reports/:id/resolve` | MODERATOR | 신고 처리 `RESOLVED`/`DISMISSED` | `admin.routes.ts:200` |
| GET | `/admin/noshow-reports` | MODERATOR | 노쇼 신고 목록 | `admin-noshow.routes.ts:17` |
| GET | `/admin/noshow-reports/pending-count` | MODERATOR | PENDING 노쇼 카운트(메뉴 Badge용) | `:158` |
| POST | `/admin/noshow-reports/:id/approve` | MODERATOR | 노쇼 승인 | `:187` |
| POST | `/admin/noshow-reports/:id/reject` | MODERATOR | 노쇼 반려 | `:242` |
| POST | `/admin/noshow-reports/:id/insufficient` | MODERATOR | 증거 불충분 처리 | `:281` |
| POST | `/admin/noshow-reports/bulk-reject` | MODERATOR | 일괄 반려 | `:309` |

> "신고 처리(`Report`)"의 `targetType`은 USER/POST/COMMENT/GAME_RESULT/CHAT 등이며, 상태 흐름은 PENDING → RESOLVED/DISMISSED. (설계 배경: `docs/design-report-system.md`)

이의 제기(`/disputes`)·문의 관리(`/inquiries`) 화면의 서버 엔드포인트는 admin 모듈이 아닌 각 도메인 모듈에 있다:

| 메서드 | 경로 | 최소 등급 | 설명 | 근거 |
|--------|------|-----------|------|------|
| GET | `/admin/disputes` | MODERATOR | 이의 제기 목록(status 필터, 매칭/게임/상대 정보 배치 조인) | `server/src/modules/disputes/disputes.routes.ts:202` |
| PATCH | `/admin/disputes/:id` | MODERATOR | 이의 제기 처리. `RESOLVED`+`resolution`이면 게임 결과까지 확정(`KEEP_ORIGINAL`/`MODIFY_RESULT`/`VOID_GAME`) | `disputes.routes.ts:314` |
| GET | `/admin/inquiries` | MODERATOR | 문의 목록(status/category 필터) | `server/src/modules/reports/reports.routes.ts:253` |
| GET | `/admin/inquiries/:id` | MODERATOR | 문의 상세 | `reports.routes.ts:288` |
| PATCH | `/admin/inquiries/:id` | MODERATOR | 문의 상태/답변. `RESOLVED`/`CLOSED` 전환 시 `resolvedAt` 자동 기록 | `reports.routes.ts:322` |

### 6.11 공지/알림 (`admin-notifications.routes.ts`)

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| POST | `/admin/notifications/send` | ADMIN | 푸시 발송 |
| GET | `/admin/notifications/logs` | MODERATOR | 발송 로그 |

공지사항(`/notices`) 화면의 서버 엔드포인트는 알림 라우트 파일이 아닌 `server/src/modules/notices/notices.routes.ts`에 있다:

| 메서드 | 경로 | 최소 등급 | 설명 | 근거 |
|--------|------|-----------|------|------|
| GET | `/admin/notices` | MODERATOR | 공지 목록(미발행 포함) | `notices.routes.ts:142` |
| POST | `/admin/notices` | ADMIN | 공지 생성 | `notices.routes.ts:173` |
| PATCH | `/admin/notices/:id` | ADMIN | 공지 수정 | `notices.routes.ts:220` |
| DELETE | `/admin/notices/:id` | ADMIN | 공지 삭제 | `notices.routes.ts:286` |

> 조회(GET)는 MODERATOR, 생성/수정/삭제(변경 계열)는 ADMIN. (같은 파일에 공개용 `GET /notices`·`/notices/pinned`·`/notices/:id`도 함께 정의돼 있다.)

### 6.12 설정 (`admin-settings.routes.ts`) — SUPER_ADMIN/ADMIN 전용 화면

| 메서드 | 경로 | 최소 등급 | 설명 |
|--------|------|-----------|------|
| GET | `/admin/settings/system` | ADMIN | 시스템 설정 조회 (`DEFAULT_SYSTEM_SETTINGS` 반환) |
| PATCH | `/admin/settings/system` | SUPER_ADMIN | 시스템 설정 변경 — **영속 저장소 없음. 메모리 병합 후 반환, 서버 재시작 시 초기화**(`admin-settings.routes.ts:99` 경고 로그) |
| GET | `/admin/settings/accounts` | SUPER_ADMIN | 어드민 계정 목록 |
| POST | `/admin/settings/accounts` | SUPER_ADMIN | 어드민 계정 생성 |
| PATCH | `/admin/settings/accounts/:id` | SUPER_ADMIN | 어드민 계정 수정 |
| DELETE | `/admin/settings/accounts/:id` | SUPER_ADMIN | 어드민 계정 삭제 |

버전 체크 로그(`/settings/version-logs`) 화면의 서버 엔드포인트는 settings 라우트 파일이 아닌 `server/src/modules/version/version.routes.ts`에 있다:

| 메서드 | 경로 | 최소 등급 | 설명 | 근거 |
|--------|------|-----------|------|------|
| GET | `/admin/version-check-logs` | ADMIN | 버전 체크 로그 목록(platform/userId/hasLocation 필터, IP→지역 포함) | `version.routes.ts:461` |

> 같은 파일에 어드민 버전 관리(`GET /admin/app-versions`, `PATCH /admin/app-versions/:id`, 둘 다 ADMIN)와 공개용 `GET /app-version`도 정의돼 있다.

---

## 7. 알려진 불일치 / 주의 사항 (코드 기준)

1. **블라인드 ≠ 별도 상태**: 게시글/댓글 블라인드는 `isDeleted=true`로 저장되어 소프트 삭제와 동일하다. 프론트 `isBlinded` 필드는 서버가 채우지 않는다(4장).
2. **시스템 설정 비영속**: `PATCH /admin/settings/system`은 DB에 저장하지 않고 메모리 병합값만 반환한다(6.12).
3. **대시보드 엔드포인트 이원화**: 구버전 `/admin/dashboard`(ADMIN)와 신버전 `/admin/dashboard/metrics`(MODERATOR)가 공존한다(5.1).
4. **이의 신청 목록 중복**: `GET /admin/games/disputed`(admin.routes)와 `GET /admin/games/disputes`(games-ext) 두 경로가 존재한다(6.4).
5. **어드민 계정 체계 이원화 (불일치 아님, 목적이 다른 설계)**: 두 경로는 서로 다른 테이블·용도를 의도적으로 분리한 것이다.
   - `POST /admin/users/:id/grant-admin` (SUPER_ADMIN, `admin.routes.ts:331`): **기존 앱 유저(`users`)에 어드민 역할을 부여**하는 경로. `AdminProfile` 테이블에 `userId`+`role` 레코드를 upsert한다(`admin.service.ts:389~403`). 즉 일반 유저 계정을 그대로 두고 권한만 얹는 방식이다.
   - `/admin/settings/accounts` 계열 (SUPER_ADMIN, 6.12): **앱 유저와 무관한 독립 어드민 계정(`admin_accounts`)을 직접 생성·관리**하는 경로. 어드민 로그인 인증(`POST /admin/auth/login`)이 조회하는 테이블이 바로 이 `admin_accounts`다(2장).
   - 정리: `admin_accounts`는 어드민 패널 로그인 자격증명의 단일 출처이고, `grant-admin`/`AdminProfile`은 앱 유저에게 어드민 역할을 매핑하는 별도 트랙이다. 두 경로 모두 SUPER_ADMIN 전용으로, 어느 쪽도 다른 쪽을 대체하는 중복이 아니다.
