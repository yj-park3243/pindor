#!/bin/bash
# 서버를 운영(43.203.165.114)에 배포 — rsync + pm2 restart(tsx 는 reload 안 먹음).
set -e
KEY="$HOME/WebProject2/match/spots-key.pem"
HOST="ec2-user@43.203.165.114"
LOCAL_DIR="$(cd "$(dirname "$0")" && pwd)"

echo ">>> prod rsync..."
rsync -az \
  --exclude node_modules --exclude logs --exclude dist --exclude .env \
  --exclude firebase-service-account.json --exclude prisma --exclude tmp \
  --exclude tests --exclude cert --exclude public \
  -e "ssh -i $KEY -o StrictHostKeyChecking=no" \
  "$LOCAL_DIR/" "$HOST:spots-server/"

echo ">>> 반영 확인..."
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" \
  "grep -c offerWaitingRequestToCandidate spots-server/src/modules/matching/matching.service.ts"

echo ">>> pm2 restart (worker→queue→auto-queue→api)..."
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" \
  "pm2 restart match-worker match-queue match-auto-queue match-api --update-env" >/dev/null 2>&1

echo ">>> health..."
for i in $(seq 1 12); do
  sleep 2
  ST=$(ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" "curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/health" 2>/dev/null || echo 000)
  [ "$ST" = "200" ] && { echo "  ✅ prod health 200 (${i}x2s)"; exit 0; }
done
echo "  ❌ health 실패"; exit 1
