# 지도 종목 핫스팟 + 자동매칭 복수 타깃 기획서

작성일: 2026-06-16 / 상태: 기획 확정 (미구현)

---

## 1. 개요와 배경

지도에 핀이 "이름 + 활동 인원수"만 보여줘서, 사용자가 **"내 종목으로 어디 가면 실제로 매칭이 되는지"** 를 알 수 없다.
선택한 종목(볼링이면 🎳, 골프면 ⛳) 기준으로 **사람이 많고 + 지금 매칭이 올라온 핀**을 지도에서 한눈에 보이게 하고,
그 흐름을 자동매칭 설정(복수 핀 × 복수 종목)까지 연결한다.

핵심 인사이트: 사용자가 보고 싶은 건 "인구"가 아니라 **"매칭이 잘 될 곳"**.
그래서 두 신호를 구분하고 위계를 둔다.

| 신호 | 의미 | 데이터 출처 | 성격 |
|---|---|---|---|
| **(A) 인구 밀집** | 그 종목 사람이 많이 *사는* 곳 | `sports_profiles` + `user_locations`/`pin_activities` | 느리게 변함, 항상 채워짐 → **배경** |
| **(B) 활성 매칭** | 지금 매칭요청·자동매칭이 *올라온* 핀 | `match_requests`(WAITING) + 자동매칭 구독 | 실시간, 희소함 → **전경(강조)** |

> (B)만 강조하면 베타 단계라 지도가 텅 빈다. **(A)를 배경으로 깔고 (B)를 전경으로 강조**하는 2레이어가 전제.

---

## 2. 목표 / 비목표

**목표**
- 지도에서 선택 종목의 핫스팟(인구·활성매칭)을 마커로 시각화
- 핀 상세에서 종목별 "지금 매칭/자동매칭 현황" 노출
- 자동매칭을 **핀 최대 3 × 종목 최대 3**(최대 9조합) 구독으로 확장
- 자동매칭 핀을 지도에서 복수 선택하고, 이미 자동매칭을 켠 다른 유저를 핀 위에 표시
- 복수 구독에서 **더블부킹 0**(유저당 진행 1건) 보장

**비목표 (이번 범위 아님)**
- 히트맵 오버레이(색상 그라데이션) — 채택 안 함, 마커 강조로 대체
- 종목별 서로 다른 스케줄/반경 — 스케줄·매칭반경은 유저 단위 1개 유지
- 매칭 알고리즘(점수 매칭 로직) 자체 변경 — 페어링 "대상 수집"만 바꾼다

---

## 3. 확정 결정사항 (Decision Log)

| # | 결정 | 값 |
|---|---|---|
| D1 | (B) 활성매칭 범위 | **일반 매칭요청 + 자동매칭 둘 다** 합산 |
| D2 | (A) 인구 핫스팟 기준 | **절대수 3단계** (임계값은 §5.1, 데이터 보고 튜닝) |
| D3 | 시각화 방식 | **마커 종목 강조** (히트맵 X) |
| D4 | 종목 선택 진입점 | **선호종목 자동 적용 + 지도 상단 종목 칩으로 변경** |
| D5 | 자동매칭 구독 단위 | **핀 ≤3 × 종목 ≤3 = 유저당 최대 9조합** |
| D6 | 제안(offer) 동시성 | **여러 종목 offer 동시 수신 허용, 하나 수락 시 나머지 자동 철회(VOID)** |
| D7 | 진행(매칭 성사 후) 동시성 | **유저당 1건** — 진행 매칭이 1건이라도 있으면 그 유저의 모든 조합 일시중지, 종료 시 재개 |
| D8 | (A) 인구 집계 기준 | **홈그라운드 등록 `pin_activities`** (핀 등록자 ∩ 해당 종목 `sports_profiles` 보유자) |

---

## 4. 현재 구조 (변경 대상)

| 항목 | 현재 | 파일 |
|---|---|---|
| 지도 | 네이버맵, 말풍선 마커(핀 이름만), 종목 구분 없음 | `app/lib/screens/ranking/map_screen.dart`, `app/lib/widgets/map/sport_marker.dart` |
| 핀 모델 | 종목 정보 없음, `userCount`(전체)만. `activeMatchRequests` 필드는 있으나 미사용 | `app/lib/models/pin.dart` |
| 핀 상세 | 핀 이름·활동인원·종목 드롭다운·랭킹 | `app/lib/screens/ranking/pin_detail_sheet.dart` |
| 종목 정의 | enum·아이콘·이모지(🎳⛳ 등) 이미 존재 | `app/lib/config/sports.dart`, `server/src/entities/enums.ts` |
| 자동매칭 대상 | **단일** `users.favorite_pin_id` + **단일** `preferred_sport_type` | `server/src/modules/matching/auto-match.service.ts` (`runPairing`, ~L191) |
| 자동매칭 on/off | `notification_settings.auto_match_enabled` + `auto_match_schedule` + `auto_match_daily_limit` | `server/src/entities/notification-settings.entity.ts` |
| 진행 가드 | `sports_profile(종목) 단위` NOT EXISTS 체크 → 종목별 동시 진행 허용됨 | `auto-match.service.ts` |
| 제안 추적 | `auto_match_offers`(status: OFFERED/B_ACCEPTED/A_CONFIRMED/VOIDED…) | `server/src/entities/auto-match-offer.entity.ts` |
| 인접 매칭 | `ST_DWithin(..., 7000)` (`MATCH_RADIUS_M=7000`) | `server/src/shared/utils/geo.ts` |

---

## 5. 기능 명세

### 5.1 지도 종목 핫스팟 시각화 (요구 1~3)

**진입/종목 선택 (D4)**
- 지도 진입 시 `preferred_sport_type` 자동 선택
- 지도 상단에 **종목 가로 칩 행** 추가(검색바 아래). 탭하면 해당 종목 핫스팟으로 즉시 전환
- 선호종목 없으면 첫 칩 기본 선택

**마커 3단계 위계 (D1·D2·D3)** — 선택 종목 기준, 핀별로 등급 산정

| 단계 | 조건 | 시각 |
|---|---|---|
| 🔥 **지금 매칭됨** | (B) 활성매칭 ≥ 1 (일반+자동 합산) | 불꽃 배지 + 펄스, "N명 대기중" 라벨, **최강 강조** |
| 🎳 **사람 많은 핀** | (B)=0 이고 (A) 인구 ≥ 임계값 | 종목 아이콘 크게/진하게 |
| `·` **그 외** | 나머지 | 작게/흐리게(저채도) |

- (A) 절대수 3단계 임계값 초안: `1~4명=흐림 / 5~9명=보통 / 10명+=크게`. **운영 데이터 보고 튜닝**(상수로 분리).
- 클러스터링은 기존 로직 유지. 클러스터 안에 🔥핀이 1개라도 있으면 클러스터에도 불꽃 표식.
- 마커 위젯: `SportPinMarker` 확장 또는 `SportHotspotMarker` 신규. 아이콘은 `sports.dart`의 이모지/IconData 재사용.

### 5.2 핀 상세 종목별 매칭 아이콘 (요구 4)

- `pin_detail_sheet`에 **종목별 현황 행** 추가:
  - `🎳 볼링 · 지금 3건 · 자동매칭 2명` 형태
  - 매칭/자동매칭 0이면 흐리게, ≥1이면 강조
- 데이터는 §7의 핀 상세 집계 응답 재사용. 7km 반경 합산 기준(인접핀 정책과 일치).

### 5.3 자동매칭 복수 핀 × 종목 구독 (요구 6, D5)

- 자동매칭 설정에서 **핀 집합 P(≤3) + 종목 집합 S(≤3)** 선택 → 서버가 곱집합 `P×S`(≤9조합)로 전개해 구독
- `auto_match_enabled`는 **마스터 스위치**로 유지. 켜져 있고 구독이 1개 이상이어야 동작
- 스케줄(`auto_match_schedule`)·일일 상한(`auto_match_daily_limit`)·매칭반경은 **유저 단위 1개** 유지(조합별 분리 안 함)
- `daily_limit`는 **전 종목 합산** 의미로 유지. 동시성 상한은 D7(진행 1건)이 자연 상한 역할

### 5.4 자동매칭 동시성 정책 (D6·D7) — 핵심

**제안 단계 (D6)**
- 여러 조합에서 동시에 offer 수신 가능 → 앱은 여러 종목 offer를 동시에 보여줌
- 유저가 하나를 수락(→매치 생성)하는 순간, **같은 유저의 다른 OFFERED/대기 offer를 전부 `VOIDED`** 처리 (요청자·후보 양쪽)

**진행 단계 (D7)**
- 진행 중 매칭(`matches.status IN (PENDING_ACCEPT, CHAT, CONFIRMED)`)이 **유저당 1건이라도** 있으면,
  그 유저의 **모든 구독 조합**을 페어링·offer 대상에서 제외(일시중지). `SEARCHING` 상태는 유지
- 매칭 종료(취소/완료/만료)되면 자동 재개
- **변경점:** 현재 `sports_profile(종목) 단위` 진행 가드를 **`user_id` 단위**로 변경
  (`runPairing` 대기자 수집 쿼리 + `onCandidateBecameAvailable` 후보 조회 쿼리의 `NOT EXISTS` 절을 user 기준으로)

> ⚠️ 이 변경은 메모리의 더블부킹/동시모드 정합성 패치(`b8b89d4`·`56cb77f`)와 같은 결의 작업. **회귀 테스트 필수**(§11).

### 5.5 지도 복수 핀 선택 + 다른 자동매칭 유저 표시 (요구 7)

- 자동매칭 핀 선택 = §5.1 지도의 **복수 선택 모드** 재사용(체크 토글, 최대 3개)
- 각 핀 위에 **"자동매칭 N명" 뱃지** 표시 → 매칭 가능성 높은 핀을 고르도록 유도
  (데이터: 해당 핀 7km 내 `auto_match_targets` 구독자 수, 선택 종목 필터)
- 선택 결과를 §5.3 구독으로 저장

---

## 6. 데이터 모델 변경

### 신규 테이블 `auto_match_targets`
```
auto_match_targets
├ id            uuid PK
├ user_id       uuid  (FK users, index)
├ pin_id        uuid  (FK pins)
├ sport_type    enum SportType
├ created_at    timestamptz
└ UNIQUE(user_id, pin_id, sport_type)
```
- 유저당 최대 9행. UI의 핀집합·종목집합을 서버가 곱집합으로 전개해 저장
- 페어링은 이 테이블 JOIN으로 대상 수집(아래)

### 기존 컬럼
- `notification_settings.auto_match_enabled` : 마스터 on/off 유지
- `users.favorite_pin_id`, `preferred_sport_type` : **유지**(홈그라운드/기본종목 의미). 단, 자동매칭 페어링은 더 이상 이 둘에 직접 의존하지 않고 `auto_match_targets`를 본다

### (선택) 인구 사전집계 `pin_sport_population`
```
pin_sport_population (pin_id, sport_type, population_count, refreshed_at)  -- 주기 갱신(예: 1h)
```
- `population_count` = 해당 핀에 홈그라운드 등록(`pin_activities`)한 유저 중 그 종목 `sports_profiles`(is_active) 보유자 수 (D8)
- (A) 인구는 느리게 변하므로 매 요청 집계 대신 캐시 테이블/머티리얼라이즈드 뷰로. (B)는 실시간 조회.

---

## 7. API 명세

### 7.1 지도 핫스팟 집계 — `GET /pins/hotspots?sport=BOWLING`
선택 종목 기준 핀별 신호. 화면 bounds(선택적 `swLat,swLng,neLat,neLng`)로 제한 가능.
```jsonc
{ "sport": "BOWLING",
  "pins": [
    { "pinId": "...", "active": 5, "autoWaiters": 2, "population": 18, "tier": "HOT" },   // 🔥
    { "pinId": "...", "active": 0, "autoWaiters": 0, "population": 11, "tier": "DENSE" }, // 🎳
    { "pinId": "...", "active": 0, "autoWaiters": 0, "population": 2,  "tier": "FAINT" }
  ]}
```
- `active` = WAITING 매칭요청 수(일반+자동) / `autoWaiters` = 자동매칭 구독자 수 / `population` = (A)
- 7km 반경 합산 기준. `tier`는 §5.1 규칙으로 서버 산정(임계값 상수화)

### 7.2 핀 상세 종목별 현황 — `GET /pins/:id/sport-stats`
```jsonc
{ "pinId": "...",
  "stats": [
    { "sportType": "BOWLING", "active": 3, "autoWaiters": 2, "population": 18 },
    { "sportType": "GOLF",    "active": 0, "autoWaiters": 1, "population": 9 }
  ]}
```
(또는 기존 `GET /pins/:id` 응답에 `sportStats` 필드로 합쳐도 됨)

### 7.3 자동매칭 구독 CRUD
- `GET /auto-match/targets` → `{ enabled, pins: [pinId…(≤3)], sports: [SportType…(≤3)] }`
- `PUT /auto-match/targets` → body 동일. 서버가 검증(≤3·≤3) 후 곱집합 전개 저장. 빈 배열이면 자동매칭 비활성과 동일 취급

### 7.4 집계 쿼리 스케치
**(B) 활성매칭 (실시간):**
```sql
SELECT mr.sport_type, COUNT(*) FILTER (WHERE TRUE) AS active
FROM match_requests mr
JOIN pins mp ON mp.id = mr.pin_id
WHERE mr.status = 'WAITING' AND mr.expires_at > NOW()
  AND ST_DWithin(mp.center, (SELECT center FROM pins WHERE id = $1), 7000)
GROUP BY mr.sport_type;
```
**자동매칭 구독자 (7번 뱃지):**
```sql
SELECT amt.sport_type, COUNT(DISTINCT amt.user_id) AS auto_waiters
FROM auto_match_targets amt
JOIN pins tp ON tp.id = amt.pin_id
JOIN notification_settings ns ON ns.user_id = amt.user_id AND ns.auto_match_enabled = true
JOIN users u ON u.id = amt.user_id AND u.status = 'ACTIVE'
WHERE ST_DWithin(tp.center, (SELECT center FROM pins WHERE id = $1), 7000)
  AND NOT EXISTS (  -- D7: 진행 중인 유저는 제외
    SELECT 1 FROM matches m
    JOIN sports_profiles sp ON sp.id IN (m.requester_profile_id, m.opponent_profile_id)
    WHERE sp.user_id = amt.user_id AND m.status IN ('PENDING_ACCEPT','CHAT','CONFIRMED'))
GROUP BY amt.sport_type;
```

---

## 8. 앱 UI 변경

| 화면 | 변경 | 파일 |
|---|---|---|
| 지도 | 상단 종목 칩 행 / 핫스팟 마커 3단계 / 복수 선택 모드 | `map_screen.dart`, `widgets/map/sport_marker.dart`(또는 신규) |
| 핀 모델 | `sportStats`(종목별 active/autoWaiters/population) 필드 추가 | `models/pin.dart` |
| 핀 상세 | 종목별 매칭 현황 행 | `pin_detail_sheet.dart` |
| 자동매칭 설정 | 핀 복수선택(지도 연동) + 종목 복수선택(≤3·≤3) | 자동매칭 설정 화면 |

---

## 9. 마이그레이션 (단일 → 복수)

1. `auto_match_targets` 테이블 생성
2. 백필: `auto_match_enabled=true` 이고 `favorite_pin_id`·`preferred_sport_type` 둘 다 있는 유저 → `(user_id, favorite_pin_id, preferred_sport_type)` 1행 삽입
3. 페어링 코드를 `auto_match_targets` 기준으로 전환(아래 Phase 2)
4. 전환 검증 후에도 `favorite_pin_id`/`preferred_sport_type`은 다른 기능에서 쓰므로 **삭제하지 않음**

---

## 10. 성능 · 캐시

- **(A) 인구**: `pin_sport_population` 주기 갱신(예: 1h) 또는 머티리얼라이즈드 뷰. 매 요청 집계 금지
- **(B) 활성매칭**: WAITING 요청은 전국 수백 규모로 가벼움 → 실시간 GROUP BY + 단기 캐시(30~60s)
- 지도 마커는 화면 bounds 내 핀만 집계 요청. 줌/이동 시 디바운스(기존 `onCameraIdle` 활용)
- 핀이 많으므로 `/pins/hotspots`는 bounds 필수 권장

---

## 11. 단계별 구현 로드맵

> Phase 1은 자동매칭 코어를 안 건드려 **리스크 낮고 독립 배포 가능**. Phase 2가 무거운 코어 변경.

**Phase 1 — 지도 시각화 (요구 1~4)** · 검증: 종목 칩 전환 시 마커 등급이 데이터와 일치, 핀 상세 현황 표시
- (A)/(B) 집계 API(`/pins/hotspots`, `/pins/:id/sport-stats`)
- 지도 상단 종목 칩 + 핫스팟 마커 3단계
- 핀 상세 종목별 현황 행
- 자동매칭 구조 **변경 없음**

**Phase 2 — 자동매칭 복수구독 + 동시성 (요구 6, D5~D7)** · 검증: 9조합 구독 유저가 동시에 2건 진행 안 됨(더블부킹 0), 수락 시 잔여 offer VOID
- `auto_match_targets` 테이블 + 마이그레이션 백필
- `runPairing`/후보조회 대상 수집을 `auto_match_targets` 기준으로 재작성
- 진행 가드를 **user 단위**로 변경(D7), 수락 시 잔여 offer VOID(D6)
- 구독 CRUD API + 설정 UI(종목·핀 복수선택)
- **회귀 테스트**: `server/tests/auto-match-pairing.test.ts`, `adjacent-pin-matching.test.ts` 확장 — 복수조합·진행중 제외·동시수락 VOID 케이스 추가

**Phase 3 — 자동매칭 지도 복수선택 + 다른 유저 표시 (요구 7)** · 검증: 핀 위 "자동매칭 N명" 뱃지가 집계와 일치, 최대 3핀 제한 동작
- 지도 복수 선택 모드(Phase1 마커 재사용)
- 핀별 자동매칭 구독자 뱃지(§7.4)
- 선택 → 구독 저장(Phase2 API)

---

## 12. 리스크 / 미결정

| 항목 | 메모 |
|---|---|
| 페어링 재작성 회귀 | 더블부킹 이력 있음 → Phase 2 테스트 게이트 필수 |
| 알림 폭증 | 9조합 × 페어링. D7 진행가드 + `daily_limit`(합산) 유지로 억제. 운영 모니터링 |
| 빈 지도 | (B) 희소 → (A) 배경 필수. 둘 다 0인 종목은 칩에 "조용함" 톤 |
| (A) 임계값 | 5/10 초안. 운영 데이터로 튜닝, 상수 분리 |
| 7km 합집합 | 복수 핀이면 각 핀 7km의 합집합으로 후보 풀 형성. 중복 후보 dedup 필요 |

---

## 13. (부가) 핀 활성점수 적재 — 미사용·저장 전용

> **상태: 보류(설계만 확정).** 구현·적재는 일단 하지 않는다. 향후 필요 시 이 설계대로 Phase 1 집계 로직을 재사용해 착수한다.
>
> 핀×종목 활성도를 **종목별 상대평가 점수**로 미리 계산해 적재해 두고, 향후 정렬/랭킹/추천에 쓸 수 있게 데이터를 쌓는 용도.

- **단위**: `(pin_id, sport_type)`
- **원점수 `raw_score`** = **종합 가중합 확정** (인구+매칭+자동매칭, 상수 분리):
  - `population` (홈그라운드 등록, D8 기준)
  - `active` (WAITING 매칭요청, 일반+자동)
  - `auto_waiters` (자동매칭 구독자)
  - 초안 가중치: `population×1 + active×3 + auto_waiters×2` ("활성"에 무게, 구현 시 튜닝)
- **상대평가 `relative_score`**: **종목 내 전국 백분위 0~100** (볼링은 볼링끼리, 골프는 골프끼리 줄세움 = 종목별 상대평가)
  - `PERCENT_RANK() OVER (PARTITION BY sport_type ORDER BY raw_score) * 100`
- **저장 테이블**:
```
pin_sport_activity_score
├ pin_id          uuid
├ sport_type      enum SportType
├ raw_score       numeric
├ relative_score  numeric      -- 0~100, 종목별 백분위
├ computed_at     timestamptz
└ PK(pin_id, sport_type)
```
- **갱신**: 배치(예: 매시 cron). 실시간 불필요
- **소비**: 없음 — 어디서도 읽지 않음(적재 전용)
- **구현**: 보류. 지금 만들지 않음(Phase 1 집계와 중복 방지). 향후 착수 시 raw=종합, 상대평가=종목별 백분위로 진행
