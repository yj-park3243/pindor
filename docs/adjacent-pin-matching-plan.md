# 인접 핀 매칭 기획안 (반경 7km)

> 작성일 2026-06-10 · 확정 2026-06-11 · 상태: **구현 완료(서버 코드 반영됨, 배포 전)** · 관련: [auto-match-design.md](./auto-match-design.md), 메모리 `matching_pool_diagnosis`

## 1. 배경 / 문제

매칭이 거의 성사되지 않는다. 근본 원인은 **매칭 성립 조건이 "같은 핀 ID 정확 일치"** 라는 것이다.
유저는 각자 핀을 골라 매칭을 올리는데(`MatchRequest.pin_id`), 옆 동네 핀에 같은 종목 매칭이 올라와 있어도
**핀 ID가 다르면 서로 잡히지 않는다.** 360명 규모에서도 (핀 × 종목)당 1~2명으로 풀이 파편화돼 사실상 매칭 불가.

핀에는 이미 PostGIS `center`(geography, SRID 4326) 좌표가 있고, 거리 쿼리(`ST_DWithin`/`ST_Distance`)도
사내에서 검증돼 동작 중이다 (`notifyPinFavoritesOfNewRequest` 가 핀 10km 반경 푸시에 사용 — `matching.service.ts:666`).
**즉 인프라 추가 없이 매칭 후보 쿼리만 거리 기반으로 바꾸면 된다.**

## 2. 목표

> **서로 다른 핀에 올라온 두 매칭 요청이라도, 두 핀의 중심 좌표가 7km 이내이고 종목이 같으면 매칭 후보로 잡는다.**

- 거리 기준: **핀 center 간 거리** (유저가 매칭을 올린 핀끼리)
- 반경: **7km 고정**
- 적용 범위: **모든 매칭 경로** (즉시 매칭 + 백그라운드 워커 + 자동매칭)
- **기존 필터(점수차 / 성별 / 나이 / 모드 / 시간대 / 차단 / 쿨다운)는 그대로 유지** — 핀 일치 조건만 "정확 일치 → 7km 반경"으로 완화한다.

### 비목표 (이번 범위 아님)
- favorite_pin / home_point 미설정자(51%)를 매칭 풀에 끌어들이는 작업 — 별개 과제.
- 반경 단계 확장, 유저별 반경 설정 — 7km 고정으로 단순화.
- 종목 통합(당구 4구/3쿠션 등) — 별개 과제.

## 2-1. 반경 7km 근거 (운영 DB 89핀 실측, 2026-06-11)

핀 간 거리 분포를 운영 데이터로 측정해 5km vs 7km를 비교한 결과 **7km 채택**.

| 반경 | 이웃(같은 반경 내 다른 핀)을 1개 이상 가진 핀 수 |
|---|---|
| 5km | 27 / 89 |
| **7km** | **46 / 89** |

- **5km는 서울 도심에만 효과** — 건대입구 클러스터(건대·잠실·삼성·동서울볼링·강동·강남·왕십리·사당, 건대 요청 33건 중심)와 홍대 클러스터(홍대·여의도·서울역·응암·목동·구로디지털·이태원).
- **7km로 올리면 활발한 수도권 외곽·지방이 추가로 연결됨:**

| 7km로 새로 살아나는 활성 핀 | 홈/요청 | 연결되는 이웃 |
|---|---|---|
| **부천역** | 9 / 7 | 부평역(5.4km) — 5km에선 0.4km 차로 탈락하던 핀 |
| 구리역 | 5 / 2 | 강동역(6.6km) |
| 안산역 ↔ 시흥시청역 | 5/2, 4/2 | 6.9km |
| 수원역 | 5 / 0 | 광교호수공원(6.1), 영통역(6.6) |
| 서면역·부산역·센텀시티역(부산권) | 3/1·1/0·3/1 | 5.0~6.7km |
| 일산(마두)·고양시청·김포공항(일산/김포권) | 2/0 등 | 5.2~5.6km |

- **7km로도 못 잡는 활발한 핀**: 안양역(9홈/9요청, 최근접 구로 9.5km), 하남 스타필드(8.2km), 노원역(9.3km) — 10km는 돼야 잡히지만 도심 과매칭 우려로 제외. 군산역(익산 19.8km) 등 지방 단독 핀은 어떤 반경으로도 무리.

→ **7km는 "가장 활발한 외곽 핀(부천)을 살리고 부산/수원/일산 지방 클러스터까지 형성하면서, 도심 과매칭은 피하는" 절충점.**

## 3. 핵심 설계 결정

### 3-1. 거리 판정
모든 후보 쿼리에서 `mr.pin_id = $기준핀` 또는 `favorite_pin_id = $기준핀` 정확 일치를
다음으로 교체한다.

```sql
ST_DWithin(
  (SELECT center FROM pins WHERE id = <후보 요청의 pin_id>),
  (SELECT center FROM pins WHERE id = <기준 핀 id>),
  7000              -- geography 라 미터 단위. 7km
)
```

거리는 대칭이므로 A 기준 B가 7km 이내면 B 기준 A도 7km 이내 → 양방향 일관성 보장.

### 3-2. 그룹핑 모델 변경 (가장 중요한 구조 변경)
현재 워커/`_runPairing`은 **`핀ID + 종목`으로 그룹을 만들고 그룹 안에서만 페어**를 찾는다.
거리 기반에서는 그룹핑이 **전이적이지 않다** (A–B 7km, B–C 7km여도 A–C는 14km일 수 있음).
따라서 그룹 키에서 **핀ID를 빼고 `종목(+모드)`로만 묶은 뒤, 거리는 "페어를 맺는 순간"에 검사**한다.

- 그룹 키: `핀ID::종목::모드` → **`종목::모드`**
- 페어 후보 검사 시: 두 요청의 핀 거리 ≤ 7km 인 쌍만 페어 허용 (초과면 비용 ∞)
- 한 사이클의 거리 비교는 핀ID 집합으로 **거리 매트릭스 1회 조회** 후 메모리 비교 (종목당 WAITING 수가 작아 N² 비용 무시 가능)

### 3-3. 정렬 우선순위
기존 정렬(점수차 `ABS(score - 기준) ASC`)을 1순위로 유지하고, **거리를 2순위 보조 정렬**로 추가한다.
"비슷한 실력 우선, 동점이면 가까운 핀 우선". (geo.ts·핀푸시와 동일 패턴)

```sql
ORDER BY ABS(sp.current_score - $기준점수) ASC, ST_Distance(cp.center, rp.center) ASC
```

### 3-4. 성사된 매치의 핀 — 대표 핀(랜덤) + 점수/활동은 각자 올린 핀
인접 핀 매칭은 두 요청의 핀이 다를 수 있다. 따라서 "이 매칭의 홈이 어디냐"가 모호해진다.

**전제(이미 갖춰진 구조):** 점수는 이미 **핀별로 독립 관리**된다 —
`ranking_entries(pin_id, sports_profile_id, sport_type)` 가 핀별 점수/등수를 저장하고,
`sports_profiles.current_score` 는 그 유저의 **모든 핀 ranking_entries 중 최고점**일 뿐이다
(`games.service.ts:937~1016`). 현재는 성사된 매치의 **단일 `match.pin_id`** 로 양측을 같은 핀 랭킹에 반영한다.

**바꿀 정책:**
- **양쪽 핀을 Match에 저장** — `requester_pin_id`, `opponent_pin_id` 컬럼 신설(현재는 단일 `pin_id`).
  각자 자기가 매칭을 올린 핀(자동매칭 백그라운드 페어는 각자 favorite_pin).
- **대표 핀 `pin_id` = 두 핀 중 랜덤(50:50) 선택** — 매칭 상세·채팅의 "장소" 표시용. 점수에는 안 쓰임.
- **점수/랭킹 반영 = 각자 자기 핀** — 요청자는 `requester_pin_id` 의 ranking_entries, 상대는
  `opponent_pin_id` 의 ranking_entries 에 각각 upsert. 점수 계산의 base score 도 각자 자기 핀 점수에서 출발.
  → 같은 게임 결과가 서로 다른 두 핀 랭킹에 독립 반영된다(서로의 핀을 침범하지 않음).
- **pin_activities(활동 인구)도 각자 자기 핀** — 요청자→`requester_pin_id`, 상대→`opponent_pin_id`.
  점수 귀속과 일관되게 하여 "대표 핀에만 활동이 몰리는" 왜곡을 막는다.
- **같은 핀 매칭(기존 경로)**: `requester_pin_id = opponent_pin_id = pin_id` → 기존과 100% 동일 동작(하위호환).

## 4. 변경 지점 (서버 only)

| # | 위치 | 현재 | 변경 | 상태 |
|---|------|------|------|------|
| 1 | `matching.service.ts:798` `tryAutoMatch` | `WHERE mr.pin_id = $1::uuid` | `pins` 조인 + `ST_DWithin(cp.center, rp.center, $10=MATCH_RADIUS_M)`, 거리 보조정렬 | ✅ 구현됨 (`matching.service.ts:798,836`) |
| 2 | `matching-queue.worker.ts` 그룹 키 | `${pinId}::${sportType}::${casual}` | `${sportType}::${casual}` + 페어 단계 거리 게이트 | ✅ 구현됨 (`workers/matching-queue.worker.ts:464` + 페어 게이트 `233~239`) |
| 2b | `matching-queue.worker.ts` waiting 쿼리 | 핀 좌표 미조회 | 핀ID 수집 → 거리 매트릭스 조회(또는 페어 시 `ST_DWithin`) | ✅ 구현됨 — waiting 쿼리에서 `pinLat/pinLng` 조회 후 `calculateDistance`로 페어 검사 (`workers/matching-queue.worker.ts:388~391`) |
| 3 | `auto-match.service.ts` `_runPairing` 그룹 키 | `${pinId}::${sportType}` (favorite_pin) | `${sportType}` + 페어 단계 거리 게이트(favorite_pin center 간) | ✅ 구현됨 (`auto-match.service.ts:279~285`) |
| 4 | `auto-match.service.ts` `pickCandidate` | `u.favorite_pin_id = $1::uuid` | 후보 favorite_pin center 가 request 핀 center 7km 이내 | ✅ 구현됨 (`auto-match.service.ts:541` `ST_DWithin(cfp.center, rp.center, $10)`) |
| 5 | `auto-match.service.ts` `onCandidateBecameAvailable` | `mr.pin_id = bu.favorite_pin_id` (2곳) | 거리 기반으로 교체 | ✅ 구현됨 (`auto-match.service.ts:472,504` `ST_DWithin(mp.center, bfp.center, $2)`) |

> 반경 값은 매직넘버로 흩지 말고 상수 1곳으로 둔다 — ✅ `shared/utils/geo.ts:9` `export const MATCH_RADIUS_M = 7000;` 로 정의하고 5곳 모두 `$파라미터`로 주입.
> 거리 판정 SQL 은 공통 헬퍼로 묶지 않고 각 쿼리에 `ST_DWithin(...)`/`calculateDistance(...)` 를 인라인했다(상수만 공유).

### 인덱스
`pins.center` 에 **GIST 공간 인덱스**가 있어야 7km 후보 스캔이 빠르다. 없으면 추가:
```sql
CREATE INDEX IF NOT EXISTS idx_pins_center_gist ON pins USING GIST (center);
```
(코드(엔티티)에는 GIST 인덱스를 선언하지 않았다 — `pin.entity.ts` 의 `center` 는 `spatial: true` `@Index` 없음. `synchronize: true` 가 컬럼은 만들지만 공간 인덱스는 만들지 않으므로, 위 `CREATE INDEX` 는 배포 시 DB에서 직접 점검/추가해야 한다. 핀 10km 푸시가 이미 도는 걸 보면 존재할 가능성은 큼.)

## 4-B. 매칭 핀 귀속 변경 지점 (§3-4 구현)

| # | 위치 | 변경 | 상태 |
|---|------|------|------|
| 6 | `match.entity.ts` | `requester_pin_id`, `opponent_pin_id` (uuid, nullable) 컬럼 추가. 기존 행은 `pin_id` 로 backfill | ✅ 구현됨 (`match.entity.ts:40~44`). 스키마는 `synchronize: true`(`config/database.ts:25`)로 자동 추가 — 별도 마이그레이션 파일 없음. backfill 은 코드 `?? pin_id` fallback 으로 대체 |
| 7 | `createMatch`(matching.service.ts) / 자동매칭 `createOffer`(auto-match.service.ts) | 요청자·상대 각자 핀을 `requester_pin_id`/`opponent_pin_id` 에 저장, `pin_id` = 둘 중 랜덤 | ✅ 구현됨 (`matching.service.ts:986~997`, `auto-match.service.ts:684~693`, 워커 `matching-queue.worker.ts:540~549`). 대표핀 `Math.random() < 0.5` |
| 8 | `games.service.ts` 점수 반영 | `match.pin_id` 단일 기준 → 요청자는 `requester_pin_id`, 상대는 `opponent_pin_id` 로 base score 조회 + ranking_entries upsert 를 **각자 핀으로 분리** | ✅ 구현됨 — base score 조회 `reqPinId/oppPinId` (`games.service.ts:715~745`), ranking_entries upsert 분리(`954~994`), `recalcPinRanks`·`rebuildPinCache` 도 양쪽 핀 분리(`1051~1053,1217~1218`), DISPUTED 경로도 각자 핀(`481~482`) |
| 9 | `recordActivities`(matching.service.ts) | 성사 시 양측을 `match.pin_id` 에 몰아 기록 → 요청자=requester_pin, 상대=opponent_pin 으로 분리 | ✅ 구현됨 (`matching.service.ts:1313~1314` `reqPinId/oppPinId`) |

> 스키마는 nullable 컬럼 추가라 비파괴적(`synchronize` 자동 반영). 코드는 `requester_pin_id ?? pin_id` fallback 으로 구버전 행/롤백 안전.
> 랜덤 대표 핀은 매칭마다 독립 50:50(`Math.random() < 0.5`). 점수와 무관하므로 공정성 이슈 없음.

## 5. 리스크 / 엣지케이스

- **풀 폭증 / 매칭 품질**: 7km면 도심에선 후보가 늘 수 있다. 점수차 캡(HARD_CAP 250 등) 기존 정책이 그대로 품질을 잡아주므로 "거리만 넓히고 실력 게이트는 유지" → 과매칭 위험 낮음. 운영 데이터상 7km여도 이웃 보유 핀은 46/89로, 전국이 한 풀로 합쳐지는 일은 없음.
- **핀 종목 제한(`pins.allowed_sports`)**: 각 요청은 생성 시 자기 핀에서 `checkPinEligibility` 로 이미 검증됨. 상대 핀 제한은 상대가 이미 통과 → 추가 검사 불필요.
- **그룹핑 전이성**: §3-2로 해소(페어 단위 거리 검사).
- **워커 N² 비용**: 종목·모드 그룹이 커질 수 있으나 실데이터상 WAITING 수가 작다. 거리 매트릭스 1회 조회로 충분. 풀이 커지면 추후 핀 클러스터 사전계산 고려(이번 범위 아님).
- **양측 핀이 다를 때 UX**: 앱에서 상대가 다른 핀이면 "○○핀 (1.2km)"로 보이게 하는 건 **선택 개선** — 서버는 후보만 넓히면 동작하므로 앱 변경 없이 출시 가능.

## 6. 검증 (성공 기준)

서버 테스트(`server/tests/`)에 케이스 추가 — **아래가 전부 통과해야 완료**:

1. 7km 이내 **다른 핀** 두 요청(같은 종목·점수범위) → **매칭됨** (핵심 신규 동작)
2. 7km **초과** 다른 핀 → **매칭 안 됨**
3. **같은 핀** 두 요청 → 기존대로 매칭됨 (회귀)
4. 7km 이내지만 **점수차 초과 / 차단 / 다른 종목** → 매칭 안 됨 (기존 필터 회귀)
5. 정렬: 점수 동일·거리 다른 두 후보 → **가까운 핀 우선** 선택
6. 기존 스위트(`auto-match-pairing` 31, `matching-service-integration` 15) **회귀 0**

3개 경로 각각(즉시 매칭 / 워커 / 자동매칭)에 대해 1·2 케이스를 검증한다.
경계값은 운영 실데이터 그대로 쓸 수 있다: 부천역↔부평역(5.4km)=매칭됨, 안양역↔구로디지털(9.5km)=매칭안됨.

### 핀 귀속(§3-4) 검증
7. A(건대핀)↔B(잠실핀) **다른 핀** 매칭 후 게임 결과 → A 점수는 **건대** ranking_entries 에만, B 점수는 **잠실** ranking_entries 에만 반영 (서로의 핀 점수 침범 0)
8. 대표 `match.pin_id` 는 `requester_pin_id`/`opponent_pin_id` 중 하나다 (랜덤)
9. pin_activities: A는 건대, B는 잠실에 각각 기록된다 (대표 핀에 양쪽 몰림 X)
10. **같은 핀** 매칭 → 세 핀(`pin_id`/`requester_pin_id`/`opponent_pin_id`) 동일, 점수·활동·랭킹이 기존과 동일 (회귀)

## 7. 배포

- **서버 only** (앱 변경 불필요). 메모리 배포 규칙상 서버는 검증 후 즉시 배포 대상.
- 순서: 구현 → 테스트 통과 → staging 배포·확인 → 운영(43.203.165.114) 배포 + pm2 reload (match-worker / matching-queue / match-auto-queue / api).
- DB 스키마 변경: ① `pins.center` GIST 인덱스(없으면) ② `matches` 에 `requester_pin_id`/`opponent_pin_id` nullable 컬럼 + backfill. 둘 다 **비파괴적**.
- 롤백: 거리 조건·핀 귀속 모두 코드 되돌리면 원복(컬럼은 `?? pin_id` fallback 이라 잔존해도 무해).

## 8. 작업 순서 (구현 시)

```
1. pins.center GIST 인덱스 점검/추가        → verify: \d pins 에 gist 인덱스 존재
2. 반경 상수(MATCH_RADIUS_M=7000) + 거리 SQL 헬퍼 정의 → verify: 단위 호출 시 7km 경계 정확
3. tryAutoMatch 거리화 (#1)                → verify: 테스트 1~5 (즉시 매칭)
4. matching-queue.worker 그룹/페어 거리화 (#2) → verify: 테스트 1~5 (워커)
5. auto-match.service 3곳 거리화 (#3,4,5)   → verify: auto-match-pairing 확장 케이스
   ── 여기까지 "거리 매칭", 아래는 "핀 귀속(§3-4)" ──
6. Match 핀 컬럼 추가 + backfill 마이그레이션 (#6) → verify: \d matches 에 requester/opponent_pin_id, 기존행 backfill
7. createMatch/createOffer 양쪽핀 저장 + 대표핀 랜덤 (#7) → verify: 핀귀속 테스트 8
8. games.service 점수/랭킹 각자 핀 분기 (#8)  → verify: 핀귀속 테스트 7·10
9. recordActivity 각자 핀 분리 (#9)          → verify: 핀귀속 테스트 9
10. 전체 스위트 회귀 0 확인                   → verify: 기존 31+15 통과
11. staging 배포 → 운영 배포
```
