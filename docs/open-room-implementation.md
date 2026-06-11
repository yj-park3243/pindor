# 번개(오픈룸) 구현 명세

> 위치 기반 즉석 모임("번개")의 생성·참여·채팅·종료·매너평가 전 과정을 다루는 서버/앱 구현 명세. 코드에서 확인된 사실만 기록한다.
>
> 상태: **구현 완료 (코드 기준)** · 기준일 2026-06-11
> 근거: `server/src/modules/open-room/*`, `server/src/workers/open-room.worker.ts`, `server/src/queues/open-room-queue.ts`, `server/src/modules/chat/chat.gateway.ts`, `server/src/entities/open-room*.entity.ts`, `app/lib/screens/open_room/*`

---

## 1. 한 줄 요약

방장이 종목·장소·시각·정원·성별제약을 정해 **번개(open_room)**를 만들면, 근처 핀 멤버에게 푸시가 가고, 참여자들은 전용 채팅방에서 대화하며, 예약된 BullMQ 잡이 모집 마감(CLOSE)·경기 종료(END)·마감 임박 알림(REMIND)을 자동 처리하고, 종료 후 72시간 내 서로를 매너 평가한다.

---

## 2. REST 라우트 목록

모든 라우트는 `app.ts:372`에서 `V1_PREFIX`(`/v1`)로 등록된다 → 실제 경로는 `/v1/open-rooms/...`.
정의: `server/src/modules/open-room/open-room.routes.ts`.

| 메서드 | 경로 | 인증 | 요약 | 비고 (open-room.routes.ts) |
|--------|------|------|------|------|
| POST | `/open-rooms` | `authenticate` + `requireVerified` | 번개 생성 | 201 응답, line 73 |
| GET | `/open-rooms` | `authenticate` | 번개 목록 | line 91 |
| GET | `/open-rooms/:id` | `authenticate` | 번개 상세 | line 109 |
| PATCH | `/open-rooms/:id` | `authenticate` | 번개 수정 (방장 전용) | line 126 |
| POST | `/open-rooms/:id/join` | `authenticate` + `requireVerified` | 번개 참여 | line 144 |
| POST | `/open-rooms/:id/leave` | `authenticate` | 번개 퇴장 | line 161 |
| POST | `/open-rooms/:id/end` | `authenticate` | 번개 종료 (방장 전용) | line 178 |
| DELETE | `/open-rooms/:id` | `authenticate` | 번개 삭제 (soft delete → `CANCELLED`) | line 195 |
| GET | `/open-rooms/:id/members` | `authenticate` | 참여자 목록 | line 212 |
| DELETE | `/open-rooms/:id/members/:userId` | `authenticate` | 강퇴 (방장 전용) | line 229 |
| POST | `/open-rooms/:id/read` | `authenticate` | 읽음 처리 (`last_read_at` 갱신) | line 254 |
| GET | `/open-rooms/:id/messages` | `authenticate` | 채팅 메시지 목록 (cursor 기반) | line 271 |
| POST | `/open-rooms/:id/manner-ratings` | `authenticate` | 매너 평가 제출 | 201 응답, line 289 |
| POST | `/open-rooms/:id/mute` | `authenticate` | 알림 음소거 | line 307 |
| DELETE | `/open-rooms/:id/mute` | `authenticate` | 알림 음소거 해제 | line 324 |

> 참고: `requireVerified`는 환경변수 `REQUIRE_VERIFIED_ENABLED === 'true'`일 때만 실제 검증한다. 기본값에서는 인증된 유저 전원 통과 (`require-verified.middleware.ts:23` "심사 대응 임시 우회 2026-04-29").

### 2.1 생성 요청 스키마 (Zod, `open-room.routes.ts:11`)

| 필드 | 타입/제약 |
|------|-----------|
| `sportType` | string, min 1 |
| `title` | string, max 50, optional |
| `description` | string, max 200, optional |
| `venueName` | string, 1~255 |
| `venueLatitude` | number, -90~90 |
| `venueLongitude` | number, -180~180 |
| `scheduledAt` | ISO datetime (offset 포함) |
| `maxMembers` | int, 2~40 |
| `isBetting` | boolean, optional, default false |
| `genderConstraint` | `ANY` \| `MALE_ONLY` \| `FEMALE_ONLY`, default `ANY` |

목록 쿼리(`listOpenRoomsQuerySchema`, line 36): `sportType`, `lat`, `lng`, `radiusKm`, `status`(`OPEN`/`CLOSED`), `limit`(1~200).
메시지 쿼리(line 58): `cursor`, `limit`(1~100).
매너평가(line 45): `ratings[]` = `{ ratedUserId(uuid), score(int 1~5) }`, 최소 1개.
강퇴 바디(line 54): `{ reason?: KickReason }`.

---

## 3. 동시 활성 방 제한

`open-room.service.ts:141` — 방장 기준 **OPEN + CLOSED 상태 합산 3개**까지만 보유 가능.

```ts
const activeCount = await this.openRoomRepo.count({
  where: [
    { hostUserId: userId, status: OpenRoomStatus.OPEN },
    { hostUserId: userId, status: OpenRoomStatus.CLOSED },
  ],
});
if (activeCount >= 3) {
  throw new AppError(ErrorCode.CONFLICT, 409, '동시에 활성 번개는 최대 3개까지 보유할 수 있습니다.');
}
```

`ENDED`/`CANCELLED`는 카운트에서 제외된다.

### 3.1 생성 시 그 외 검증 (`createRoom`)

| 검증 | 위치 | 규칙 |
|------|------|------|
| 지원 종목 화이트리스트 | service:124 | `OPEN_ROOM_SPORTS`에 포함되어야 함 (아래 §5) |
| 종목별 정원 규칙 | service:129 | `validateMemberCount(sportType, maxMembers)` |
| 경기 시각 하한 | service:133 | `scheduledAt > now + 30분` |
| 내기 강제 비활성 | service:174 | `NO_BETTING_SPORTS`(경찰과 도둑)는 `isBetting=false` 강제 |

생성은 트랜잭션으로 `chat_room` 선생성 → `open_room` 생성 → `chat_room.open_room_id` 역참조 채움 → 방장을 첫 멤버로 등록(`currentMembers=1`) 순서로 수행한다 (service:152~190). 생성 직후 **가장 가까운 활성 핀의 멤버 전원**에게 비동기로 `OPEN_ROOM_CREATED` 푸시를 보낸다 (방장 본인 제외, service:232 `_notifyNearbyPinMembers`).

---

## 4. Socket 이벤트 종류

소켓은 단일 게이트웨이 `server/src/modules/chat/chat.gateway.ts`에서 처리. 룸 네임스페이스는 `openroom:${openRoomId}`(이벤트 브로드캐스트용)와 채팅 메시지용 `room:${chatRoomId}`가 분리되어 있다.

### 4.1 클라이언트 → 서버 (수신 핸들러)

| 이벤트 | 위치 | 동작 |
|--------|------|------|
| `JOIN_OPEN_ROOM` | gateway:532 | 활성 멤버만 `openroom:${id}` 룸 조인 → `OPEN_ROOM_JOINED` 응답 |
| `LEAVE_OPEN_ROOM` | gateway:558 | 룸 떠남 → `OPEN_ROOM_LEFT` 응답 |
| `SEND_OPEN_ROOM_MESSAGE` | gateway:573 | 메시지 저장/브로드캐스트 (rate-limit 적용) |
| `MARK_READ_OPEN_ROOM` | gateway:704 | `open_room_members.last_read_at = now()` (활성 멤버만) |

### 4.2 서버 → 클라이언트 (발행 이벤트)

서비스 헬퍼는 `open-room.service.ts:67~101`, 워커 발행은 `open-room.worker.ts:22` `emitToRoom`.

| 이벤트 | 대상 룸/유저 | 발행 위치 | payload |
|--------|--------------|-----------|---------|
| `OPEN_ROOM_MEMBER_JOINED` | `openroom:${id}` | service:72 (joinRoom) | `{ openRoomId, user, currentMembers }` |
| `OPEN_ROOM_MEMBER_LEFT` | `openroom:${id}` | service:76 (leaveRoom) | `{ openRoomId, userId, currentMembers }` |
| `OPEN_ROOM_KICKED` | `user:${userId}` (당사자만) | service:80 | `{ openRoomId, userId, reason }` |
| `OPEN_ROOM_UPDATED` | `openroom:${id}` | service:87 (updateRoom) | `{ openRoomId, changes }` |
| `OPEN_ROOM_CLOSED` | `openroom:${id}` | service:91 / worker:96 | `{ openRoomId, closedReason }` |
| `OPEN_ROOM_ENDED` | `openroom:${id}` | service:95 / worker:137 | `{ openRoomId, endedAt }` |
| `OPEN_ROOM_CANCELLED` | `openroom:${id}` | service:99 (cancelRoom) | `{ openRoomId }` |
| `OPEN_ROOM_JOINED` / `OPEN_ROOM_LEFT` | 요청 소켓 | gateway:550 / 563 | `{ openRoomId }` |
| `NEW_MESSAGE` | `room:${chatRoomId}` | gateway:680 | 메시지 객체 (아래) |
| `ERROR` | 요청 소켓 | 다수 | `{ code, message }` |

`NEW_MESSAGE` payload (gateway:680): `{ id, roomId(=chatRoomId), openRoomId, senderId, sender, content, messageType, extraData, createdAt }`.

### 4.3 채팅 메시지 타입 (`SEND_OPEN_ROOM_MESSAGE`)

허용 타입 `['TEXT', 'IMAGE', 'LOCATION', 'SYSTEM']` (gateway:578).

| 타입 | 필수 데이터 | 검증 위치 |
|------|-------------|-----------|
| `TEXT` | `content` (최대 2000자) | gateway:594, 634 |
| `IMAGE` | `extraData.imageUrl` | gateway:601 |
| `LOCATION` | `extraData.latitude`, `extraData.longitude` | gateway:608 |
| `SYSTEM` | `extraData.systemType` ∈ `COIN_FLIP`\|`NUMBER_DRAW` | gateway:617 |

> 앱 측 SYSTEM 메시지(동전던지기/숫자뽑기)는 `open_room_chat_screen.dart`의 `_OpenRoomCoinFlipBubble`/`_OpenRoomNumberDrawBubble`로 렌더링된다.

---

## 5. 종목 규칙 (정원·내기·화이트리스트)

`server/src/modules/open-room/sport-rules.ts`.

| 종목 | 정원 규칙 |
|------|-----------|
| GOLF | range 2~4 |
| BILLIARDS / BILLIARDS_4BALL / BILLIARDS_3CUSHION | range 2~4 |
| TENNIS | enum {2, 4} |
| BADMINTON | enum {2, 4} |
| TABLE_TENNIS | enum {2, 4} |
| BOWLING | range 2~8 |
| SOCCER | range 4~22 |
| BASKETBALL | range 2~10 |
| BASEBALL | range 4~18 |
| POLICE_AND_THIEF | range 4~40 |

- `OPEN_ROOM_SPORTS`(sport-rules.ts:30) = 위 키 목록. 화이트리스트에 없는 종목(예: 가위바위보, 팔씨름 1:1 미니게임)은 생성 불가.
- `NO_BETTING_SPORTS`(sport-rules.ts:27) = `{ POLICE_AND_THIEF }` → 내기 강제 비활성.
- DB 레벨 CHECK 제약: `open_rooms.max_members BETWEEN 2 AND 40` (`open-room.entity.ts:17`).

---

## 6. DB 테이블

엔티티는 `server/src/entities/open-room*.entity.ts`, `manner-rating.entity.ts`.

### 6.1 `open_rooms` (`open-room.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid PK | |
| `host_user_id` | uuid, nullable | FK→users, `ON DELETE SET NULL` |
| `sport_type` | enum `SportType` | |
| `title` | varchar(50), nullable | |
| `description` | varchar(200), nullable | |
| `venue_name` | varchar(255) | |
| `venue_location` | `geography(Point,4326)` NOT NULL | PostGIS |
| `scheduled_at` | timestamptz | |
| `max_members` | int default 4 | CHECK 2~40 |
| `current_members` | int default 1 | |
| `status` | varchar(20) default `OPEN` | `OpenRoomStatus` |
| `closed_reason` | varchar(20), nullable | `ClosedReason` |
| `ended_at` | timestamptz, nullable | |
| `skip_manner_rating` | boolean default false | 어드민 강제종료 시 매너평가 푸시 스킵 (AD-08) |
| `is_betting` | boolean default false | |
| `gender_constraint` | varchar(20) default `ANY` | `GenderConstraint` |
| `chat_room_id` | uuid UNIQUE, nullable | FK→open_room_chat_rooms |
| `created_at` / `updated_at` | timestamptz | |

인덱스: `idx_open_rooms_status_scheduled(status, scheduledAt)`, `idx_open_rooms_sport_status`, `idx_open_rooms_host`.

### 6.2 `open_room_members` (`open-room-member.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid PK | |
| `open_room_id` | uuid | FK, `ON DELETE CASCADE` |
| `user_id` | uuid | FK, `ON DELETE CASCADE` |
| `joined_at` | timestamptz (CreateDate) | |
| `left_at` | timestamptz, nullable | 자발적 퇴장 |
| `kicked_at` | timestamptz, nullable | 강퇴 |
| `kick_reason` | varchar(30), nullable | `KickReason` |
| `last_read_at` | timestamptz, nullable | unread 계산 기준 |

인덱스: `idx_open_room_members_room`, `idx_open_room_members_user`.
부분 UNIQUE 인덱스 2개 + 활성 멤버 조회 인덱스는 엔티티 주석상 **init SQL에서 WHERE 절 포함해 등록**된다고 명시 (`open-room-member.entity.ts:15`). 재참여는 새 row를 INSERT (`open-room.service.ts:478`). (init SQL 원문은 코드 확인 필요)

### 6.3 `open_room_chat_rooms` (`open-room-chat-room.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid PK | |
| `open_room_id` | uuid UNIQUE, nullable | 역참조 FK |
| `status` | enum `RoomStatus` default `ACTIVE` | |
| `last_message_at` | timestamptz, nullable | 메시지 송신 시 갱신 |
| `created_at` | timestamptz | |

### 6.4 `open_room_chat_messages` (`open-room-chat-message.entity.ts`)

| 컬럼 | 타입 | 비고 |
|------|------|------|
| `id` | uuid PK | |
| `chat_room_id` | uuid | FK, `ON DELETE CASCADE` |
| `sender_id` | uuid, nullable | `ON DELETE SET NULL` (탈퇴 시 본문 보존) |
| `message_type` | enum `MessageType` default `TEXT` | |
| `content` | text, nullable | |
| `image_url` | text, nullable | |
| `extra_data` | jsonb default `{}` | |
| `is_deleted` | boolean default false | |
| `created_at` | timestamptz | |

인덱스: `idx_orcm_room_created(chatRoomId, createdAt)`, `idx_orcm_sender`.

### 6.5 `open_room_mute` (`open-room-mute.entity.ts`)

`{ id, user_id, open_room_id, muted_at }`, UNIQUE(`userId`,`openRoomId`), 인덱스 `idx_open_room_mute_user`. 둘 다 `ON DELETE CASCADE`.

### 6.6 `manner_ratings` (공용, `manner-rating.entity.ts`)

번개·일반매칭 공용 테이블. 번개 평가는 `open_room_id` + `source = OPEN_ROOM`으로 저장.
핵심 컬럼: `match_id`(nullable), `open_room_id`(nullable, `ON DELETE SET NULL`), `rater_id`, `rated_user_id`, `rated_profile_id`, `score`(int), `source`(`MannerRatingSource`), `noshow_report_id`, `voided_at`.
주석상 `match_id`/`open_room_id` 중 정확히 하나가 NOT NULL이어야 하는 `chk_manner_rating_source_ref` CHECK 제약이 init SQL에서 등록됨 (entity:16). 중복 평가 방지 부분 인덱스도 DB에서 보장된다고 주석 명시 (`open-room.service.ts:782`). (init SQL 원문은 코드 확인 필요)

---

## 7. BullMQ 잡 (CLOSE / END / REMIND)

큐 정의 `server/src/queues/open-room-queue.ts`, 워커 `server/src/workers/open-room.worker.ts`(서버 기동 시 `server.ts:803`에서 `registerOpenRoomWorker()` 등록, concurrency 3).

큐 이름: `open-room`. 기본 잡 옵션: `removeOnComplete: 100`, `removeOnFail: 50`.

### 7.1 잡 예약 (생성 시, `open-room.service.ts:192~218`)

`scheduledAt` 기준으로 3개의 delayed job을 예약. `jobId`로 멱등성 보장.

| 잡 이름 | 지연(delay) 계산 | 실제 발화 시점 | jobId |
|---------|------------------|----------------|-------|
| `OPEN_ROOM_CLOSE` | `scheduledAt - now` | 경기 시각 정각 | `close_${id}` |
| `OPEN_ROOM_END` | `scheduledAt + 60분 - now` | 경기 시각 **1시간 후** | `end_${id}` |
| `OPEN_ROOM_REMIND` | `scheduledAt - 30분 - now` | 경기 시각 **30분 전** | `remind_${id}` |

각 잡은 `delay > 0`일 때만 등록된다 (이미 지난 시점이면 스킵). 잡 데이터: `{ openRoomId, title, hostUserId }`.

`scheduledAt` 변경(PATCH) 시 `_rescheduleJobs`(service:900)가 기존 3개 잡을 `getJob`+`remove`로 삭제 후 동일 규칙으로 재예약.

### 7.2 잡 처리 동작 (worker)

| 잡 | 처리 (worker) | 상태 전이 / 효과 |
|----|---------------|------------------|
| `OPEN_ROOM_CLOSE` (worker:75) | `status === OPEN`일 때만 | → `CLOSED` + `closedReason = SCHEDULED`, `OPEN_ROOM_CLOSED` 소켓, 참여자 전원 푸시(음소거 적용) |
| `OPEN_ROOM_END` (worker:109) | 이미 `ENDED`/`CANCELLED`면 스킵 | → `ENDED` + `endedAt`, `OPEN_ROOM_ENDED` 소켓, `skip_manner_rating=false`면 매너평가 푸시 |
| `OPEN_ROOM_REMIND` (worker:152) | `CANCELLED`/`ENDED`면 스킵 | 방장에게만 "모집 마감 30분 전" 푸시(음소거 시 생략) |

> 주의: `OPEN_ROOM_END`는 자동 `ENDED` 전환의 단일 경로다. 정원이 차서 `CLOSED(FULL)`된 방도 END 잡(경기시각+1h)이 그대로 발화해 종료된다. 방장 수동 종료(`endRoom`)는 즉시 `ENDED` 처리하지만, 예약된 END 잡은 이후 발화 시 "이미 ENDED" 스킵된다 (worker:125).

---

## 8. 상태 머신 / 모집 마감 로직

`OpenRoomStatus` = `OPEN` | `CLOSED` | `ENDED` | `CANCELLED` (`enums.ts:123`).
`ClosedReason` = `FULL` | `SCHEDULED` (`enums.ts:136`).

| 전이 | 트리거 |
|------|--------|
| `OPEN → CLOSED(FULL)` | 참여로 정원 도달 (`joinRoom`, service:492). `OPEN_ROOM_CLOSED(FULL)` 소켓 발행 |
| `CLOSED(FULL) → OPEN` | 퇴장으로 정원 미만 복귀 (`leaveRoom`, service:561) |
| `OPEN → CLOSED(SCHEDULED)` | `OPEN_ROOM_CLOSE` 잡 (경기 시각) |
| `* → ENDED` | `OPEN_ROOM_END` 잡 또는 방장 `endRoom` |
| `* → CANCELLED` | 방장 `cancelRoom` (DELETE, soft delete) |

참여(`joinRoom`) 거부 조건: `ENDED`/`CANCELLED`/`CLOSED` 상태, 강퇴 이력(`kickedAt`), 이미 참여 중, 정원 초과 (service:457~476).
방장 제약: 방장은 `leaveRoom` 불가 — "종료하거나 삭제하라" (service:545).

---

## 9. 매너 평가 마감 (72시간)

`submitMannerRatings` (`open-room.service.ts:743`).

| 검증 | 위치 | 규칙 |
|------|------|------|
| 번개 상태 | service:746 | `status === ENDED`에서만 제출 가능 |
| **마감 시한** | service:751 | `endedAt + 72시간` 경과 시 "기간 만료" 409 |
| 평가자 자격 | service:759 | 해당 번개 멤버여야 함 |
| 점수 범위 | service:767 | 1~5점 |
| 자기 평가 금지 | service:770 | `ratedUserId === userId` 거부 |
| 피평가자 자격 | service:775 | 해당 번개 멤버여야 함 |
| 중복 평가 | service:783 | (`openRoomId`, `raterId`, `ratedUserId`, `source=OPEN_ROOM`) 존재 시 거부 |

저장 효과: 피평가자의 **동일 종목 `sports_profile`**이 있을 때만 기록(없으면 스킵, service:801). `manner_rating` 행 INSERT 후 `sports_profiles.manner_total += score`, `manner_count += 1` (service:815).

> END 잡/방장 종료 시 보내는 매너평가 푸시 deepLink는 `/open-rooms/${id}/manner-ratings` (worker:145, service:596). `skip_manner_rating=true`인 방은 종료 시 평가 푸시를 보내지 않는다.

---

## 10. Rate-limit (채팅)

`chat.gateway.ts:93~110`, 주석 "D-06".

- **동일 유저 1초당 5메시지** 제한. 초과 시 `ERROR { code: 'RATE_LIMITED' }` 발행, ack `{ ok:false }`.
- 구현: 인메모리 `Map<string, { count, resetAt }>`, 키 `chat_rl:${userId}`, 윈도우 1000ms. 분산 서버 환경에서는 인스턴스별 카운터 (Redis 미사용).
- 적용 대상: `SEND_OPEN_ROOM_MESSAGE` 핸들러 (gateway:627). 메시지 본문 최대 2000자 별도 검증 (gateway:634).

---

## 11. 강퇴 사유 / 성별 제약

### 11.1 강퇴 (`kickMember`, `open-room.service.ts:623`)

- 방장 전용. `ENDED`/`CANCELLED` 상태에서는 강퇴 불가. 자기 자신 강퇴 불가.
- 사유 `KickReason` (`enums.ts:130`): `RULE_VIOLATION`, `NO_SHOW_INTENT`, `OTHER`. 미지정 시 `OTHER` 기본 (service:638).
- 효과: `kicked_at` + `kick_reason` 기록, `current_members -= 1` (트랜잭션). 당사자에게만 `OPEN_ROOM_KICKED` 소켓 + 푸시(**음소거 무관** 발송, service:651). 강퇴 이력자는 재참여 불가 (service:466).

### 11.2 성별 제약 (`GenderConstraint`)

- 값: `ANY` | `MALE_ONLY` | `FEMALE_ONLY` (`enums.ts:217`). `open_rooms.gender_constraint`에 저장, 생성·수정 시 설정, 목록/상세 응답에 포함 (service:175, 418, mapRoomRow:956).
- **서버 측 참여 시 성별 검증 로직은 코드에서 발견되지 않음.** `joinRoom`(service:453~538)은 상태/강퇴/중복/정원만 검사하고 신청자 성별과 `genderConstraint`를 비교하지 않는다. 즉 현재 성별 제약은 **저장·표시 메타데이터일 뿐 서버 강제는 없음** (앱 단 필터링 여부는 코드 확인 필요).

---

## 12. 음소거 / 알림

- `open_room_mute`에 (user, room) 행 존재 여부로 음소거 판정. `muteRoom`은 멱등(이미 있으면 no-op, service:828), `unmuteRoom`은 delete.
- 푸시 발송 시 음소거 적용: 일반 알림(`_notifyActiveMembers` service:875, 워커 `notifyMembers` worker:43)은 음소거된 멤버를 건너뜀. **예외: 강퇴 푸시는 음소거 무시하고 전달** (service:651).
- 발송되는 푸시 `type` 종류: `OPEN_ROOM_CREATED`, `OPEN_ROOM_MEMBER_JOINED`, `OPEN_ROOM_UPDATED`, `OPEN_ROOM_CLOSED`, `OPEN_ROOM_ENDED`, `OPEN_ROOM_REMIND`, `OPEN_ROOM_KICKED`.

---

## 13. 목록 조회 / unread

`listRooms` (`open-room.service.ts:287`):
- 기본 `status=OPEN`, `radiusKm` 기본 20(최대 100), `limit` 기본 50(최대 200).
- **양방향 차단**(`user_blocks`) 유저가 방장인 번개 제외 (service:322).
- 좌표 제공 시 `ST_DWithin`으로 반경 필터, `scheduled_at ASC` 정렬.
- 내가 활성 참여 중인 방에는 `unreadCount` 부여 (last_read_at 이후 메시지 수, service:343).

상세 `getRoom`은 방장과 차단 관계면 404로 위장 (service:374).

---

## 14. Flutter 화면 목록

`app/lib/screens/open_room/`.

| 파일 | 최상위 위젯 | 역할 |
|------|-------------|------|
| `open_room_tab_screen.dart` | `OpenRoomTabScreen` | 번개 탭(지도/리스트). 카드 위젯 `_OpenRoomCard`, 클러스터 `_RoomCluster` |
| `create_open_room_screen.dart` | `CreateOpenRoomScreen` | 번개 생성 폼 (종목·장소·시각·정원·내기·성별). 날짜 버튼 `_DateButton` |
| `edit_open_room_sheet.dart` | `EditOpenRoomSheet` | 번개 수정 바텀시트 (방장) |
| `open_room_detail_screen.dart` | `OpenRoomDetailScreen` | 번개 상세 (참여/멤버/강퇴 등). 정보행 `_InfoRow` |
| `open_room_preview_sheet.dart` | `OpenRoomPreviewSheet` | 지도 마커 탭 시 미리보기 바텀시트 |
| `open_room_chat_screen.dart` | `OpenRoomChatScreen` | 번개 채팅. 첨부 `_AttachmentOption`, 숫자뽑기 다이얼로그 `_NumberRangeDialog`, SYSTEM 버블 `_OpenRoomSystemBubble`/`_OpenRoomCoinFlipBubble`/`_OpenRoomNumberDrawBubble` |
| `open_room_manner_rating_screen.dart` | `OpenRoomMannerRatingScreen` | 종료 후 매너 평가 화면 |

---

## 15. 확인 못 한 부분 (코드 확인 필요)

- `open_room_members`의 부분 UNIQUE 인덱스 / 활성 멤버 조회 인덱스, `manner_ratings`의 `chk_manner_rating_source_ref` CHECK 및 중복방지 부분 인덱스의 **init SQL 원문** (엔티티 주석으로만 확인, 실제 DDL 파일 미확인).
- `genderConstraint`의 앱 단(Flutter) 필터링·노출 동작 (서버 강제는 없음을 §11.2에서 확인).
- 어드민에서의 번개 강제 종료(`skip_manner_rating=true`, AD-08) 경로 — 본 문서 대상 모듈 밖.
