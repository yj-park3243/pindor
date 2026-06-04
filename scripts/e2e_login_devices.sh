#!/bin/bash
# E2E 수동 테스트: 시뮬레이터 N대에 새 계정 생성 + 운영/스테이징 자동 로그인 + 홈 대기.
# 토큰은 dart-define(TEST_ACCESS_TOKEN)으로 주입한다. ⚠️ bool/String.fromEnvironment 는
# const 컨텍스트에서만 dart-define 값을 읽으므로 lib/main.dart 가 반드시 const 로 받아야 한다.
#
# 사용법: e2e_login_devices.sh [prod|staging] [디바이스명...]
#   기본 디바이스: match match2 match3 match4 (부팅된 것만 사용)
set -uo pipefail

ENV="${1:-prod}"; shift 2>/dev/null || true
DEVICES=("$@"); [ ${#DEVICES[@]} -eq 0 ] && DEVICES=(match match2 match3 match4)

if [ "$ENV" = "staging" ]; then
  API_URL="https://api-staging.pins.kr/v1"; API_HOST="https://api-staging.pins.kr"
  EC2="${STAGING_EC2:-ec2-user@3.35.197.155}"   # staging IP 가변 → STAGING_EC2 로 덮어쓰기 가능
else
  API_URL="https://api.pins.kr/v1"; API_HOST="https://api.pins.kr"
  EC2="ec2-user@43.203.165.114"
fi
FK="AIzaSyBx002T-XCQuNOsUo0azC6-uQxejKz2EP0"
SSH_KEY="$HOME/WebProject2/match/spots-key.pem"
cd /Users/yongju/WebProject2/match/app

echo "=== E2E 로그인 ($ENV) — 디바이스: ${DEVICES[*]} ==="
pkill -f "flutter run" 2>/dev/null || true; sleep 4

# 홈그라운드(군산역) 핀 id — env별 1회 조회 (없으면 첫 핀)
GUNSAN=$(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2" "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && psql \"\$DB\" -tAc \"SELECT id FROM pins WHERE name LIKE '%군산역%' LIMIT 1\"" 2>/dev/null | tr -d '[:space:]')
[ -z "$GUNSAN" ] && GUNSAN=$(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2" "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && psql \"\$DB\" -tAc \"SELECT id FROM pins ORDER BY id LIMIT 1\"" 2>/dev/null | tr -d '[:space:]')
echo "홈그라운드 핀(군산역): $GUNSAN"

declare -a DU DN
i=0
for NAME in "${DEVICES[@]}"; do
  UDID=$(xcrun simctl list devices | grep -E "^[[:space:]]+$NAME \(" | grep -oE '[A-F0-9-]{36}' | head -1)
  [ -z "$UDID" ] && { echo "[$NAME] 미부팅 skip"; continue; }
  TS=$(date +%s)$i; EMAIL="e2e_${ENV}_${TS}@spots.test"
  IDT=$(curl -sf "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$FK" -H "Content-Type: application/json" -d "{\"email\":\"$EMAIL\",\"password\":\"test123456\",\"returnSecureToken\":true}" | jq -r '.idToken')
  REG=$(curl -sf -X POST "$API_URL/auth/firebase/signup" -H "Content-Type: application/json" -d "{\"idToken\":\"$IDT\",\"agreedTerms\":true}")
  TOKEN=$(echo "$REG" | jq -r '.data.accessToken'); REFRESH=$(echo "$REG" | jq -r '.data.refreshToken'); ID=$(echo "$REG" | jq -r '.data.user.id')
  [ -z "$ID" -o "$ID" = "null" ] && { echo "[$NAME] signup 실패: $REG"; continue; }
  # 스포츠/위치 API 를 먼저 호출한다 (서버가 setup_step 을 갱신할 수 있으므로).
  curl -sf -X POST "$API_URL/sports-profiles" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"sportType\":\"GOLF\",\"displayName\":\"E2E\",\"gHandicap\":30.0}" >/dev/null 2>&1 || true
  curl -sf -X POST "$API_URL/users/me/location" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"latitude":37.5665,"longitude":126.978,"address":"서울특별시 중구","matchRadiusKm":50}' >/dev/null 2>&1 || true
  # 홈그라운드 설정 — ⚠️ getFavoritePins 는 pin_activities 기준이므로 반드시 API 로 등록해야 한다
  # (users.favorite_pin_id 만 SQL 로 바꾸면 GET /pins/favorite 가 null → 핀 선택 화면으로 빠짐)
  curl -sf -X POST "$API_URL/pins/favorite" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"pinId\":\"$GUNSAN\"}" >/dev/null 2>&1 || true
  # ⚠️ SQL 은 반드시 마지막 — 본인인증 우회 + setup_step=4 최종 고정 (위 API 들이 setup_step 을 되돌리지 못하게)
  ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2" "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && psql \"\$DB\" -c \"UPDATE users SET is_verified=true, setup_step=4, gender='MALE', birth_date='1990-01-01', di='E2E_DI_${TS}', real_name='E2E', phone_number='010'||lpad(floor(random()*99999999)::text,8,'0'), favorite_pin_id='$GUNSAN' WHERE id='$ID';\"" >/dev/null 2>&1
  echo "[$NAME] $EMAIL id=$ID UDID=$UDID"
  flutter run --dart-define=TEST_MODE=true --dart-define=API_HOST="$API_HOST" \
    --dart-define=TEST_ACCESS_TOKEN="$TOKEN" --dart-define=TEST_REFRESH_TOKEN="$REFRESH" --dart-define=TEST_USER_ID="$ID" \
    -d "$UDID" > "/tmp/e2e_${ENV}_${NAME}.log" 2>&1 &
  DU+=("$UDID"); DN+=("$NAME")
  # 이 디바이스의 빌드+launch 가 끝날 때까지 대기한 뒤 다음 디바이스로 넘어간다.
  # (flutter run 4개를 동시에 빌드하면 .dart_tool 경합으로 죽으므로 순차 빌드)
  n=0; until grep -qa "Flutter run key\|Lost connection\|Error connecting" "/tmp/e2e_${ENV}_${NAME}.log" 2>/dev/null || [ $n -ge 180 ]; do sleep 2; n=$((n+1)); done
  i=$((i+1))
done

echo "=== flutter run 시작됨 — 홈 진입 대기 ==="
sleep 30
for idx in "${!DU[@]}"; do
  xcrun simctl io "${DU[$idx]}" screenshot "/tmp/e2e_${ENV}_${DN[$idx]}.png" 2>/dev/null && echo "${DN[$idx]} 캡처: /tmp/e2e_${ENV}_${DN[$idx]}.png"
done
echo "=== 완료 — 로그인된 앱 대기 중 (flutter run 유지, q 로 종료) ==="
wait
