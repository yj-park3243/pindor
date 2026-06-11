# 앱 버전 체크 · 광고 · 원격 제어

> 앱 시작 시 `GET /app-version` 한 번으로 강제/권장 업데이트, 광고 표시·네트워크, 종목 순서, 본인인증 강제를 서버에서 원격 제어한다.
>
> 상태/기준일: **2026-06-11 (코드 기준)** — 운영 가동 중

플랫폼·버전별 설정은 `app_versions` 테이블(행: IOS / ANDROID) 한 곳에 모여 있고, 앱은 시작 시 이를 조회해 캐싱한 뒤 업데이트 다이얼로그·광고·종목목록 분기에 사용한다. 설정 변경은 앱 배포 없이 어드민에서 즉시 반영된다.

---

## 1. 전체 흐름

```
앱 시작
  └─ VersionCheckService.check()
       └─ GET /app-version?platform=IOS&appVersion=1.4.4&lat=..&lng=..
            ├─ (서버) app_versions 행 조회 → 응답
            ├─ (서버) 텔레그램 알림 (1h throttle)  [비동기, 응답 무영향]
            └─ (서버) app_version_check_logs INSERT  [비동기, 응답 무영향]
       └─ 응답 파싱 → static 필드에 캐싱
            ├─ minVersion 미만  → 강제 업데이트 Overlay (해제 불가)
            ├─ latestVersion 미만 → 선택 업데이트 다이얼로그
            ├─ showAd / adConfig → 광고 슬롯 동작
            ├─ sportConfig       → 종목 목록 순서·노출·라벨
            └─ requirePhoneVerification → 본인인증 강제 토글
```

- 엔드포인트: `GET /app-version` — **공개(인증 불필요)**. `server/src/modules/version/version.routes.ts:232`
- 앱 호출부: `app/lib/core/version/version_check_service.dart:108`
- 쿼리 파라미터: `platform`(필수, IOS|ANDROID), `appVersion`, `lat`, `lng`
  - 위치(`lat`/`lng`)는 **이미 위치 권한이 허용된 경우에만** 좌표를 첨부한다(권한 팝업 유발 X, 3초 타임아웃). `version_check_service.dart:97-106`

### 1.1 앱측 캐싱 구조

`VersionCheckService`는 모든 응답을 static 필드에 보관하고, 다른 화면(광고 슬롯·종목 목록 등)이 이를 읽는다. `version_check_service.dart:24-46`

| 필드 | 기본값 | 의미 |
|------|--------|------|
| `showAd` | `false` | 광고 표시 여부 (응답 전엔 미표시) |
| `adConfig` | `null` | 광고 네트워크 우선순위 + 키 |
| `sportConfig` | `null` | 종목 순서·노출·표시명 (null이면 하드코딩 기본값) |
| `requirePhoneVerification` | `true` | KCP 본인인증 강제 (응답 전엔 안전하게 강제) |
| `lastMinVersion` / `lastLatestVersion` / `lastForceUpdate` / `lastCheckedAt` | — | 개발자 메뉴 표시용 마지막 응답 |

- `ensureLoaded()`: 로그인 분기 등에서 `await`로 사용. 아직 `check()` 전이면 직접 호출하고, **3초 타임아웃** 시 캐시/기본값으로 진행한다. `version_check_service.dart:52-66`
- 앱 현재 버전은 `PackageInfo`에서 추출. **dev/시뮬레이터에서 plugin 미등록 시** `999.0.0` 으로 폴백하여 강제 업데이트가 뜨지 않게 한다. `version_check_service.dart:71-84`

---

## 2. 버전 체크 정책 (강제 / 권장 업데이트)

### 2.1 데이터 (`app_versions` 행)

`server/src/entities/app-version.entity.ts:27`

| 컬럼 | 타입 | 의미 |
|------|------|------|
| `platform` | varchar(10) | `IOS` / `ANDROID` |
| `min_version` | varchar(20) | 최소 필수 버전 (이 미만이면 강제 업데이트) |
| `latest_version` | varchar(20) | 최신 버전 (이 미만이면 선택 업데이트) |
| `latest_build` | int | 최신 빌드 번호 |
| `force_update` | boolean | 강제 업데이트 플래그 |
| `update_message` | text? | 다이얼로그 문구 (null이면 앱 기본 문구) |
| `store_url` | text? | 스토어 이동 URL |

기본 시딩: 행이 0개면 IOS/ANDROID 각각 `1.0.0` / build 4 로 생성. App Store/Play Store URL 포함. `version.routes.ts:191-212`

### 2.2 앱측 분기 로직

버전 비교는 semver `x.y.z` 각 자리 정수 비교(`_isVersionLower`). `version_check_service.dart:217-228`

| 조건 | 동작 | 근거 |
|------|------|------|
| `currentVersion < minVersion` | **강제 업데이트 Overlay** — 전체화면, `PopScope(canPop:false)`로 닫기 불가, "업데이트하러 가기" 버튼만 노출 | `version_check_service.dart:145-154`, `:240`, `:174` |
| `currentVersion < latestVersion` **그리고** `forceUpdate == false` | **선택 업데이트 다이얼로그** — "업데이트 / 나중에" | `version_check_service.dart:155-162`, `:193` |
| 그 외 | 업데이트 없음 | `version_check_service.dart:163` |

> 주의: 응답의 `forceUpdate`(컬럼 `force_update`) 플래그 자체는 **선택 업데이트 다이얼로그를 억제**하는 용도로만 쓰인다(`!forceUpdate` 조건). 실제 강제 업데이트의 트리거는 `minVersion` 비교다. `version_check_service.dart:145-157`

강제 업데이트 Overlay는 `OverlayEntry`로 띄워 라우팅 변경에 영향받지 않으며, overlay 미준비 시 다음 프레임에 재시도한다. `version_check_service.dart:174-191`

### 2.3 수정 경로 (어드민)

- `GET /admin/app-versions` — 전체 목록 (ADMIN 전용). `version.routes.ts:323`
- `PATCH /admin/app-versions/:id` — 필드별 부분 수정 (ADMIN 전용). `version.routes.ts:345`
  - `minVersion`/`latestVersion`은 `^\d+\.\d+\.\d+$` 정규식 검증, `latestBuild`는 1 이상 정수 검증. `version.routes.ts:377-414`
- 어드민 UI: `admin/src/pages/settings/SystemSettingsPage.tsx` (버전/광고/종목 통합 설정), API 래퍼 `admin/src/api/app-versions.api.ts:54`

---

## 3. 광고 — `adConfig` 원격 제어 + Cauly waterfall

### 3.1 `showAd` (전역 토글)

`app_versions.show_ad` (boolean, 기본 false). 앱 응답 전 기본값도 false → **명시적으로 켜기 전엔 광고 미표시**. `app-version.entity.ts:53`, `version_check_service.dart:26`

광고 슬롯(`AdSlot`)은 `VersionCheckService.showAd == false`면 빈 위젯을 반환한다. `app/lib/widgets/common/ad_slot.dart:47`

### 3.2 `adConfig` 구조 (jsonb)

`app_versions.ad_config` (jsonb, nullable). 플랫폼·버전별로 우선순위와 네트워크 키를 내려준다. `app-version.entity.ts:10-15`, `:59`

```jsonc
{
  "order": ["cauly", "admob"],   // 앞에서부터 시도, 실패 시 다음으로 폴백
  "cauly": { "code": "Qqe2fxy7" },
  "admob": { "nativeId": "ca-app-pub-..." }
}
```

앱 파싱 모델 `AdConfig.fromJson`: `order`, `cauly.code → caulyCode`, `admob.nativeId → admobNativeId`. `app/lib/models/ad_config.dart:21-30`

### 3.3 Waterfall 동작 (`AdSlot`)

`app/lib/widgets/common/ad_slot.dart`

- 노출 순서 = `adConfig.order`. 비어있거나 `null`이면 **기본 `['admob']`** 로 폴백(기존 AdMob 동작 유지). `ad_slot.dart:33-37`
- `order[_idx]` 네트워크 위젯을 렌더하고, 로드 실패 콜백(`onFailed → _next`)이 오면 `_idx++`로 다음 네트워크로 전환. `ad_slot.dart:40-43`, `:55-73`
- `_idx`가 `order.length`에 도달(전부 실패)하면 빈 위젯. `ad_slot.dart:50`
- 지원 네트워크: `cauly` → `CaulyBannerCard`, `admob` → `NativeAdCard`. 알 수 없는 값은 다음 프레임에 폴백. `ad_slot.dart:55-78`

### 3.4 어드민 광고 설정 UI

`SystemSettingsPage.tsx`는 `order` 배열을 프리셋으로 노출한다(원시 배열 직접 편집 X). `SystemSettingsPage.tsx:31-35`

| 프리셋 | order |
|--------|-------|
| Cauly 우선 → AdMob 폴백 | `['cauly', 'admob']` |
| AdMob 우선 → Cauly 폴백 | `['admob', 'cauly']` |
| Cauly만 | `['cauly']` |
| AdMob만 | `['admob']` |

Cauly 코드·AdMob 네이티브 ID는 텍스트 입력으로 받아 저장한다(`PATCH adConfig`). `SystemSettingsPage.tsx:56-64`, `:279-281`

---

## 4. Cauly — iOS 실기기 제한

### 4.1 플랫폼별 구현

`app/lib/widgets/common/cauly_banner_card.dart`

| 플랫폼 | 구현 |
|--------|------|
| Android | `cauly_flutter_sdk`의 `cauly.BannerAd` + `cauly.AdWidget` (배너 320x50) | `cauly_banner_card.dart:74-94` |
| iOS | Runner에 통합된 네이티브 `UiKitView('bannerViewType')`, MethodChannel `samples.flutter.dev/caulyIos`의 `initialize` 호출 | `cauly_banner_card.dart:42-44`, `:96-112` |

- `code`(서버 `adConfig.caulyCode`)가 없으면 기본 코드 사용 — Android `Qqe2fxy7`, iOS `d8NrBoPi`. `cauly_banner_card.dart:38-39`, `:46-47`
- 로드 실패(`_fail`) 시 `onFailed` 콜백으로 waterfall 다음 네트워크로 폴백. `cauly_banner_card.dart:67-72`

### 4.2 iOS 시뮬레이터 제외 (실기기 전용)

Cauly iOS 라이브러리(`libCauly`)는 **arm64 device 전용**이라 시뮬레이터 빌드에서 제외된다.

- 네이티브: `AppDelegate.swift`에서 MethodChannel 등록과 PlatformView(`bannerViewType`) 등록을 모두 `#if !targetEnvironment(simulator)`로 감싼다. `app/ios/Runner/AppDelegate.swift:39-40`, `:65-69`
  - `// Cauly 는 device 전용(libCauly arm64) 이라 시뮬레이터에선 제외한다.`
- 앱측: 시뮬레이터에서는 채널이 없어 `MissingPluginException`이 발생 → `_fail()`로 자동 폴백(빈 위젯). `cauly_banner_card.dart:108-111`

> 결과: **iOS 시뮬레이터에선 Cauly 배너가 렌더되지 않고**, order에 admob이 있으면 그쪽으로 폴백된다. iOS Cauly 검증은 실기기에서만 가능.
> (참고: iOS init의 `identifier`는 현재 `'CAULY'` 하드코딩 — 추적 정확도를 위해 실제 iTunes App ID로 교체 예정 TODO. `cauly_banner_card.dart:99`)

---

## 5. 종목 순서 원격 제어 — `sportConfig`

### 5.1 데이터 (jsonb 배열)

`app_versions.sport_config` (jsonb, nullable). 배열 원소 `SportConfigItem`: `app-version.entity.ts:18-25`, `:62`

| 필드 | 의미 |
|------|------|
| `value` | 종목 식별값 — **변경 불가** (예: `GOLF`, `BOWLING`) |
| `label` | 앱 표시 종목명 (커스텀 가능) |
| `visible` | 노출 여부 — false면 종목 목록에서 숨김 |

### 5.2 앱측 적용

`app/lib/config/sports.dart`

- `activeSports()`: `sportConfig`가 있으면 **`visible==true` 항목만, 배열 순서대로** `SportItem` 목록 반환. `null`이면 하드코딩 `allSports` 그대로(하위호환). `sports.dart:41-52`
- 아이콘/이모지는 `value` 기준 로컬 맵에서만 결정 — **서버는 아이콘을 바꾸지 못한다**(순서·라벨·노출만 제어). `sports.dart:13-24`, `:49`, `:71-81`
- `sportLabel(value)`: 숨긴 종목 프로필 보유 회원도 이름이 보이도록 `visible` 무관하게 라벨을 조회한다. `sports.dart:54-63`

기본 종목 9종(하드코딩 fallback): GOLF, BILLIARDS_4BALL, BILLIARDS_3CUSHION, TENNIS, TABLE_TENNIS, BADMINTON, BOWLING, ROCK_PAPER_SCISSORS, ARM_WRESTLING. `sports.dart:27-37`

### 5.3 어드민 종목 설정 UI

`SystemSettingsPage.tsx` — 드래그 순서 변경 + `visible` 토글. 저장 시 **모든 플랫폼 행에 동일 `sportConfig`를 일괄 PATCH** 한다. `SystemSettingsPage.tsx:289-293`

- 기본값 `DEFAULT_SPORTS`(9종)는 앱 하드코딩과 일치해야 하며, sportConfig가 null일 때의 상태와 동일하다. `SystemSettingsPage.tsx:102-112`
- 초기 편집 상태는 IOS 행의 `sportConfig` 기준으로 로드. `SystemSettingsPage.tsx:125-127`

---

## 6. 본인인증 강제 토글 — `requirePhoneVerification`

> 담당 범위 밖이나, 동일 응답에 함께 내려오므로 기록.

`app_versions.require_phone_verification` (boolean, 기본 true). KCP 핸드폰 본인인증 강제 여부를 플랫폼별로 원격 토글한다. `app-version.entity.ts:56-57`

- 앱은 응답에 필드가 없는 옛 서버일 경우 안전하게 `true`(인증 강제)를 유지. `version_check_service.dart:138`
- (참고: PATCH 수정 경로 처리 — 현재 `PatchVersionBody`/검증 분기에는 `requirePhoneVerification`이 보이지 않음. 어드민에서의 수정 경로는 **(코드 확인 필요)**. `version.routes.ts:215-225`)

---

## 7. 버전 체크 로그

### 7.1 저장 (서버, 비동기)

`GET /app-version` 처리 중 `saveVersionCheckLog`를 **비동기(void)**로 호출 — 실패해도 버전 응답에는 영향 없음. `version.routes.ts:84-141`, `:297`

테이블 `app_version_check_logs`: `server/src/entities/app-version-check-log.entity.ts:14`

| 컬럼 | 의미 |
|------|------|
| `user_id` / `nickname` / `email` / `phone_number` | Authorization 토큰이 유효하면 User 조회로 채움(없으면 익명) |
| `platform` / `app_version` | 쿼리 파라미터 |
| `latitude` / `longitude` | 첨부된 좌표(유한값일 때만) |
| `ip_address` | `request.ip` |
| `ip_location` | IP → 지역 문자열 (ip-api.com 조회) |
| `user_agent` | 요청 헤더 |
| `created_at` | 생성 시각 (인덱스), `user_id` 인덱스 |

- IP→지역: `lookupIpLocation` — 사설/로컬 IP는 스킵, **Redis 24h 캐시**(`ip_geo:<ip>`), ip-api.com HTTP 조회. **EC2 IPv6 없음 → `family:4` 강제**, 3초 타임아웃, 실패 시 null. `version.routes.ts:15-82`
- 동시에 텔레그램 알림(`notifyVersionCheck`)도 발송 — 같은 user(또는 익명 IP) **1시간 1회 throttle**(Redis NX). `version.routes.ts:144-188`, `:290`

### 7.2 조회 API

`GET /admin/version-check-logs` (ADMIN 전용). `version.routes.ts:461`

- 페이지네이션: `page`(기본 1), `pageSize`(기본 50, 최대 200)
- 필터: `platform`(IOS|ANDROID), `userId`, `hasLocation`(true=좌표 있음 / false=없음)
- 정렬: `createdAt DESC`. 응답 `{ data, total, page, pageSize }`. `version.routes.ts:493-523`

### 7.3 어드민 화면 (VersionCheckLogs)

`admin/src/pages/settings/VersionCheckLogsPage.tsx` — ProTable. API 래퍼 `admin/src/api/version-logs.api.ts`

표시 컬럼: 시간 / 사용자(닉네임·이메일·전화·userId, 익명 태그) / 플랫폼(태그) / 앱 버전 / 위치(좌표 + Google Maps 링크) / IP / IP 위치(아이콘) / User-Agent. `VersionCheckLogsPage.tsx:30-138`

필터 UI: 플랫폼 셀렉트, 위치 유무 셀렉트, 새로고침 버튼. `VersionCheckLogsPage.tsx:144-176`

---

## 8. 코드 인덱스 (근거 파일)

| 영역 | 파일 |
|------|------|
| 서버 라우트 (전부) | `server/src/modules/version/version.routes.ts` |
| 버전 엔티티 + AdConfig/SportConfigItem 인터페이스 | `server/src/entities/app-version.entity.ts` |
| 버전 체크 로그 엔티티 | `server/src/entities/app-version-check-log.entity.ts` |
| 앱 버전 체크 서비스 | `app/lib/core/version/version_check_service.dart` |
| 광고 슬롯 (waterfall) | `app/lib/widgets/common/ad_slot.dart` |
| Cauly 배너 카드 | `app/lib/widgets/common/cauly_banner_card.dart` |
| Cauly iOS 네이티브 + 시뮬 제외 | `app/ios/Runner/AppDelegate.swift` |
| AdConfig 앱 모델 | `app/lib/models/ad_config.dart` |
| SportConfigItem 앱 모델 | `app/lib/models/sport_config_item.dart` |
| 종목 목록 (sportConfig 적용) | `app/lib/config/sports.dart` |
| 어드민 통합 설정 (버전/광고/종목) | `admin/src/pages/settings/SystemSettingsPage.tsx` |
| 어드민 버전 로그 화면 | `admin/src/pages/settings/VersionCheckLogsPage.tsx` |
| 어드민 API 래퍼 | `admin/src/api/app-versions.api.ts`, `admin/src/api/version-logs.api.ts` |
