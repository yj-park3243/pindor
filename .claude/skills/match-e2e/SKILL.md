---
name: match-e2e
description: 앱 자동매칭 E2E 전체를 staging 에서 한 명령으로 검증한다 — EC2 자동 기동/DNS/코드배포/디바이스 로그인/자동매칭 페어링/offer 후보폴링/리포트/정리까지. "매칭 테스트 돌려"·"자동매칭 검증" 류 요청에 사용.
---

# 앱 자동매칭 E2E (staging)

`scripts/match_e2e_staging.sh` 하나로 staging 자동매칭 전체 흐름을 검증한다.
EC2 기동부터 정리(EC2 중지)까지 자동이라 **언제든** 돌릴 수 있다.

## 실행

```bash
bash /Users/yongju/WebProject2/match/scripts/match_e2e_staging.sh
```

옵션:
```bash
bash scripts/match_e2e_staging.sh                          # 기본 2대(match match2) — 1쌍 페어, 가장 안정적
bash scripts/match_e2e_staging.sh match match2 match3 match4  # 4대 (동시빌드 경합으로 일부 실패할 수 있음)
bash scripts/match_e2e_staging.sh --keep                   # 검증 후 EC2/앱 유지(수동 확인용, 끝나면 EC2 stop 필요)
```

## 9단계 (스크립트가 자동 수행)

1. **staging EC2 기동** (`i-0d39d5726a423cd3c`) + running/IP 대기
2. **DNS 갱신** — `api-staging.pins.kr` → 새 IP (Route53, IP 가변이라 매번 갱신)
3. **matching 코드 배포** — `server/src/modules/matching/` rsync + `trigger_pairing.ts` 복사 (tsx 런타임이라 빌드 불필요)
4. **pm2 기동** — match-api/worker/queue/auto-queue (`ecosystem.config.cjs`)
5. **DNS 전파 대기** (`dig @8.8.8.8`)
6. **디바이스 로그인** — `e2e_login_devices.sh staging` (계정 생성 + 토큰주입 + flutter run + 홈 진입)
7. **자동매칭 ON** — 로그인 계정 `notification_settings.auto_match_enabled=true`
8. **페어링 트리거 + 검증** — `trigger_pairing.ts`(시간/확률 가드 우회)로 페어링 → offer 생성 확인 → 후보가 **폴링 fallback** 으로 accept 진입하는지 로그 검증
9. **정리** — 자동매칭 OFF + 스크립트 삭제 + flutter 종료 + **EC2 중지**(비용 절감)

## 결과 판정

마지막 `>>> 결과: N/M 디바이스가 매칭 제안(accept) 진입` 줄을 본다.
- 요청자(A): `matchListProvider` 폴링으로 accept 진입
- 후보(B): **offer 폴링 fallback**(`GET /matches/auto/pending-offer`)으로 accept 진입 — 소켓/푸시 없이도 수신

## 참고

- 검증 포인트: `offer 타임아웃 120초 > 폴링 60초` 라 폴링이 제때 수신. 스크린샷은 [[sim-control]] `shot` 으로 별도 확인(단, 자동테스트는 수락 안 해 120초 후 닫힘).
- staging IP·DNS·EC2 토폴로지는 가변 — 스크립트가 매번 갱신한다.
- 디바이스 로그인 세부는 [[test-login-staging]], 시뮬 제어는 [[sim-control]].
- 4대 동시 빌드는 `Dart compiler exited`(리소스 경합) 가능 → 기본 2대 권장.
- staging 전용. 운영(prod)에서는 실유저 매칭이 섞일 수 있어 이 스킬을 쓰지 않는다.
