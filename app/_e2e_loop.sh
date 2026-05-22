#!/bin/bash
# E2E 매칭 테스트 5회 반복 — confirmMet 수정 검증
# 각 회차 전 시뮬레이터 재부팅(메모리 리셋) + bootstatus로 부팅 완료 확인
cd /Users/yongju/WebProject2/match/app

MATCH=4F6D9DBC-731E-4203-9310-4311ABE8A9E5
MATCH2=C019D430-03D3-458F-A783-F3AC2602FA9E
PASS=0
FAIL=0

for i in 1 2 3 4 5; do
  echo ""
  echo "########## E2E 회차 $i / 5 ##########"
  # 좀비 정리
  ps aux | grep -E "flutter_tools.snapshot|integration_test" | grep -v grep \
    | awk '{print $2}' | xargs kill -9 2>/dev/null
  lsof -tiTCP:9998 2>/dev/null | xargs kill -9 2>/dev/null
  # 시뮬레이터 재부팅 (메모리 리셋) + 부팅 완료 대기
  xcrun simctl shutdown "$MATCH" "$MATCH2" 2>/dev/null
  sleep 4
  xcrun simctl boot "$MATCH" 2>/dev/null
  xcrun simctl boot "$MATCH2" 2>/dev/null
  xcrun simctl bootstatus "$MATCH" -b 2>/dev/null
  xcrun simctl bootstatus "$MATCH2" -b 2>/dev/null
  sleep 3

  if bash run_matching_test.sh > "/tmp/e2e_run_$i.log" 2>&1; then
    echo "회차 $i: ✅ PASS"
    PASS=$((PASS + 1))
  else
    echo "회차 $i: ❌ FAIL — 마지막 20줄:"
    tail -20 "/tmp/e2e_run_$i.log"
    FAIL=$((FAIL + 1))
  fi
done

echo ""
echo "=========================================="
echo "  E2E 5회 반복 결과: $PASS PASS / $FAIL FAIL"
echo "=========================================="
