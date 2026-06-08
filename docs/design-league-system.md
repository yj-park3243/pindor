# 리그(League) 시스템 기획

> 상태: **기획 초안 (구현 전)** · 작성일 2026-06-08
> 관련: [design-tier-system.md](./design-tier-system.md), [design-matching-glicko2.md](./design-matching-glicko2.md), [design-pin-system.md](./design-pin-system.md), [design-pin-access-control.md](./design-pin-access-control.md)

---

## 1. 한 줄 요약

특정 **핀 + 종목**에 대해 일정 기간 동안 **별도 점수판으로 단기 리그(대회)** 를 열고, 기간 동안 1등을 가려 상품을 주고, 끝나면 평소 랭킹은 **그대로 유지**하며, 대회 정보는 **외부 도메인 페이지**에서 볼 수 있게 한다.

---

## 2. 배경 / 현재 시스템 정리

리그 기획에 직접 관련된 현재 점수 구조는 3층이다.

| 계층 | 엔티티 | 의미 | 단위 |
|------|--------|------|------|
| 글로벌 | `SportsProfile.currentScore` | 종목별 대표 점수 (그 종목 **모든 핀 중 최고점**) | user × sport |
| 핀별 | `RankingEntry.score` | **핀+종목별 독립 점수** | user × pin × sport |
| 캐주얼 | `SportsProfile.casualScore` | 캐주얼 경기 전용 | user × sport |

- 핀별 랭킹(`RankingEntry`)이 **이미 핀+종목 단위로 분리**되어 있어, 리그가 그 위에 얹히기 좋은 구조다.
- 점수 반영 로직은 `games.service.ts`의 `applyEloChanges()` 한 곳에 모여 있다. 경기 합의 → ELO 계산 → `SportsProfile`/`RankingEntry`/`ScoreHistory` 갱신.
- 리그/시즌/대회 엔티티는 **현재 없음**. 단 `POST /admin/rankings/season-reset`(수동 전체 초기화)과 상수 `seasonDuration: 90`만 존재.
- 스케줄러는 **BullMQ + node-cron** 완비 → 자동 시작/종료 가능.
- 랜딩은 정적 HTML(`landing/`) → 대회 정보 페이지는 신규 추가 필요.
- 푸시는 세그먼트(`SPORT_*`, 핀 단위) 대량발송 완비 → 리그 알림 가능.

---

## 3. 핵심 설계 결정 (확정)

사용자 확인 완료:

| # | 결정 | 선택 | 의미 |
|---|------|------|------|
| D1 | 리그 점수 데이터 처리 | **독립 리그 테이블** (`league_entries`) | 기존 `RankingEntry`/`SportsProfile`을 **전혀 안 건드림** |
| D2 | 시작 점수 | **전원 동일 1000점** | 신규/고수가 같은 선에서 출발 → 공정·참여 동기 |
| D3 | 상시 랭킹 영향 | **리그 점수에만 반영** | 평소 핀 랭킹은 리그 기간 동안 **동결** |

### 3.1 이 조합의 핵심 결과 — "백업·복원"이 사라진다

말씀하신 흐름은 원래 *"현재 점수 백업 → 0으로 초기화 → 리그 → 끝나면 복원"* 이었다.
하지만 **D1(독립 테이블) + D3(평소 랭킹 동결)** 를 택하면:

- 리그 경기는 `league_entries`에만 쌓이고, `RankingEntry`/`SportsProfile`은 **한 번도 안 바뀐다**.
- → 백업할 것도, 복원할 것도 없다. 리그가 끝나면 평소 랭킹은 **시작 전 그대로** 남아있다.
- 이게 "리그 끝나면 다시 원래대로 돌리고"를 가장 단순하고 안전하게 만족시킨다.

> **트레이드오프:** 리그 활성 기간 동안 그 핀+종목에서 친 일반 경기는 평소 핀 랭킹/전적을 올려주지 않는다(리그 점수만 오름). 단기 리그이므로 수용 가능하며, 오히려 "지금은 리그 모드"라는 의미가 명확해진다.

---

## 4. 개념 모델

```
League (대회 1개 = 핀 + 종목 + 기간)
  └── LeagueEntry (참가자별 리그 점수, league × user)
```

- **League** = 하나의 대회 인스턴스. 예: "2026 성남 여름 골프 리그" (pin=성남, sport=GOLF, 6/15~7/15).
- **LeagueEntry** = 그 리그에 참가한 유저의 리그 전용 점수/전적.
- 같은 핀+종목이라도 시즌마다 새 `League` 행을 만든다 → 회차/반복 대회 자연 지원.

### 4.1 리그 상태 머신

```
DRAFT ──공개──▶ SCHEDULED ──startsAt 도달──▶ ACTIVE ──endsAt 도달──▶ ENDED ──보관기간 경과──▶ ARCHIVED
  │  (어드민 작성중)   (예고/모집)            (경기 진행)        (순위확정·수상)    (앱 노출 제거)
```

| 상태 | 앱 노출 | 점수 반영 | 비고 |
|------|---------|-----------|------|
| `DRAFT` | ✕ | ✕ | 어드민만 봄 |
| `SCHEDULED` | △ (예고 배너) | ✕ | 시작 전 |
| `ACTIVE` | ○ | **리그 점수 집계** | 해당 핀+종목 상시 랭킹 동결 |
| `ENDED` | ○ (결과/수상) | ✕ (확정) | 최종 순위·1등 노출 |
| `ARCHIVED` | ✕ | ✕ | "충분히 기간 지나면 초기화" = 이 단계. 데이터는 보관 또는 정리 |

> 사용자가 말한 *"충분히 기간이 지난 어느 순간에 초기화"* = `ENDED` 후 보관기간(예: 30일) 경과 시 `ARCHIVED`로 내려 앱에서 사라지게 하는 단계. 실제 행 삭제는 retention 정책으로 별도(아래 §8).

---

## 5. 데이터 모델 (신규 엔티티)

### 5.1 `leagues`

```
leagues
─────────────────────────────────────────────
id                uuid    PK
slug              varchar UNIQUE   -- 대회 페이지 URL용 (예: seongnam-golf-2026-summer)
name              varchar          -- "2026 성남 여름 골프 리그"
pin_id            uuid    FK pins
sport_type        enum SportType
status            enum LeagueStatus (DRAFT/SCHEDULED/ACTIVE/ENDED/ARCHIVED)
starts_at         timestamptz
ends_at           timestamptz
starting_score    int     default 1000      -- D2
min_games_for_rank int    default 3         -- 랭킹/수상 자격 최소 경기수
description       text     nullable          -- 대회 소개
prize_description text     nullable          -- 1등 상품 안내
banner_image_url  varchar  nullable
winner_user_id    uuid     nullable FK users -- ENDED 시 확정
created_at / updated_at
─────────────────────────────────────────────
제약: 같은 (pin_id, sport_type)에 대해 기간(starts_at~ends_at)이 겹치는
      ACTIVE/SCHEDULED 리그는 동시에 1개만 (중복 생성 방지).
```

### 5.2 `league_entries`

```
league_entries
─────────────────────────────────────────────
id                uuid PK
league_id         uuid FK leagues
user_id           uuid FK users
sports_profile_id uuid FK sports_profiles  -- 참조용(닉네임/티어 표시)
score             int  default 1000        -- 리그 ELO
rank              int  nullable
games_played      int  default 0
wins / losses / draws  int default 0
joined_at         timestamptz              -- 첫 리그 경기 시점
updated_at
─────────────────────────────────────────────
UNIQUE (league_id, user_id)
```

### 5.3 기존 테이블 변경 (최소)

- `score_histories`에 **`league_id uuid nullable`** 컬럼 1개만 추가 → 리그 경기 점수 변동도 같은 로그 테이블에 기록(감사/디버깅용). 별도 리그 로그 테이블은 만들지 않는다(과설계 방지).
- 그 외 기존 엔티티 변경 없음.

---

## 6. 점수 반영 로직

`applyEloChanges()`(이미 존재)에 분기를 추가한다. **리그 경기 판정은 자동**이다.

### 6.1 흐름

```
경기 합의(VERIFIED) → applyEloChanges()
  │
  ├─ 캐주얼 경기?  → 예: 기존대로 casualScore만, 리그 무관 (종료)
  │
  ├─ 이 경기의 (pinId, sportType)에 status=ACTIVE 리그 존재?
  │     └─ 조회: leagues WHERE pin_id=? AND sport_type=? AND status='ACTIVE'
  │              AND now BETWEEN starts_at AND ends_at
  │
  ├─ [리그 있음]  ── "리그 모드" ──────────────────────
  │     1. 양쪽 LeagueEntry upsert (없으면 starting_score=1000으로 생성, joined_at 기록)
  │     2. 리그 점수 기준으로 ELO 계산 (K-factor는 리그 전용 고정값, 예: K=24)
  │     3. LeagueEntry.score / games_played / wins·losses·draws 갱신
  │     4. 그 리그의 모든 entry 재정렬 → rank 갱신
  │     5. ScoreHistory 기록 (league_id 채움)
  │     ※ RankingEntry / SportsProfile.currentScore / 전적은 건드리지 않음 (D3 동결)
  │
  └─ [리그 없음] ── 평소대로 RankingEntry/SportsProfile 갱신 (기존 로직 그대로)
```

### 6.2 "동결"의 정확한 정의

리그 활성 핀+종목의 일반 경기는:
- ✅ `league_entries.score` 갱신
- ❌ `ranking_entries.score` / `sports_profiles.current_score` / `gamesPlayed` / `wins/losses` **변경 안 함**
- → 리그 종료 후 평소 핀 랭킹은 리그 시작 직전 상태 그대로.

### 6.3 시작 점수 (D2)

- 리그 첫 경기 시 `LeagueEntry`를 `score = league.starting_score(1000)`으로 생성.
- 기존 핀/글로벌 점수와 무관하게 **전원 1000 출발**.

### 6.4 매치메이킹 (오픈 이슈 → §10)

- MVP에서는 매칭 추천(상대 매칭) 기준은 **평소 glickoRating 유지**. 리그 점수는 순위 집계 전용.
- (선택) 추후 리그 기간엔 리그 점수 기반 매칭으로 전환 가능 — 복잡도 있어 Phase 2 이후.

---

## 7. 어드민 기능

핀 관리(`admin-pins-ext.routes.ts` + `PinListPage.tsx`) 패턴을 그대로 따른다.

### 7.1 서버 API (신규 `admin-leagues.routes.ts`)

| 메서드 | 경로 | 설명 |
|--------|------|------|
| `GET` | `/admin/leagues` | 리그 목록(상태 필터) |
| `POST` | `/admin/leagues` | 리그 생성 (DRAFT) |
| `GET` | `/admin/leagues/:id` | 상세 + 참가자/순위 |
| `PATCH` | `/admin/leagues/:id` | 수정(시작 전만 기간/상품 수정) |
| `POST` | `/admin/leagues/:id/publish` | DRAFT → SCHEDULED (공개) |
| `POST` | `/admin/leagues/:id/start` | 수동 즉시 시작 (→ ACTIVE) |
| `POST` | `/admin/leagues/:id/end` | 수동 즉시 종료 (→ ENDED, 순위·1등 확정) |
| `DELETE` | `/admin/leagues/:id` | DRAFT만 삭제 |

- 권한: 생성/시작/종료는 `SUPER_ADMIN` 권장(상품 걸린 대회).

### 7.2 어드민 React 페이지 (신규 `LeaguePage.tsx`)

- 리그 목록 테이블 (상태 뱃지, 핀, 종목, 기간, 참가자 수).
- 생성/수정 모달 (핀 선택, 종목, 기간, 상품 설명, 배너, slug 자동생성).
- 상세에서 실시간 순위 표 + "지금 시작/종료" 버튼.
- 종료 후 1등(수상자) 표시 + 상품 지급 체크(수동, §10).

---

## 8. 자동화 (스케줄러)

신규 워커 `league-lifecycle.worker.ts` (cron, 5분 또는 정시 주기). 기존 워커 패턴 동일.

| 조건 | 동작 |
|------|------|
| `SCHEDULED` & `now ≥ starts_at` | → `ACTIVE`. **시작 푸시** 발송 |
| `ACTIVE` & `now ≥ ends_at` | → `ENDED`. 최종 순위 확정, `winner_user_id` 기록, **종료/수상 푸시** |
| `ENDED` & `now ≥ ends_at + 보관기간(예 30일)` | → `ARCHIVED` (앱 노출 제거) |
| `ARCHIVED` & `now ≥ ends_at + retention(예 180일)` | (선택) `league_entries` 정리 / 익명 집계만 남김 |

> 수동 트리거(어드민 start/end)와 자동 워커는 같은 상태 전이 함수를 공유한다 → 로직 1벌.

---

## 9. 대회 정보 페이지 (외부 도메인)

사용자 요구: *"특정 도메인으로 이동해서 대회 정보 볼 수 있게."*

### 9.1 URL 방식 (추천: 기존 도메인 서브패스)

- **추천:** `https://pins.kr/cup/:slug` (예: `pins.kr/cup/seongnam-golf-2026-summer`)
  - 신규 도메인/인증서 불필요, 운영 단순. 서버 라우트 1개로 동적 렌더.
- (대안) 별도 서브도메인 `cup.pins.kr` — 브랜딩은 좋지만 DNS/인증서 추가 운영 필요. → §10 결정 필요.

### 9.2 페이지 구성

- 대회명 / 배너 / 소개 / 기간 / **남은 시간 카운트다운**
- **실시간 순위표** (상위 N + 내 순위) — `league_entries` 기반, 주기 캐시
- 상품 안내(`prize_description`)
- 진행 중: 참가 방법 안내 / 종료 후: **최종 순위 + 1등 수상자**
- 앱 다운로드 CTA (미설치 유입 대비)

### 9.3 구현

- 서버 라우트 `GET /cup/:slug` 가 `League` + 상위 순위를 조회해 **간단한 HTML 템플릿 렌더**(SSR).
  - SSR이 좋은 이유: 카톡/링크 공유 시 미리보기(OG 태그), SEO, 비로그인 열람.
- 데이터는 별도 `GET /leagues/:slug/rankings` API로도 노출(앱 웹뷰/폴링 재사용).

### 9.4 앱에서의 진입

- 리그 랭킹 화면 또는 배너에서 **"대회 정보 보기"** → 해당 `/cup/:slug`로 이동
  - 외부 브라우저 vs 인앱 웹뷰 → §10. (공유/카운트다운 고려 시 인앱 웹뷰 추천)

---

## 10. 앱 UX (요약)

- **진입점:** ACTIVE/SCHEDULED 리그가 있는 핀+종목이면 홈 또는 랭킹 화면 상단에 **리그 배너**(카운트다운).
- **리그 랭킹 화면:** 평소 `my_ranking_screen` 구조 재사용하되 데이터 소스만 `league_entries`. 상단에 상품·남은 기간, 하단에 "대회 정보 보기" 버튼.
- **종료 후:** 최종 순위 + 1등 강조 표시.

---

## 11. 푸시 알림

기존 세그먼트 발송(핀+종목 타겟) 재사용.

| 시점 | 대상 | 문구(예) |
|------|------|----------|
| `ACTIVE` 전환 | 핀+종목 활동 유저 | "🏆 성남 골프 리그 시작! 지금 경기하고 1등에 도전하세요" |
| 종료 24h 전 | 참가자 | "⏰ 리그 마감 D-1, 막판 순위 굳히기!" |
| `ENDED` | 참가자 전원 | "리그 종료! 최종 순위를 확인하세요" |
| `ENDED` | 1등 | "🥇 축하합니다! 리그 1등 — 상품 안내를 확인하세요" |

---

## 12. 단계별 구현 로드맵

**Phase 1 — MVP (핵심 루프)**
1. `League` / `LeagueEntry` 엔티티 + 마이그레이션, `score_histories.league_id` 추가
2. `applyEloChanges()` 리그 분기 (§6)
3. 어드민 API + `LeaguePage` (수동 start/end로 충분)
4. 앱 리그 랭킹 화면 (배너 + LeagueEntry 표시)
5. 대회 정보 페이지 `GET /cup/:slug` (SSR)
   - 검증: 리그 생성 → 핀+종목 경기 → `league_entries`만 변하고 `ranking_entries` 불변 확인 → 종료 후 1등 확정 → `/cup/:slug`에서 순위 노출

**Phase 2 — 자동화/알림**
6. `league-lifecycle.worker` (자동 시작/종료/아카이브)
7. 푸시 알림 4종
8. 카운트다운/배너 UX 다듬기

**Phase 3 — 운영/확장**
9. `ARCHIVED` + retention 정리
10. 수상 이력 화면, 반복(시즌) 대회, (선택) 리그 기반 매치메이킹

---

## 13. 오픈 이슈 (구현 전 확정 필요)

| # | 이슈 | 기본 추천안 |
|---|------|-------------|
| O1 | 대회 페이지 도메인 | 서브패스 `pins.kr/cup/:slug` (별도 도메인 불필요) |
| O2 | 리그 참가 방식 | **자동 참가**(그 핀+종목 첫 경기 시 LeagueEntry 생성). 별도 신청 없음 |
| O3 | 같은 핀+종목 동시 리그 | 기간 겹침 금지 = **동시 1개** |
| O4 | 매치메이킹 기준 | MVP는 평소 glicko 유지, 리그 점수는 집계 전용 |
| O5 | 상품 지급 | MVP는 **수동(오프라인)** — 어드민이 1등 확인 후 지급, 앱 자동지급 X |
| O6 | 최소 경기 수 | `min_games_for_rank=3` 미만은 순위/수상 제외 (부정 방지) |
| O7 | 리그 중 캐주얼 경기 | 평소대로 casualScore만, 리그 무관 |
| O8 | 앱 진입 방식 | 인앱 웹뷰 (공유/OG·카운트다운 고려) |

---

## 14. 안전장치 / 비고

- 리그 로직은 **`applyEloChanges()` 안의 분기 1곳**에 집중 → 기존 평소 랭킹 경로는 영향 없음(외과적 변경).
- 리그 활성 여부 조회는 핫패스(경기 합의)마다 발생 → `leagues(pin_id, sport_type, status)` 인덱스 필요.
- 자동매치 기능(`auto_match`)과의 상호작용: 리그 핀+종목에서 자동매치가 돌면 그 경기도 리그에 자동 편입됨 → 의도된 동작인지 운영 시 확인.
- 기존 `season-reset` API와는 **별개**다. 리그는 평소 점수를 리셋하지 않는다(혼동 주의).
- **핀 제약 상속:** 리그는 핀+종목 기반이라 [design-pin-access-control.md](./design-pin-access-control.md)의 허용 종목·연령 제약을 그대로 따른다. 예: "16~19세 전용 핀 + 골프 허용" 위에 리그를 얹으면 "고등학생 골프 리그"가 된다.
```
