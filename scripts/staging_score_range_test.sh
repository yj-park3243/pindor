#!/bin/bash
# 자동매칭 점수범위 검증 — 일반매칭과 동일(BASE 150 / HARD_CAP 250 / 배치 PLACEMENT_CAP 100).
set -uo pipefail
API="https://api-staging.pins.kr/v1"
FK="AIzaSyBx002T-XCQuNOsUo0azC6-uQxejKz2EP0"
EC2="ec2-user@3.38.147.252"
SK="$HOME/WebProject2/match/spots-key.pem"
SSHC="ssh -i $SK -o StrictHostKeyChecking=no $EC2"
PSQL(){ $SSHC "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\"|cut -d'?' -f1) && psql \"\$DB\" -tAc \"$1\""; }
PSQLC(){ $SSHC "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\"|cut -d'?' -f1) && psql \"\$DB\" -c \"$1\""; }

P=0; F=0
ok(){ echo "  ✅ $1"; P=$((P+1)); }
no(){ echo "  ❌ $1"; F=$((F+1)); }

PIN=$(PSQL "SELECT id FROM pins WHERE name LIKE '%군산역%' LIMIT 1" | tr -d '[:space:]')
[ -z "$PIN" ] && PIN=$(PSQL "SELECT id FROM pins ORDER BY id LIMIT 1" | tr -d '[:space:]')
echo "공통핀=$PIN"
scp -i "$SK" -o StrictHostKeyChecking=no "$HOME/WebProject2/match/scripts/trigger_pairing.ts" "$EC2":spots-server/trigger_pairing.ts >/dev/null 2>&1

mkacct(){  # $1=종목
  local em="scoretest_$(date +%s)$RANDOM@spots.test"
  local idt=$(curl -sf "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$FK" -H "Content-Type: application/json" -d "{\"email\":\"$em\",\"password\":\"test123456\",\"returnSecureToken\":true}" | jq -r .idToken)
  local reg=$(curl -sf -X POST "$API/auth/firebase/signup" -H "Content-Type: application/json" -d "{\"idToken\":\"$idt\",\"agreedTerms\":true}")
  local tok=$(echo "$reg"|jq -r .data.accessToken) id=$(echo "$reg"|jq -r .data.user.id)
  curl -sf -X POST "$API/sports-profiles" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -d "{\"sportType\":\"$1\",\"displayName\":\"S\",\"gHandicap\":30.0}" >/dev/null 2>&1
  curl -sf -X POST "$API/users/me/location" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -d '{"latitude":35.9676,"longitude":126.7370,"address":"군산","matchRadiusKm":50}' >/dev/null 2>&1
  echo "$id"
}

test_case(){  # 종목 scoreA scoreB placeA placeB expect(PAIR/NOPAIR) 설명
  local sport=$1 sa=$2 sb=$3 pa=$4 pb=$5 expect=$6 desc=$7
  local A B; A=$(mkacct "$sport"); sleep 2; B=$(mkacct "$sport")
  if [ "$A" = null ] || [ -z "$A" ] || [ "$B" = null ] || [ -z "$B" ]; then no "$desc (signup 실패 — rate limit?)"; return; fi
  PSQLC "
  UPDATE sports_profiles SET current_score=$sa, is_placement=$pa WHERE user_id='$A' AND sport_type='$sport';
  UPDATE sports_profiles SET current_score=$sb, is_placement=$pb WHERE user_id='$B' AND sport_type='$sport';
  UPDATE notification_settings SET auto_match_enabled=true, auto_match_daily_limit=0 WHERE user_id IN ('$A','$B');
  INSERT INTO device_tokens (user_id,token,platform,is_active) SELECT id,'sc-'||id::text,'IOS',true FROM users WHERE id IN ('$A','$B') ON CONFLICT (token) DO NOTHING;
  INSERT INTO auto_match_targets (user_id,pin_id,sport_type) SELECT id,'$PIN','$sport' FROM users WHERE id IN ('$A','$B') ON CONFLICT DO NOTHING;
  " >/dev/null 2>&1
  $SSHC "cd spots-server && AUTO_PAIRING_IGNORE_SCHEDULE=true npx tsx trigger_pairing.ts >/dev/null 2>&1"
  sleep 2
  local off; off=$(PSQL "SELECT COUNT(*) FROM auto_match_offers o JOIN match_requests mr ON mr.id=o.request_id WHERE mr.requester_id IN ('$A','$B') AND o.created_at > now()-interval '1 min'" | tr -d '[:space:]')
  echo "  [$desc] gap=$((sb-sa)) 배치A=$pa 배치B=$pb → offer=${off:-0} (기대=$expect)"
  if [ "$expect" = "PAIR" ]; then { [ "${off:-0}" -ge 1 ] 2>/dev/null && ok "$desc 페어됨"; } || no "$desc 페어 안 됨";
  else { [ "${off:-0}" = "0" ] && ok "$desc 차단됨"; } || no "$desc 차단 실패(off=$off)"; fi
  PSQLC "UPDATE notification_settings SET auto_match_enabled=false WHERE user_id IN ('$A','$B'); DELETE FROM auto_match_targets WHERE user_id IN ('$A','$B'); UPDATE matches SET status='CANCELLED' WHERE id IN (SELECT match_id FROM auto_match_offers o JOIN match_requests mr ON mr.id=o.request_id WHERE mr.requester_id IN ('$A','$B'));" >/dev/null 2>&1
}

echo "===== 자동매칭 점수범위 검증 (BASE150 / HARD_CAP250 / 배치100) ====="
test_case SOCCER 1000 1200 false false PAIR "근접 gap200 비배치"; sleep 3
test_case BASKETBALL 1000 3000 false false NOPAIR "극단 gap2000"; sleep 3
test_case BASEBALL 1000 1150 true false NOPAIR "배치 gap150(>100)"; sleep 3
test_case TENNIS 1000 1240 false false PAIR "비배치 gap240(<250)"
echo "===== 결과: PASS=$P  FAIL=$F ====="