# 매칭 룸(오픈 매칭) 설계서

> 작성일: 2026-05-23
> 버전: **v2.1**
> 대상 릴리즈: **1.3.11** (소셜 로그인 + 본인인증 게이트 변경과 동일 버전)
> 작성 기준: Spots 앱 1.3.10+157 배포 완료 시점 코드베이스

---

## Changelog — v1 → v2

| 구분 | 항목 | v1 | v2 |
|------|------|----|----|
| 모순 수정 | D-09 본인인증 게이트 | §4.1은 "방 생성 시만" 묘사, §10은 "방 참여 시만" 제안 | **방 생성 + 방 참여 둘 다** 확정 (M1 해소) |
| 모순 수정 | 강퇴 정책 | §4.1에서 "결정 사항 §10 참고"로 미완성 | §8.7 신규 섹션으로 완전 명세 (M2 해소) |
| 모순 수정 | 정원 도달 상태 전이 | 정원 도달 시 동작 불분명(CLOSED vs OPEN 유지) | `CLOSED` 전환 + `closed_reason` enum으로 명확화 (M3 해소) |
| 모순 수정 | `manner_ratings.source` | 부분 인덱스에 source 미포함 | `source` 컬럼 포함 부분 인덱스 + `OPEN_ROOM` enum 값 추가 (M4 해소) |
| 모순 수정 | 차단 이중 정책 | 지도 노출 차단 vs 방 진입 허용 정책이 산재 | §8.4 재작성: strong(지도 숨김) + weak(방 동거 허용) 이중 정책 명시 (M5 해소) |
| 신규 결정 | D-13 차단 유저 방 동거 | 미정 | weak block: 같은 방 진입 허용, 태그 표시만 |
| 신규 결정 | D-14 재참여 | UNIQUE 제약으로 불가 | 허용. `kicked_at` 컬럼으로 강퇴자만 차단 |
| 신규 결정 | D-15 방 정보 수정 | 미포함 | `PATCH /open-rooms/:id` 추가 (방장 전용, OPEN 상태만) |
| 신규 결정 | D-16 방장 위임 | 미포함 | 수동 위임 API 포함, 자동 위임은 v3 이후 |
| 신규 결정 | D-17 CANCELLED 처리 | DELETE 동작 불명확 | soft delete: status → CANCELLED, row 보존 |
| 신규 결정 | D-18 차단 유저 방 숨김 | 방 목록 필터 없음 | GET /open-rooms에서 양방향 차단 자동 필터 |
| 신규 결정 | D-19 유저 탈퇴 처리 | 미정 | 방장→CANCELLED 전이, 멤버→CASCADE, 메시지→SET NULL |
| 신규 결정 | D-20 정원 도달 전이 | 미정 | CLOSED 전환 + 퇴장 시 OPEN 복귀. `closed_reason` enum(`FULL`/`SCHEDULED`) |
| 신규 결정 | D-21 룸 내 차단 의미 | 미정 | weak block(D-13과 동일), 강제 강퇴 없음 |
| 신규 결정 | D-22 알림 음소거 | 미정 | `open_room_mute` 테이블, 방 상세 우측 메뉴 토글 |
| 누락 보완 | N5 CLOSED 상태 열람 | 미명시 | CLOSED 후 비참여자 정보 열람 허용, 참여 버튼만 비활성 |
| 누락 보완 | N6 신고 다이얼로그 | 미명시 | "이 사용자도 차단" 체크박스 UX, `NO_SHOW` reason 추가 |
| 운영 추가 | D-05 방 생성 rate-limit | 미정 | 동시 OPEN/CLOSED 룸 최대 3개 |
| 운영 추가 | D-06 채팅 rate-limit | 미정 | 동일 유저 1초당 5메시지 제한 (기존 게이트웨이에 미적용) |
| 운영 추가 | D-07 채팅 보존 | 미정 | 종료 후 90일 열람 가능, 이후 아카이브 |
| 운영 추가 | D-09 부분 인덱스 | 미포함 | `open_room_members(open_room_id) WHERE left_at IS NULL` |
| 운영 추가 | D-10 딥링크 | 단일 패턴 | `/open-rooms/{id}` + `/open-rooms/{id}/manner-ratings` |
| 운영 추가 | D-11 소켓 권한 | 미명시 | JOIN_OPEN_ROOM 시 활성 멤버 확인 미들웨어 필수 |
| 운영 추가 | D-22 음소거 | 미포함 | OPEN_ROOM 알림 카테고리 + 방 단위 음소거 통합 |

## Changelog — v2 → v2.1

| # | 항목 | v2 | v2.1 |
|---|------|----|------|
| D-01 | 장소 입력 — 좌표 필수화 + 주소 검색 API | `venue_name` 필수, `venue_location` nullable | `venue_name` 필수 + `venue_location` NOT NULL 필수. 네이버 지역 검색 API 프록시(`GET /places/search`) 신규 도입. 카카오 로컬 API는 향후 검토 옵션으로 메모 |
| D-02 | 인원 구조 — 종목별 차등화 | 일괄 2~20, 기본 4 | 종목별 `MemberRule` 적용. RPS·팔씨름은 매칭 룸 미지원. DB CHECK `BETWEEN 2 AND 22`로 확장, 세부 검증은 서버 레벨 |
| D-10 | 차단/신고 태그 노출 범위 | 방 안에서만 (참여자 목록 + 채팅 발신자) | 닉네임이 노출되는 모든 화면으로 확장. 프로필·1:1 채팅·매너 평가·매칭 목록·팀 채팅·**커뮤니티 게시판 댓글 작성자** 포함 |
| D-11 | 바텀 탭 배치 | "룸" 5번째 탭 (인덱스 4) | 인덱스 2 (핀 다음)로 변경. 기존 매칭(2→3)·마이(3→4) 한 칸 이동 |
| D-16 | 방장 위임 정책 | 수동 위임 API 포함 (`POST /open-rooms/:id/transfer-host`) | 방장 위임 기능 전체 제거. 자동 위임도 없음. 방장 부재 시 자동 종료까지 운영 |

---

## 1. 개요 / 목적 / 범위

### 1.1 개요

기존 랭크·친선 매칭은 시스템이 알고리즘으로 1:1 상대를 자동 배정한다. **매칭 룸(오픈 매칭)**은 이와 별개로 방장이 날짜·시간·장소·종목·정원을 공개 게시하고, 관심 있는 유저가 자유롭게 참여하는 **방 기반 다인원 모집** 시스템이다.

### 1.2 목적

1. 알고리즘 매칭이 어려운 다인원(3인 이상) 경기 조율
2. 특정 날짜·장소를 먼저 잡아두고 참여자를 모집하는 사용 패턴 지원
3. 지도 화면에서 주변 매칭 기회를 한눈에 파악하게 해 MAU 증대

### 1.3 범위

- **포함**: 방 생성/탐색/참여/채팅/종료/매너 평가/강퇴/신고·차단 통합/알림 음소거
- **제외**: 랭크·친선 매칭 알고리즘(영향 없음), 팀 매칭(별도 플로우 유지)
- **연관 기능**: KCP 본인인증 게이트(`verification_gate.dart`), 기존 신고·차단·매너 점수 시스템

---

## 2. 용어 정의

| 용어 | 정의 |
|------|------|
| 매칭 룸 (Open Room) | 본 문서에서 다루는 방 기반 다인원 모집 단위 |
| 방장 (Host) | 매칭 룸을 생성한 유저. 수동 종료·강퇴 권한 보유 |
| 참여자 (Member) | 방에 입장해 활동 중인 유저 (방장 포함) |
| 모집 마감 (CLOSED) | `scheduled_at` 도달 또는 정원 도달 시 신규 입장 불가 상태 |
| 룸 종료 (ENDED) | 채팅·매너 평가 단계로 전환; 방장 수동 또는 자동 트리거 |
| 종목 카테고리 | 기존 `SportType` enum 값 (GOLF, TENNIS 등) |
| 본인인증 게이트 | KCP 인증(`isVerified=true`) 여부를 특정 액션 시 강제하는 정책 |
| weak block | 차단 관계가 있어도 같은 방 동거 허용. 태그 표시만 적용 |
| strong block / 지도 숨김 | 차단 관계에 있는 유저의 방을 목록·지도에서 양방향 자동 제외 |
| `closed_reason` | CLOSED 상태의 원인 구분: `FULL`(정원 도달) / `SCHEDULED`(시각 도달) |
| `MemberRule` | 종목별 최대 인원 규칙. `range`(min~max) 또는 `enum`(허용값 배열) 타입 |
| `OPEN_ROOM_SPORTS` | 매칭 룸 생성 허용 종목 화이트리스트. RPS·팔씨름 제외 |

---

## 3. 현행 코드 탐색 요약

### 3.1 바텀 탭 현황 (1.3.10)

`main_tab_screen.dart` 기준 탭 4개:

| 인덱스 | 레이블 | 경로 | 아이콘 |
|-------|-------|------|--------|
| 0 | 홈 | `/home` | house.fill |
| 1 | 핀 | `/map` | mappin.and.ellipse |
| 2 | 매칭 | `/matches` | sportscourt.fill (배지: 미읽음) |
| 3 | 마이 | `/profile` | person.fill |

탭 위젯: `AdaptiveBottomNavigationBar` → `AdaptiveNavigationDestination` 항목 배열로 구성. Android 폴백은 `NavigationBar` + `NavigationDestination`. v2.1에서 인덱스 2 위치에 "룸" 탭을 삽입하며 기존 매칭(3)·마이(4)가 한 칸씩 이동한다. entries 배열만 확장하고 위젯 종류는 유지한다.

**v2.1 확정 탭 구성:**

| 인덱스 | 레이블 | 경로 | 비고 |
|--------|--------|------|------|
| 0 | 홈 | `/home` | 그대로 |
| 1 | 핀 | `/map` | 그대로 |
| 2 | **룸** | `/open-rooms` | **신규** |
| 3 | 매칭 | `/matches` | 기존 인덱스 2 → 3 (이동) |
| 4 | 마이 | `/profile` | 기존 인덱스 3 → 4 (이동) |

### 3.2 채팅 인프라 현황

- **WebSocket**: Socket.io (`chat.gateway.ts`), Redis Adapter (멀티 인스턴스 동기화)
- **채팅방 테이블**: `chat_rooms` (1:1·지원 전용), `team_chat_rooms` (팀 전용)
- **멤버십 모델**: `team_chat_rooms`는 `team_chat_room_members` 중간 테이블로 다인원 관리
- **메시지 테이블**: `messages` (1:1), `team_chat_messages` (팀)
- **읽음 처리**: 팀 채팅은 미읽음 추적 없음 — 매칭 룸도 동일 정책 적용
- **채팅 rate-limit**: 기존 `chat.gateway.ts`에 rate-limit 로직 **미적용**. 매칭 룸 채팅은 동일 유저 1초당 5메시지 제한을 신규 적용한다.
- **결론**: 다인원 멤버십이 필요한 매칭 룸 채팅은 `team_chat_rooms` + `team_chat_room_members` 패턴을 **재사용**. 신규 테이블 `open_room_chat_rooms` / `open_room_chat_messages`는 `team_chat_*` 구조를 복제.

### 3.3 신고·차단·매너 평가 현황

- **신고**: `reports` 테이블, `ReportTargetType` enum (USER / POST / COMMENT / GAME_RESULT / CHAT). `reason` 필드는 VARCHAR(50).
- **차단**: `user_blocks` 테이블, `blockerId`+`blockedId` UNIQUE 제약. 매칭 서비스에서 차단 필터 시 양방향(`blocker_id = A AND blocked_id = B OR blocker_id = B AND blocked_id = A`) 패턴으로 적용됨.
- **매너 평가**: `manner_ratings` 테이블, `match_id` FK 필수 → v2에서 nullable 전환 + `open_room_id` 추가 (§6.5)
- **매너 집계**: `sports_profiles.manner_total / manner_count` 누적

### 3.4 종목 enum

기존 `SportType` (13개): GOLF, BILLIARDS, BILLIARDS_4BALL, BILLIARDS_3CUSHION, TENNIS, TABLE_TENNIS, BADMINTON, BOWLING, SOCCER, BASKETBALL, BASEBALL, ROCK_PAPER_SCISSORS, ARM_WRESTLING. 매칭 룸은 이 enum을 그대로 사용하되, ROCK_PAPER_SCISSORS와 ARM_WRESTLING은 룸 생성 화이트리스트(`OPEN_ROOM_SPORTS`)에서 제외한다.

### 3.5 지도 마커 클러스터링 현황

`map_screen.dart`의 `_computeClusters()` / `_addPinMarkers()` 패턴을 재사용한다:
- 줌 레벨에 따른 `_clusterRadius()` 계산
- `NMarker` + `NOverlayImage.fromWidget()`으로 커스텀 마커 생성
- 클러스터 탭 시 줌 +2 이동
- 매칭 룸 마커는 `SportType`별 색상 구분 (`app/lib/config/theme.dart`의 `AppTheme.sportGradients` 재사용). 단, `sportGradients`에 정의되지 않은 종목(BILLIARDS, SOCCER, BASKETBALL, BASEBALL)은 fallback으로 `primaryColor`/`primaryDark` 그라데이션 적용. 추가 색상 토큰이 필요한 경우 `AppTheme.sportGradients`에 해당 종목 항목을 추가한다.

### 3.6 알림 설정 현황

`notification_settings` 테이블의 현행 카테고리: `matchFound`, `matchRequest`, `chatMessage`, `gameResult`, `scoreChange`, `communityReply`. v2에서 `openRoom` 신규 컬럼 추가.

---

## 4. 사용자 시나리오

### 4.1 방장 시나리오

```
[방 생성]
1. 지도 탭 또는 "룸" 탭 진입 → "방 만들기" 버튼 탭
2. 본인인증 게이트 확인 (미인증이면 KCP 인증 화면 push)
   → 방 생성과 방 참여 모두 requireVerified 적용
3. 방 생성 폼 입력:
   - 종목 선택 (OPEN_ROOM_SPORTS 화이트리스트 종목만 선택 가능)
   - 날짜/시간 선택 (경기 시작 일시)
   - 장소 입력 (필수):
     · "장소 검색" 입력창 → 네이버 지역 검색 API 호출 → 결과 리스트(상호명·주소·좌표) → 선택 시 venue_name + 좌표 자동 채움
     · 또는 지도에서 직접 핀 드롭 → 좌표 선택 + venue_name은 reverse geocoding 자동 채움
   - 최대 인원 입력: 종목별 MemberRule에 따라 range(스피너/슬라이더) 또는 enum(세그먼트 버튼) UI
   - 방 제목·소개 (선택)
4. 서버 검증:
   - 경기 시각 > 현재 + 30분
   - 현재 OPEN/CLOSED 상태 룸이 3개 미만 (초과 시 409 TOO_MANY_ACTIVE_ROOMS)
   - sportType이 OPEN_ROOM_SPORTS에 포함되는지 확인
   - maxMembers가 해당 종목 MemberRule을 만족하는지 확인
5. 생성 완료 → 방 상세 화면으로 이동, 단체 채팅방 자동 생성
6. 지도에 방 마커 노출 (좌표 필수이므로 모든 방이 지도에 표시됨)

[방 운영 중]
- 채팅방에서 참여자와 소통 (1초당 5메시지 rate-limit 적용)
- 참여자 목록 확인
- 강퇴: 방 상세 → 참여자 탭 → 대상 유저 롱탭 → 강퇴 사유 선택 → 확인
- 방 정보 수정: 우측 메뉴 → 방 정보 편집 (OPEN 상태에서만 가능)
- 차단·신고한 유저 닉네임에 태그 표시 (본인에게만 보임)
- 알림 음소거: 우측 메뉴 → 알림 음소거 토글

[종료]
- 방 상세 우측 메뉴 → "일정 종료" 탭 → 확인 다이얼로그 → 룸 종료
- 또는 scheduled_at +1h 자동 종료

[종료 후]
- 매너 평가 화면(참여자 명단) 노출 (종료 후 72시간 이내, 선택)
- 채팅 기록은 종료 후 90일간 열람 가능
```

### 4.2 참여자 시나리오

```
[방 탐색]
1. 지도 탭 또는 "룸" 탭 진입 → 종목 카테고리 필터 선택
2. 지도에 매칭 룸 마커 표시 (모든 방이 좌표를 보유하므로 전부 지도 표시)
   또는 목록 화면에서 검색
3. 마커 탭 → OpenRoomPreviewSheet (바텀 시트)
4. 방 상세 진입 → 정원·시간·장소·참여자 수 확인
   CLOSED 상태여도 정보 열람 가능 (참여 버튼만 비활성)

[입장]
1. "참여하기" 버튼 탭
2. 본인인증 게이트 확인 (미인증이면 KCP 인증 화면)
3. 입장 성공 → 단체 채팅방 자동 입장
4. 자발적 퇴장 후 재참여 가능 (단, 강퇴된 방은 재참여 불가)

[룸 내]
- 채팅 (1초당 5메시지 제한)
- 차단·신고한 유저 닉네임에 태그 표시
- 신고: 방 안의 다른 참여자 1명 대상 가능 → 신고 다이얼로그에 "이 사용자도 차단" 체크박스 노출
- 알림 음소거: 우측 메뉴 → 알림 음소거 토글

[종료 후]
- 매너 평가 화면 노출 (선택, 72시간 이내)
```

### 4.3 강퇴된 유저 시나리오

```
- 강퇴 발생 → 푸시 알림 + OPEN_ROOM_KICKED 소켓 이벤트 수신
- 채팅방에서 자동 퇴장 처리
- 같은 방 재참여 불가 (kicked_at IS NOT NULL 체크)
- 다른 방 참여는 정상 가능
```

### 4.4 신고당한 유저 시나리오

```
- 신고 접수 → 기존 reports 큐에 추가 (어드민 처리)
- 자동 제재 규칙 동일 적용 (design-report-system.md §2.3)
- 방 안의 다른 참여자에게는 변화 없음 (신고 결과 비공개)
```

---

## 5. 화면 흐름

### 5.1 "룸" 탭 (신규, 인덱스 2)

```
OpenRoomTabScreen
├── [상단] 종목 카테고리 필터 바 (수평 스크롤, OPEN_ROOM_SPORTS 종목만 노출)
├── [탭 전환] 지도 뷰 / 목록 뷰
│     ├── 지도 뷰: 매칭 룸 마커 (모든 방이 좌표 보유, 종목별 색상)
│     │     └── 탭 → OpenRoomPreviewSheet (바텀 시트)
│     └── 목록 뷰: 카드 리스트
└── [FAB] "방 만들기" → CreateOpenRoomScreen
```

### 5.2 지도 탭 (MapScreen) 통합 마커

지도 탭에서도 매칭 룸 마커를 핀 마커와 함께 노출한다. 마커 스타일을 핀 마커와 시각적으로 구분하되 `_computeClusters()` 패턴을 재사용한다. 지도 탭의 종목 필터에는 RPS·팔씨름을 포함한 전체 SportType을 그대로 유지한다(핀 마커와 공유).

### 5.3 방 상세 화면 (OpenRoomDetailScreen)

```
상단: 방 제목, 종목, 날짜/시간, 장소, 현재인원/최대인원, 상태 배지
      방장일 경우: 우측 메뉴 ⋮ → [방 정보 편집 / 일정 종료 / 알림 음소거]
      참여자일 경우: 우측 메뉴 ⋮ → [알림 음소거 / 방 나가기]
중단: 참여자 목록 (아바타 + 닉네임 + 차단/신고 태그)
      방장: 참여자 롱탭 → 강퇴 옵션
하단: 상태에 따른 UI 변화:
  - OPEN: "참여하기" 활성
  - CLOSED(FULL 또는 SCHEDULED): "참여하기" 비활성 + "모집 마감" 배지
    → 비참여자도 정보 열람 가능 (§N5)
  - ENDED: 채팅방 읽기 전용 + "종료됨" 배지 + "매너 평가" 버튼 노출
  - CANCELLED: "취소된 방" 배지, 채팅 열람 불가
```

### 5.4 방 생성 화면 (CreateOpenRoomScreen)

```
입력 필드:
- 종목 (OPEN_ROOM_SPORTS 화이트리스트 종목 선택 - 드롭다운 또는 칩)
- 경기 날짜 (달력 피커)
- 경기 시작 시각 (시간 피커)
- 장소 검색 (필수):
    · "장소 검색" 입력창 → 네이버 지역 검색 API 프록시 호출
    · 결과 리스트 선택 시 venue_name + 좌표 자동 채움
    · 또는 지도 핀 드롭 → 좌표 + venue_name 역지오코딩 자동 채움
- 최대 인원 (종목별 MemberRule에 따른 가변 UI):
    · range 종목: min~max 범위 스피너 또는 슬라이더
    · enum 종목: 라디오 또는 세그먼트 버튼 (예: "2명" / "4명")
- 방 제목 (최대 50자, 선택)
- 방 소개 (최대 200자, 선택)

클라이언트 검증:
- 경기 시각 > 현재 시각 + 30분

서버 검증:
- 동시 OPEN/CLOSED 룸 3개 미만
- 경기 시각 유효성
- sportType OPEN_ROOM_SPORTS 포함 여부
- maxMembers 종목별 MemberRule 준수 여부

제출 → POST /open-rooms → 성공 → OpenRoomDetailScreen(push)
```

### 5.5 단체 채팅 화면 (OpenRoomChatScreen)

기존 `ChatRoomScreen` 레이아웃 재활용. 차이점:
- 메시지 목록 상단에 방 정보 요약 카드 고정 표시
- 상대방 닉네임 옆 차단/신고 태그 표시
- 룸 종료/취소 상태이면 입력창 비활성화 + "이 방은 종료되었습니다" 표시
- 음소거 상태이면 상단에 "알림 음소거 중" 배지 표시

### 5.6 매너 평가 화면 (OpenRoomMannerRatingScreen)

```
타이틀: "함께한 분들을 평가해 주세요"
참여자 명단 (본인 제외, 중간 퇴장자 포함):
- 아바타 + 닉네임
- 1~5점 별점 선택

제출 → POST /open-rooms/:id/manner-ratings
완료 → 홈 탭으로 이동
딥링크: /open-rooms/{id}/manner-ratings
```

---

## 6. 데이터 모델

### 6.1 신규 테이블: `open_rooms`

```sql
CREATE TABLE open_rooms (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_user_id    UUID REFERENCES users(id) ON DELETE SET NULL,  -- 탈퇴 시 NULL, 트리거로 CANCELLED 전이
  sport_type      "SportType" NOT NULL,
  title           VARCHAR(50),
  description     VARCHAR(200),
  -- 장소 (venue_name 필수, 좌표 필수)
  venue_name      VARCHAR(255) NOT NULL,
  venue_location  GEOGRAPHY(Point, 4326) NOT NULL,  -- 좌표 필수: 네이버 검색 또는 핀 드롭으로 채움
  -- 일정
  scheduled_at    TIMESTAMPTZ NOT NULL,    -- 경기 시작 일시
  -- 인원 (DB CHECK는 외곽 범위만, 종목별 세부 검증은 서버 레벨)
  max_members     INT NOT NULL DEFAULT 4 CHECK (max_members BETWEEN 2 AND 22),
  current_members INT NOT NULL DEFAULT 1,
  -- 상태
  status          VARCHAR(20) NOT NULL DEFAULT 'OPEN'
                    CHECK (status IN ('OPEN','CLOSED','ENDED','CANCELLED')),
  closed_reason   VARCHAR(20)
                    CHECK (closed_reason IS NULL OR closed_reason IN ('FULL','SCHEDULED')),
  ended_at        TIMESTAMPTZ,
  -- 매너 평가 스킵 플래그 (어드민 강제 종료 시 TRUE; AD-08)
  skip_manner_rating BOOLEAN NOT NULL DEFAULT FALSE,
  -- 채팅방
  chat_room_id    UUID UNIQUE REFERENCES open_room_chat_rooms(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_open_rooms_status_scheduled ON open_rooms(status, scheduled_at);
CREATE INDEX idx_open_rooms_sport_status     ON open_rooms(sport_type, status);
CREATE INDEX idx_open_rooms_venue_location   ON open_rooms USING gist(venue_location);
CREATE INDEX idx_open_rooms_host             ON open_rooms(host_user_id);
```

**상태 전이:**

```
OPEN → CLOSED (closed_reason='SCHEDULED') : scheduled_at 도달 — 신규 입장 불가, 채팅 유지
OPEN → CLOSED (closed_reason='FULL')      : current_members >= max_members
CLOSED(FULL) → OPEN                       : 참여자 퇴장으로 current_members < max_members
OPEN → ENDED                              : 방장 수동 종료
OPEN → ENDED                              : scheduled_at +1h 자동 종료
CLOSED → ENDED                            : scheduled_at +1h 자동 종료
OPEN → CANCELLED                          : 방장 삭제 (soft delete)
OPEN/CLOSED → CANCELLED                   : 방장 계정 탈퇴 (트리거)
```

**방장 탈퇴 트리거:**

```sql
CREATE OR REPLACE FUNCTION fn_cancel_open_rooms_on_host_delete()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE open_rooms
  SET status = 'CANCELLED', updated_at = now()
  WHERE host_user_id = OLD.id
    AND status IN ('OPEN', 'CLOSED');
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_cancel_open_rooms_on_host_delete
  BEFORE DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION fn_cancel_open_rooms_on_host_delete();
```

### 6.2 신규 테이블: `open_room_members`

```sql
CREATE TABLE open_room_members (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  open_room_id  UUID NOT NULL REFERENCES open_rooms(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at       TIMESTAMPTZ,        -- 자발적 퇴장 시각 (NULL = 현재 참여 중)
  kicked_at     TIMESTAMPTZ,        -- 강퇴 시각 (NOT NULL이면 재참여 불가)
  kick_reason   VARCHAR(30)         -- RULE_VIOLATION / NO_SHOW_INTENT / OTHER
);

-- 활성 멤버 중복 방지 (재참여 허용을 위해 전체 UNIQUE 대신 부분 인덱스 사용)
CREATE UNIQUE INDEX uq_open_room_members_active
  ON open_room_members(open_room_id, user_id)
  WHERE left_at IS NULL AND kicked_at IS NULL;

-- 강퇴자 재참여 방지 인덱스
CREATE UNIQUE INDEX uq_open_room_members_kicked
  ON open_room_members(open_room_id, user_id)
  WHERE kicked_at IS NOT NULL;

-- 활성 멤버 조회 최적화 (D-09)
CREATE INDEX idx_open_room_members_active
  ON open_room_members(open_room_id)
  WHERE left_at IS NULL AND kicked_at IS NULL;

CREATE INDEX idx_open_room_members_room   ON open_room_members(open_room_id);
CREATE INDEX idx_open_room_members_user   ON open_room_members(user_id);
```

**재참여 정책:**
- 자발적 퇴장(`left_at IS NOT NULL`, `kicked_at IS NULL`): 재참여 가능
- 강퇴(`kicked_at IS NOT NULL`): 동일 방 재참여 불가. `JOIN` 시 서버에서 `kicked_at IS NOT NULL` 체크 후 `409 KICKED_USER` 반환

### 6.3 신규 테이블: `open_room_chat_rooms` / `open_room_chat_messages`

`team_chat_rooms` / `team_chat_messages` 구조 복제. 별도 테이블로 격리해 기존 팀 채팅 쿼리에 영향 없도록 한다.

```sql
CREATE TABLE open_room_chat_rooms (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  open_room_id UUID UNIQUE REFERENCES open_rooms(id) ON DELETE CASCADE,
  status       "RoomStatus" NOT NULL DEFAULT 'ACTIVE',
  last_message_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE open_room_chat_messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_room_id     UUID NOT NULL REFERENCES open_room_chat_rooms(id) ON DELETE CASCADE,
  sender_id        UUID REFERENCES users(id) ON DELETE SET NULL,  -- 탈퇴 시 NULL (메시지 본문 보존)
  message_type     "MessageType" NOT NULL DEFAULT 'TEXT',
  content          TEXT,
  image_url        TEXT,
  extra_data       JSONB NOT NULL DEFAULT '{}',
  is_deleted       BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_orcm_room_created  ON open_room_chat_messages(chat_room_id, created_at DESC);
CREATE INDEX idx_orcm_sender        ON open_room_chat_messages(sender_id);
```

비고: 개인 읽음 추적은 초기 버전 제외 — 팀 채팅과 동일하게 단순 처리한다.

### 6.4 신규 테이블: `open_room_mute`

```sql
CREATE TABLE open_room_mute (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  open_room_id UUID NOT NULL REFERENCES open_rooms(id) ON DELETE CASCADE,
  muted_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, open_room_id)
);

CREATE INDEX idx_open_room_mute_user ON open_room_mute(user_id);
```

음소거된 방에 대해서는 채팅 푸시(`CHAT_MESSAGE`) 및 `OPEN_ROOM_*` 카테고리 푸시를 모두 스킵한다. 소켓 이벤트는 정상 전달.

### 6.5 기존 테이블 변경: `manner_ratings`

`match_id` nullable 전환 + `open_room_id` 컬럼 추가 + `source` enum에 `OPEN_ROOM` 추가.

```sql
ALTER TABLE manner_ratings
  ALTER COLUMN match_id DROP NOT NULL,
  ADD COLUMN open_room_id UUID REFERENCES open_rooms(id) ON DELETE SET NULL;

ALTER TABLE manner_ratings
  ADD CONSTRAINT chk_manner_rating_source_ref
    CHECK (
      (match_id IS NOT NULL AND open_room_id IS NULL) OR
      (match_id IS NULL AND open_room_id IS NOT NULL)
    );

-- 기존 UNIQUE 제약 → 부분 인덱스로 교체 (source 포함)
CREATE UNIQUE INDEX uq_manner_ratings_match
  ON manner_ratings(match_id, rater_id, rated_user_id, source)
  WHERE match_id IS NOT NULL;

CREATE UNIQUE INDEX uq_manner_ratings_open_room
  ON manner_ratings(open_room_id, rater_id, rated_user_id, source)
  WHERE open_room_id IS NOT NULL;
```

`MannerRatingSource` enum에 `OPEN_ROOM` 값 추가:

```typescript
export enum MannerRatingSource {
  MATCH   = 'MATCH',
  OPEN_ROOM = 'OPEN_ROOM',  // 신규
}
```

### 6.6 기존 테이블 변경: `reports`

방 안에서 유저 신고 시 기존 `POST /reports` API 재사용 (`targetType: USER, targetId: 대상_userId`). 노쇼 신고를 위해 `reason` 허용값에 `'NO_SHOW'` 추가 (서버 Zod 스키마 `reason` 열거값 확장).

신고 시 "이 사용자도 차단" 체크박스가 체크된 경우 클라이언트에서 `POST /users/:id/block`을 신고 완료 후 추가 호출한다.

### 6.7 기존 테이블 변경: `notification_settings`

`openRoom BOOLEAN NOT NULL DEFAULT TRUE` 컬럼 추가.

```sql
ALTER TABLE notification_settings
  ADD COLUMN open_room BOOLEAN NOT NULL DEFAULT TRUE;
```

앱 설정 화면의 알림 설정 목록에 "매칭 룸" 항목 추가.

### 6.8 `enums.ts` 변경

```typescript
// RoomType에 OPEN_ROOM 추가
export enum RoomType {
  MATCH        = 'MATCH',
  SUPPORT      = 'SUPPORT',
  TEAM_MATCH   = 'TEAM_MATCH',
  TEAM_INTERNAL = 'TEAM_INTERNAL',
  OPEN_ROOM    = 'OPEN_ROOM',  // 신규
}

// KickReason 신규
export enum KickReason {
  RULE_VIOLATION   = 'RULE_VIOLATION',
  NO_SHOW_INTENT   = 'NO_SHOW_INTENT',
  OTHER            = 'OTHER',
}

// ClosedReason 신규
export enum ClosedReason {
  FULL      = 'FULL',
  SCHEDULED = 'SCHEDULED',
}
```

### 6.9 테이블 변경 요약

| 구분 | 테이블 | 변경 유형 |
|------|--------|-----------|
| 신규 | `open_rooms` | 생성 |
| 신규 | `open_room_members` | 생성 |
| 신규 | `open_room_chat_rooms` | 생성 |
| 신규 | `open_room_chat_messages` | 생성 |
| 신규 | `open_room_mute` | 생성 |
| 변경 | `manner_ratings` | `match_id` nullable, `open_room_id` 컬럼 추가, UNIQUE 재설계, source enum 확장 |
| 변경 | `notification_settings` | `open_room` 컬럼 추가 |
| 변경 | `enums.ts` | `RoomType`, `MannerRatingSource`, `KickReason`, `ClosedReason` 추가 |

### 6.10 종목별 인원 규칙 (SportRoomMemberRule)

#### MemberRule 타입 정의

```typescript
// server/src/modules/open-room/sport-rules.ts

type MemberRule =
  | { kind: 'range'; min: number; max: number }
  | { kind: 'enum'; allowed: number[] };
```

#### OPEN_ROOM_SPORTS 화이트리스트 및 종목별 규칙

```typescript
export const SPORT_ROOM_MEMBER_RULES: Record<string, MemberRule> = {
  GOLF:                   { kind: 'range', min: 2, max: 4 },
  BILLIARDS:              { kind: 'range', min: 2, max: 4 },
  BILLIARDS_4BALL:        { kind: 'range', min: 2, max: 4 },
  BILLIARDS_3CUSHION:     { kind: 'range', min: 2, max: 4 },
  TENNIS:                 { kind: 'enum',  allowed: [2, 4] },
  BADMINTON:              { kind: 'enum',  allowed: [2, 4] },
  TABLE_TENNIS:           { kind: 'enum',  allowed: [2, 4] },
  BOWLING:                { kind: 'range', min: 2, max: 8 },
  SOCCER:                 { kind: 'range', min: 4, max: 22 },
  BASKETBALL:             { kind: 'range', min: 2, max: 10 },
  BASEBALL:               { kind: 'range', min: 4, max: 18 },
  // ROCK_PAPER_SCISSORS: 매칭 룸 미지원 (1:1 미니게임)
  // ARM_WRESTLING:       매칭 룸 미지원 (1:1 미니게임)
};

export const OPEN_ROOM_SPORTS = Object.keys(SPORT_ROOM_MEMBER_RULES);
```

#### 종목별 인원 규칙 표

| SportType | kind | 값 | 비고 |
|-----------|------|-----|------|
| GOLF | range | 2~4 | |
| BILLIARDS | range | 2~4 | |
| BILLIARDS_4BALL | range | 2~4 | |
| BILLIARDS_3CUSHION | range | 2~4 | |
| TENNIS | enum | [2, 4] | 단식/복식 |
| BADMINTON | enum | [2, 4] | 단식/복식 |
| TABLE_TENNIS | enum | [2, 4] | 단식/복식 |
| BOWLING | range | 2~8 | |
| SOCCER | range | 4~22 | 풋살 미니매치~정식 11vs11 |
| BASKETBALL | range | 2~10 | 1on1~5vs5 |
| BASEBALL | range | 4~18 | 캐치볼 연습~사회인 야구 9vs9 |
| ROCK_PAPER_SCISSORS | — | **매칭 룸 미지원** | 1:1 미니게임 |
| ARM_WRESTLING | — | **매칭 룸 미지원** | 1:1 미니게임 |

#### 서버 검증 로직

- `POST /open-rooms`, `PATCH /open-rooms/:id` 요청 시:
  1. `sportType`이 `OPEN_ROOM_SPORTS`에 없으면 `400 SPORT_NOT_SUPPORTED` 반환
  2. `maxMembers`가 해당 종목 `MemberRule`을 위반하면 `400 INVALID_MAX_MEMBERS_FOR_SPORT` 반환
     - `range`: `maxMembers < min || maxMembers > max`
     - `enum`: `!allowed.includes(maxMembers)`
- DB `CHECK (max_members BETWEEN 2 AND 22)`는 전체 외곽 범위만 보호. 세부 검증은 서버 레벨에서 담당.
- 기본값 `DEFAULT 4`는 DB에서 유지하되, 클라이언트가 종목 선택 시 해당 종목의 권장 기본값을 별도 적용한다.

---

## 7. API 명세

### 7.1 REST 엔드포인트

#### 장소 검색 (네이버 지역 검색 API 프록시)

```
GET /places/search?query=...
권한: authenticate
쿼리:
  query: string   // 검색 키워드 (필수)
응답 200:
{
  success: true,
  data: Array<{
    name: string,
    roadAddress: string,
    jibunAddress: string,
    latitude: number,
    longitude: number,
    mapx: string,   // 네이버 응답 원본 좌표 (카텍 x)
    mapy: string    // 네이버 응답 원본 좌표 (카텍 y)
  }>
}
비고:
  - 클라이언트 API 키 노출 방지를 위한 서버 프록시
  - 네이버 지역 검색 API 인증: 환경변수 NAVER_SEARCH_CLIENT_ID, NAVER_SEARCH_CLIENT_SECRET 사용
  - 카카오 로컬 API는 향후 검토 가능 옵션 (앱이 flutter_naver_map 사용 중이므로 네이버 우선)
```

#### 방 생성

```
POST /open-rooms
권한: authenticate + requireVerified
요청:
{
  sportType: SportType,          // OPEN_ROOM_SPORTS 화이트리스트만 허용
  title?: string,                // max 50
  description?: string,          // max 200
  venueName: string,             // max 255, 필수
  venueLatitude: number,         // 필수 (좌표 필수화)
  venueLongitude: number,        // 필수 (좌표 필수화)
  scheduledAt: string,           // ISO 8601
  maxMembers: number             // 종목별 MemberRule 준수
}
응답 201:
{ success: true, data: OpenRoom }
에러:
- 400 INVALID_SCHEDULED_AT         경기 시각이 현재 + 30분 미만
- 400 SPORT_NOT_SUPPORTED          OPEN_ROOM_SPORTS에 없는 종목
- 400 INVALID_MAX_MEMBERS_FOR_SPORT 해당 종목 인원 규칙 위반
- 403 NOT_VERIFIED                 본인인증 미완료
- 409 TOO_MANY_ACTIVE_ROOMS        OPEN/CLOSED 상태 룸 3개 이상 보유
```

#### 방 목록 (지도/목록용)

```
GET /open-rooms
권한: authenticate
쿼리:
  sportType?: SportType
  lat?: number                // 중심 위도
  lng?: number                // 중심 경도
  radiusKm?: number           // 검색 반경 (기본 20, 최대 100). 미지정 시 반경 필터 없음
  status?: 'OPEN'|'CLOSED'    // 기본 OPEN만
  limit?: number              // 기본 50
응답 200:
{ success: true, data: OpenRoom[] }
비고:
  - 모든 방이 venue_location을 보유하므로 지도 마커 노출 가능
  - 양방향 차단 관계(`user_blocks`)에 있는 유저의 방 자동 제외 (D-18)
```

#### 방 상세

```
GET /open-rooms/:id
권한: authenticate
응답 200:
{ success: true, data: OpenRoom & { members: OpenRoomMember[] } }
비고: 차단 관계에 있는 유저의 방 상세 조회도 차단 필터 적용 (D-18)
```

#### 방 수정 (방장 전용)

```
PATCH /open-rooms/:id
권한: authenticate
요청: (방 생성 필드 중 수정할 항목만. venueLatitude/venueLongitude 수정 시에도 둘 다 필수)
응답 200: { success: true, data: OpenRoom }
에러:
- 400 SPORT_NOT_SUPPORTED          OPEN_ROOM_SPORTS에 없는 종목
- 400 INVALID_MAX_MEMBERS_FOR_SPORT 해당 종목 인원 규칙 위반
- 403 NOT_HOST
- 409 NOT_OPEN    OPEN 상태가 아님
소켓: OPEN_ROOM_UPDATED 이벤트 전파, 모든 참여자에게 푸시
```

#### 방 참여

```
POST /open-rooms/:id/join
권한: authenticate + requireVerified
요청: (없음)
응답 200:
{ success: true, data: { chatRoomId: string } }
에러:
- 409 ROOM_FULL           정원 초과
- 409 ROOM_CLOSED         모집 마감 (scheduled_at 경과 또는 정원 도달)
- 409 ROOM_ENDED          룸 종료
- 409 ROOM_CANCELLED      룸 취소
- 409 ALREADY_JOINED      이미 활성 참여 중
- 409 KICKED_USER         해당 방에서 강퇴된 유저
- 403 NOT_VERIFIED        본인인증 미완료
```

#### 방 퇴장

```
POST /open-rooms/:id/leave
권한: authenticate
응답 200: { success: true }
에러:
- 403 HOST_CANNOT_LEAVE   방장은 퇴장 불가 (종료 후 퇴장)
```

#### 방 종료 (방장 전용)

```
POST /open-rooms/:id/end
권한: authenticate
응답 200: { success: true }
에러:
- 403 NOT_HOST
- 409 ALREADY_ENDED
```

#### 방 삭제 → CANCELLED (soft delete, 방장 전용)

```
DELETE /open-rooms/:id
권한: authenticate
응답 200: { success: true }
동작: status → 'CANCELLED' (row 보존, 채팅·평가 기록 보존)
에러:
- 403 NOT_HOST
- 409 ALREADY_ENDED
- 409 ALREADY_CANCELLED
```

#### 참여자 목록

```
GET /open-rooms/:id/members
권한: authenticate
응답 200:
{ success: true, data: OpenRoomMember[] }
```

#### 강퇴 (방장 전용)

```
DELETE /open-rooms/:id/members/:userId
권한: authenticate (방장만)
요청: { reason?: KickReason }  // 기본 OTHER
응답 200: { success: true }
에러:
- 403 NOT_HOST
- 404 MEMBER_NOT_FOUND
- 403 CANNOT_KICK_SELF
- 409 ROOM_ENDED / ROOM_CANCELLED
소켓: OPEN_ROOM_KICKED 이벤트 (강퇴된 유저에게)
푸시: 강퇴된 유저에게 알림
```

#### 채팅 메시지 목록

```
GET /open-rooms/:id/messages
권한: authenticate
쿼리:
  cursor?: string
  limit?: number    // 기본 50, 최대 100
응답 200:
{
  success: true,
  data: Message[],
  meta: { cursor: string|null, hasMore: boolean }
}
비고: ENDED 상태 룸은 종료 후 90일간 조회 가능
```

#### 매너 평가

```
POST /open-rooms/:id/manner-ratings
권한: authenticate
요청:
{
  ratings: Array<{ ratedUserId: string; score: number }>  // score 1~5
}
응답 201: { success: true }
에러:
- 409 ROOM_NOT_ENDED
- 409 ALREADY_RATED
- 409 RATING_EXPIRED     종료 후 72시간 초과
- 400 INVALID_SCORE
- 400 RATE_SELF
- 400 NOT_A_MEMBER
```

#### 알림 음소거

```
POST /open-rooms/:id/mute
권한: authenticate
응답 200: { success: true }

DELETE /open-rooms/:id/mute
권한: authenticate
응답 200: { success: true }
```

### 7.2 WebSocket 이벤트 (기존 Socket.io 게이트웨이 확장)

#### 클라이언트 → 서버

| 이벤트 | 페이로드 | 설명 |
|--------|----------|------|
| `JOIN_ROOM` | `{ roomId }` | 기존과 동일. open_room_chat_room도 처리 |
| `LEAVE_ROOM` | `{ roomId }` | 기존과 동일 |
| `SEND_MESSAGE` | `{ roomId, content, messageType, extraData? }` | 기존과 동일. rate-limit: 동일 유저 1초당 5메시지 |
| `JOIN_OPEN_ROOM` | `{ openRoomId }` | 룸 상태 변경 이벤트 수신용 룸 조인. 서버에서 활성 멤버 확인 미들웨어 적용 |
| `LEAVE_OPEN_ROOM` | `{ openRoomId }` | 룸 상태 변경 이벤트 수신 해제 |

**소켓 권한 (D-11):** `JOIN_OPEN_ROOM` 이벤트 수신 시 `open_room_members`에서 `left_at IS NULL AND kicked_at IS NULL` 인 활성 멤버인지 미들웨어로 확인한다. 비활성 멤버(퇴장·강퇴)는 룸 상태 소켓 이벤트 수신 불가.

#### 서버 → 클라이언트

| 이벤트 | 페이로드 | 발생 시점 |
|--------|----------|-----------|
| `NEW_MESSAGE` | `{ id, roomId, senderId, sender, content, messageType, extraData, createdAt }` | 기존 그대로 |
| `OPEN_ROOM_MEMBER_JOINED` | `{ openRoomId, user: { id, nickname, profileImageUrl }, currentMembers }` | 누군가 방 참여 시 |
| `OPEN_ROOM_MEMBER_LEFT` | `{ openRoomId, userId, currentMembers }` | 자발적 퇴장 시 |
| `OPEN_ROOM_KICKED` | `{ openRoomId, userId, reason }` | 강퇴 시 (강퇴된 유저에게만) |
| `OPEN_ROOM_UPDATED` | `{ openRoomId, changes }` | 방 정보 수정 시 |
| `OPEN_ROOM_CLOSED` | `{ openRoomId, closedReason }` | 모집 마감 (scheduled_at 도달 또는 정원 도달) |
| `OPEN_ROOM_ENDED` | `{ openRoomId, endedAt }` | 방 종료 (수동/자동) |
| `OPEN_ROOM_CANCELLED` | `{ openRoomId }` | 방 취소 |

**소켓 룸 네이밍:**
- 채팅: `room:${chatRoomId}` (기존 방식 그대로)
- 룸 상태: `openroom:${openRoomId}` (신규)

---

## 8. 정책

### 8.1 모집 마감 조건

| 조건 | 동작 |
|------|------|
| `scheduled_at <= now()` | `status → CLOSED`, `closed_reason → 'SCHEDULED'`. 신규 참여 거부 |
| `current_members >= max_members` | `status → CLOSED`, `closed_reason → 'FULL'`. 퇴장 시 `status → OPEN` 복귀, `closed_reason → NULL` |

마감 전환(`SCHEDULED`)은 BullMQ Delayed Job 또는 cron(1분 주기)이 담당한다. 정원 도달 전환(`FULL`)은 `POST /open-rooms/:id/join` 트랜잭션 내에서 즉시 처리한다.

### 8.2 자동 종료 조건

`scheduled_at + 1시간` 도달 시 서버 스케줄 워커가 상태를 `ENDED`로 전환. 응답 객체에는 항상 `closed_reason` 필드가 포함된다(ENDED/CANCELLED 상태에서는 `null`).

### 8.3 본인인증 게이트 연계

KCP 인증(`sports_profiles.is_verified = true` 또는 `users.ci IS NOT NULL`) 여부를 기준으로 게이트를 발동한다. **방 생성(`POST /open-rooms`)과 방 참여(`POST /open-rooms/:id/join`) 모두**에 `requireVerified` 미들웨어를 적용한다. 방 생성자(방장)만 인증하고 참여자는 비인증 가능한 형평성 문제를 방지하기 위한 확정 정책이다.

### 8.4 차단·신고 통합 동작

#### 이중 차단 정책

매칭 룸에서 차단은 두 가지 강도로 동작한다:

| 정책 | 동작 범위 | 설명 |
|------|----------|------|
| **strong block (지도 숨김)** | `GET /open-rooms` 목록 + 방 상세 | 양방향 차단 관계에 있는 유저의 방을 자동 제외. 사전 노출 차단 |
| **weak block (닉네임 태그)** | 닉네임이 노출되는 모든 화면 | 같은 방 동거 허용. 닉네임 옆 태그만 표시 |

- 차단 유저와 같은 방에 이미 함께 있는 경우(D-13): 강제 퇴장 없음. 태그 표시(weak block)만 적용. 강제 강퇴는 사회적 마찰·박탈감이 크고 방장 권한 정책과 충돌하므로 v2에서 제외한다.
- 차단 유저가 새로 참여하려는 경우(D-18): `GET /open-rooms` 응답에서 해당 방이 이미 제외되므로 진입 자체가 차단된다.
- 차단은 기존 `user_blocks` 테이블 재사용. 매칭 룸에서 차단하면 1:1 랭크·친선 매칭에도 즉시 반영.

#### 신고 (`reports`)

- `POST /reports` 기존 API 재사용. `targetType: USER, targetId: 대상_유저_id, reason: 'NO_SHOW'|...`
- 신고 다이얼로그 UX: "이 사용자도 차단" 체크박스를 신고 화면 하단에 표시. 체크 시 신고 완료 후 `POST /users/:id/block` 추가 호출.
- 어드민 신고 큐 통합 — 별도 큐 없음.

#### 태그 표시 규칙

닉네임이 노출되는 모든 화면에서 차단/신고 태그를 표시한다:

| 상황 | 태그 |
|------|------|
| 내가 상대를 차단한 경우 | "차단" |
| 내가 상대를 신고한 경우 | "신고" |
| 두 경우 모두 | "차단" (우선 표시) |

태그는 **나에게만** 보인다. 적용 화면:
- 방 참여자 목록 및 채팅 메시지 발신자 닉네임 (매칭 룸 채팅 + 팀 채팅)
- 프로필 화면 (`profile_screen.dart`) — 타인 프로필 조회 시
- 1:1 채팅방 발신자 닉네임
- 매너 평가 화면 참여자 명단
- 매칭 목록 / 매칭 요청 목록 등 닉네임 노출 위치 전반
- 커뮤니티 게시판 댓글 작성자 닉네임 (`pin_board_screen.dart` 등)

구현: `UserNicknameWithBadge` 공통 위젯에 차단/신고 태그 분기를 추가한다. 닉네임이 노출되는 모든 화면에서 동일하게 적용하며 본인에게만 보인다.

### 8.5 매너 평가 규칙

- 평가 가능 조건: 룸 상태 `ENDED` + 해당 룸의 참여 이력 존재 (`open_room_members.joined_at IS NOT NULL`)
- 평가 기간: 종료 후 **72시간** 이내 (이후 `409 RATING_EXPIRED`)
- 대상: 같은 방의 참여자 (본인 제외). 중간에 퇴장하거나 강퇴된 참여자도 포함
- 점수: 1~5점 정수
- 집계: `sports_profiles.manner_total += score`, `manner_count += 1`
- source: `MannerRatingSource.OPEN_ROOM`
- 강제 여부: **선택** (패널티 없음)
- 푸시 알림 스킵: `open_rooms.skip_manner_rating = TRUE` 인 룸은 매너 평가 푸시 미발송 (어드민 강제 종료 케이스, AD-08). API 자체는 호출 가능하나 일반적으로 평가 동선 진입 X

### 8.6 노쇼 처리

매칭 룸은 양방향 결과 입력 구조가 없으므로 별도 노쇼 자동 패널티 없음. 방 안에서 `targetType: USER, reason: 'NO_SHOW'` 신고로 대체.

### 8.7 강퇴 정책 (신규)

방장만 강퇴할 수 있다.

| 항목 | 정책 |
|------|------|
| 권한 | 방장 전용 (`host_user_id = 요청자`) |
| 가능 상태 | `OPEN`, `CLOSED` 상태에서만 가능. `ENDED`, `CANCELLED` 불가 |
| 강퇴 사유 | `KickReason` enum 선택: `RULE_VIOLATION` / `NO_SHOW_INTENT` / `OTHER` |
| DB 처리 | `open_room_members.kicked_at = now()`, `kick_reason` 기록 |
| 재참여 | 강퇴된 유저는 동일 방 재참여 불가 (`uq_open_room_members_kicked` 인덱스로 차단) |
| 알림 | 강퇴된 유저에게 푸시 알림 + 소켓 이벤트 `OPEN_ROOM_KICKED` |
| 자기 강퇴 | 불가 (`403 CANNOT_KICK_SELF`) |

---

## 9. 푸시 알림 시나리오

기존 `notificationService.send()` 인프라 재사용. 알림 카테고리: `openRoom` (신규, `notification_settings.open_room` 컬럼).

| 이벤트 | 수신자 | 알림 제목 | 알림 본문 | 음소거 적용 |
|--------|--------|-----------|-----------|------------|
| 새 참여자 입장 | 방장 | `새 참여자가 입장했습니다` | `{닉네임}님이 {방 제목}에 참여했습니다` | O |
| 채팅 새 메시지 | 룸 참여자 (미열람) | `{닉네임}님의 메시지` | 내용 앞 50자 | O |
| 모집 마감 임박 (30분 전) | 방장 | `모집 마감 30분 전` | `{방 제목} 경기 30분 후 모집이 마감됩니다` | O |
| 모집 마감 | 모든 참여자 | `모집이 마감되었습니다` | `{방 제목} 모집이 마감됩니다` | O |
| 룸 자동 종료 | 모든 참여자 | `경기가 종료되었습니다` | `{방 제목}을 함께한 분들을 평가해 주세요` | O |
| 방장 수동 종료 | 참여자(방장 제외) | `경기가 종료되었습니다` | `{방 제목}을 함께한 분들을 평가해 주세요` | O |
| 강퇴 | 강퇴된 유저 | `방에서 퇴장되었습니다` | `{방 제목}에서 퇴장 처리되었습니다` | X (음소거 무관 전달) |
| 방 정보 수정 | 모든 참여자 | `방 정보가 변경되었습니다` | `{방 제목}의 일정 또는 장소가 변경되었습니다` | O |

**딥링크 패턴:**
- `/open-rooms/{id}` → 방 상세 화면
- `/open-rooms/{id}/manner-ratings` → 매너 평가 화면

**FCM 채널 매핑 (Android):**
- `OPEN_ROOM_*` 타입 → `open_room` 채널 (신규)

---

## 10. 어드민 영향 범위

### 10.1 신고 큐 통합

별도 변경 없음. 기존 어드민 신고 목록에 매칭 룸 내 신고가 자동 포함된다. 초기 버전에서는 클라이언트가 신고 `description` 필드에 방 ID를 포함하도록 유도한다.

### 10.2 룸 모니터링 화면

초기 버전에서는 신규 화면 불필요. 다음 조건 발생 시 재검토:
- 일 평균 활성 룸 50개 이상
- 신고 건수 중 OPEN_ROOM 관련이 10% 이상

---

## 11. 마이그레이션·롤아웃 계획

### 11.1 1.3.11 내 의존성

| 작업 | 의존 방향 | 비고 |
|------|-----------|------|
| 소셜 로그인 (네이버/카카오) | 독립 | 동일 버전, 무관 |
| 본인인증 게이트 변경 (`verification_gate.dart`) | 매칭 룸 → 게이트 의존 | 게이트 구현 완료 후 매칭 룸 엔드포인트에 `requireVerified` 적용 |
| KCP `is_verified` 컬럼 | 게이트가 이미 사용 중 | 추가 마이그레이션 없음 |

### 11.2 DB 마이그레이션 순서

```
1. notification_settings: open_room 컬럼 추가
2. manner_ratings: match_id nullable + open_room_id 컬럼 추가 + 부분 인덱스 교체 + source enum 확장
3. enums.ts: RoomType/KickReason/ClosedReason/MannerRatingSource 추가 → DB enum ALTER
4. open_room_chat_rooms 테이블 생성
5. open_rooms 테이블 생성 (venue_location NOT NULL, chat_room_id FK → open_room_chat_rooms,
   max_members CHECK BETWEEN 2 AND 22)
   + 방장 탈퇴 트리거 등록
6. open_room_members 테이블 생성 + 부분 인덱스
7. open_room_chat_messages 테이블 생성
8. open_room_mute 테이블 생성
```

비고: `open_rooms` 테이블은 신규 생성이므로 `venue_location NOT NULL` 제약은 ALTER 없이 CREATE 시 적용. 기존 데이터 마이그레이션 불필요.

### 11.3 서버 배포

마이그레이션 완료 후 무중단 배포. `open_rooms` 관련 라우트는 신규이므로 기존 기능에 영향 없음.

`manner_ratings.match_id` nullable 전환은 기존 1:1 매칭 평가 코드(`matching.service.ts`, 매너 평가 관련 함수)에서 `matchId: undefined` 케이스를 처리해야 한다.

환경변수 추가 필요 (AWS Parameter Store 또는 `.env`):
- `NAVER_SEARCH_CLIENT_ID` — 네이버 검색 API 클라이언트 ID
- `NAVER_SEARCH_CLIENT_SECRET` — 네이버 검색 API 클라이언트 시크릿

### 11.4 앱 롤아웃

- 바텀 탭 변경(인덱스 2 신규 삽입)은 앱 심사 배포 필요 (`app/submit.sh`)
- 서버 배포 선행 → 앱 심사 제출 (서버-클라이언트 하위 호환: 신규 API만 추가)
- 1.3.10 이하 클라이언트는 매칭 룸 탭 자체가 없으므로 API 미호출 → 충돌 없음

### 11.5 스케줄 워커 추가 (BullMQ)

기존 `matching-queue.worker.ts` 패턴 참고.

| 작업 | 트리거 | 로직 |
|------|--------|------|
| `OPEN_ROOM_CLOSE` | `scheduledAt` 도달 | `status → CLOSED`, `closed_reason → 'SCHEDULED'`, `OPEN_ROOM_CLOSED` 소켓 전파, 모집 마감 푸시 |
| `OPEN_ROOM_END` | `scheduledAt + 1h` 도달 | `status → ENDED`, `OPEN_ROOM_ENDED` 소켓 전파, 종료 푸시 |
| `OPEN_ROOM_REMIND` | `scheduledAt - 30m` | 모집 마감 임박 푸시 (방장) |

방 생성 시(`POST /open-rooms`) 위 세 BullMQ Delayed Job을 예약한다.

---

## 12. 최종 결정 사항 (D-01 ~ D-22)

> v2.1에서 D-01, D-02, D-10, D-11, D-16이 재확정됨. 나머지 항목은 v2 값 유지.

| # | 항목 | 확정값 | 채택 근거 |
|---|------|--------|-----------|
| D-01 | 장소 입력 방식 | `venue_name` 필수 + `venue_location` **NOT NULL 필수**. 네이버 지역 검색 API 프록시(`GET /places/search`) 도입. 카카오 로컬 API는 향후 검토 옵션 | 앱이 `flutter_naver_map` SDK 사용 중이므로 네이버 API로 일관성 확보. 모든 방이 지도 표시 가능하게 좌표 필수화 |
| D-02 | 인원 구조 | 종목별 `MemberRule` 적용 (`SPORT_ROOM_MEMBER_RULES`). ROCK_PAPER_SCISSORS·ARM_WRESTLING은 매칭 룸 미지원. DB CHECK `BETWEEN 2 AND 22`, 세부 검증은 서버 레벨 | 1:1 미니게임 종목은 룸 모집 부적합. 종목 특성에 맞는 인원 범위 적용으로 UX 개선 |
| D-03 | 대기열 | 없음 (정원 초과 시 거부) | 대기열 UX 복잡도 대비 초기 수요 불명확 |
| D-04 | 참여 방식 | 자유 입장 (방장 승인 없음) | 승인 방식은 개발 공수 2~3배. 초기 마찰 최소화 우선 |
| D-05 | 채팅 인프라 | `open_room_chat_rooms` + `open_room_chat_messages` 신규 테이블 (team_chat 패턴 재사용) | 기존 테이블 확장 시 멤버십 권한 관리 복잡. 격리가 유지보수 유리 |
| D-06 | 매너 평가 강제도 | 선택 (패널티 없음). 평가 기간 72h | 강제 방식은 UX 부담. 초기 데이터 수집 후 강제화 여부 재검토 |
| D-07 | 자동 종료 시점 | `scheduled_at + 1h` 고정 | 단순성 우선. 종목별 경기 시간 편차는 v3 이후 고려 |
| D-08 | 종목 enum | 기존 `SportType` 그대로 사용 (룸 생성은 `OPEN_ROOM_SPORTS` 화이트리스트로 제한) | 별도 enum 분리 시 종목 필터 UI 이중 관리 필요 |
| D-09 | 본인인증 게이트 발동 시점 | 방 생성 + 방 참여 **둘 다** | 방장만 인증하고 참여자는 비인증 허용하면 형평성 훼손 |
| D-10 | 차단/신고 태그 노출 범위 | **닉네임이 노출되는 모든 화면에서 표시** — 방 안 + 프로필·1:1 채팅·매너 평가·매칭 목록·팀 채팅·**커뮤니티 게시판 댓글 작성자** 모두 포함 | 차단/신고 정보는 닉네임이 보이는 모든 맥락에서 일관되게 표시하는 것이 UX상 자연스러움. 게시판 익명성보다 "내가 차단·신고한 상대는 어디서든 식별 가능"이라는 일관성 우선 |
| D-11 | 바텀 탭 배치 | **인덱스 2 (핀 다음)에 "룸" 탭 삽입**. 기존 매칭(2→3)·마이(3→4) 한 칸 이동. `AdaptiveBottomNavigationBar` 위젯 종류 유지, entries 배열만 확장 | 핀 탭 바로 다음 위치로 지도 기반 탐색 동선과 자연스럽게 연결. 5번째(마지막) 배치 대비 발견성 향상 |
| D-12 | 알림 카테고리 | `openRoom` 신규 카테고리 (`notification_settings.open_room` 컬럼). D-22와 통합 | MATCH 재사용 시 유저가 매칭 알림과 구분 불가 |
| D-13 | 차단 유저 방 동거 | weak block: 같은 방 진입 허용, 태그 표시만 | 강제 강퇴는 방장 권한 정책과 충돌. D-18로 진입 전 노출 자체가 차단됨 |
| D-14 | 재참여 허용 여부 | 허용. 부분 UNIQUE로 전환, `kicked_at` 컬럼으로 강퇴자만 차단 | 자발적 퇴장 후 재참여는 자연스러운 UX. 강퇴자 재입장만 방지 |
| D-15 | 방 정보 수정 API | 포함. `PATCH /open-rooms/:id`. 방장 전용, OPEN 상태만. 변경 시 참여자 전원 푸시 + `OPEN_ROOM_UPDATED` 이벤트 | 날짜·장소 변경 필요성 있음. 모집 마감 후는 실익 없으므로 OPEN 한정 |
| D-16 | 방장 위임 정책 | **방장 위임 없음. 방장 부재 시에도 자동 위임 없음, 자동 종료까지 운영** | 위임 UX 복잡도 대비 초기 수요 불명확. 방장 탈퇴 시 트리거로 CANCELLED 자동 처리되므로 위임 없이도 운영 가능 |
| D-17 | CANCELLED 처리 방식 | soft delete: `status → CANCELLED`. row·채팅·평가 기록 모두 보존 | 감사 추적, 어드민 모니터링, 추후 복구 가능성 고려 |
| D-18 | 차단 유저 방 자동 숨김 | `GET /open-rooms` + 방 상세에서 양방향 `user_blocks` 자동 필터 | 차단 유저의 방을 노출하면 차단 의미 반감 |
| D-19 | 유저 탈퇴 시 처리 | 방장: `host_user_id` FK `ON DELETE SET NULL` + 트리거로 CANCELLED 전이. 멤버: `user_id` FK `ON DELETE CASCADE`. 채팅 메시지: `sender_id` `ON DELETE SET NULL` (메시지 본문 보존) | 방장 부재 방은 자동 취소가 가장 안전. 메시지 삭제 시 컨텍스트 단절 |
| D-20 | 정원 도달 상태 전이 | 정원 도달 시 `CLOSED(FULL)`, 퇴장 시 `OPEN` 복귀. `closed_reason` enum으로 두 종류 구분 | 클라이언트가 status 단일 필드로 분기 가능. 퇴장 시 자동 재오픈으로 유연성 확보 |
| D-21 | 룸 내 차단 의미 | weak block (D-13과 동일). 강한 차단(강제 강퇴) 없음 | 강한 차단은 사회적 마찰·박탈감 큼. D-18의 사전 필터로 충분 |
| D-22 | 방 단위 알림 음소거 | `open_room_mute` 테이블 신설. 채팅 푸시·OPEN_ROOM_* 푸시 모두 음소거. D-12 `openRoom` 카테고리와 통합 | 활성 룸에서 채팅이 많을 때 유저 이탈 방지 |

---

## 13. 기존 시스템 활용 정리

| 기존 시스템 | 매칭 룸 활용 방식 |
|------------|----------------|
| `team_chat_rooms` + `team_chat_messages` 패턴 | `open_room_chat_rooms` + `open_room_chat_messages` 테이블 구조 복제 |
| `map_screen.dart` `_computeClusters()` / `_addPinMarkers()` | 매칭 룸 마커 렌더링에 동일 클러스터링 패턴 적용 |
| `AppTheme.sportGradients` | 13개 SportType 중 정의된 9개 색상 재사용. 미정의 4개(BILLIARDS, SOCCER, BASKETBALL, BASEBALL)는 primaryColor fallback |
| `user_blocks` (양방향 쿼리 패턴) | `matching.service.ts`와 동일한 `(blocker=A AND blocked=B) OR (blocker=B AND blocked=A)` 패턴 |
| `notificationService.send()` | 신규 `openRoom` 카테고리 추가만으로 기존 인프라 재사용 |
| BullMQ Delayed Job | `matching-queue.worker.ts` 패턴 참고해 3개 작업 신규 등록 |
| `requireVerified` 미들웨어 | 방 생성·방 참여 두 엔드포인트에 적용 |
| `flutter_naver_map` SDK (기존 앱 탑재) | 네이버 지역 검색 API 도입 근거. 지도 SDK와 동일 공급사로 일관성 확보 |
| `geocoding` 패키지 (기존 앱 탑재) | 핀 드롭 시 reverse geocoding으로 venue_name 자동 채움 |

---

## 14. 운영 메모 (Operational Notes)

### 위치 프라이버시

v2에서는 현재 핀 시스템과 동일하게 정확 좌표를 지도에 노출한다. v3 이후 100m 격자 마스킹(좌표를 100m 단위로 반올림해 정확 위치 비공개) 도입을 검토할 수 있다.

### 종료 채팅 보존 정책

ENDED 상태 룸의 채팅 기록은 종료 후 **90일**간 열람 가능. 90일 이후 어드민 측 아카이브 배치 잡으로 분리 저장(즉시 구현은 v2 범위 외, 정책만 확정). 아카이브 전까지는 `GET /open-rooms/:id/messages` API로 정상 조회 가능.

### KPI 측정

| 지표 | 측정 방법 |
|------|----------|
| 일 활성 룸 수 | `open_rooms`에서 해당 일 OPEN/CLOSED/ENDED 상태 카운트 |
| 평균 참여 인원 | `open_rooms.current_members` 평균 (ENDED 시점 스냅샷) |
| 평균 지속 시간 | `ended_at - created_at` 평균 |
| 매너 평가 제출률 | ENDED 룸 중 `manner_ratings` 제출한 유저 비율 |
| 강퇴율 | ENDED 룸 대비 `kicked_at IS NOT NULL` 레코드 수 |
| 신고 발생률 | `reports`에서 신고 description에 방 ID 포함된 건수 |
| 차단 발생률 | 매칭 룸 세션 중 발생한 `user_blocks` 신규 생성 수 (측정 한계 있음) |

---

## 15. 참고 문서

- `docs/design-matching.md` — 랭크·친선 매칭 아키텍처
- `docs/design-pin-system.md` — 핀 시스템 설계
- `docs/design-report-system.md` — 신고/문의 시스템
- `docs/manner-score-matching-plan.md` — 매너 점수 매칭 반영
- `docs/push-notification-spec.md` — 푸시 알림 명세
- `docs/design-matching-glicko2.md` — Glicko-2 레이팅 알고리즘
