#!/bin/bash
# 시뮬레이터 4대(match/match2/match3/match4) 일괄 제어.
# 사용법: sim_control.sh <명령> [디바이스...]
#   boot      부팅 + Simulator 앱 열기
#   shutdown  종료
#   shot      스크린샷 → /tmp/sim_<이름>.png
#   list      상태(부팅됨/종료됨) 확인
#   launch    설치된 앱(kr.pins.spots) 실행
#   kill      앱 종료(프로세스만)
#   erase     앱 데이터 초기화(uninstall) — 잔존 토큰/캐시 제거
# 디바이스 생략 시 match match2 match3 match4 전부.
#   예) sim_control.sh shot          (4대 스크린샷)
#       sim_control.sh boot match    (match만 부팅)
set -uo pipefail

CMD="${1:-list}"; shift 2>/dev/null || true
DEVICES=("$@"); [ ${#DEVICES[@]} -eq 0 ] && DEVICES=(match match2 match3 match4)
BUNDLE="kr.pins.spots"

udid() { xcrun simctl list devices 2>/dev/null | grep -E "^[[:space:]]+$1 \(" | grep -oE '[0-9A-F-]{36}' | head -1; }

case "$CMD" in
  boot)
    for N in "${DEVICES[@]}"; do U=$(udid "$N"); [ -z "$U" ] && { echo "[$N] 없음"; continue; }
      xcrun simctl boot "$U" 2>/dev/null; echo "[$N] 부팅 ($U)"; done
    open -a Simulator ;;
  shutdown)
    for N in "${DEVICES[@]}"; do U=$(udid "$N"); [ -z "$U" ] && continue
      xcrun simctl shutdown "$U" 2>/dev/null; echo "[$N] 종료"; done ;;
  shot)
    for N in "${DEVICES[@]}"; do U=$(udid "$N"); [ -z "$U" ] && { echo "[$N] 없음"; continue; }
      xcrun simctl io "$U" screenshot "/tmp/sim_${N}.png" 2>/dev/null && echo "[$N] → /tmp/sim_${N}.png"; done ;;
  list)
    for N in "${DEVICES[@]}"; do
      L=$(xcrun simctl list devices 2>/dev/null | grep -E "^[[:space:]]+$N \(")
      ST=$(echo "$L" | grep -oE '\((Booted|Shutdown)\)' | tr -d '()'); echo "[$N] ${ST:-없음}"; done ;;
  launch)
    for N in "${DEVICES[@]}"; do U=$(udid "$N"); [ -z "$U" ] && continue
      xcrun simctl launch "$U" "$BUNDLE" >/dev/null 2>&1 && echo "[$N] 앱 실행" || echo "[$N] 실행 실패(미설치?)"; done ;;
  kill)
    for N in "${DEVICES[@]}"; do U=$(udid "$N"); [ -z "$U" ] && continue
      xcrun simctl terminate "$U" "$BUNDLE" 2>/dev/null; echo "[$N] 앱 종료"; done ;;
  erase)
    for N in "${DEVICES[@]}"; do U=$(udid "$N"); [ -z "$U" ] && continue
      xcrun simctl uninstall "$U" "$BUNDLE" 2>/dev/null; echo "[$N] 앱 데이터 초기화"; done ;;
  *)
    echo "사용법: sim_control.sh {boot|shutdown|shot|list|launch|kill|erase} [디바이스...]" ;;
esac
