#!/bin/bash
# 앱 자동매칭 E2E 올인원 (staging) — 언제든 한 명령으로 전체 검증.
#  [1] staging EC2 기동 → [2] DNS 갱신 → [3] matching 코드 배포 → [4] pm2 기동
#  → [5] DNS 전파 → [6] 디바이스 로그인 → [7] 자동매칭 ON → [8] 페어링 트리거 + 검증
#  → [9] 정리(자동매칭 OFF, 스크립트 삭제, flutter 종료, EC2 중지)
#
# 사용법: match_e2e_staging.sh [디바이스...] [--keep]
#   기본 디바이스: match match2 (1쌍, 4대 동시빌드 경합 회피). 4대: match match2 match3 match4
#   --keep: 검증 후 EC2/앱을 끄지 않고 유지(추가 수동 확인용)
set -uo pipefail

REPO="/Users/yongju/WebProject2/match"
SSH_KEY="$HOME/WebProject2/match/spots-key.pem"
INSTANCE="i-0d39d5726a423cd3c"        # spots-staging
ZONE="Z08458902PQKMTI4IH2OT"          # pins.kr
DOMAIN="api-staging.pins.kr"
AWS="aws --profile spots --region ap-northeast-2"
SSHO="-i $SSH_KEY -o StrictHostKeyChecking=no"

KEEP=false; DEVICES=()
for a in "$@"; do [ "$a" = "--keep" ] && KEEP=true || DEVICES+=("$a"); done
[ ${#DEVICES[@]} -eq 0 ] && DEVICES=(match match2)

echo "================ 자동매칭 E2E (staging) — 디바이스: ${DEVICES[*]} ================"

echo "=== [1/9] staging EC2 기동 ==="
$AWS ec2 start-instances --instance-ids "$INSTANCE" >/dev/null 2>&1 || true
IP=""
for i in $(seq 1 40); do
  read -r ST IP < <($AWS ec2 describe-instances --instance-ids "$INSTANCE" \
    --query "Reservations[].Instances[].[State.Name,PublicIpAddress]" --output text 2>/dev/null)
  [ "$ST" = "running" ] && [ -n "$IP" ] && [ "$IP" != "None" ] && break
  sleep 5
done
[ -z "$IP" -o "$IP" = "None" ] && { echo "❌ EC2 기동 실패"; exit 1; }
STG="ec2-user@$IP"; echo "running IP=$IP"

echo "=== [2/9] DNS 갱신 ($DOMAIN → $IP) ==="
$AWS route53 change-resource-record-sets --hosted-zone-id "$ZONE" \
  --change-batch "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$DOMAIN.\",\"Type\":\"A\",\"TTL\":60,\"ResourceRecords\":[{\"Value\":\"$IP\"}]}}]}" \
  --query "ChangeInfo.Status" --output text 2>/dev/null

echo "=== [3/9] SSH 대기 + matching 코드 배포 ==="
for i in $(seq 1 12); do ssh $SSHO -o ConnectTimeout=8 "$STG" "echo OK" 2>/dev/null | grep -q OK && break; sleep 8; done
rsync -az -e "ssh $SSHO" "$REPO/server/src/modules/matching/" "$STG":spots-server/src/modules/matching/
scp $SSHO "$REPO/scripts/trigger_pairing.ts" "$STG":spots-server/trigger_pairing.ts >/dev/null 2>&1
echo "배포 완료"

echo "=== [4/9] pm2 기동 ==="
ssh $SSHO "$STG" "cd spots-server && (pm2 list 2>/dev/null | grep -q match-api && pm2 restart match-api match-auto-queue || pm2 start ecosystem.config.cjs) >/dev/null 2>&1; sleep 6; pm2 list 2>/dev/null | grep -cE 'online'"

echo "=== [5/9] DNS 전파 + API 접속 대기 (로컬 resolver 기준 — 맥/시뮬이 실제 쓰는 경로) ==="
# dig @8.8.8.8(외부)이 아니라 실제 HTTPS 접속으로 확인해야 로컬 DNS 캐시(옛 IP) 만료까지 기다린다.
OK=false
for i in $(seq 1 30); do
  if curl -sf -m 5 "https://$DOMAIN/health" >/dev/null 2>&1; then echo "API 접속 OK (${i}회차)"; OK=true; break; fi
  sleep 6
done
[ "$OK" = false ] && echo "⚠️ API 접속 확인 실패 — 로그인 단계서 재확인"

echo "=== [6/9] 디바이스 로그인 (${DEVICES[*]}) ==="
rm -f /tmp/e2e_staging_*.log
STAGING_EC2="$STG" bash "$REPO/scripts/e2e_login_devices.sh" staging "${DEVICES[@]}" > /tmp/match_e2e_login.log 2>&1 &
for i in $(seq 1 130); do
  cnt=0; for d in "${DEVICES[@]}"; do grep -qa "Flutter run key" "/tmp/e2e_staging_${d}.log" 2>/dev/null && cnt=$((cnt+1)); done
  [ "$cnt" -ge ${#DEVICES[@]} ] && { echo "$cnt/${#DEVICES[@]} 홈 진입"; break; }
  sleep 5
done

echo "=== [7/9] 자동매칭 ON ==="
INLIST=$(grep -aoE "id=[0-9a-f-]{36}" /tmp/match_e2e_login.log | cut -d= -f2 | sed "s/.*/'&'/" | paste -sd, -)
echo "계정: ${INLIST:-(없음)}"
if [ -z "$INLIST" ]; then
  echo "❌ 계정 생성/로그인 실패 — 중단"; grep -aE "signup 실패|실패" /tmp/match_e2e_login.log | head
  if [ "$KEEP" = false ]; then pkill -f "flutter run" 2>/dev/null || true; $AWS ec2 stop-instances --instance-ids "$INSTANCE" >/dev/null 2>&1; fi
  exit 1
fi
ssh $SSHO "$STG" "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && \
  psql \"\$DB\" -c \"UPDATE notification_settings SET auto_match_enabled=true, auto_match_daily_limit=0 WHERE user_id IN ($INLIST);\" \
  -c \"INSERT INTO device_tokens (user_id, token, platform, is_active) SELECT id, 'e2e-fcm-' || id::text, 'IOS', true FROM users WHERE id IN ($INLIST) ON CONFLICT (token) DO NOTHING;\" \
  -c \"UPDATE users SET preferred_sport_type='GOLF' WHERE id IN ($INLIST) AND preferred_sport_type IS NULL;\""

echo "=== [8/9] 페어링 트리거 + 검증 ==="
ssh $SSHO "$STG" "cd spots-server && AUTO_PAIRING_IGNORE_SCHEDULE=true npx tsx trigger_pairing.ts 2>&1 | grep -E 'runPairing'"
ssh $SSHO "$STG" "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && \
  psql \"\$DB\" -c \"SELECT ru.nickname AS 요청자, cu.nickname AS 후보, o.status FROM auto_match_offers o JOIN match_requests mr ON mr.id=o.request_id JOIN users ru ON ru.id=mr.requester_id JOIN sports_profiles cp ON cp.id=o.candidate_profile_id JOIN users cu ON cu.id=cp.user_id WHERE o.created_at > now()-interval '3 min';\""
echo "--- 후보 offer 폴링(60초) 대기 ---"; sleep 70
PASS=0
for d in "${DEVICES[@]}"; do
  L=$(grep -aE "폴링 fallback|go\(accept\)|PENDING_ACCEPT 폴링" "/tmp/e2e_staging_${d}.log" 2>/dev/null | tail -1)
  [ -n "$L" ] && PASS=$((PASS+1)); echo "[$d] $L"
done
echo ">>> 결과: $PASS/${#DEVICES[@]} 디바이스가 매칭 제안(accept) 진입"

echo "=== [9/9] 정리 ==="
ssh $SSHO "$STG" "cd spots-server && rm -f trigger_pairing.ts && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && \
  psql \"\$DB\" -c \"UPDATE notification_settings SET auto_match_enabled=false WHERE user_id IN ($INLIST);\"" 2>/dev/null
if [ "$KEEP" = false ]; then
  pkill -f "flutter run" 2>/dev/null || true
  $AWS ec2 stop-instances --instance-ids "$INSTANCE" >/dev/null 2>&1 && echo "EC2 중지"
else
  echo "--keep: EC2/앱 유지 (수동 확인 가능, 끝나면 EC2 stop 잊지 말 것)"
fi
echo "================ 완료 (PASS $PASS/${#DEVICES[@]}) ================"
