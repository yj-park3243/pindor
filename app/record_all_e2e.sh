#!/bin/bash
# E2E 전체 시나리오 녹화 러너 — 각 시나리오마다 match/match2 시뮬 화면을 mp4 로 녹화하고
# (run_scenario 가 단계 스크린샷을 test_screenshots/ 에 자동 저장), 마지막에 staging 종료.
#
# 실행: bash record_all_e2e.sh
# 산출물: e2e_videos/<STAMP>/<scenario>_match.mp4, _match2.mp4  +  test_screenshots/<scenario>N_*

cd "$(dirname "$0")"
SCRIPT_DIR="$(pwd)"

MATCH=$(xcrun simctl list devices booted | grep -E '^    match \(' | grep -oE '[A-F0-9-]{36}' | head -1)
MATCH2=$(xcrun simctl list devices booted | grep -E '^    match2 \(' | grep -oE '[A-F0-9-]{36}' | head -1)
if [ -z "$MATCH" ] || [ -z "$MATCH2" ]; then
  echo "❌ 시뮬 match/match2 가 Booted 가 아님" >&2; exit 1
fi

STAMP=$(date +%Y%m%d_%H%M%S)
OUT="e2e_videos/$STAMP"
mkdir -p "$OUT"

# staging 묶음 유지. admin 화면(Playwright)은 staging admin 웹 부재로 skip
# (ADMIN_PASSWORD 미설정 시 run_scenario 가 자동 --skip-admin). admin 승인은 API로 보강 가능.
export STAGING_KEEP_ALIVE=1

SCENARIOS=(
  "s01_noshow_ban:run_scenario_1.sh"
  "s02_dispute:run_scenario_2.sh"
  "s03_normal:run_scenario_3.sh"
  "s04_forfeit:run_scenario_4_forfeit.sh"
  "s05_manner:run_scenario_5_manner.sh"
  "s06_chat:run_scenario_6_chat.sh"
  "s07_notification:run_scenario_7_notification.sh"
  "s08_posts:run_scenario_8_posts.sh"
  "s09_ranking:run_scenario_9_ranking.sh"
  "s10_safety:run_scenario_10_safety.sh"
  "s11_match_cancel:run_scenario_11_match_cancel.sh"
  "s12_blocked_no_match:run_scenario_12_blocked_no_match.sh"
  "s13_score_gap:run_scenario_13_score_gap.sh"
  "s14_request_cancel:run_scenario_14_request_cancel.sh"
  "s15_age_in_range:run_scenario_15_age_in_range.sh"
  "s16_age_out_of_range:run_scenario_16_age_out_of_range.sh"
  "s17_gender_same:run_scenario_17_gender_same.sh"
  "s18_ranked_vs_casual:run_scenario_18_ranked_vs_casual.sh"
  "s19_casual_score_only:run_scenario_19_casual_score_only.sh"
)

RESULTS=()
START_TS=$(date +%s)

for entry in "${SCENARIOS[@]}"; do
  name="${entry%%:*}"; script="${entry##*:}"
  echo ""
  echo "════════════ ▶ $name ($script) ════════════"
  if [ ! -f "$script" ]; then
    echo "  ⚠ $script 없음 — skip"; RESULTS+=("$name:MISSING"); continue
  fi
  # 두 시뮬 화면 녹화 시작
  xcrun simctl io "$MATCH"  recordVideo --codec h264 --force "$OUT/${name}_match.mp4"  >/dev/null 2>&1 & P1=$!
  xcrun simctl io "$MATCH2" recordVideo --codec h264 --force "$OUT/${name}_match2.mp4" >/dev/null 2>&1 & P2=$!
  sleep 1
  if bash "$script"; then RESULTS+=("$name:PASS"); else RESULTS+=("$name:FAIL"); fi
  # 녹화 종료(SIGINT 로 파일 flush)
  kill -INT $P1 $P2 2>/dev/null
  wait $P1 $P2 2>/dev/null
  sleep 1
done

# staging 종료 (KEEP_ALIVE 로 유지됐던 것 정리)
echo ""
echo "[staging] 종료..."
bash "$SCRIPT_DIR/../scripts/staging.sh" stop 2>/dev/null || echo "(stop 실패 — 수동 확인)"

ELAPSED=$(( $(date +%s) - START_TS ))
echo ""
echo "════════════ 결과 요약 (${ELAPSED}s) ════════════"
for r in "${RESULTS[@]}"; do echo "  $r"; done
echo "VIDEOS_DIR:$OUT"
echo "ALL_E2E_DONE"
