#!/bin/bash
# staging 매칭/자동매칭/핫스팟 API 검수 — 현재 배포본 동작 baseline.
set -uo pipefail
API="https://api-staging.pins.kr/v1"
FK="AIzaSyBx002T-XCQuNOsUo0azC6-uQxejKz2EP0"
EC2="ec2-user@3.38.147.252"
SK="$HOME/WebProject2/match/spots-key.pem"
SSHC="ssh -i $SK -o StrictHostKeyChecking=no $EC2"
PSQL(){ $SSHC "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\"|cut -d'?' -f1) && psql \"\$DB\" -tAc \"$1\""; }

P=0; F=0
ok(){ echo "  ✅ $1"; P=$((P+1)); }
no(){ echo "  ❌ $1"; F=$((F+1)); }

echo "===== staging API 검수 ($(TZ=Asia/Seoul date +%H:%M)) ====="

PIN=$(PSQL "SELECT id FROM pins WHERE name LIKE '%군산역%' LIMIT 1" | tr -d '[:space:]')
[ -z "$PIN" ] && PIN=$(PSQL "SELECT id FROM pins ORDER BY id LIMIT 1" | tr -d '[:space:]')
PIN2=$(PSQL "SELECT id FROM pins WHERE id != '$PIN' ORDER BY id LIMIT 1" | tr -d '[:space:]')
echo "공통핀 PIN=$PIN PIN2=$PIN2"

mkacct(){
  local em="apitest_$1_$(date +%s)$RANDOM@spots.test"
  local idt=$(curl -sf "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$FK" -H "Content-Type: application/json" -d "{\"email\":\"$em\",\"password\":\"test123456\",\"returnSecureToken\":true}" | jq -r .idToken)
  curl -sf -X POST "$API/auth/firebase/signup" -H "Content-Type: application/json" -d "{\"idToken\":\"$idt\",\"agreedTerms\":true}"
}

REG_A=$(mkacct A); TOK_A=$(echo "$REG_A"|jq -r .data.accessToken); ID_A=$(echo "$REG_A"|jq -r .data.user.id)
REG_B=$(mkacct B); TOK_B=$(echo "$REG_B"|jq -r .data.accessToken); ID_B=$(echo "$REG_B"|jq -r .data.user.id)
echo "A=$ID_A  B=$ID_B"
[ "$ID_A" = null -o -z "$ID_A" ] && { echo "❌ signup 실패: $REG_A"; exit 1; }

for T in "$TOK_A" "$TOK_B"; do
  curl -sf -X POST "$API/sports-profiles" -H "Authorization: Bearer $T" -H "Content-Type: application/json" -d '{"sportType":"GOLF","displayName":"AT","gHandicap":30.0}' >/dev/null 2>&1 || true
  curl -sf -X POST "$API/users/me/location" -H "Authorization: Bearer $T" -H "Content-Type: application/json" -d '{"latitude":35.9676,"longitude":126.7370,"address":"군산","matchRadiusKm":50}' >/dev/null 2>&1 || true
done

echo "--- [A1] targets CRUD (GOLF,BOWLING × PIN,PIN2 = 4조합) ---"
curl -sf -X PUT "$API/auto-match/targets" -H "Authorization: Bearer $TOK_A" -H "Content-Type: application/json" -d "{\"sports\":[\"GOLF\",\"BOWLING\"],\"pins\":[\"$PIN\",\"$PIN2\"]}" >/dev/null
G=$(curl -sf "$API/auto-match/targets" -H "Authorization: Bearer $TOK_A")
echo "GET: $(echo "$G"|jq -c .data)"
echo "$G" | jq -e '.data.sports | index("GOLF")' >/dev/null 2>&1 && ok "GOLF 저장" || no "GOLF 저장"
echo "$G" | jq -e '.data.sports | index("BOWLING")' >/dev/null 2>&1 && ok "BOWLING 저장" || no "BOWLING 저장"
echo "$G" | jq -e '.data.pins | length == 2' >/dev/null 2>&1 && ok "핀 2개 저장" || no "핀 2개"
RC=$(PSQL "SELECT COUNT(*) FROM auto_match_targets WHERE user_id='$ID_A'" | tr -d '[:space:]')
[ "$RC" = "4" ] && ok "DB 곱집합 4행" || no "DB 곱집합 4행 (got=$RC)"

echo "--- [A2] 제한 초과 (종목4 × 핀1) ---"
PUT4=$(curl -s -o /dev/null -w "%{http_code}" -X PUT "$API/auto-match/targets" -H "Authorization: Bearer $TOK_A" -H "Content-Type: application/json" -d "{\"sports\":[\"GOLF\",\"BOWLING\",\"TENNIS\",\"BILLIARDS\"],\"pins\":[\"$PIN\"]}")
RC4=$(PSQL "SELECT COUNT(DISTINCT sport_type) FROM auto_match_targets WHERE user_id='$ID_A'" | tr -d '[:space:]')
echo "  종목4 PUT http=$PUT4, 저장된 distinct 종목수=$RC4"
[ "$RC4" -le 3 ] 2>/dev/null && ok "종목 ≤3 강제 (got=$RC4)" || no "종목 제한 미적용 (got=$RC4)"

echo "--- [A3] 빈 배열 PUT (사일런트 클리어 동작 확인) ---"
curl -sf -X PUT "$API/auto-match/targets" -H "Authorization: Bearer $TOK_A" -H "Content-Type: application/json" -d '{"sports":[],"pins":[]}' >/dev/null
RC0=$(PSQL "SELECT COUNT(*) FROM auto_match_targets WHERE user_id='$ID_A'" | tr -d '[:space:]')
echo "  빈배열 PUT 후 행수=$RC0 (0이면 전체삭제=현행 동작)"

echo "--- [B1] 핫스팟 /pins/hotspots?sport=GOLF ---"
H=$(curl -sf "$API/pins/hotspots?sport=GOLF" -H "Authorization: Bearer $TOK_A")
echo "  hotspots(GOLF) 개수=$(echo "$H"|jq -c '.data|length' 2>/dev/null)  샘플=$(echo "$H"|jq -c '.data[0]' 2>/dev/null)"
echo "$H" | jq -e '.data' >/dev/null 2>&1 && ok "hotspots 응답 OK" || no "hotspots 응답"

echo "--- [B2] sport-stats /pins/:id/sport-stats ---"
S=$(curl -sf "$API/pins/$PIN/sport-stats" -H "Authorization: Bearer $TOK_A")
echo "  sport-stats: $(echo "$S"|jq -c '.data' 2>/dev/null)"
echo "$S" | jq -e '.data' >/dev/null 2>&1 && ok "sport-stats 응답 OK" || no "sport-stats 응답"

echo "--- [C1] 자동매칭 페어링 (A,B 동일핀+GOLF) ---"
curl -sf -X PUT "$API/auto-match/targets" -H "Authorization: Bearer $TOK_A" -H "Content-Type: application/json" -d "{\"sports\":[\"GOLF\"],\"pins\":[\"$PIN\"]}" >/dev/null
curl -sf -X PUT "$API/auto-match/targets" -H "Authorization: Bearer $TOK_B" -H "Content-Type: application/json" -d "{\"sports\":[\"GOLF\"],\"pins\":[\"$PIN\"]}" >/dev/null
PSQL "UPDATE notification_settings SET auto_match_enabled=true, auto_match_daily_limit=0 WHERE user_id IN ('$ID_A','$ID_B'); INSERT INTO device_tokens (user_id,token,platform,is_active) SELECT id,'apitest-'||id::text,'IOS',true FROM users WHERE id IN ('$ID_A','$ID_B') ON CONFLICT (token) DO NOTHING; UPDATE users SET favorite_pin_id='$PIN' WHERE id IN ('$ID_A','$ID_B');" >/dev/null
# trigger_pairing.ts 전송 + 실행 (스케줄/확률 가드 우회)
scp -i "$SK" -o StrictHostKeyChecking=no "$HOME/WebProject2/match/scripts/trigger_pairing.ts" "$EC2":spots-server/trigger_pairing.ts >/dev/null 2>&1
$SSHC "cd spots-server && AUTO_PAIRING_IGNORE_SCHEDULE=true npx tsx trigger_pairing.ts 2>&1 | grep -iE 'runPairing|pair|offer' | head"
sleep 3
OFF=$(PSQL "SELECT COUNT(*) FROM auto_match_offers o JOIN match_requests mr ON mr.id=o.request_id WHERE mr.requester_id IN ('$ID_A','$ID_B') AND o.created_at > now()-interval '2 min'" | tr -d '[:space:]')
echo "  생성된 offer 수=$OFF"
[ "${OFF:-0}" -ge 1 ] 2>/dev/null && ok "자동매칭 페어링 offer 생성" || no "페어링 offer 미생성 (got=$OFF)"

echo "--- [C2] 핫스팟 active 가 자동(is_auto) WAITING 제외 확인 (인플레 수정) ---"
AUTOW=$(PSQL "SELECT COUNT(*) FROM match_requests WHERE pin_id='$PIN' AND status='WAITING' AND is_auto=true AND expires_at>NOW()" | tr -d '[:space:]')
SA=$(curl -sf "$API/pins/$PIN/sport-stats" -H "Authorization: Bearer $TOK_A" | jq -r '.data.stats[] | select(.sportType=="GOLF") | .active' 2>/dev/null)
echo "  핀의 자동 WAITING 수=${AUTOW:-0}, sport-stats GOLF active=${SA:-0} (자동은 active 에서 빠져야)"
[ "${SA:-0}" = "0" ] && ok "active 자동 WAITING 제외(인플레 없음)" || no "active 인플레 가능 (got=$SA)"

echo "===== 결과: PASS=$P  FAIL=$F ====="
echo "정리용 계정: A=$ID_A B=$ID_B (apitest_*)"