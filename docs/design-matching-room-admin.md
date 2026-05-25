# 매칭 룸(오픈 매칭) 어드민 설계서

> 작성일: 2026-05-23
> 버전: **v1.0**
> 대상 릴리즈: **1.3.11-admin** (본체 1.3.11 배포 후 1주 이내)
> 연관 문서: [`docs/design-matching-room.md`](design-matching-room.md) (v2.1)

---

## 1. 개요 및 범위

### 1.1 이 문서의 위치

본 문서는 `design-matching-room.md` v2.1 §10 "어드민 영향 범위"를 **확장하는 별도 어드민 설계서**다. v2.1 §10.2는 다음과 같이 기록하고 있다.

> "초기 버전에서는 신규 화면 불필요. 다음 조건 발생 시 재검토: 일 평균 활성 룸 50개 이상 / 신고 건수 중 OPEN_ROOM 관련이 10% 이상"

본 문서는 그 임계치 도달 여부와 무관하게 **운영 안전망을 선제 구축**하기 위한 설계다. 임계치 미달 상태에서도 어드민이 신고·분쟁·채팅 로그를 처리할 수 있어야 한다. 임계치 도달은 "전면 재검토" 타이밍이 아니라 "이미 운영 중인 어드민 도구를 고도화하는 타이밍"으로 재정의한다.

### 1.2 범위

- **포함**: 신고 큐 컨텍스트 확장, 매칭 룸 목록 신규 페이지, 매칭 룸 상세 신규 페이지, 대시보드 KPI 위젯, 어드민 백엔드 API, 운영 시나리오, 감사 로그
- **제외**: 앱(Flutter) 변경 없음. 기존 1:1 매칭·팀 매칭 어드민 화면 변경 없음.

### 1.3 기존 어드민 시스템 현황 요약

| 구분 | 내용 |
|------|------|
| 프론트엔드 | React + Ant Design Pro, `admin/src/` |
| 라우팅 | `react-router-dom`, `ROUTES` 상수 (`admin/src/config/routes.ts`) |
| 인증 | JWT Bearer, `fastify.authenticate` + `requireAdmin(role)` 미들웨어 |
| 역할 체계 | `MODERATOR` → `ADMIN` → `SUPER_ADMIN` (순서로 권한 확대) |
| 메뉴 구조 | `AdminLayout.tsx` `buildMenuItems()` 함수로 중앙 관리 |
| 신고 처리 | `ReportListPage.tsx` — 상태·타입 필터, Drawer 처리 |
| 차트 라이브러리 | Recharts (`LineChart`, `BarChart`, `Cell`) |
| 지도 | `react-naver-maps` (StatisticsPage 히트맵에서 사용 중) |
| 서버 어드민 모듈 | `server/src/modules/admin/` — 역할별 라우트 분리 |

---

## 2. 어드민 신규 페이지 및 기존 페이지 확장 내역

### A. 신고 큐 — 매칭 룸 컨텍스트 표시 (기존 페이지 확장)

#### 현황

`ReportListPage.tsx`는 `reports` 테이블을 조회한다. v2.1 §6.6에 따라 매칭 룸 내 신고는 기존 `POST /reports` API를 재사용하며 `description` 필드 앞에 방 ID가 자동 prefix된다 (`[ROOM:방ID] 신고 내용` 형식).

#### 확장 내용

**컬럼 추가 — 발생 컨텍스트**

현재 `targetType` 컬럼이 USER/POST/COMMENT/GAME_RESULT/CHAT으로만 분류된다. 신고가 "어디서" 발생했는지(매칭 룸 / 1:1 매칭 / 게시판 등)를 별도 컬럼으로 표시한다.

```typescript
// description에서 방 ID prefix 파싱
function parseRoomContext(description: string | null): { roomId: string | null; text: string } {
  if (!description) return { roomId: null, text: '' };
  const match = description.match(/^\[ROOM:([^\]]+)\]\s*/);
  if (match) return { roomId: match[1], text: description.slice(match[0].length) };
  return { roomId: null, text: description };
}
```

신고 목록 테이블에 추가할 컬럼:

| 컬럼명 | 설명 |
|--------|------|
| 발생 컨텍스트 | description prefix 파싱 결과: "매칭 룸 / 1:1 매칭 / 게시판 / 기타" |
| 방 ID 링크 | 파싱된 roomId가 있으면 클릭 가능한 링크로 표시 → 매칭 룸 상세 페이지로 이동 |

**신고 Drawer 확장**

상세 Drawer의 "상세 설명" 항목에서 방 ID prefix를 파싱하여:
- 방 ID가 있으면 "발생 위치: 매칭 룸 [방ID 클릭 가능 링크]"를 별도 행으로 노출
- 신고 본문은 prefix를 제거한 순수 텍스트로 표시

**`ReportTargetType` 확장**

클라이언트에서 `description`으로 컨텍스트를 구분하는 현재 방식 외에, 향후 `targetType: 'OPEN_ROOM_MEMBER'` 추가 시 어드민 필터에 항목 추가 (현 시점은 description 파싱 방식으로 충분).

`admin/src/config/constants.ts`의 `REPORT_TARGET_TYPE_CONFIG`:

```typescript
// 기존 항목 유지, OPEN_ROOM_MEMBER 항목 준비 (미사용 상태로 추가)
OPEN_ROOM_MEMBER: { label: '매칭 룸 내 유저' },
```

---

### B. 매칭 룸 목록 페이지 (신규)

**경로**: `/open-rooms`
**컴포넌트**: `admin/src/pages/open-rooms/OpenRoomListPage.tsx`
**메뉴 위치**: "커뮤니티" 그룹 → "매칭 룸" 항목으로 추가

#### 목적

`open_rooms` 테이블 전수 조회. 신고·분쟁 발생 시 방 ID 기반 역추적 진입점. 비정상 방(장기 OPEN, 이상 강퇴율 등) 탐지.

#### 필터

| 필터 | 종류 | 옵션 |
|------|------|------|
| 상태 | Select | OPEN / CLOSED / ENDED / CANCELLED |
| 종목 | Select | OPEN_ROOM_SPORTS 11개 종목 |
| 방장 검색 | Input | 닉네임 또는 유저 ID |
| 기간 | RangePicker | 생성일(`created_at`) 범위 |

#### 테이블 컬럼

| # | 컬럼 | 비고 |
|---|------|------|
| 1 | 방 ID | 8자리 truncate + 복사 버튼 |
| 2 | 방 제목 | `title` (없으면 종목명으로 표시) |
| 3 | 종목 | `SPORT_TYPE_CONFIG` 라벨 |
| 4 | 방장 | 닉네임 + 유저 상세 링크 |
| 5 | 장소 | `venue_name` |
| 6 | 좌표 | `(lat, lng)` — 지도 아이콘 클릭 시 네이버 지도 새 탭 |
| 7 | 경기 일시 | `scheduled_at` |
| 8 | 정원 | `current_members / max_members` |
| 9 | 상태 | `Tag` 색상: OPEN=green / CLOSED=orange / ENDED=default / CANCELLED=red |
| 10 | 종료 사유 | `closed_reason` (FULL / SCHEDULED / null) |
| 11 | 생성일 | `created_at` |
| 12 | 종료일 | `ended_at` |

#### 행 액션

- 행 클릭 → 매칭 룸 상세 페이지(`/open-rooms/:id`)로 이동

#### 페이지네이션

기본 20건, 페이지 번호 방식 (기존 `ReportListPage` 패턴과 동일).

---

### C. 매칭 룸 상세 페이지 (신규)

**경로**: `/open-rooms/:id`
**컴포넌트**: `admin/src/pages/open-rooms/OpenRoomDetailPage.tsx`

페이지 레이아웃은 `UserDetailPage.tsx`와 유사한 탭 구조를 취한다.

#### C-1. 방 기본 정보 섹션

`Descriptions` 컴포넌트로 방 전체 필드 표시:

| 필드 | 표시 형식 |
|------|----------|
| 방 ID | monospace + 복사 버튼 |
| 방 제목 / 소개 | 원문 그대로 |
| 종목 | 라벨 + 아이콘 |
| 방장 | 닉네임 + 유저 상세 링크 |
| 장소 | `venue_name` + 좌표 (네이버 지도 링크) |
| 경기 일시 | `scheduled_at` |
| 정원 | `current_members / max_members` |
| 상태 | `Tag` |
| `closed_reason` | 있을 경우 표시 |
| `ended_at` | 있을 경우 표시 |
| 생성일 | `created_at` |

#### C-2. 참여자 탭

활성 참여자와 퇴장·강퇴 이력을 포함한 전체 `open_room_members` 레코드 표시.

| 컬럼 | 비고 |
|------|------|
| 닉네임 | 유저 상세 링크 |
| 상태 | 활성 / 자발 퇴장 / 강퇴 (Tag 색상 구분) |
| `joined_at` | |
| `left_at` | 자발 퇴장 시각 |
| `kicked_at` | 강퇴 시각 |
| `kick_reason` | RULE_VIOLATION / NO_SHOW_INTENT / OTHER (강퇴자만) |
| 어드민 액션 | 강퇴 사유 정정 버튼 (강퇴자만, ADMIN 이상) |

**강퇴 사유 정정**: 간헐적 운영 케이스(방장 오조작 등)를 위해 어드민이 `kick_reason`을 수정할 수 있다. 수정 시 `admin_action_logs`에 기록 필수.

#### C-3. 채팅 메시지 탭

- `GET /admin/open-rooms/:id/messages` API로 페이지네이션 조회 (기본 50건)
- 발신자 닉네임 + 내용 + 발송 시각 표시
- `is_deleted = true` 메시지는 "[삭제된 메시지]"로 표시
- ENDED 상태 룸은 종료 후 90일간 조회 가능 (v2.1 §14 정책)
- 개별 메시지 삭제 버튼: `is_deleted = true` 처리 (ADMIN 이상), `admin_action_logs` 기록 필수

#### C-4. 신고·차단 이력 탭

해당 방에서 발생한 신고·차단 이력:

| 항목 | 출처 |
|------|------|
| 신고 목록 | `reports.description` LIKE `[ROOM:<id>]%` 필터 |
| 차단 목록 | 해당 방 참여자 간 `user_blocks` 조회 (joined_at~ended_at 기간 내 생성된 레코드) |
| 표시 필드 | 신고자↔대상, 신고 사유, 접수일, 처리 상태 |

#### C-5. 매너 평가 탭

해당 룸(`manner_ratings.open_room_id = :id`)의 평가 현황:

| 지표 | 계산 방식 |
|------|----------|
| 제출 가능 대상 수 | ENDED 룸의 참여자 수 × (참여자 수 - 1) |
| 실제 제출 수 | `manner_ratings` 레코드 수 |
| 제출률 | 실제 / 가능 × 100% |
| 평균 점수 | `AVG(score)` |
| 상세 목록 | 평가자 → 피평가자, 점수, 제출 시각 |

#### C-6. 어드민 액션 버튼

상세 페이지 우상단 또는 페이지 하단 액션 영역에 배치. 각 액션은 `ConfirmAction` 공통 컴포넌트(이미 존재: `admin/src/components/ConfirmAction.tsx`) 경유 확인 다이얼로그를 거친다.

| 액션 | 조건 | 최소 권한 | API |
|------|------|----------|-----|
| 강제 종료 | OPEN 또는 CLOSED 상태 | ADMIN | `POST /admin/open-rooms/:id/force-end` |
| 강제 취소 | OPEN 또는 CLOSED 상태 | ADMIN | `POST /admin/open-rooms/:id/force-cancel` |
| 채팅 메시지 삭제 | 메시지별 버튼 (채팅 탭) | ADMIN | `DELETE /admin/open-rooms/:id/messages/:msgId` |
| 강퇴 사유 정정 | 강퇴된 멤버별 버튼 (참여자 탭) | ADMIN | `PATCH /admin/open-rooms/:id/members/:userId/kick-reason` |

**강제 종료 vs 강제 취소 구분**:

| 구분 | 상태 전이 | 참여자 푸시 알림 |
|------|----------|----------------|
| 강제 종료 | `status → ENDED` | "관리자에 의해 경기가 종료되었습니다" (일반 종료와 구분 표시 권장) |
| 강제 취소 | `status → CANCELLED` | "관리자에 의해 방이 취소되었습니다" |

---

### D. KPI 대시보드 위젯 (기존 페이지 확장)

v2.1 §14에서 정의한 KPI 7종을 `DashboardPage.tsx`에 카드 묶음으로 추가한다.

**위치**: 기존 "오늘의 지표" 영역 아래, `<Divider />` 이후 새 섹션 "매칭 룸 현황".

#### 위젯 구성

| 위젯 | 차트 종류 | API 파라미터 |
|------|----------|-------------|
| 일 활성 룸 수 (OPEN/CLOSED/ENDED 합산) | LineChart, 최근 14일 시계열 | `GET /admin/open-rooms/kpi?metric=daily_active` |
| 종목별 평균 참여 인원 | BarChart, 종목별 묶음 | `GET /admin/open-rooms/kpi?metric=avg_members_by_sport` |
| 평균 지속 시간 (분) | StatCard (숫자) | `GET /admin/open-rooms/kpi?metric=avg_duration` |
| 매너 평가 제출률 | StatCard (%) | `GET /admin/open-rooms/kpi?metric=manner_submit_rate` |
| 강퇴율 (룸당 평균 강퇴 횟수) | StatCard (소수점 2자리) | `GET /admin/open-rooms/kpi?metric=kick_rate` |
| 신고 발생률 (매칭 룸 관련 신고 비율) | StatCard (%) | `GET /admin/open-rooms/kpi?metric=report_rate` |
| 차단 발생률 | StatCard (%) | `GET /admin/open-rooms/kpi?metric=block_rate` |

`StatCard` 컴포넌트는 `admin/src/components/StatCard.tsx`에 이미 존재. 재사용한다.

임계치 임박 경고: 일 활성 룸이 40개 이상이거나 신고 비율이 8% 이상이면 해당 카드에 `warning` 색상 표시.

#### 집계 방식 (AD-10 확정: 배치 집계 테이블)

**신규 테이블**: `open_room_kpi_daily`

```sql
CREATE TABLE open_room_kpi_daily (
  date                  DATE PRIMARY KEY,                  -- 집계 기준일 (KST)
  daily_active          INT NOT NULL DEFAULT 0,            -- 해당 일 OPEN/CLOSED/ENDED 상태 건수
  avg_members_total     NUMERIC(5,2) NOT NULL DEFAULT 0,   -- 종료된 룸의 평균 참여 인원
  avg_duration_minutes  INT NOT NULL DEFAULT 0,            -- 종료된 룸 평균 지속 시간
  manner_submit_rate    NUMERIC(5,2) NOT NULL DEFAULT 0,   -- 평가 제출률 (%)
  kick_rate             NUMERIC(5,2) NOT NULL DEFAULT 0,   -- 룸당 평균 강퇴 횟수
  report_rate           NUMERIC(5,2) NOT NULL DEFAULT 0,   -- 매칭 룸 관련 신고 비율 (%)
  block_rate            NUMERIC(5,2) NOT NULL DEFAULT 0,   -- 차단 발생률 (%)
  -- 종목별 평균 참여 인원 (JSONB: { GOLF: 3.2, TENNIS: 2.4, ... })
  avg_members_by_sport  JSONB NOT NULL DEFAULT '{}',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**집계 cron 작업**: BullMQ Repeatable Job 신설.

| 항목 | 값 |
|------|-----|
| 작업 이름 | `OPEN_ROOM_KPI_DAILY_AGGREGATE` |
| 실행 주기 | KST 매일 00:30 (직전일 데이터 집계) |
| 위치 | `server/src/workers/open-room-kpi.worker.ts` (신규) |
| 동작 | 직전 일자(KST 00:00 ~ 23:59:59) 기준으로 7개 지표 계산 → `open_room_kpi_daily` UPSERT |
| 재실행 | 동일 일자 재실행 시 ON CONFLICT 로 덮어쓰기 (멱등) |

**최초 백필**: 본 기능 출시 시점에 과거 데이터가 없으므로 출시일부터 자연 누적. 향후 누락 일자는 어드민 수동 트리거(`POST /admin/open-rooms/kpi/backfill?date=YYYY-MM-DD`)로 보충 가능.

**KPI API 응답 출처**: `GET /admin/open-rooms/kpi?metric=...` 는 모두 `open_room_kpi_daily` 테이블 조회. 실시간 쿼리는 사용하지 않음.

---

## 3. 데이터 API

### 3.1 신규 어드민 라우트 파일

`server/src/modules/admin/admin-open-rooms.routes.ts` 신규 생성. 기존 라우트 파일 패턴 동일하게 적용.

```typescript
// server/src/modules/admin/admin-open-rooms.routes.ts
export async function adminOpenRoomsRoutes(fastify: FastifyInstance): Promise<void> { ... }
```

`server/src/app.ts` (또는 라우트 등록 파일)에 `adminOpenRoomsRoutes`를 플러그인으로 등록.

### 3.2 엔드포인트 명세

#### 매칭 룸 목록

```
GET /admin/open-rooms
권한: requireAdmin(MODERATOR)
쿼리:
  status?:      'OPEN' | 'CLOSED' | 'ENDED' | 'CANCELLED'
  sportType?:   SportType
  hostSearch?:  string         // 방장 닉네임 또는 유저ID 부분 일치
  dateFrom?:    string         // created_at 범위 시작 (ISO 8601)
  dateTo?:      string         // created_at 범위 종료 (ISO 8601)
  page?:        number         // 기본 1
  pageSize?:    number         // 기본 20

응답 200:
{
  success: true,
  data: {
    items: OpenRoomAdminItem[],
    total: number,
    page: number,
    pageSize: number
  }
}

OpenRoomAdminItem: {
  id, sportType, title, description,
  hostUserId, hostNickname,
  venueName, venueLatitude, venueLongitude,
  scheduledAt, maxMembers, currentMembers,
  status, closedReason, endedAt,
  createdAt, updatedAt
}
```

#### 매칭 룸 상세

```
GET /admin/open-rooms/:id
권한: requireAdmin(MODERATOR)
응답 200: { success: true, data: OpenRoomAdminDetail }

OpenRoomAdminDetail: OpenRoomAdminItem & {
  members: OpenRoomMemberAdminItem[],
  chatRoomId: string | null
}

OpenRoomMemberAdminItem: {
  userId, nickname, profileImageUrl,
  joinedAt, leftAt, kickedAt, kickReason,
  isActive: boolean  // left_at IS NULL AND kicked_at IS NULL
}
```

#### 채팅 메시지 목록

```
GET /admin/open-rooms/:id/messages
권한: requireAdmin(MODERATOR)
쿼리:
  cursor?:  string   // 페이지네이션 커서 (createdAt 기반)
  limit?:   number   // 기본 50, 최대 100

응답 200:
{
  success: true,
  data: {
    messages: AdminChatMessage[],
    cursor: string | null,
    hasMore: boolean
  }
}

AdminChatMessage: {
  id, senderId, senderNickname,
  content, messageType,
  isDeleted, createdAt
}

비고:
  - ENDED 후 90일 이내만 조회 가능 (이후 404 또는 빈 배열 반환)
  - is_deleted=true 메시지도 포함 (내용 "[삭제됨]" 으로 마스킹)
```

#### 신고·차단 이력

```
GET /admin/open-rooms/:id/reports
권한: requireAdmin(MODERATOR)
응답 200:
{
  success: true,
  data: {
    reports: Report[],    // description LIKE '[ROOM:<id>]%' 필터
    blocks: UserBlockItem[]  // 참여자 간 블록 이력 (기간 필터)
  }
}
```

#### 매너 평가 현황

```
GET /admin/open-rooms/:id/manner-ratings
권한: requireAdmin(MODERATOR)
응답 200:
{
  success: true,
  data: {
    submitCount: number,
    maxPossible: number,
    submitRate: number,        // 0~1
    avgScore: number | null,
    ratings: MannerRatingItem[]
  }
}
```

#### 강제 종료

```
POST /admin/open-rooms/:id/force-end
권한: requireAdmin(ADMIN)
요청: { reason?: string, skipMannerRating?: boolean }   // skipMannerRating 기본 true (AD-08)
응답 200: { success: true }
동작:
  1. open_rooms.status → 'ENDED', ended_at = now()
  2. open_rooms.skip_manner_rating = skipMannerRating ?? true   // 매너 평가 프롬프트 발송 차단 플래그
  3. open_room_chat_rooms.status → 'INACTIVE'
  4. OPEN_ROOM_ENDED 소켓 이벤트 전파 (기존 방장 수동 종료와 동일 이벤트)
  5. 참여자 전원 푸시 알림 (제목: "관리자에 의해 경기가 종료되었습니다")
     - skipMannerRating=true 이면 "매너 평가" 안내 문구 제외
  6. admin_action_logs 기록 (action: 'FORCE_END', metadata: { skipMannerRating })
에러:
  - 409 ALREADY_ENDED      이미 ENDED
  - 409 ALREADY_CANCELLED  이미 CANCELLED

비고 (AD-08 확정): 어드민 강제 종료는 규칙 위반 케이스가 다수이므로 매너 평가 프롬프트를 발송하지 않는 것이 디폴트.
   `open_rooms.skip_manner_rating BOOLEAN NOT NULL DEFAULT FALSE` 컬럼을 본체 스키마에 추가해야 함.
   본체 매너 평가 푸시 워커(`OPEN_ROOM_END` 작업)에서 `skip_manner_rating = TRUE` 인 방은 매너 평가 푸시 스킵.
```

#### 강제 취소

```
POST /admin/open-rooms/:id/force-cancel
권한: requireAdmin(ADMIN)
요청: { reason?: string }
응답 200: { success: true }
동작:
  1. open_rooms.status → 'CANCELLED'
  2. 참여자 전원 푸시 알림 (제목: "관리자에 의해 방이 취소되었습니다")
  3. OPEN_ROOM_CANCELLED 소켓 이벤트 전파
  4. admin_action_logs 기록
에러:
  - 409 ALREADY_ENDED
  - 409 ALREADY_CANCELLED
```

#### 채팅 메시지 삭제

```
DELETE /admin/open-rooms/:id/messages/:messageId
권한: requireAdmin(ADMIN)
요청: { reason?: string }
응답 200: { success: true }
동작:
  1. open_room_chat_messages.is_deleted = true
  2. admin_action_logs 기록 (targetType: 'OPEN_ROOM_MESSAGE', targetId: messageId)
에러:
  - 404 MESSAGE_NOT_FOUND
  - 409 ALREADY_DELETED
```

#### 강퇴 사유 정정

```
PATCH /admin/open-rooms/:id/members/:userId/kick-reason
권한: requireAdmin(ADMIN)
요청: { kickReason: KickReason }
응답 200: { success: true }
동작:
  1. open_room_members.kick_reason 업데이트
  2. admin_action_logs 기록 (action: 'AMEND_KICK_REASON', metadata: { from, to })
  3. 강퇴된 유저에게 알림 재발송 없음 (AD-09 확정)
에러:
  - 404 MEMBER_NOT_FOUND
  - 400 NOT_KICKED_MEMBER  해당 멤버가 강퇴 상태 아님

비고 (AD-09 확정): 강퇴 사유는 어드민·통계용 메타데이터이며 앱 UI 표시에는 영향 없음. 정정 알림 재발송은 강퇴자에게 혼란을 줄 수 있어 무음 처리. 추적성은 admin_action_logs 에서 보장.
```

#### KPI 대시보드 데이터 (배치 집계 테이블 조회)

```
GET /admin/open-rooms/kpi
권한: requireAdmin(MODERATOR)
쿼리:
  metric: 'daily_active' | 'avg_members_by_sport' | 'avg_duration'
          | 'manner_submit_rate' | 'kick_rate' | 'report_rate' | 'block_rate'
  days?:  number   // 기간 (기본 14)

집계 방식 (AD-10 확정): `open_room_kpi_daily` 배치 집계 테이블 조회.
   실시간 쿼리 아님. 누락 일자는 0 또는 직전 값 holding 응답.

응답 200:
{
  success: true,
  data: {
    metric: string,
    // metric별 응답 구조 다름 (아래 참고)
  }
}

// daily_active: { series: Array<{ date: string, count: number }> }
// avg_members_by_sport: { series: Array<{ sport: string, avgMembers: number }> }
// avg_duration: { value: number }   // 단위: 분
// manner_submit_rate: { value: number }  // 0~1
// kick_rate: { value: number }
// report_rate: { value: number }    // 전체 신고 대비 OPEN_ROOM 신고 비율
// block_rate: { value: number }
```

---

## 4. 운영 시나리오

### 4.1 신고 접수 → 방 상세 역추적 → 조치 결정

```
1. 어드민이 [신고 처리] 메뉴 진입
2. 신고 목록에서 "발생 컨텍스트: 매칭 룸" 컬럼 확인
3. 방 ID 링크 클릭 → [매칭 룸 상세 /open-rooms/:id] 진입
4. [채팅 메시지 탭] → 신고 발생 시각 전후 메시지 열람
5. [신고·차단 이력 탭] → reporter↔target 관계 전체 이력 확인
6. [참여자 탭] → 해당 유저의 joined_at/left_at 등 행동 이력 파악
7. 판단:
   a. 메시지 단독 삭제 → [채팅 탭] 삭제 버튼
   b. 방 전체 문제 → 강제 종료 또는 강제 취소 버튼
   c. 신고 처리만 → [신고 처리] 메뉴로 돌아가 RESOLVED/DISMISSED 처리
8. 모든 액션 admin_action_logs 자동 기록
```

### 4.2 분쟁 발생 시 채팅 로그 활용 절차

```
1. 분쟁 접수 (신고 또는 직접 문의)
2. 방 ID 확인 → [매칭 룸 목록]에서 검색 또는 신고 컨텍스트 파싱으로 바로 진입
3. [채팅 메시지 탭] → cursor 페이지네이션으로 전체 메시지 열람
   - ENDED 상태 룸: 종료 후 90일 이내에 한해 열람 가능
   - 90일 초과: 아카이브 배치로 분리 저장된 데이터는 별도 조회 절차 필요 (v1 미구현)
4. 증거 확보 필요 시: 메시지 목록 CSV 내보내기 (선택 기능, v1 미포함)
5. 판단 근거를 [신고 처리] Drawer의 "처리 메모"에 기록
```

### 4.3 어드민이 직접 방을 종료하는 경우

```
상황 예시:
  - 방장이 장기간 미응답 상태로 OPEN 방치 (scheduled_at +1h 자동 종료 이전)
  - 채팅 내 불법 컨텐츠 발견, 즉시 종료 필요
  - 운영 사유(서버 점검 등)로 다수 방 강제 종료

절차:
1. [매칭 룸 상세] → 강제 종료 또는 강제 취소 버튼 클릭
2. ConfirmAction 다이얼로그 (사유 입력 권장 — 감사 로그에 저장)
3. 서버에서:
   a. 상태 전이 처리
   b. OPEN_ROOM_ENDED / OPEN_ROOM_CANCELLED 소켓 이벤트 전파
   c. 참여자 전원 푸시 알림 (일반 종료와 다른 알림 문구 사용)
4. 알림 문구 구분:
   - 일반 종료 (방장 수동 / 자동): "경기가 종료되었습니다"
   - 어드민 강제 종료: "관리자에 의해 경기가 종료되었습니다"
   - 어드민 강제 취소: "관리자에 의해 방이 취소되었습니다"
```

---

## 5. 권한 및 감사

### 5.1 어드민 액션별 최소 권한

| 액션 | 최소 권한 | 근거 |
|------|----------|------|
| 매칭 룸 목록 조회 | MODERATOR | 신고 처리를 위한 기본 열람 |
| 매칭 룸 상세 조회 | MODERATOR | |
| 채팅 메시지 열람 | MODERATOR | 신고 검토를 위한 읽기 전용 |
| 신고·차단 이력 조회 | MODERATOR | |
| 매너 평가 조회 | MODERATOR | |
| KPI 대시보드 조회 | MODERATOR | |
| 강제 종료 | ADMIN | 방 상태 변경은 강한 권한 |
| 강제 취소 | ADMIN | |
| 채팅 메시지 삭제 | ADMIN | 콘텐츠 영구 삭제 |
| 강퇴 사유 정정 | ADMIN | 데이터 수정 |

### 5.2 `admin_action_logs` 테이블

기존 어드민 코드베이스에서 별도 `admin_action_logs` 테이블이 존재하지 않는 경우 신규 정의한다.

```sql
-- admin_action_logs 가 없을 경우 신규 생성
CREATE TABLE IF NOT EXISTS admin_action_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id      UUID NOT NULL REFERENCES admin_accounts(id),
  action        VARCHAR(80) NOT NULL,   -- 예: 'FORCE_END_OPEN_ROOM', 'DELETE_CHAT_MESSAGE'
  target_type   VARCHAR(40) NOT NULL,   -- 예: 'OPEN_ROOM', 'OPEN_ROOM_MESSAGE', 'OPEN_ROOM_MEMBER'
  target_id     UUID NOT NULL,
  note          TEXT,                   -- 어드민이 입력한 처리 메모
  payload       JSONB NOT NULL DEFAULT '{}',  -- 변경 전후 값 등 추가 컨텍스트
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_admin_action_logs_target ON admin_action_logs(target_type, target_id);
CREATE INDEX idx_admin_action_logs_admin  ON admin_action_logs(admin_id);
CREATE INDEX idx_admin_action_logs_created ON admin_action_logs(created_at DESC);
```

`action` 값 목록 (매칭 룸 관련):

| action 값 | 설명 |
|----------|------|
| `FORCE_END_OPEN_ROOM` | 어드민 강제 종료 |
| `FORCE_CANCEL_OPEN_ROOM` | 어드민 강제 취소 |
| `DELETE_OPEN_ROOM_MESSAGE` | 채팅 메시지 삭제 |
| `UPDATE_KICK_REASON` | 강퇴 사유 정정 |

### 5.3 감사 로그 조회

초기 버전에서는 별도 UI 없이 DB 직접 조회. ADMIN 이상 권한자가 `admin_action_logs`를 조회할 수 있는 페이지는 v2 이후 추가.

---

## 6. 프론트엔드 구현 가이드

### 6.1 신규 파일

```
admin/src/
├── api/
│   └── open-rooms.api.ts          (신규)
├── hooks/
│   └── useOpenRooms.ts            (신규)
├── pages/
│   └── open-rooms/
│       ├── OpenRoomListPage.tsx   (신규)
│       └── OpenRoomDetailPage.tsx (신규)
└── types/
    └── open-room.ts               (신규)
```

### 6.2 기존 파일 변경 범위

| 파일 | 변경 내용 |
|------|----------|
| `admin/src/config/routes.ts` | `OPEN_ROOMS: '/open-rooms'`, `OPEN_ROOM_DETAIL: '/open-rooms/:id'` 추가 |
| `admin/src/config/constants.ts` | `OPEN_ROOM_STATUS_CONFIG`, `OPEN_ROOM_SPORTS_CONFIG`, `KICK_REASON_CONFIG` 추가. `REPORT_TARGET_TYPE_CONFIG`에 `OPEN_ROOM_MEMBER` 준비 항목 추가 |
| `admin/src/layouts/AdminLayout.tsx` | `buildMenuItems()`의 `community-group` 자식 항목에 "매칭 룸" 메뉴 추가 |
| `admin/src/App.tsx` | `/open-rooms`, `/open-rooms/:id` 라우트 등록 |
| `admin/src/pages/reports/ReportListPage.tsx` | "발생 컨텍스트" 컬럼 추가, description prefix 파싱, Drawer 확장 |
| `admin/src/pages/dashboard/DashboardPage.tsx` | "매칭 룸 현황" KPI 섹션 추가 |

### 6.3 `OPEN_ROOM_STATUS_CONFIG` 예시

```typescript
// admin/src/config/constants.ts 추가
export const OPEN_ROOM_STATUS_CONFIG = {
  OPEN:      { label: '모집중',   color: 'green' },
  CLOSED:    { label: '마감',     color: 'orange' },
  ENDED:     { label: '종료',     color: 'default' },
  CANCELLED: { label: '취소',     color: 'red' },
} as const;

export const KICK_REASON_CONFIG = {
  RULE_VIOLATION: { label: '규칙 위반' },
  NO_SHOW_INTENT: { label: '노쇼 의도' },
  OTHER:          { label: '기타' },
} as const;
```

### 6.4 메뉴 추가 위치 (`AdminLayout.tsx`)

```typescript
// community-group 자식 배열에 추가 (핀 관리 아래)
{ key: ROUTES.OPEN_ROOMS, icon: <CalendarOutlined />, label: '매칭 룸' },
```

`CalendarOutlined` 또는 `TeamOutlined`(이미 임포트됨) 아이콘 사용 권장.

---

## 7. 마이그레이션·구현 계획

### 7.1 단계별 배포

| 단계 | 내용 | 시점 | 영향 |
|------|------|------|------|
| Phase 0 | 본체 1.3.11 서버 + 앱 배포 | D-day | 매칭 룸 기능 가동 시작 |
| Phase 1 | 어드민 백엔드 API (`admin-open-rooms.routes.ts`) + `admin_action_logs` 테이블 | D+1~3일 | 서버만 변경. 앱 영향 없음 |
| Phase 2 | 어드민 프론트엔드 (신고 컨텍스트 확장 + 목록/상세 페이지 + KPI 위젯) | D+3~7일 | 어드민 로컬 빌드 → rsync → Nginx 배포 |

### 7.2 구현 순서 권장

```
1. admin_action_logs 테이블 생성 (마이그레이션)
2. admin-open-rooms.routes.ts 작성 — GET 조회 API 먼저
3. GET API 검증 완료 후 POST/DELETE 액션 API 추가
4. 어드민 프론트: OpenRoomListPage (목록 먼저)
5. 어드민 프론트: OpenRoomDetailPage (탭 구조, 조회 먼저)
6. 어드민 프론트: 액션 버튼 (강제 종료/취소/메시지 삭제)
7. 기존 ReportListPage 컨텍스트 컬럼 확장
8. DashboardPage KPI 위젯 추가
```

### 7.3 배포 명령

기존 어드민 배포 절차(`admin.pins.kr`) 동일:

```bash
# admin/ 디렉토리에서
npm run build
rsync -avz dist/ ec2-user@43.203.165.114:/var/www/admin/
```

---

## 8. 결정 사항 / 미결정 항목

| # | 항목 | 상태 | 결정값 / 검토 필요 내용 |
|---|------|------|----------------------|
| AD-01 | `admin_action_logs` 테이블 신규 vs 기존 재사용 | **결정** | 기존에 없으므로 신규 생성. §5.2 DDL 사용 |
| AD-02 | 신고 description prefix 포맷 | **결정** | `[ROOM:{uuid}]` prefix. 어드민에서 파싱. v2.1 §6.6 확정값 |
| AD-03 | 어드민 강제 종료 시 푸시 알림 문구 | **결정** | 일반 종료와 문구 구분 (§4.3 참고) |
| AD-04 | 채팅 로그 CSV 내보내기 | **미결정** | v1 미포함. 분쟁 빈도 확인 후 v2에서 결정 필요 |
| AD-05 | 90일 초과 아카이브 채팅 로그 어드민 조회 | **미결정** | 아카이브 배치 구현(v2.1 §14)과 연동 필요. 우선 순위 및 구현 방법 검토 필요 |
| AD-06 | 매칭 룸 목록에 지도 뷰 추가 (StatisticsPage의 NaverMap 패턴 재사용) | **미결정** | 운영 편의 측면에서 유용하나 v1 필수 범위 밖. 일 활성 룸 50개 임계치 도달 시 재검토 |
| AD-07 | `admin_action_logs` 어드민 UI 조회 페이지 | **미결정** | v1은 DB 직접 조회. 감사 빈도 및 규제 요건 확인 후 v2에서 결정 |
| AD-08 | 어드민 강제 종료 시 매너 평가 프롬프트 발송 여부 | **결정** (2026-05-23) | **발송 안 함**. `force-end` API에 `skipMannerRating` 플래그 도입(기본 true). 본체 `open_rooms.skip_manner_rating` 컬럼 추가. 매너 평가 푸시 워커에서 해당 플래그 확인 후 스킵 |
| AD-09 | 강퇴 사유 정정 시 앱 참여자에게 알림 발송 여부 | **결정** (2026-05-23) | **재발송 안 함** (무음 정정). 추적성은 `admin_action_logs`에서 보장. 강퇴자에게 혼란을 주지 않기 위함 |
| AD-10 | KPI 위젯 집계 주기 (실시간 vs 배치) | **결정** (2026-05-23) | **처음부터 배치 집계 테이블**. `open_room_kpi_daily` 신규 + BullMQ Repeatable Job `OPEN_ROOM_KPI_DAILY_AGGREGATE` (KST 매일 00:30). 실시간 쿼리는 사용하지 않음. 누락 일자는 어드민 수동 백필 API로 보충 |

**우선 결정 항목 모두 확정 완료 (2026-05-23):** AD-08·AD-09·AD-10 결정값은 위 표 그대로. 본 기획서를 v1.1로 간주.

---

## 9. 참고

- [`docs/design-matching-room.md`](design-matching-room.md) — 본체 설계서 v2.1 (특히 §10, §14)
- `admin/src/pages/reports/ReportListPage.tsx` — 신고 큐 확장 기준 파일
- `admin/src/pages/dashboard/DashboardPage.tsx` — KPI 위젯 추가 기준 파일
- `admin/src/layouts/AdminLayout.tsx` — 메뉴 추가 기준 파일
- `server/src/modules/admin/admin.middleware.ts` — `requireAdmin()` 미들웨어 (재사용)
- `server/src/modules/admin/admin-reports-ext.routes.ts` — 확장 라우트 패턴 참고
- `admin/src/components/ConfirmAction.tsx` — 액션 확인 다이얼로그 (재사용)
- `admin/src/components/StatCard.tsx` — KPI 카드 위젯 (재사용)
