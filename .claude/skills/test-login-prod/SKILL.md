---
name: test-login-prod
description: 운영 서버(api.pins.kr)에 부팅된 시뮬레이터 4대로 새 테스트 계정을 각각 생성하고, 본인인증·온보딩을 우회해 자동 로그인된 홈 상태로 대기시킨다. E2E 수동 테스트 환경을 한 번에 띄울 때 사용.
---

# 운영 4대 자동 로그인 테스트 띄우기

부팅된 시뮬레이터(`match`, `match2`, `match3`, `match4`)에 각각 새 운영 계정을 만들어 로그인된 홈 상태로 대기시킨다.

## 실행

```bash
bash /Users/yongju/WebProject2/match/scripts/e2e_login_devices.sh prod
```

- `run_in_background: true` 로 실행한다 (flutter run 이 유지되며 앱이 떠 있어야 하므로).
- 디바이스를 지정하려면 뒤에 이름을 붙인다: `... prod match match2`

## 스크립트가 하는 일 (디바이스마다)

1. Firebase REST signUp → 운영 `/auth/firebase/signup` 으로 계정 생성
2. 운영 DB SQL 로 본인인증 우회 + `setup_step=4` + 홈그라운드(군산역) 설정 → 홈 직행
3. 스포츠 프로필(GOLF) + 위치(서울 중구) 설정
4. `flutter run --dart-define=TEST_MODE=true --dart-define=API_HOST=https://api.pins.kr --dart-define=TEST_ACCESS_TOKEN=...` 로 토큰 주입 자동 로그인

## 검증

완료 후 `/tmp/e2e_prod_<디바이스>.png` 스크린샷과 `/tmp/e2e_prod_<디바이스>.log` 의
`[E2E토큰주입] len=...`, `hasToken=true`, `screen: home` 으로 홈 진입을 확인한다.

## 핵심 주의사항

- **토큰 주입은 dart-define + `const`** 로만 동작한다. `lib/main.dart` 의 `bool.fromEnvironment('TEST_MODE')` / `String.fromEnvironment('TEST_ACCESS_TOKEN')` 는 반드시 `const` 변수로 받아야 한다 (non-const 호출은 dart-define 를 무시하고 defaultValue 를 쓴다).
- NaverMap 은 `lib/main.dart` 에서 TEST_MODE 여도 `init` 해야 지도가 보인다.
- 생성 계정은 `di LIKE 'E2E_DI_%'`, 이메일 `e2e_prod_*@spots.test` 로 식별·정리 가능.
