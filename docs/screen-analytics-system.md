# 사용자 화면 행동 분석 시스템

앱 사용자가 어떤 화면을 거쳐 가는지, 매칭 요청 페이지까지 도달하는지 등을 추적·분석하기 위한 시스템.

## 1. 데이터 흐름

```
┌─────────────────────┐
│ Flutter 앱           │
│ (GoRouter 리스너)    │
└──────────┬──────────┘
           │ fire-and-forget
           │ POST /v1/screen-views
           ▼
┌─────────────────────┐
│ Fastify API          │
│ /screen-views        │
└────┬────────────┬────┘
     │            │
     ▼            ▼
┌─────────┐  ┌─────────────┐
│ Redis    │  │ PostgreSQL  │
│ 일별 집계 │  │ raw 이벤트   │
└─────────┘  └─────────────┘
           │
           ▼
┌─────────────────────┐
│ Admin: 사용자 행동    │
│ 분석 페이지           │
└─────────────────────┘
```

- **수집**: 앱에서 화면 진입 시 라우트 경로를 정규화된 `screen_name`으로 변환하여 서버 전송
- **저장**:
  - **Redis** — `pv:{date}` HASH로 페이지별 카운트, `pv:uu:{date}:{screen}` SET으로 고유 사용자 (TTL 90일)
  - **Postgres** — `screen_view_logs` 테이블에 raw 이벤트 전체 저장 (사용자 단위 분석 가능)
- **분석**: 어드민 페이지에서 페이지별 PV/UV 순위 + 매칭 요청 퍼널 시각화

## 2. screen_name 매핑

앱 라우트(예: `/teams/abc-123/match/request`)를 정규화된 `screen_name`(예: `team_match_request_create`)으로 변환한다.

매핑 정의 위치: `app/lib/core/analytics/screen_analytics_service.dart` `normalize()` 함수.

| 라우트 패턴 | screen_name | 비고 |
|---|---|---|
| `/home` | `home` | |
| `/home/quick-match` | `quick_match` | 매칭 요청 화면 |
| `/matches` | `match_list` | |
| `/matches/create` | `match_request_create` | 매칭 요청 화면 |
| `/matches/requests` | `match_request_list` | |
| `/matches/:id` | `match_detail` | |
| `/matches/:id/accept` | `match_accept` | |
| `/chats` | `chat_list` | |
| `/chats/:id` | `chat_room` | |
| `/map` | `map` | |
| `/map/ranking/:id` | `pin_ranking` | |
| `/map/my-ranking` | `my_ranking` | |
| `/profile` | `profile` | |
| `/profile/edit` | `profile_edit` | |
| `/profile/sports` | `sports_profile` | |
| `/profile/notifications` | `notification_list` | |
| `/profile/settings` | `settings` | |
| `/profile/settings/notifications` | `notification_settings` | |
| `/profile/inquiry` | `inquiry` | |
| `/teams` | `team_list` | |
| `/teams/create` | `team_create` | |
| `/teams/nearby` | `nearby_teams` | |
| `/teams/:id` | `team_detail` | |
| `/teams/:id/match/request` | `team_match_request_create` | 매칭 요청 화면 |
| `/teams/:id/matches` | `team_match_list` | |
| `/teams/:id/manage` | `team_manage` | |
| `/teams/:id/board` | `team_board` | |
| `/pins/:id/board` | `pin_board` | |
| `/pins/:id/posts/:id` | `post_detail` | |
| `/pins/:id/posts/create` | `post_create` | |
| `/notices` | `notices` | |
| `/disputes` | `disputes` | |
| `/open-rooms` | `open_rooms` | |
| `/open-rooms/:id` | `open_room_detail` | |
| `/login`, `/email-login`, `/onboarding` 등 | `login`, `email_login`, `onboarding` | 인증 단계 |
| `/setup/profile`, `/setup/sport-profile` 등 | `setup_profile`, `setup_sport_profile` | 가입 온보딩 |

**새 화면 추가 절차**:
1. `app/lib/core/analytics/screen_analytics_service.dart`의 `normalize()`에 라우트 → `screen_name` 매핑 추가
2. 매칭 요청 화면이면 `server/src/modules/admin/admin-screen-analytics.routes.ts`의 `MATCH_REQUEST_SCREENS` 배열에도 추가
3. 이 문서의 표 갱신

## 3. DB 스키마

### `screen_view_logs` 테이블

`server/src/entities/screen-view-log.entity.ts`로 정의되며 TypeORM `synchronize: true`로 자동 생성된다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid nullable | 인증된 사용자만 기록 (게스트는 NULL) |
| `screen_name` | varchar(64) | 정규화된 화면 식별자 |
| `route_path` | varchar(255) | 실제 라우트 경로 (동적 ID 포함) |
| `referrer_screen` | varchar(64) nullable | 직전 화면 |
| `session_id` | varchar(64) nullable | 같은 세션 묶음 (앱 실행 시 생성) |
| `platform` | varchar(16) | `ios` \| `android` |
| `app_version` | varchar(32) nullable | |
| `created_at` | timestamptz | |

인덱스:
- `(created_at)` — 날짜 범위 스캔
- `(screen_name, created_at)` — 화면별 집계
- `(user_id, created_at)` — 사용자별 행동 추적

## 4. Redis 키

| 키 | 타입 | 내용 | TTL |
|---|---|---|---|
| `pv:{YYYY-MM-DD}` | HASH | `screen → PV count` | 90일 |
| `pv:uu:{YYYY-MM-DD}:{screen}` | SET | userId 집합 (인증된 경우만) | 90일 |

날짜는 KST 기준.

## 5. API 명세

### `POST /v1/screen-views` — 화면 진입 로그 수집

인증 옵셔널 (게스트도 수집). 앱이 화면 이동 시 fire-and-forget으로 호출.

**요청 body**:
```json
{
  "screen": "match_request_create",
  "route": "/matches/create",
  "referrer": "home",
  "sessionId": "1717023456789",
  "platform": "ios",
  "appVersion": "1.3.19"
}
```

**응답**: `{ "success": true }` (실패해도 200 — fire-and-forget 보장)

### `GET /v1/admin/analytics/screen-views?days=7|30|90` — 화면별 PV/UV

응답:
```json
{
  "success": true,
  "data": {
    "periodDays": 30,
    "ranking": [
      { "screen": "home", "pv": 12340, "uv": 832 },
      ...
    ],
    "topScreens": ["home", "map", "match_list", "profile", "quick_match"],
    "dailyTrend": [
      { "date": "05/01", "home": 421, "map": 180, ... },
      ...
    ]
  }
}
```

### `GET /v1/admin/analytics/funnel?days=7|30|90` — 매칭 요청 퍼널

응답:
```json
{
  "success": true,
  "data": {
    "periodDays": 30,
    "matchRequestScreens": ["quick_match", "match_request_create", "team_match_request_create"],
    "steps": [
      { "key": "app_users",             "label": "앱 사용 유저",      "uu": 1240 },
      { "key": "match_request_screen",  "label": "매칭 요청 화면 도달", "uu":  410, "conversionRate": 0.331 },
      { "key": "match_request_created", "label": "매칭 요청 생성",     "uu":  187, "conversionRate": 0.456 }
    ]
  }
}
```

- `uu` — 기간 내 distinct user count
- `conversionRate` — 직전 단계 UU 대비 비율
- `app_users` — `screen_view_logs`에 `user_id IS NOT NULL`인 유저
- `match_request_created` — `match_requests` + `team_match_requests` 테이블의 distinct `requester_id`

## 6. 어드민 UI

`admin.pins.kr → 사용자 행동 분석` 메뉴.

- **매칭 요청 퍼널 카드** — 단계별 UU 막대 + 전환율 태그
- **페이지별 방문 순위 테이블** — PV/UV 정렬 가능
- **상위 5개 페이지 일별 추이 차트** — 라인 차트

기간 셀렉터로 7/30/90일 전환.

## 7. 운영 가이드

### 새 라우트가 추가됐을 때
1. `screen_analytics_service.dart`의 `normalize()`에 매핑 추가 (안 하면 해당 화면 로그가 수집되지 않음)
2. 앱 재배포

### 매칭 요청 퍼널 정의 변경
- `server/src/modules/admin/admin-screen-analytics.routes.ts`의 `MATCH_REQUEST_SCREENS` 수정
- 서버 재배포 (`bash server/deploy.sh`)

### raw 로그 보관 기간
Postgres `screen_view_logs`는 자동 삭제 없음. 누적량 모니터링 필요. 90일 이상 데이터 정리는 추후 cron job으로 추가 검토.

Redis 키는 자동 TTL(90일)로 만료된다.

### 데이터가 안 쌓일 때 점검
1. 앱이 최신 버전(`ScreenAnalyticsService` 포함)인지
2. `POST /v1/screen-views`가 200 반환하는지 — `curl https://api.pins.kr/v1/screen-views ...`
3. Redis `pv:{today}` HASH가 갱신되는지 — `redis-cli HGETALL pv:2026-05-30`
4. Postgres `screen_view_logs` 최근 row 확인

### 빠른 분석은 슬래시 스킬
`/analyze-user-behavior` 명령으로 운영 DB에 직접 쿼리하여 페이지 순위·퍼널·시간대 분포 등을 즉시 받아볼 수 있다. 자세한 사용법은 `.claude/commands/analyze-user-behavior.md` 참조.

## 8. 관련 파일

- 서버
  - `server/src/entities/screen-view-log.entity.ts`
  - `server/src/modules/analytics/screen-view.routes.ts`
  - `server/src/modules/admin/admin-screen-analytics.routes.ts`
- 앱
  - `app/lib/core/analytics/screen_analytics_service.dart`
  - `app/lib/config/router.dart` (routerDelegate 리스너)
- 어드민
  - `admin/src/api/screenAnalytics.api.ts`
  - `admin/src/hooks/useScreenAnalytics.ts`
  - `admin/src/pages/screen-analytics/ScreenAnalyticsPage.tsx`
