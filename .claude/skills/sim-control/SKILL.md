---
name: sim-control
description: iOS 시뮬레이터 4대(match/match2/match3/match4)를 일괄 제어한다 — 부팅·종료·스크린샷·앱 실행/종료·데이터 초기화. E2E 테스트 중 시뮬을 다룰 때 사용.
---

# 시뮬레이터 4대 일괄 제어

`scripts/sim_control.sh <명령> [디바이스...]` 로 시뮬 4대를 한 번에 다룬다. 디바이스 생략 시 `match match2 match3 match4` 전부.

## 명령

```bash
bash /Users/yongju/WebProject2/match/scripts/sim_control.sh <명령> [디바이스...]
```

| 명령 | 동작 |
|---|---|
| `list` | 각 시뮬 상태(Booted/Shutdown) |
| `boot` | 부팅 + Simulator 앱 열기 |
| `shutdown` | 종료 |
| `shot` | 스크린샷 → `/tmp/sim_<이름>.png` (Read 로 확인) |
| `launch` | 설치된 앱(`kr.pins.spots`) 실행 |
| `kill` | 앱 프로세스만 종료 |
| `erase` | 앱 uninstall — 잔존 토큰/캐시 제거 |

## 예시

```bash
bash scripts/sim_control.sh list            # 4대 상태
bash scripts/sim_control.sh boot            # 4대 부팅
bash scripts/sim_control.sh shot            # 4대 스크린샷 → /tmp/sim_*.png
bash scripts/sim_control.sh shot match      # match만 스크린샷
bash scripts/sim_control.sh shutdown match3 match4
```

## 참고

- 스크린샷 확인은 `Read /tmp/sim_<이름>.png`.
- 앱 로그인까지 띄우려면 이 스킬이 아니라 [[test-login-prod]] / [[test-login-staging]] 을 쓴다 (계정 생성 + dart-define 토큰 주입 + flutter run).
- `launch` 는 이미 설치된 앱을 켜는 용도 — debug 빌드는 VM service 가 없어 단독 launch 가 불안정할 수 있다(그 경우 flutter run 사용).
- 디바이스 이름(match*)은 `xcrun simctl list devices` 기준으로 매칭한다.
