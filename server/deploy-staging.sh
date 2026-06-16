#!/bin/bash
# 서버를 staging(api-staging.pins.kr / 3.35.197.155)에 배포 — deploy.sh 의 staging 버전.
set -e
KEY="$HOME/WebProject2/match/spots-key.pem"
# staging EC2 는 재시작마다 IP 가 바뀌므로 DNS(Route53, scripts/staging.sh 가 갱신)로 접속.
HOST="${STAGING_EC2:-ec2-user@api-staging.pins.kr}"
LOCAL_DIR="$(cd "$(dirname "$0")" && pwd)"

echo ">>> staging rsync..."
rsync -az --delete \
  --exclude node_modules --exclude logs --exclude dist --exclude .env \
  --exclude firebase-service-account.json --exclude prisma --exclude tmp \
  --exclude tests --exclude cert --exclude public \
  -e "ssh -i $KEY -o StrictHostKeyChecking=no" \
  "$LOCAL_DIR/" "$HOST:spots-server/"

echo ">>> pm2 restart (tsx 는 reload 로 코드 미반영 — restart 필요)..."
ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" \
  "pm2 restart match-worker match-queue match-auto-queue match-api --update-env" >/dev/null 2>&1

echo ">>> health..."
for i in $(seq 1 10); do
  sleep 1
  ST=$(ssh -i "$KEY" -o StrictHostKeyChecking=no "$HOST" "curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/health" 2>/dev/null || echo 000)
  [ "$ST" = "200" ] && { echo "  ✅ staging health 200 (${i}s)"; exit 0; }
done
echo "  ❌ health 실패"; exit 1
