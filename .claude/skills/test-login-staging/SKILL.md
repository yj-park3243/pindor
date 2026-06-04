---
name: test-login-staging
description: 스테이징 서버(api-staging.pins.kr)에 부팅된 시뮬레이터 4대로 새 테스트 계정을 각각 생성하고, 본인인증·온보딩을 우회해 자동 로그인된 홈 상태로 대기시킨다. 스테이징에서 E2E 수동 테스트 환경을 한 번에 띄울 때 사용.
---

# 스테이징 4대 자동 로그인 테스트 띄우기

부팅된 시뮬레이터(`match`, `match2`, `match3`, `match4`)에 각각 새 스테이징 계정을 만들어 로그인된 홈 상태로 대기시킨다.

## 실행

```bash
bash /Users/yongju/WebProject2/match/scripts/e2e_login_devices.sh staging
```

- `run_in_background: true` 로 실행한다 (flutter run 유지).
- 디바이스 지정: `... staging match match2`
- **스테이징 EC2 IP 는 가변**이다. 바뀌었으면 앞에 `STAGING_EC2` 를 지정한다:
  ```bash
  STAGING_EC2=ec2-user@<새IP> bash .../scripts/e2e_login_devices.sh staging
  ```
  (기본값 `ec2-user@3.35.197.155`)

## 스크립트가 하는 일 (디바이스마다)

1. Firebase REST signUp → 스테이징 `/auth/firebase/signup` 으로 계정 생성
2. 스테이징 DB(`spots_staging`) SQL 로 본인인증 우회 + `setup_step=4` + 홈그라운드(군산역) → 홈 직행
3. 스포츠 프로필(GOLF) + 위치(서울 중구) 설정
4. `flutter run --dart-define=TEST_MODE=true --dart-define=API_HOST=https://api-staging.pins.kr --dart-define=TEST_ACCESS_TOKEN=...` 로 토큰 주입 자동 로그인

## 검증

완료 후 `/tmp/e2e_staging_<디바이스>.png` 스크린샷과 `/tmp/e2e_staging_<디바이스>.log` 로 홈 진입 확인.

## 핵심 주의사항

- prod 스킬과 동일한 `scripts/e2e_login_devices.sh` 를 `staging` 인자로 호출한다.
- 토큰 주입은 dart-define + `const` (lib/main.dart), NaverMap 은 TEST_MODE 여도 init — [[test-login-prod]] 와 동일.
- 군산역 핀 id 는 스테이징 DB 기준으로 SQL 에서 동적 조회(`name LIKE '%군산역%'`, 없으면 첫 핀)한다.
