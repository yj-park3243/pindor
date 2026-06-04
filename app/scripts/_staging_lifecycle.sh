#!/bin/bash
# staging EC2 자동 시작/종료 wrapper. 시나리오 스크립트의 shebang 다음 줄에 추가:
#   source "$(dirname "$0")/scripts/_staging_lifecycle.sh"
#
# 동작:
#   1) 첫 호출: scripts/staging.sh start → health 200 대기 → 본문을 자식 bash 로 실행 → 자식 종료 시 stop.
#   2) 자식 안에서는 _STAGING_WRAPPED=1 가드로 본문이 그대로 진행됨 (시나리오의 trap EXIT 가 부모 stop 을 덮지 못함).
#
# 환경변수:
#   SKIP_STAGING_LIFECYCLE=1  전체 비활성 (로컬 dev 서버에 API_URL 가리킬 때 등)
#   STAGING_KEEP_ALIVE=1      stop 만 비활성 — 묶음 러너에서 시나리오마다 끄지 않으려고 export
#   STAGING_HEALTH_TIMEOUT=N  health 대기 최대 N*3초 (기본 30 → 90초)

[ "${SKIP_STAGING_LIFECYCLE:-0}" = "1" ] && return 0
[ "${_STAGING_WRAPPED:-0}" = "1" ] && return 0
export _STAGING_WRAPPED=1

_caller="${BASH_SOURCE[1]:-$0}"
_caller_abs="$(cd "$(dirname "$_caller")" && pwd)/$(basename "$_caller")"
# lifecycle 자기 위치 기준: app/scripts/_staging_lifecycle.sh → repo root → scripts/staging.sh
_LL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
_STAGING_SH="$_LL_DIR/../../scripts/staging.sh"

if [ ! -f "$_STAGING_SH" ]; then
  echo "[staging-lifecycle] $_STAGING_SH 없음 — skip" >&2
  return 0
fi

echo "[staging-lifecycle] start"
bash "$_STAGING_SH" start || echo "[staging-lifecycle] start 비정상 종료 — 그래도 본문 진행" >&2

# health 200 대기 (기본 최대 90초)
_max="${STAGING_HEALTH_TIMEOUT:-30}"
echo -n "[staging-lifecycle] health 대기"
_code=000
for _i in $(seq 1 "$_max"); do
  _code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 https://api-staging.pins.kr/health 2>/dev/null || echo 000)
  [ "$_code" = "200" ] && { echo " ✓"; break; }
  echo -n "."
  sleep 3
done
[ "$_code" != "200" ] && echo " (timeout, 본문은 그대로 진행)"

# 본문은 자식 bash 로 실행 — 시나리오 자체 trap 이 wrapper stop 을 덮지 못함
bash "$_caller_abs" "$@"
_exit=$?

if [ "${STAGING_KEEP_ALIVE:-0}" = "1" ]; then
  echo "[staging-lifecycle] STAGING_KEEP_ALIVE=1 → stop 스킵"
else
  echo "[staging-lifecycle] stop"
  bash "$_STAGING_SH" stop || true
fi

exit $_exit
