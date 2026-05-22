# WeekdayAlarm(교대 알람) 앱 연동 — 삭제 금지

`WeekdayAlarm`(앱 이름: **교대 알람**)은 별도의 iOS 앱으로, 이 레포(match/pindor)의
일부 서버 코드·DB 테이블·랜딩 페이지를 사용한다. 아래 항목들은 외부 앱이 의존하므로
**삭제하거나 이름을 바꾸지 말 것.**

- 알람 앱 레포: `~/WebProject2/alert/WeekdayAlarm`
- 앱은 App Store 배포본이며, 운영 서버 `https://api.pins.kr` 를 직접 호출한다.

## 1. 서버 — 엔드포인트

`POST /v1/alert/checkin` (공개, 인증 없음)

- 앱이 켜질 때마다 호출한다. body: `{ version, build }`.
- 동작: 클라이언트 IP 추출 → `alert_checkins` 적재 → 텔레그램 접속 알림 →
  `alert_configs.ads_enabled` 값을 응답으로 반환.

## 2. 서버 — 파일

| 파일 | 비고 |
|---|---|
| `src/modules/alert/alert.routes.ts` | 파일 전체가 알람 앱 전용 |
| `src/entities/alert-checkin.entity.ts` | 파일 전체 |
| `src/entities/alert-config.entity.ts` | 파일 전체 |
| `src/entities/index.ts` | `AlertCheckin`, `AlertConfig` export 2줄 |
| `src/app.ts` | `alertRoutes` import 1줄 + `fastify.register(alertRoutes…)` 1줄 |

`telegram.service.ts` 의 `sendAdminAlert` 를 재사용하지만, 그 서비스 자체는 match 공용이다.

## 3. DB 테이블 (운영 PostgreSQL)

| 테이블 | 용도 |
|---|---|
| `alert_checkins` | 앱 접속 로그 — 버전·빌드·IP·시각 |
| `alert_configs` | 단일 행 전역 설정. `ads_enabled`(광고 노출), `latest_version`(강제 업데이트 기준) |

`synchronize: true` 라 엔티티 파일이 있으면 서버 기동 시 테이블이 자동 생성된다.
엔티티 파일을 지우면 동기화 대상에서 빠진다.

**광고 끄기/켜기:** `UPDATE alert_configs SET ads_enabled = false;` (다시 켜려면 `true`)

**강제 업데이트:** `UPDATE alert_configs SET latest_version = '1.0.2';` — 앱 버전이 이 값보다
낮으면 앱이 업데이트 화면을 띄워 App Store로 보낸다. 비우면(`NULL`) 검사하지 않는다.

## 4. 랜딩 페이지

`landing/alert/` 폴더 전체 → https://pins.kr/alert/

- `index.html` — 앱 소개 랜딩
- `privacy.html` — 개인정보 처리방침
- `terms.html` — 이용약관

App Store 등록 정보와 앱 설정 화면이 위 privacy/terms URL을 가리킨다.

## 5. 지우면 안 되는 이유

- 서버 코드·테이블을 지우면 앱의 `checkin` 호출이 실패한다. 앱은 실패 시 조용히
  넘어가도록 설계돼 크래시는 없지만, **광고 원격 제어와 접속 집계가 동작하지 않게 된다.**
- 랜딩 페이지를 지우면 App Store에 등록된 개인정보처리방침 URL이 깨진다.
