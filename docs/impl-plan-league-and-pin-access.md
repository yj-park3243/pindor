# 리그 시스템 + 핀 접근제어 — 마스터 구현 계획

> 핀 단위 종목/연령 접근제어(Phase1·2)와 핀×종목 단위 리그(대회) 시스템(L1~L6)을, 기존 인프라(엔티티 glob + `synchronize:true`, `applyEloChanges`, 워커, NotificationService, Nginx 정적 서빙)를 재사용해 신규 파일 위주로 얹는 통합 구현 지도. 11개 영역의 영역별 분석 + 적대적 검증을 종합했고, **검증이 분석과 충돌하면 검증을 우선**해 경로/줄번호를 교정했다.

이 문서는 `docs/design-pin-access-control.md`, `docs/design-league-system.md` 기획과 짝을 이룬다. 본문의 모든 경로는 절대경로 기준 리포 루트(`/Users/yongju/WebProject2/match`) 하위 상대표기다.

---

## 1. 권장 구현 순서 & 의존성 그래프

### 1.1 가장 중요한 공통 사실 (모든 영역에 영향)

이 저장소는 **TypeORM 정식 마이그레이션을 쓰지 않는다.**
- `server/src/config/database.ts`: `synchronize: true`(L25), `migrations: []`(L29), `entities: ['src/entities/**/*.ts']`(L27).
- 운영도 PM2가 `tsx`로 `src/server.ts`를 직접 구동(`ecosystem.config.cjs`, `interpreter: tsx`)하므로 `src` glob과 `synchronize`가 **운영에서도 실제 작동**한다.
- 결론: **신규 테이블/enum 타입/nullable 컬럼은 엔티티 파일 추가만으로 자동 반영**된다. 별도 마이그레이션 파일·실행 명령 불필요. 배포 = `rsync + pm2 restart`.
- 예외 — `server.ts`의 멱등 ALTER 블록(`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `ALTER TYPE ... ADD VALUE IF NOT EXISTS`)이 필요한 경우: ① 기존 enum에 **값 추가**, ② 기존 채워진 테이블에 **NOT NULL** 컬럼 추가. 이번 작업은 둘 다 해당 없음(신규 enum/테이블, nullable 컬럼뿐).

### 1.2 단계별 순서

```
[Phase 0 — 공통 토대]   (선행, 모든 영역의 베이스)
   ├─ S1  공통 ALTER/마이그레이션 전략 확정 (코드 변경 아님, 정책)
   ├─ S2  enums.ts: LeagueStatus 추가
   ├─ S3  calculateAge 공통화 결정 (shared util vs 인라인)
   └─ S4  자격검증 규약(reason 문자열·ErrorCode) 합의

[Phase 1 — 핀 접근제어: 종목]   (P1→P2→P3·P4→P5)
   P1  핀 엔티티 + 컬럼(allowed_sports/min_age/max_age)
   P2  checkPinEligibility 공통 함수 + 매칭 생성 게이트
   P3  핀 참여/홈그라운드 연령 검증 + 핀 상세 eligibility
   P4  핀 어드민 API + UI (제약 입력)
   P5  앱 핀 UX (종목필터/뱃지/안내/캐시)

[Phase 2 — 리그]   (L1→L2→L3→L4·L6, L5는 L6 응답계약 의존)
   L1  리그 엔티티 + score_histories.league_id
   L2  applyEloChanges 리그 분기 (점수 동결 핵심)
   L3  리그 어드민 API + UI (CRUD/상태전이)
   L4  리그 라이프사이클 워커 + 푸시
   L6  대회 정보 페이지 SSR (/cup/:slug) + 공개 순위 API
   L5  앱 리그 랭킹 화면 + 배너
```

### 1.3 의존성 그래프

```
P1(핀 컬럼) ──┬─> P2(매칭 게이트) ──> P4(어드민) , P5(앱)
              └─> P3(홈그라운드 검증) ─^
                       P3·P4·P5 ─> (서버 응답에 제약/eligibility 실려야 앱 동작)

L1(리그 엔티티 + score_histories.league_id)
   ├─> L2(applyEloChanges 분기)  ──> L3 상세 순위·winner 확정이 의미를 가짐
   ├─> L3(어드민 CRUD/상태전이)  ──> L4(워커가 공유 상태전이 함수 호출)
   ├─> L4(워커+푸시)
   └─> L6(SSR /cup + 공개 순위 API)
          └─> L5(앱 화면/배너) — L6의 응답 JSON 키 확정 후 모델 고정
```

핵심: **P1·L1이 모든 하위 영역의 선행 조건**. L2는 리그의 심장(점수 동결). L5는 서버 응답 계약(L6)이 확정돼야 `fromJson` 필드를 고정할 수 있다.

---

## 2. 선행/공유 작업 (Phase 0)

여러 영역이 동시에 의존하는 토대. 여기서 한 번만 정하면 하위 영역의 openQuestion이 대거 해소된다.

### S1. 스키마 반영 전략 (확정)
- 신규 테이블(`leagues`, `league_entries`), 신규 enum 타입(`LeagueStatus`), nullable 컬럼(`pins.allowed_sports/min_age/max_age`, `score_histories.league_id`)은 **엔티티 파일 추가/수정만으로 `synchronize`가 자동 생성**. `server.ts` ALTER 블록 불필요.
- **운영 정책 결정 필요**: MEMORY상 auto_match는 '운영 금지·staging만'. 이 기능도 **staging(spots_staging) 선반영 → 검증 → 운영 동반 배포**를 따를지 PM 확인. (위험 작업은 아니나 `synchronize:true`가 의도치 않은 DROP/ALTER를 칠 구조적 리스크는 상존.)

### S2. `LeagueStatus` enum 추가
- 파일: `server/src/entities/enums.ts`
- anchor: 파일 끝 `AutoMatchOfferStatus` enum(현재 L233~241, 파일 마지막 enum) 뒤.
- 추가:
  ```ts
  export enum LeagueStatus {
    DRAFT = 'DRAFT',
    SCHEDULED = 'SCHEDULED',
    ACTIVE = 'ACTIVE',
    ENDED = 'ENDED',
    ARCHIVED = 'ARCHIVED',
  }
  ```
- 신규 enum 타입이라 `server.ts` pre-patch 불필요(`AutoMatchOfferStatus` 선례). `SportType`은 이미 존재하므로 리그 엔티티는 `enumName: 'SportType'`으로 **재사용**(이중 `CREATE TYPE` 안 함).
- 주의: 리그용 `ScoreChangeType` 신규 값은 **추가하지 않는다.** 기존 `GAME_WIN/GAME_LOSS/GAME_DRAW`(enums.ts) 재사용 + `score_histories.league_id` 컬럼으로 구분. (만약 새 값을 추가하기로 하면 그때는 '기존 enum 값 추가'이므로 `server.ts`에 `ALTER TYPE ... ADD VALUE IF NOT EXISTS`가 **반드시** 필요.)

### S3. `calculateAge` 공통화 (검증으로 교정 — 복사본 3개)
- 검증 결과 동일한 비-export `function calculateAge(birthDate)`가 **3곳**에 중복:
  - `server/src/modules/matching/matching.service.ts:50`
  - `server/src/modules/matching/auto-match.service.ts:44`
  - `server/src/workers/match-accept-timeout.worker.ts:39`
- 핀 자격검증(`checkPinEligibility`)이 `pins.service.ts`에서 나이를 계산해야 하므로 재사용이 필요.
- **권장(옵션 B): `server/src/shared/utils/`에 공통 추출** 후 위 3곳 + `pins.service.ts`가 import. 재사용처가 4곳으로 늘어 DRY 가치가 분석 가정보다 크다.
- **대안(옵션 A): `pins.service.ts`에 4줄 인라인 복제**(외과적이지만 4번째 사본 생성).
- 판단: 핀 검증이 매칭/홈그라운드 양쪽에서 호출되므로 **옵션 B 권장**. 단 추출 시 영향 파일이 3개 더 생기므로 회귀(스냅샷/단위 동작) 확인 필요.

### S4. 자격검증 reason 규약 + ErrorCode (합의)
- `checkPinEligibility`의 반환 `reason`: `'SPORT_NOT_ALLOWED' | 'AGE_NOT_ALLOWED' | 'VERIFY_REQUIRED'`.
- 에러 매핑(검증 확인):
  - 미인증 → 기존 `ErrorCode.VERIFICATION_REQUIRED`(`= 'KCP_005'`, app-error.ts L108) **재사용**. 앱의 기존 인증 유도 플로우와 일관.
  - 종목/연령 불가 → `ErrorCode.VALIDATION_ERROR`(`= 'COMMON_001'`, L111) + `details.reason`. 앱이 `details.reason`으로 분기.
  - (선택) 핀 전용 코드(`PIN_AGE_NOT_ELIGIBLE = 'PIN_003'` 등)를 추가하려면 **`app-error.ts`의 `defaultMessage` Record가 exhaustive(L142~225 모든 enum 키 요구)** 이므로 해당 메시지 항목도 **반드시 동시 추가**해야 컴파일 통과. 단순성 우선이면 신규 코드 없이 `VALIDATION_ERROR + details.reason`로 충분.
- `AppError.badRequest(code, message, details)` 시그니처는 app-error.ts:231. `toJSON()`이 `{success:false, error:{code,message,details}}` 반환(L255~264). `app.ts`의 `setErrorHandler`는 **L235에 등록**(분석의 '252'는 오기 — 252~253은 핸들러 내부 `if (error instanceof AppError)` 분기).

### S5. `allowed_sports` 물리 타입 (확정 권장: `text[]`)
- 코드베이스에 **enum-array 컬럼 선례가 0건**. 모든 배열 컬럼은 `text[]`/`uuid[]`(예: `pin.entity.ts:59` `search_keywords text[]`, `sports-profile recent_opponent_ids uuid[]`). pg 드라이버는 이들을 **파싱된 `string[]`로 반환**한다(raw 쿼리 포함).
- **권장: `allowed_sports`를 `text[]` nullable**로. `synchronize`가 enum[] DDL을 정상 생성하는지 미검증이라 운영 안전성·관례 양쪽에서 `text[]`가 안전.
- 트레이드오프: 검증 책임이 앱/서비스로 넘어감 → 어드민 입력 검증(허용 종목 문자열 화이트리스트) 필수.
- `null` 또는 빈 배열 = 전체 허용. 서버 저장 시 **빈 배열 → NULL로 정규화** 권장(검증 함수 규약 단순화). 이 규약은 P1/P2/P4가 공유.

---

## 3. 영역별 변경 요약 표

| 영역 | 건드릴 파일 | 신규/수정 | 난이도 | 핵심 리스크 |
|---|---|---|---|---|
| **P1** 핀 엔티티+컬럼 | `pin.entity.ts`(import에 `SportType` 추가), `server.ts`(선택), `pins.service.ts`(캐시 페이로드) | 수정 | straightforward | `pins_bump_updated_at` 트리거에 새 3컬럼 미등록 → 어드민 수정 시 캐시 미무효화 |
| **P2** 자격검증 함수+매칭 게이트 | `pins.service.ts`(신규 `checkPinEligibility`), `matching.service.ts`(`createMatchRequest` 게이트), (선택)`app-error.ts` | 수정 | moderate | 게이트 위치 — 자격 미달인데 스포츠프로필 자동생성되는 부작용 |
| **P3** 홈그라운드 연령 검증 | `pins.service.ts`(`setFavoritePin`, `getPin`), `pins.routes.ts`(viewerId 전달), (선택)`app-error.ts` | 수정 | moderate | `getPin` 시그니처 변경 시 호출부 2곳 동기화 |
| **P4** 핀 어드민 API+UI | `admin-pins-ext.routes.ts`, `admin.service.ts`(listPins), `admin/types/pin.ts`, `pins.api.ts`, `PinFormModal.tsx`, `PinListPage.tsx` | 수정 | moderate | raw SQL 4곳에 컬럼 수동 추가 누락 / 종목 옵션 소스 10종 vs 서버 14종 불일치 |
| **P5** 앱 핀 UX | `pin.dart`, `pins_table.dart`, `database.dart`, `pins_dao.dart`(+ `.g.dart` 재생성), `sport_selector.dart`, `pin_detail_sheet.dart`, `create_match_screen.dart`, `verification_gate.dart` | 수정 | moderate | **drift 캐시 보존은 toJson이 아님** — 테이블 컬럼+마이그레이션+codegen 필요 |
| **L1** 리그 엔티티 | `league.entity.ts`, `league-entry.entity.ts`, `enums.ts`, `score-history.entity.ts`, `entities/index.ts` | 신규+수정 | straightforward | banner_image_url은 `text`(repo 전 image_url이 text), 기간겹침 제약은 API 레벨 |
| **L2** 리그 점수 분기 | `games.service.ts`(`applyEloChanges` 분기 + `applyLeagueElo` 신규), `score-history.entity.ts`, `entities/index.ts`, games import 블록 | 수정+create | moderate | 비관적 잠금/중복 가드 복제 누락 시 이중 집계 / 반환값 false가 호출부 '점수 반영' 카피 유발 |
| **L3** 리그 어드민 | `admin-leagues.routes.ts`(신규), `app.ts`, `leagues.api.ts`, `useLeagues.ts`, `LeaguePage.tsx`, `routes.ts`, `App.tsx`, `AdminLayout.tsx` | 신규+수정 | moderate | import 경로(`./admin.middleware.js`) / 종목 라벨 소스(`config/constants.ts`) |
| **L4** 라이프사이클 워커+푸시 | `league-lifecycle.worker.ts`(신규), `league-lifecycle.service.ts`(신규), `server.ts`, `shared/types/index.ts`, `notification.service.ts` | 신규+수정 | moderate | 5분 폴링이 24h-전 푸시 중복 트리거 → 발송 플래그 필요 |
| **L5** 앱 리그 화면+배너 | `league_entry.dart`, `league_repository.dart`, `league_provider.dart`, `league_ranking_screen.dart`(신규), `router.dart`, `home_screen.dart` | 신규+수정 | moderate | 서버 응답 JSON 키 미확정 / RankingListTile은 RankingEntry 강결합 |
| **L6** 대회 SSR+공개 API | `league-public.routes.ts`(신규), `app.ts`, `league.entity.ts`, `league-entry.entity.ts` | 신규+수정 | moderate | `escapeHtml`이 따옴표 미치환 → 속성 컨텍스트 XSS / Nginx vhost 수동 반영 필수 |

---

## 4. 영역별 상세

### P1 — 핀 엔티티 + 컬럼 추가
검증 정확도: **accurate**

**`server/src/entities/pin.entity.ts`**
- anchor: `searchKeywords` 컬럼(L59~60) 인근, pins 컬럼 블록 내.
- **import 교정(필수)**: L10이 현재 `import { PinLevel } from './enums.js';`(PinLevel만). `allowedSports!: SportType[] | null` 타입 표기를 위해 `SportType`을 import에 추가.
- 추가(S5에 따라 `text[]`):
  ```ts
  @Column({ name: 'allowed_sports', type: 'text', array: true, nullable: true })
  allowedSports!: SportType[] | null;          // null/빈배열 = 전체 허용
  @Column({ name: 'min_age', type: 'int', nullable: true })
  minAge!: number | null;
  @Column({ name: 'max_age', type: 'int', nullable: true })
  maxAge!: number | null;
  ```
- `search_keywords`처럼 default `'{}'`를 주지 않는다(기획상 null=전체허용).

**`server/src/server.ts`** (선택 — dual-write 관례)
- anchor: `search_keywords` 추가 ALTER(L109~112) 직후, `pins_bump_updated_at` 트리거 정의(L142~166) 이전.
- `synchronize`가 컬럼을 만들지만, 코드베이스 관례(search_keywords가 entity+server.ts 양쪽 dual-write)를 따라 멱등 ALTER 추가 가능:
  ```sql
  ALTER TABLE pins
    ADD COLUMN IF NOT EXISTS allowed_sports TEXT[] NULL,
    ADD COLUMN IF NOT EXISTS min_age INT NULL,
    ADD COLUMN IF NOT EXISTS max_age INT NULL;
  ```
- DEFAULT 없는 NULL → 기존 모든 핀 = 전체허용(기획 §3 D2).

**트리거 리스크(검증 확인)**: `pins_bump_updated_at`(server.ts L142~166)은 변경 감지 컬럼을 명시 나열(L145~155)하며 새 3컬럼은 없다. 핀 캐시 버전은 `pins.service.ts getPinVersion`(L32~51)이 `TO_CHAR(MAX(updated_at))` over `level='DONG'`(L41,L47)로 산출 → **어드민이 제약값만 수정하면 `updated_at` 미갱신 → 앱 캐시 미무효화.** 핀 제약값이 앱 캐시로 내려간다면 트리거에 3컬럼을 추가해야 한다.

**누락 보강(검증)**: `pins.service.ts getAllPins()`(L125~153)가 앱으로 내려가는 핀 페이로드를 만드는데 현재 `id/name/slug/level/center/userCount/searchKeywords`만 SELECT/반환. 앱이 **핀 캐시로** 제약값을 받아야 한다면 SELECT(L131~141)·GROUP BY·반환 매핑(L144~152)·`pins.schema.ts` 응답 스키마에 3컬럼 추가 필요. **앱이 핀 상세 API(P3 getPin)로 제약을 받는다면 불필요** — 캐시 흐름 확정 후 결정(P5와 조율).

---

### P2 — `checkPinEligibility` + 매칭 생성 게이트
검증 정확도: **accurate** (줄번호 1건, '인스턴스 vs static' 1건 교정)

**`server/src/modules/pins/pins.service.ts`** — 신규 공통 함수
- anchor: `setFavoritePin`(L749~757) 인근에 메서드 추가.
- 시그니처(throw하지 않고 결과 반환 → 호출부가 처리):
  ```ts
  static async checkPinEligibility(userId, pinId, sportType?):
    Promise<{ ok: boolean; reason?: 'SPORT_NOT_ALLOWED'|'AGE_NOT_ALLOWED'|'VERIFY_REQUIRED';
              minAge?: number|null; maxAge?: number|null; allowedSports?: string[]|null }>
  ```
- 로직: ① 1쿼리로 핀 제약 + 유저 birth_date 동시 조회. ② 종목: `sportType` 있고 `allowedSports` 비어있지 않으면 `includes` → 불포함 시 `SPORT_NOT_ALLOWED`. ③ 연령: `minAge||maxAge` 있으면 `birthDate` null → `VERIFY_REQUIRED`, 있으면 나이 계산 후 범위 밖 → `AGE_NOT_ALLOWED`. ④ 통과 `{ok:true}`.
- 나이 계산: S3 결정에 따름(공통 util 권장).
- `allowedSports`는 S5(`text[]`)면 pg가 `string[]` 반환 → `Array.isArray` 가드.

**`server/src/modules/matching/matching.service.ts`** — `createMatchRequest` 게이트
- anchor(교정): 핀 조회+`PIN_NOT_FOUND` throw는 **L426~434**. `if (!pinRows || pinRows.length === 0) { throw AppError.notFound(ErrorCode.PIN_NOT_FOUND, ...); }` 직후가 자연스러운 삽입점.
- 분기:
  - `SPORT_NOT_ALLOWED` → `throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, '이 핀에서는 허용된 종목만 매칭할 수 있습니다.', {reason, allowedSports})`
  - `AGE_NOT_ALLOWED` → `throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, '이 핀의 연령 제한에 해당하지 않습니다.', {reason, minAge, maxAge})`
  - `VERIFY_REQUIRED` → `throw AppError.badRequest(ErrorCode.VERIFICATION_REQUIRED, '본인인증 후 이용할 수 있어요.', {reason:'VERIFY_REQUIRED', pinId})`
- **부작용 주의(검증)**: `createMatchRequest`는 검증 전에 거절쿨다운·노쇼밴·**스포츠프로필 자동생성(L213~250)**·중복매칭 체크를 먼저 수행. 자격 미달인데 프로필이 생성될 수 있음 → **검증을 유저 조회 직후~프로필 자동생성 전으로 앞당기는** 재배치 권장(이를 위해 핀 조회도 앞으로 당김). 부작용 감수하고 L434 직후 최소 삽입할지는 정책 결정.
- **호출 방식(검증 교정)**: 분석은 기존 dynamic import 패턴(L519,L1259)을 'static 호출 선례'로 표현했으나 실제 두 곳은 **`new PinsService().recordActivity(...)` 인스턴스 호출**. `checkPinEligibility`를 static으로 두면 `const { PinsService } = await import(...)` 후 `PinsService.checkPinEligibility(...)` 호출은 문법상 가능하나, 기존 일관성은 인스턴스 패턴 — static/인스턴스 여부 결정 필요.
- **이점(검증 확인)**: `createInstantMatch`(L695~705)가 `createMatchRequest`를 재호출(L696)하므로 **즉시매칭도 자동 검증**. 호출처는 라우트(`matching.routes.ts:42`)와 `createInstantMatch` 2곳뿐.

**후보 풀(검증 미결)**: `tryAutoMatch`(L711~)는 이미 WAITING 상태 후보를 매칭. 후보는 신청 시점에 검증됐으므로 원칙상 추가 검증 불필요하나, 제약 변경 타이밍/grandfather(§10 O3)와 맞물려 후보 풀에도 필터가 필요한지는 정책 확정.

---

### P3 — 핀 참여/홈그라운드 연령 검증 + 핀 상세 eligibility
검증 정확도: **accurate**

> 범위 권장: 본 영역은 **연령(Phase2)** 우선. 종목 인자는 `checkPinEligibility` 시그니처에만 두고, 홈그라운드는 연령만 검증(과설계 방지). 종목 게이트는 P2(매칭 생성)에서.

**`server/src/modules/pins/pins.service.ts`**
- `setFavoritePin`(L749~757): `recordActivity` 호출(L752) 직전에 검증 삽입. 미달이면 throw → 홈그라운드 등록 차단. 흐름은 `recordActivity` UPSERT(L704~716) 후 `User.update(userId, {favoritePinId})`(L754~756).
- `getPin`(L177~234): 시그니처에 `viewerId?` 추가, 반환 객체(L223~233, 끝 `createdAt: pin.createdAt`)에 `minAge/maxAge`(+ 선택적 `allowedSports`) 추가. `viewerId` 있으면 `checkPinEligibility` 결과를 `eligibility:{ok, reason, minAge, maxAge}`로 함께 반환.
- **grandfather(O3)**: 검증 직전 `pin_activities`에 기존 `(pin_id,user_id)` 행 EXISTS 1줄 분기로 면제 가능 — 운영정책 확정 후 플래그 처리.

**`server/src/modules/pins/pins.routes.ts`**
- `GET /pins/:id`(L153~168, getPin 호출 L165) → `getPin(request.params.id, request.user.userId)`.
- `GET /pins/favorite`(L118~136, getPin 호출 L133) → 동일하게 viewerId 전달.
- 두 라우트 모두 `onRequest:[fastify.authenticate]`라 `request.user.userId` 보장. **호출부는 정확히 이 2곳뿐**(서비스 내부 다른 getPin 호출 없음).

**추가 진입점(검증)**: `POST /pins/favorite`(L90~112)도 `setFavoritePin`을 호출 → 검증을 `setFavoritePin`에 넣으면 이 POST 경로에서도 자동 차단(별도 라우트 수정 불필요).

**검증 교정 메모**: `recordActivity`(단수, L520 매칭 신청)와 `recordActivities`(복수, L1263 매칭 성사 양측 UPSERT)는 다른 메서드. 홈그라운드 검증은 **호출부별**(setFavoritePin=연령, 매칭 생성=종목+연령)로 거는 것이 기획 §5.2 의도에 부합 — `recordActivity` 공통 레벨에 걸지 않음.

---

### P4 — 핀 어드민 API + UI
검증 정확도: **minor-issues** (줄번호 3건 교정)

> 서버 라우트는 **zod 미사용** — `request.body` 직접 구조분해 + if문 수동 검증이 관례. POST/PATCH = `requireAdmin(AdminRole.SUPER_ADMIN)`, GET = ADMIN.

**`server/src/entities/pin.entity.ts`** — P1과 동일(컬럼 추가). `text[]`로(S5).

**`server/src/modules/admin/admin-pins-ext.routes.ts`** (경로 교정: `server/src/modules/admin/`)
- POST `/admin/pins`: Body 타입(**L130~137**), 구조분해(L140), INSERT(**L157~171**, RETURNING 포함)에 `allowedSports?/minAge?/maxAge?` 추가. 수동 검증 블록: `minAge/maxAge`는 number·5~100·`minAge<=maxAge`(§8.1), `allowedSports`는 배열·각 원소 종목 화이트리스트. 빈배열→NULL 정규화(S5).
- PATCH `/admin/pins/:id`: `minAge/maxAge`는 `pinRepo.update`의 `updates` 객체로 처리(geography 아님). `allowedSports`는 center 부분수정용 **raw UPDATE 선례(L231~236)** 패턴 참고. 부분수정 규약: `undefined`=미변경, **명시적 `null`=제한 해제**(updates에 null은 통과, undefined는 미포함).
- **신규 3컬럼 alias는 raw SQL 4곳 모두에 추가**(검증): GET 상세 SELECT(**L36~50**), POST RETURNING(**L160~169**), PATCH 응답 SELECT(**L240~255**), `admin.service.ts listPins`(L344~359). 형태: `allowed_sports AS "allowedSports"`, `min_age AS "minAge"`, `max_age AS "maxAge"`.
- 참고(기존 불일치): GET 상세/RETURNING/PATCH 응답은 center를 `centerLat`/`centerLng`로, `listPins`만 `json_build_object` center로 반환 — 신규 필드와 무관하나 인지.

**`admin/src/types/pin.ts`**
- `Pin` 인터페이스(L3~14)에 `allowedSports?: SportType[]|null; minAge?: number|null; maxAge?: number|null`.
- **import 추가(검증)**: 현재 SportType import 없음. `import type { SportType } from '@/types/user'`(user.ts:2 `export type SportType` 확인).

**`admin/src/api/pins.api.ts`**
- `PinCreateRequest`(L13~19)에 3필드 추가. `PinUpdateRequest`(L21~23)는 `Partial<PinCreateRequest>` 상속이라 자동 포함.
- **import 추가(검증)**: 현재 SportType import 없음 — 추가 필요.

**`admin/src/pages/pins/PinFormModal.tsx`**
- `PinFormValues`(L24~30)에 3필드. `setFieldsValue` 초기화(L60~74)·`handleSubmit` payload(L90~94 → 확장 L90~105)에 매핑.
- UI: 허용종목 = `Select mode="multiple" allowClear` (옵션 소스는 `SPORT_TYPE_CONFIG`). 연령 = 프리셋 버튼(중학생/고등학생/성인/제한없음, `form.setFieldsValue`) + `InputNumber min={5} max={100}` 2개. 클라 검증 `minAge<=maxAge`(antd validator).
- **import 추가**: `Button`/`Space`는 현재 미import(현재 Modal/Form/Input/Select/InputNumber/Row/Col/Switch만) → 추가. `SPORT_TYPE_CONFIG` from `@/config/constants`.

**`admin/src/pages/pins/PinListPage.tsx`**
- `columns`(L101~213)에 '제약' 컬럼 1개(Tag로 종목/연령 표시). `Tag`/`Space` 이미 import.
- (선택) 지도 사이드패널 `selectedPin` Card(**L316~363**, 제약 태그 자리는 좌표 Text 인근 **L355~362**)에도 태그 블록.

**openQuestion(P4 고유)**: 종목 옵션 소스 불일치 — 어드민 `SPORT_TYPE_CONFIG`/`SportType`은 **10종**(constants.ts L50~61, user.ts L2), 서버 `enums.ts SportType`은 **14종**(SOCCER/BASKETBALL/BASEBALL/POLICE_AND_THIEF 추가). `SPORT_TYPE_CONFIG`로 멀티셀렉트를 만들면 4종은 제약으로 선택 불가 → 어드민 노출 종목 범위가 의도된 10종인지, 앱 `sports.dart` visible 필터와 맞출지 확정 필요.

---

### P5 — 앱 핀 UX (종목필터/뱃지/안내)
검증 정확도: **major-issues** — 분석의 캐시 전제(toJSON)가 틀림. 반드시 교정 반영.

**핵심 교정(검증)**: 분석은 "pins가 toJson/fromJson으로 라운드트립하니 `Pin.toJson`에 키를 넣어야 캐시 보존"이라 반복 주장하나 **사실과 다름**. 캐시 경로는 drift 타입 매핑(`PinsDao`)이며 toJson/fromJson을 쓰지 않는다. `fetchAndCachePins`는 API JSON→`Pin.fromJson` 후 `_dao.upsertAllPins(pins)`로 **객체**를 넘기고, drift row→모델은 `_rowToPin`으로 복원. 실제로 `searchKeywords`조차 테이블 컬럼이 없어 캐시 라운드트립에서 이미 유실된다.

**캐시 보존이 필요하면(권장) 다음을 모두 해야 한다:**
1. `app/lib/data/local/tables/pins_table.dart` — 컬럼 3개 추가.
2. `app/lib/data/local/database.dart` — `schemaVersion` bump + `onUpgrade`에 `ALTER TABLE` 3건(현재 manual ALTER 패턴 L46~58).
3. `build_runner`로 `pins_dao.g.dart`/`database.g.dart` 등 codegen 재생성.
4. `pins_dao.dart` — `upsertAllPins`(L37~57)/`upsertPin`(L59~77)의 `PinsCompanion` 매핑 + `_rowToPin`(L80~94) 복원에 3필드 추가.

> **분기 결정**: 만약 P3 `getPin`(핀 상세 API)으로 제약을 받는 흐름이면 위 drift 작업 전체가 **불필요**할 수 있다. P1/P3에서 "캐시로 내릴지 / 상세 API로 받을지"를 먼저 확정 → 캐시면 위 4단계, 상세 API면 모델만 추가하고 캐시는 손대지 않음. (toJson만으로는 절대 캐시 보존 안 됨.)

**`app/lib/models/pin.dart`**
- 필드/생성자에 `allowedSports`(string list)/`minAge`/`maxAge` 추가. `fromJson`(L32~57)은 `searchKeywords`의 `whereType<String>().toList() ?? const []` 패턴(L49~52) 차용. getter `hasSportRestriction`/`hasAgeRestriction`/`isSportAllowed` 추가.
- `toJson`(L59~74) 추가는 다른 직렬화 용도엔 무해하나 **캐시 보존 효과 없음**(위 교정).

**`app/lib/widgets/common/sport_selector.dart`**
- `_sports` getter(L29 `widget.sports ?? activeSports()`)는 그대로 — 신규 위젯 불필요. 호출부가 `activeSports`를 `pin.isSportAllowed`로 필터해 `sports` 파라미터로 전달.

**`app/lib/screens/ranking/pin_detail_sheet.dart`** (1차 게이트)
- 핀 이름 Row(L61~103) 종료 후, `SizedBox`(L105)와 `SportSelector`(L108~111) 사이에 제약 뱃지 칩 삽입.
- `SportSelector`에 필터된 sports 전달, `initState`(L30~34)에서 `_selectedSport`가 허용 범위 밖이면 첫 허용 종목으로 리셋.
- 랭크 CTA `_MatchCtaCard onTap`(L155~163, `await ensurePhoneVerified` 후 `/matches/create?pinId=...&sportType=...`): `SPORT_NOT_ALLOWED`=차단 토스트, 연령제한+birthDate null=`ensurePhoneVerified` 호출, 범위 밖=안내. 친선매칭 블록(L166~187, 주석)이 바로 옆이라 레이아웃 주의.
- **나이/인증 접근(검증 교정)**: `age`는 AuthState 직속이 아님. `ref.watch(authStateProvider).valueOrNull?.user?.age`(User getter `user.dart:123`). `isVerified`는 `valueOrNull?.isVerified` 직접 접근(verification_gate가 그렇게 씀).

**`app/lib/screens/matching/create_match_screen.dart`** (2차 게이트 = 서버)
- 이 화면은 `pinId/pinName/sportType` 쿼리파라미터만 받고 **Pin 객체 없음**(L78~85). 최소안: `_submit` catch(L399~403, `} catch (e) {`)에서 서버 reject 코드 매핑.
- 화면 내 종목 필터까지 하려면 `pinRepository.getPinDetail`(또는 `pinDetailProvider`)로 pinId→Pin lookup 필요 + `import '../../core/auth/verification_gate.dart';` 추가(현재 미import). **권장: 1차 게이트를 pin_detail_sheet에 두어 변경 최소화.**

**`app/lib/core/auth/verification_gate.dart`** (신규 함수 없음 — 재사용)
- `ensurePhoneVerified`(L13)·`handleVerificationError`(L32)는 현재 `KCP_005`만 처리(L33). 서버 reject 코드명 확정 후 분기 확장.

**openQuestion(P5)**: ① 서버가 핀 목록/상세 응답에 제약을 싣는지(P1 캐시 흐름과 직결). ② `create_match_screen`에 Pin lookup 추가 vs 1차 게이트만. ③ 서버 reject ApiException 코드명(S4 규약 = `VERIFICATION_REQUIRED`/`VALIDATION_ERROR + details.reason`). ④ 비허용 종목을 숨길지(단순) vs disabled+lock(§7).

---

### L1 — 리그 엔티티 + 마이그레이션
검증 정확도: **minor-issues** (banner_image_url 타입 교정)

**`server/src/entities/enums.ts`** — `LeagueStatus`(S2).

**`server/src/entities/league.entity.ts`** (신규)
- `@Entity('leagues')` + `@Index(['pinId','sportType','status'])`(§14 핫패스).
- 컬럼: `id uuid PK`, `slug varchar(100) unique`, `name varchar(100)`, `pin_id uuid`, `sport_type enum(SportType, enumName:'SportType')`, `status enum(LeagueStatus, enumName:'LeagueStatus', default DRAFT)`, `starts_at/ends_at timestamptz`, `starting_score int default 1000`, `min_games_for_rank int default 3`, `description text nullable`, `prize_description text nullable`, **`banner_image_url text nullable`**, `winner_user_id uuid nullable`, `CreateDateColumn/UpdateDateColumn`.
- **교정(검증)**: `banner_image_url`을 `varchar(500)`이 아니라 **`text`**로. repo의 모든 image_url 컬럼이 `text`(message/post-image/user.profile_image_url 등), varchar url 선례 0건.
- ManyToOne은 문자열 리터럴(`'Pin'`) + `import type`(순환참조 회피, `auto-match-offer.entity.ts` 선례).
- 기간겹침 제약(§5.1 `(pin_id,sport_type)` ACTIVE/SCHEDULED 1개)은 DB 제약이 까다로우니 **생성 API(L3) 애플리케이션 검증**으로. 엔티티엔 인덱스만.

**`server/src/entities/league-entry.entity.ts`** (신규)
- `@Entity('league_entries')` + `@Unique(['leagueId','userId'])`.
- 컬럼: `id`, `league_id uuid`, `user_id uuid`, `sports_profile_id uuid`, `score int default 1000`, `rank int nullable`, `games_played int default 0`, `wins/losses/draws int default 0`, `joined_at timestamptz`(CreateDateColumn 아님 — applyLeagueElo가 명시 세팅), `UpdateDateColumn`.
- ManyToOne `'League'`/`'SportsProfile'`(닉네임 조인용).

**`server/src/entities/score-history.entity.ts`**
- anchor: `game_id` 컬럼(L17~18) 다음. `@Column({ name:'league_id', type:'uuid', nullable:true }) leagueId!: string|null;` 추가. nullable이라 `synchronize`가 자동 ADD COLUMN.

**`server/src/entities/index.ts`**
- `export { League }`/`export { LeagueEntry }` 추가(L21 RankingEntry export 인근).
- **주의(검증)**: index.ts 등록은 **DataSource 등록이 아님**. `database.ts:27`이 `'src/entities/**/*.ts'` glob이라 파일 생성만으로 자동 로드. index.ts export는 다른 모듈의 import 편의용(컨벤션).

---

### L2 — `applyEloChanges` 리그 분기 (점수 동결 핵심)
검증 정확도: **accurate** (줄번호 1건 교정)

**`server/src/modules/games/games.service.ts`**

조기 분기 삽입 — `applyEloChanges`(L657) 내부, 캐주얼 판별 블록(L659~666) 직후, `requesterProfile` 분해(L668) 직전:
```ts
if (!isCasual && match.pinId) {
  const sportType = match.requesterProfile.sportType;
  const now = new Date();
  const league = await this.dataSource.getRepository(League).findOne({
    where: { pinId: match.pinId, sportType, status: 'ACTIVE' as any },
  });
  if (league && now >= league.startsAt && now <= league.endsAt) {
    await this.applyLeagueElo(gameId, game, match, league);
    return false;   // ↓ missingChange 주의
  }
}
```
- 이 분기가 타면 평소 로직(L668~1255: RankingEntry/SportsProfile/전적/글리코/Redis 핀 랭킹 캐시 재빌드 L1156~1179)을 **전부 스킵 → 동결 자동 성립**(D3).
- now 가드 병행 권장(워커 지연 대비). status='ACTIVE'만으로 충분한지는 L4(워커)와 정합.

`applyLeagueElo` 신규 private 메서드 — `applyEloChanges` 종료(L1255 `return isCasual;`) 직후:
- 트랜잭션 1개로: ① **비관적 잠금 + 중복 가드 복제(L852~860 전체)** — `setLock('pessimistic_write')` SELECT + `if (!lockedGame || resultStatus==='VERIFIED') return`. **빠뜨리면 이중 집계.** ② 양쪽 `LeagueEntry` upsert(없으면 `score=league.startingScore`, `joinedAt=now`). ③ `calculateBothElo(reqScore, oppScore, 24, 24, result)`(재사용, L793; elo.ts:285 반환 `{newScoreA,changeA,newScoreB,changeB}`). ④ `score/games_played+1/wins|losses|draws+1` 갱신. ⑤ league 전체 entry `score DESC` 정렬 후 rank 갱신(핀 랭킹 재정렬 L1003~1018 패턴, 단 `calculateTierByRank`(L1009)는 **호출 안 함** — LeagueEntry에 tier 없음). ⑥ `ScoreHistory` 2건 INSERT(`league_id` 채움, `kFactor=24`, glicko 컬럼 null, `isPlacementGame=false`, changeType=`GAME_WIN/LOSS/DRAW`). ⑦ `Game.resultStatus=VERIFIED`, `Match.status=COMPLETED`, `MatchRequest=EXPIRED`. **RankingEntry/SportsProfile은 절대 미터치.** Redis 핀 랭킹 캐시도 호출 안 함(동결).

**`server/src/entities/score-history.entity.ts`** — `league_id` 추가(L1과 동일).

**누락 보강(검증):**
- **games import 블록(L20~29)에 `League, LeagueEntry` 추가** — `applyLeagueElo`에서 사용.
- **반환값 false의 부수효과**: `applyEloChanges` 반환(boolean)은 호출부 전부에서 `isCasual` 플래그로 **메시지 분기**에만 사용(`submitResult` L638~643, `resolveClaimedResults` L425~427, `resolveGameAsDraw` L1354, `resolveGameWithSingleResult` L1457). 리그에서 false 반환 시 호출부가 '점수가 반영되었습니다' 류 평소 카피를 띄움 → 리그 모드 혼란 가능. 알림 카피 처리 방침 확정 필요(아래 미결).
- **DISPUTED 폴백(L461~499)**: `resolveClaimedResults`의 폴백이 RankingEntry를 직접 조작. 리그 활성 핀에서 정상 경로(`applyLeagueElo`)가 throw하지 않는 한 폴백은 안 타지만, 폴백 분기에도 리그 가드가 필요한지 검토.
- **통계 쿼리 오염 주의**: `changeType IN (GAME_WIN/LOSS/DRAW)`로 활동량 집계하는 쿼리(L731~750 등)가 리그 ScoreHistory를 평소 활동량에 섞을 위험 → `league_id IS NULL` 필터 검토(동결 정합성).
- **DataSource 등록 불필요**(검증): `database.ts` glob이므로 엔티티 파일 생성만으로 반영. `database.ts` 수정 없음(분석 openQuestion 해소).

---

### L3 — 리그 어드민 API + UI
검증 정확도: **accurate** (§ 번호 1건, 종목 라벨 소스 1건 교정)

**`server/src/modules/admin/admin-leagues.routes.ts`** (신규)
- §7.1의 8개 엔드포인트: `GET /admin/leagues`(상태필터·페이지), `POST`(DRAFT 생성), `GET /:id`(상세+참가자순위), `PATCH /:id`(시작 전만 수정), `POST /:id/publish`·`/start`·`/end`, `DELETE /:id`(DRAFT만).
- 권한: 조회 = `requireAdmin(AdminRole.ADMIN)`, 생성/publish/start/end/delete = `requireAdmin(AdminRole.SUPER_ADMIN)`(§7.1 '상품 걸린 대회'). zod 미사용, Fastify JSON schema 검증.
- 목록은 `parsePageParams` + `paginatedResponse`(`server/src/shared/pagination.ts`, 반환 `{items,total,page,pageSize,totalPages}`).
- slug는 `admin-pins-ext.ts`의 `generateSlug()` 복제 또는 name 기반.
- 상태전이는 파일 내 공유 함수로 두되, **L4 워커와 1벌 공유**하려면 처음부터 `league-lifecycle.service.ts`(L4)에 빼는 게 낫다(§223 '같은 상태 전이 함수 공유'). `end`=ACTIVE→ENDED 시 `score DESC` rank 채우고 `min_games_for_rank` 이상 1위를 `winner_user_id`에. 생성 시 `(pin_id,sport_type)` ACTIVE/SCHEDULED 중복 검사.
- **import 경로(검증 누락 보강)**: admin/ 디렉터리 내부 파일이므로 `requireAdmin`은 **`./admin.middleware.js`**에서 import(pins-ext와 동일). notices.routes.ts의 `../admin/admin.middleware.js`와 다름.
- 핀 `allowed_sports` 종목 검증(`design-pin-access-control` **§9 리그와의 관계**, L134 부근 — 분석의 '§8.4'는 오기)은 pins 컬럼(P1) 존재 전제라 Phase 의존 — 보류/경고/차단 정책 결정.

**`server/src/app.ts`**
- import(L36 adminPinsExtRoutes 인근)에 `adminLeaguesRoutes` 추가, register(L349 인근)에 `await fastify.register(adminLeaguesRoutes, { prefix: V1_PREFIX });`.

**어드민 프론트** (NoticeListPage 패턴 = 리스트+Modal+Form 단일 파일)
- `admin/src/api/leagues.api.ts`(신규): `apiClient`, `PaginatedResponse<League>`(**`@/types/common`에서 import**), 메서드 getList/getDetail/create/update/publish/start/end/remove. 타입은 `admin/src/types/league.ts`로 분리 권장.
- `admin/src/hooks/useLeagues.ts`(신규): `usePins.ts` 구조 복제. `LEAGUE_QUERY_KEYS`, useQuery/useMutation, onSuccess `invalidateQueries`.
- `admin/src/pages/leagues/LeaguePage.tsx`(신규): Table(상태 Tag/핀명/종목/기간/참가자수) + 생성·수정 Modal(핀 Select=`usePinList().items`, 종목 Select, `DatePicker.RangePicker`→startsAt/endsAt, name, prizeDescription, banner, description) + 상태별 액션 버튼(DRAFT=[공개][삭제], SCHEDULED=[시작], ACTIVE=[종료], ENDED=winner 표시, Popconfirm). slug는 서버 자동생성이라 폼 미노출.
- **종목 라벨 소스(검증 교정)**: `admin/src/config/constants.ts`(L51~)의 `SPORT_TYPE_CONFIG` 한글 라벨 맵 재사용(분석의 'match.ts나 유틸 확인 필요' → 정확한 위치는 constants.ts).
- `admin/src/config/routes.ts`: `LEAGUES: '/leagues'`(L18 PINS 인근).
- `admin/src/App.tsx`: `LeaguePage` import(L17 인근) + `<Route path={ROUTES.LEAGUES} element={<LeaguePage />} />`(L110 인근).
- `admin/src/layouts/AdminLayout.tsx`: content-group children(L101~104)에 `{ key: ROUTES.LEAGUES, icon: <TrophyOutlined />, label: '리그/대회' }`. `TrophyOutlined` 이미 import(L20).

---

### L4 — 리그 라이프사이클 워커 + 푸시
검증 정확도: **accurate** (이슈 없음)

> 스케줄: **node-cron은 의존성에 없음**. 실제 패턴은 (a) BullMQ repeat, (b) `setInterval`(server.ts 5분 폴링), (c) `setTimeout` 자기재등록. **리그는 행 수가 적어 `setInterval` 권장**(과설계 회피).

**`server/src/workers/league-lifecycle.service.ts`** (신규 — 상태전이 1벌, L3와 공유)
- `activateLeague`(→ACTIVE), `endLeague`(score DESC rank + winner 기록 + →ENDED), `archiveLeague`(→ARCHIVED). `AppDataSource.transaction`으로 감쌈. **푸시는 직접 보내지 않고 상태전이만** 책임(호출부가 푸시).

**`server/src/workers/league-lifecycle.worker.ts`** (신규)
- `runLeagueLifecycle()`: 5분 주기로 leagues 점검 → SCHEDULED→ACTIVE / ACTIVE→ENDED / ENDED→ARCHIVED 전이(서비스 함수 호출) + 시점별 푸시.
- 푸시 서비스 접근: `(global as any).__notificationService as INotificationService`(`auto-resolve.worker.ts:18`, `notification-campaign.worker.ts:437` 패턴). `send`/`sendBulk`(`shared/types/index.ts` L205~207).
- 대상 resolve SQL 4종(소스 테이블 다름 주의):
  - ACTIVE 전환 = 핀+종목 활동유저 → `ranking-refresh.worker.ts` L79~92의 `pin_activities ∪ matches(requester/opponent)` UNION을 pinId로 재사용.
  - 24h 전 / ENDED = 참가자 → `SELECT user_id FROM league_entries WHERE league_id=$1`.
  - 1등 = `winner_user_id`.
  - **어드민 `resolveTargetUserIds`(admin-notifications.routes.ts L55~104)는 SPORT_*/TIER_* 전국 단위라 핀 스코프 없음 → 그대로 못 씀.** 리그 전용 resolve 별도 작성.
- CHUNK_SIZE 100 + sleep(notification-campaign 패턴).

**`server/src/server.ts`**
- '주기적 작업 스케줄' 블록(L806~843, `setInterval(processExpiredMatchRequests, 5*60*1000)` L817 인근, `__notificationService` 할당 L682 **이후**)에:
  ```ts
  const { runLeagueLifecycle } = await import('./workers/league-lifecycle.worker.js');
  setInterval(() => runLeagueLifecycle().catch(console.error), 5 * 60 * 1000);
  ```

**`server/src/shared/types/index.ts`** (조건부)
- NotificationType union(L67~109, 끝 `'AUTO_MATCH_OFFER' | 'AUTO_MATCH_NO_RESULT'`)에 `LEAGUE_STARTED/LEAGUE_DEADLINE/LEAGUE_ENDED/LEAGUE_WINNER` 추가 — **단, `'ADMIN'`/`'CAMPAIGN'` 재사용으로 합의되면 불필요**(미결).

**`server/src/modules/notifications/notification.service.ts`** (조건부)
- 신규 타입 추가 시 `TYPE_TO_SETTING`(L17~62, `Record<NotificationType,string>` exhaustive)에 4개 매핑 **동시 추가 필수**(누락 시 TS 에러). 토글 무시 강제 발송=`'matchFound'`(ADMIN처럼), 사용자 OFF 존중=`'campaign'`.

**미결(L4)**: ① 신규 타입 vs 기존 타입 재사용. ② 24h-전 푸시 1회성 — `NotificationCampaignLog` 같은 발송 로그가 리그엔 없음 → league row `deadlineNotifiedAt` 플래그 또는 push_log 조회로 중복방어(5분 폴링이 24h 윈도우 내 중복 발송 위험). ③ 아카이브/리텐션 기간(30/180일) 상수 vs 시스템설정. ④ L3와 전이 함수 시그니처 합의.

---

### L5 — 앱 리그 랭킹 화면 + 배너
검증 정확도: **accurate** (webview 참조 1건, league_entries 컬럼 표현 1건 교정)

> **선행: L6 응답 JSON 키 확정.** 서버 league 코드가 현재 전무하므로 `fromJson` 필드는 L6 확정 후 고정.

**`app/lib/models/league_entry.dart`** (신규)
- `LeagueEntry`(rank/score/nickname/profileImageUrl/userId/gamesPlayed/wins/losses/draws) + `LeagueRankingData`(league 메타+entries+myEntry) + `LeagueInfo`(name/slug/status/startsAt/endsAt/prizeDescription/bannerImageUrl/winnerUserId). `RankingEntry.fromJson`의 nested `'sportsProfile'` fallback 패턴 차용.
- **교정(검증)**: `rank/nickname/profileImageUrl`은 league_entries **테이블 컬럼이 아니라** 서버 응답에서 user/sportsProfile 조인으로 채워지는 파생값(테이블 컬럼은 score/games_played/wins/losses/draws/joined_at). 응답 DTO로 취급하면 정상.

**`app/lib/repositories/league_repository.dart`** (신규)
- `ranking_repository.dart` 패턴. `getActiveLeague({pinId,sportType})`(배너 노출 판단), `getLeagueRankings(slug)`(화면). `_api.get('/leagues/:slug/rankings', ...)`(§9.2). `ApiClient.get` 시그니처는 `core/network/api_client.dart:48`.

**`app/lib/providers/league_provider.dart`** (신규)
- `ranking_provider.dart`의 `FutureProvider.autoDispose.family` 복제. `activeLeagueProvider`, `leagueRankingProvider`.

**`app/lib/screens/ranking/league_ranking_screen.dart`** (신규)
- `my_ranking_screen.dart`(346줄)의 `_PinRankingBody`(L234~) + myRank 컨테이너(L269~) + `ListView.builder`+타일(L330~334) 골격 복제. 데이터소스를 `leagueRankingProvider`로 교체. 상단 LeagueInfo(상품·endsAt 카운트다운), 하단 '대회 정보 보기'.
- **단일 리그 권장**: §10·O3(핀+종목당 동시 1개)면 핀/종목 셀렉터 생략, 배너에서 slug 받아 단일 리그 표시가 단순.
- **타일**: `RankingListTile`은 `RankingEntry` 강결합(`ranking_list_tile.dart:8`) → LeagueEntry용 **전용 경량 타일 1개** 권장(어댑터보다 외과적).
- **'대회 정보 보기' 웹뷰(검증 교정)**: 인앱 웹뷰(webview_flutter) 패턴 참조처는 **`phone_verification_screen.dart` 또는 `widgets/common/address_search_sheet.dart`**. (분석이 든 `settings_screen.dart`는 webview_flutter가 아니라 url_launcher 외부 브라우저.) `webview_flutter`(pubspec.yaml:30), `url_launcher`(L71) 둘 다 의존성 존재. §O8은 인앱 웹뷰 권장.

**`app/lib/config/router.dart`**
- **신규 화면 import 추가(검증 누락 보강)**: 상단(L30~32 ranking import 인근)에 `import '../screens/ranking/league_ranking_screen.dart';`.
- `AppRoutes`에 league 경로 상수(L104~105 myRanking 인근). GoRoute 등록 두 옵션: (A) 핀 탭 하위 `'league/:slug'`(L311 my-ranking 인근), (B) **root navigator GoRoute**(`parentNavigatorKey:_rootNavigatorKey`, L533~545 /notices 패턴) — 배너→풀스크린 진입에 자연스러움(B 권장).
- **`main_tab_screen.dart` NavigationBar는 절대 미수정**(MEMORY 규칙) — 라우트만 추가, 탭 entry 추가 금지.

**`app/lib/screens/home/home_screen.dart`**
- `build()` Column children(L110~154)의 `_PinnedNoticeBanner()`(L121~122) 인근에 신규 `_LeagueBanner`(ConsumerWidget) 한 줄 삽입. `class _PinnedNoticeBanner extends ConsumerWidget`(L1218) 패턴.
- 데이터: `ref.watch(activeLeagueProvider((pinId: selectedPin.id, sportType: sportPref)))`. `selectedPinProvider`(profile_screen.dart:82)·`sportPreferenceProvider`(sport_preference_provider.dart:52)·`AppRoutes`는 home_screen이 이미 import → **추가 import 불필요**. pin 미설정 시 호출 가드 필요.

---

### L6 — 대회 정보 페이지 SSR + 라우팅
검증 정확도: **minor-issues** (경로 약칭 3건, escapeHtml 따옴표, 줄번호 1건 교정)

> **도메인 분리**: pins.kr(랜딩, Nginx 정적 서빙 `/home/ec2-user/spots-landing`) ≠ api.pins.kr(fastify, 전부 `/v1` prefix). `/cup/:slug`는 SSR(동적)이라 정적 서빙 불가 → **Nginx에 `location /cup/ { proxy_pass ...; }` 추가가 코드 외 필수 작업**(EC2 `/etc/nginx`, 레포에 없음).

**`server/src/modules/landing/league-public.routes.ts`** (신규; leagues 모듈로 분리도 가능)
- `GET /cup/:slug`(SSR HTML): slug로 League 조회(없으면/비공개 DRAFT·ARCHIVED는 **HTML 404 직접 send** — `setNotFoundHandler`가 JSON 404 반환하므로), LeagueEntry top-N(`score DESC` take 20, `sportsProfile.user.nickname` 조인) → 템플릿 문자열로 `<!DOCTYPE html>`(head에 og 태그, 본문 대회명/배너/기간/순위표/상품/카운트다운 `<script>`) → `reply.status(200).header('Content-Type','text/html; charset=utf-8').send(html)`.
- `GET /leagues/:slug/rankings`(공개 JSON): 같은 조회를 `{success:true, data:{league, rankings, updatedAt}}`로(앱 웹뷰 폴링 재사용). **공개 PII 금지** — `nickname/score/rank`만 select, 전화번호 등 절대 금지.
- 둘 다 `onRequest authenticate` 없음(공개; `version.routes.ts:232` GET /app-version, `landing.routes.ts` POST /landing/visits 선례). 캐시는 MVP에선 `Cache-Control: public, max-age=30` 헤더만.

**경로/구현 교정(검증):**
- HTML 렌더 선례: **`server/src/modules/auth/kcp.routes.ts:65~73`**(L73 `reply.status(200).header('Content-Type','text/html; charset=utf-8').send(...)`). (분석의 `kcp.routes.ts` 약칭 → auth/ 하위.)
- 공개 라우트 선례: **`server/src/modules/version/version.routes.ts:232`**, `server/src/modules/landing/landing.routes.ts`.
- top-N 조회 패턴: **`server/src/modules/rankings/ranking.service.ts`** `createQueryBuilder('re').innerJoin('re.sportsProfile','sp')`(L155~156), nickname은 `sportsProfile.user.nickname`(L143), `orderBy(...).take(limit).getMany()`(L229~232).
- **`escapeHtml` 따옴표 미치환(검증 — 중요 보안)**: `shared/services/telegram.service.ts:56`의 escapeHtml은 `&,<,>`만 치환, 따옴표 미치환. **OG 메타 `content="..."` 등 속성 컨텍스트에 동적값을 넣으면 속성 탈출 XSS 가능.** 텍스트 노드엔 escapeHtml 재사용 OK, **속성값엔 `"` → `&quot;`, `'` → `&#39;` 추가 이스케이프** 필수.

**`server/src/app.ts`**
- import는 L57(landingRoutes import) 직후. register는 L370(placesRoutes) 다음.
- **옵션 A(권장)**: `GET /cup/:slug`만 **prefix 없이** 별도 register(`await fastify.register(leaguePublicRoutes)`) → `pins.kr/cup/:slug` 짧은 URL(§9.1). `GET /leagues/:slug/rankings`는 일관성상 `/v1` 아래 둘지 분리 고려.
- **옵션 B**: 전부 `/v1` 아래 + Nginx `/cup/` → `/v1/cup/` rewrite.

**`server/src/entities/league.entity.ts` / `league-entry.entity.ts` / `entities/index.ts`** — L1과 공유(중복 생성 아님). `database.ts:25` synchronize + `:27` glob로 자동 생성.

**미결(L6)**: ① Nginx vhost 수동 반영(코드만으로 미완성). ② prefix 밖(A) vs rewrite(B). ③ og:image fallback(banner null → `landing/pindor-logo.png`). ④ 캐시 헤더만 vs Redis. ⑤ 동점 정렬 — 기존 ranking은 단일 `score DESC`라 동점 비결정적, secondary orderBy 검토.

---

## 5. 핵심 리스크 & 미결정 사항

### 5.1 차단성 미결정 (먼저 정해야 하위 영역 진행 가능)
1. **`allowed_sports` 물리 타입** = `text[]`(권장) vs enum[]. → P1/P2/P4가 공유. **S5에서 `text[]` 권장.**
2. **핀 제약을 앱에 어떻게 내릴지** — 핀 캐시(P1 getAllPins + P5 drift 마이그레이션) vs 핀 상세 API(P3 getPin). → **P5의 작업량을 결정짓는 분기.** 상세 API면 drift 4단계 작업 불필요.
3. **L6 응답 JSON 키 계약** — L5 `fromJson` 필드 고정의 선행. 서버 league 코드 0건이라 L6 확정 전 L5 모델 미고정.
4. **운영 반영 정책** — staging 선반영 후 운영 동반 배포(auto_match 선례)인지.

### 5.2 구현 리스크 (영역 내 주의)
- **P2 게이트 위치**: 자격 미달인데 스포츠프로필 자동생성(L213~250) 부작용 → 검증을 프로필 생성 전으로 앞당기는 재배치 권장.
- **P5 캐시 오해**: toJson은 drift 캐시 보존과 무관 — 반드시 테이블 컬럼+`schemaVersion` bump+`onUpgrade` ALTER+codegen+DAO 매핑.
- **L2 이중 집계**: `applyLeagueElo`에 비관적 잠금/중복 가드(L852~860) 복제 필수. 반환 false가 호출부 '점수 반영' 카피 유발. 통계 쿼리에 `league_id IS NULL` 필터로 동결 정합성.
- **L4 24h-전 푸시 중복**: 5분 폴링 → 발송 플래그(`deadlineNotifiedAt`) 또는 push_log 중복방어.
- **L6 XSS**: escapeHtml 따옴표 미치환 → 속성 컨텍스트 강화 이스케이프.
- **트리거 캐시 무효화(P1)**: `pins_bump_updated_at`에 새 3컬럼 미등록 시 어드민 수정이 캐시에 미반영.

### 5.3 기획 오픈이슈 종합
- **O3 grandfather**: 이미 활동 중인 유저에게 나중에 연령 제약이 걸릴 때 — `pin_activities` EXISTS 분기로 면제 vs 다음 행동부터 적용. (P2/P3 + 리그 후보 풀.)
- **알림 카피(리그)**: 평소 SCORE_UPDATED는 리그 모드에 부적합. 리그 전용 카피 vs 생략(L2/L4 미결).
- **권한**: 리그 생성/시작/종료 SUPER_ADMIN(§7.1 권장) 확정. 메뉴 노출 role과 일관.
- **리그-핀 종목 정합**: 리그 생성 시 핀 `allowed_sports`에 없는 종목 경고/차단(§9 리그와의 관계, L134) — pins 컬럼(P1) Phase 의존.
- **종목 옵션 10종 vs 14종**: 어드민 노출 종목 범위 확정(P4).

---

## 6. 검증 신뢰도 요약

| 영역 | overallAccuracy | 비고(교정 핵심) |
|---|---|---|
| **P1** 핀 엔티티 | accurate | getAllPins 캐시 페이로드/SportType import 누락 보강, 트리거 캐시 무효화 확인 |
| **P2** 매칭 게이트 | accurate | setErrorHandler L235(252 아님), '인스턴스 호출' vs static, calculateAge 3복사본 |
| **P3** 홈그라운드 | accurate | recordActivity(L520) vs recordActivities(L1263) 구분, defaultMessage exhaustive |
| **P4** 핀 어드민 | minor-issues | 줄번호 3건(INSERT L157~171, Card L316~363), 종목 라벨 constants.ts, import 보강 |
| **P5** 앱 핀 UX | **major-issues** | **캐시 보존은 toJson 아님 → drift 테이블/마이그레이션/codegen/DAO 필요**, age 접근 경로, webview import |
| **L1** 리그 엔티티 | minor-issues | banner_image_url을 `text`로(varchar 아님), index.ts는 DataSource 등록 아님 |
| **L2** 리그 점수 분기 | accurate | 잠금 가드 L852~860 전체 복제, games import 보강, 반환값 부수효과 |
| **L3** 리그 어드민 | accurate | §9(§8.4 오기), 종목 라벨 constants.ts, import 경로 `./admin.middleware.js` |
| **L4** 워커+푸시 | accurate | 이슈 없음 (node-cron 부재·setInterval·__notificationService 전부 확인) |
| **L5** 앱 리그 화면 | accurate | webview 참조는 phone_verification/address_search(settings 아님), router import 보강 |
| **L6** 대회 SSR | minor-issues | 경로 약칭 3건(auth/, version/, rankings/), escapeHtml 따옴표 XSS, Nginx 수동 반영 |

### 추가 확인이 필요한 항목 (코드만으로 미확정)
1. **서버 league API 응답 JSON 키** (L5/L6 계약) — 서버 league 코드 0건, 구현하며 확정.
2. **운영 Nginx vhost(pins.kr `/cup/` proxy_pass)** — 레포 밖 EC2 `/etc/nginx`, 수동 반영.
3. **핀 제약 전달 경로** (캐시 vs 상세 API) — P1/P3/P5 합동 결정.
4. **`synchronize:true` 운영 적용 안전성** — 신규 테이블/nullable 컬럼은 안전하나, 의도치 않은 ALTER 구조적 리스크 → staging 선검증 권장.
5. **NotificationType 신규 추가 vs ADMIN/CAMPAIGN 재사용** (L4) — push 채널/토글 정책 결정.
