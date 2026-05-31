#!/bin/bash
# match4 공용 라이브러리 — 유저 셋업 / 코디네이션 명령 / 매칭 폴링 / DB 리셋 / 정리
# run_match4_scenarios.sh 에서 source 하여 사용. (bash 3.2 호환 — 연관배열 미사용)

API_URL="${API_URL:-https://api-staging.pins.kr/v1}"
FB_KEY="${FB_KEY:-AIzaSyBx002T-XCQuNOsUo0azC6-uQxejKz2EP0}"
SSH_KEY="${SSH_KEY:-$HOME/WebProject2/match/spots-key.pem}"
EC2="${STAGING_EC2:-ec2-user@3.35.197.155}"
COORD="${COORD:-http://127.0.0.1:9998}"
SPORT="${SPORT:-GOLF}"
PASSWORD="test123456"
ROLES="A B C D"

PASS=0; FAILED=0
ok()   { echo "    ✅ $1"; PASS=$((PASS+1)); }
bad()  { echo "    ❌ $1"; FAILED=$((FAILED+1)); }
FAIL() { echo "❌ FATAL: $1"; exit 1; }
jget() { python3 -c "import sys,json
try:
    d=json.load(sys.stdin)
    print($1)
except Exception:
    print('')" 2>/dev/null; }

# ── DB (staging psql, tuples-only) ──────────────────────────────────────
db() {
  ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2" \
    "cd spots-server && set -a && source .env && set +a && DB=\$(echo \"\$DATABASE_URL\" | cut -d'?' -f1) && psql \"\$DB\" -t -A -c \"$1\""
}

# ── 역할별 토큰/ID 간접참조 ──────────────────────────────────────────────
role_token()   { local v="TOKEN_$1";   echo "${!v}"; }
role_id()      { local v="ID_$1";      echo "${!v}"; }
role_refresh() { local v="REFRESH_$1"; echo "${!v}"; }

# ── 1) Firebase 가입 + 서버 등록 ─────────────────────────────────────────
reg() {
  local email="$1" fb idt out attempt
  for attempt in 1 2 3 4; do
    fb=$(curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$FB_KEY" \
      -H "Content-Type: application/json" \
      -d "{\"email\":\"$email\",\"password\":\"$PASSWORD\",\"returnSecureToken\":true}")
    idt=$(echo "$fb" | jget "d.get('idToken','')")
    if [ -n "$idt" ]; then
      out=$(curl -sf -X POST "$API_URL/auth/firebase/signup" -H "Content-Type: application/json" \
        -d "{\"idToken\":\"$idt\",\"agreedTerms\":true}")
      if [ -n "$out" ]; then echo "$out"; return 0; fi
    fi
    sleep 3
  done
  return 1
}

# 4명 가입 + 본인인증 우회 + 프로필/위치/핀. TOKEN_<R> / REFRESH_<R> / ID_<R> 설정.
setup_all() {
  local ts="$1" r rl email regj
  for r in $ROLES; do
    rl=$(echo "$r" | tr 'A-Z' 'a-z')
    email="m4_${rl}_${ts}@test.com"
    regj=$(reg "$email") || FAIL "$r 가입"
    eval "TOKEN_$r='$(echo "$regj" | jget "d['data']['accessToken']")'"
    eval "REFRESH_$r='$(echo "$regj" | jget "d['data']['refreshToken']")'"
    eval "ID_$r='$(echo "$regj" | jget "d['data']['user']['id']")'"
    [ -z "$(role_token "$r")" ] && FAIL "$r 토큰"
  done
  IDS_SQL="'$(role_id A)','$(role_id B)','$(role_id C)','$(role_id D)'"
  echo "[setup] A=$(role_id A) B=$(role_id B) C=$(role_id C) D=$(role_id D)"

  # 본인인증 우회 (4명 일괄)
  db "UPDATE users SET is_verified=true, di='DEV_'||id::text, setup_step=4, gender='MALE', birth_date='1990-01-01' WHERE id IN ($IDS_SQL);" >/dev/null 2>&1 || FAIL "본인인증 우회"

  # 닉네임 / 스포츠 / 위치
  local i=0 tok
  for r in $ROLES; do
    i=$((i+1)); tok=$(role_token "$r")
    curl -sf -X PATCH "$API_URL/users/me" -H "Authorization: Bearer $tok" \
      -H "Content-Type: application/json" -d "{\"nickname\":\"M4${r}_${ts}\"}" >/dev/null || FAIL "$r 닉네임"
    curl -sf -X POST "$API_URL/sports-profiles" -H "Authorization: Bearer $tok" \
      -H "Content-Type: application/json" -d "{\"sportType\":\"$SPORT\",\"displayName\":\"M4$r\",\"gHandicap\":30.0}" >/dev/null || FAIL "$r 프로필"
    curl -sf -X POST "$API_URL/users/me/location" -H "Authorization: Bearer $tok" \
      -H "Content-Type: application/json" -d '{"latitude":37.5665,"longitude":126.978,"address":"서울 중구","matchRadiusKm":50}' >/dev/null || FAIL "$r 위치"
  done

  # 공통 핀
  PIN_ID=$(curl -sf "$API_URL/pins/all" -H "Authorization: Bearer $(role_token A)" \
    | jget "(lambda r:(r if isinstance(r,list) else r.get('pins',[]))[0]['id'])(d.get('data'))")
  [ -z "$PIN_ID" ] && FAIL "핀 조회"
  for r in $ROLES; do
    curl -sf -X POST "$API_URL/pins/favorite" -H "Authorization: Bearer $(role_token "$r")" \
      -H "Content-Type: application/json" -d "{\"pinId\":\"$PIN_ID\"}" >/dev/null || FAIL "$r 핀"
  done
  echo "[setup] 닉네임/프로필/위치/핀 완료 (pin=$PIN_ID)"
}

# ── 2) 코디네이션 명령 ──────────────────────────────────────────────────
cset() { # role cmd [label] — 명령 발행, CMDSEQ_<role> 갱신
  local r=$1 cmd=$2 label="${3:-}" seq
  seq=$(curl -s -X POST "$COORD/set?role=$r&cmd=$cmd&label=$label" | jget "d.get('seq',0)")
  eval "CMDSEQ_$r=${seq:-0}"
}
cwait() { # role [timeout_s] — 해당 role 의 마지막 명령 완료 대기
  local r=$1 to="${2:-150}" v="CMDSEQ_$1" want n=0 res acked status
  want="${!v}"
  while [ "$n" -lt $((to*2)) ]; do
    res=$(curl -s "$COORD/ackstatus?role=$r")
    acked=$(echo "$res" | jget "d.get('acked',0)")
    status=$(echo "$res" | jget "d.get('status','')")
    if [ "${acked:-0}" -ge "${want:-1}" ] 2>/dev/null; then
      [ "$status" = "ok" ] && return 0
      echo "    ⚠ $r cmd#$want status=$status"; return 1
    fi
    sleep 0.5; n=$((n+1))
  done
  echo "    ⚠ $r cmd#$want 타임아웃(${to}s)"; return 1
}
cdo() { # role cmd [label] — 발행 + 완료 대기
  cset "$1" "$2" "${3:-}"; cwait "$1"
}
# 여러 role 에 동시 발행 후 일괄 대기 — "A:ACCEPT:lbl B:ACCEPT:lbl"
cdo_par() {
  local spec r cmd label
  for spec in "$@"; do
    r="${spec%%:*}"; cmd="${spec#*:}"; label="${cmd#*:}"; cmd="${cmd%%:*}"
    [ "$label" = "$cmd" ] && label=""
    cset "$r" "$cmd" "$label"
  done
  local rc=0
  for spec in "$@"; do r="${spec%%:*}"; cwait "$r" || rc=1; done
  return $rc
}

# ── 3) 매칭 폴링 ────────────────────────────────────────────────────────
wait_match() { # role [timeout_s] → echoes matchId (PENDING_ACCEPT)
  local r=$1 to="${2:-45}" tok n=0 mid
  tok=$(role_token "$r")
  while [ "$n" -lt "$to" ]; do
    mid=$(curl -sf "$API_URL/matches" -H "Authorization: Bearer $tok" \
      | jget "([x for x in d.get('data',[]) if x.get('status')=='PENDING_ACCEPT'] or [{}])[0].get('id','')")
    [ -n "$mid" ] && { echo "$mid"; return 0; }
    sleep 1; n=$((n+1))
  done
  return 1
}
match_status() { # matchId role → echoes status
  local mid=$1 tok; tok=$(role_token "$2")
  curl -sf "$API_URL/matches/$mid" -H "Authorization: Bearer $tok" | jget "d.get('data',{}).get('status','')"
}

# ── 4) DB 리셋 (시나리오 사이) ──────────────────────────────────────────
# del_matches: 4명의 매칭/요청/수락/게임/메시지 삭제 (recent/rejection 보존)
# FK 순서 주의: auto_match_offers·게임결과 자식 테이블을 matches/games 보다 먼저 지운다.
# (auto_match_offers 가 match_id/request_id 로 FK 참조 → 안 지우면 matches 삭제가 조용히 실패)
del_matches() {
  local SP="(SELECT id FROM sports_profiles WHERE user_id IN ($IDS_SQL))"
  local MA="(SELECT id FROM matches WHERE requester_profile_id IN $SP OR opponent_profile_id IN $SP)"
  local GA="(SELECT id FROM games WHERE match_id IN $MA)"
  db "
DELETE FROM auto_match_offers WHERE candidate_profile_id IN $SP OR match_id IN $MA OR request_id IN (SELECT id FROM match_requests WHERE requester_id IN ($IDS_SQL));
DELETE FROM result_confirmations WHERE game_id IN $GA;
DELETE FROM game_result_proofs WHERE game_id IN $GA;
DELETE FROM score_histories WHERE sports_profile_id IN $SP;
DELETE FROM match_acceptances WHERE match_id IN $MA;
DELETE FROM games WHERE match_id IN $MA;
DELETE FROM messages WHERE chat_room_id IN (SELECT chat_room_id FROM matches WHERE requester_profile_id IN $SP OR opponent_profile_id IN $SP);
DELETE FROM matches WHERE requester_profile_id IN $SP OR opponent_profile_id IN $SP;
DELETE FROM match_requests WHERE requester_id IN ($IDS_SQL);
" >/dev/null 2>&1
}
clear_recent() { # [ids_sql] — recent_opponent_ids / streak 초기화
  local ids="${1:-$IDS_SQL}"
  db "UPDATE sports_profiles SET recent_opponent_ids='{}', loss_streak=0, win_streak=0 WHERE user_id IN ($ids);" >/dev/null 2>&1
}
clear_reject() { # rejection_count / cooldown 초기화
  db "UPDATE users SET rejection_count=0, rejection_cooldown_until=NULL WHERE id IN ($IDS_SQL);" >/dev/null 2>&1
}
reset_users() { del_matches; clear_recent; clear_reject; }

# ── 5) 정리 ─────────────────────────────────────────────────────────────
cleanup_all() {
  echo "[cleanup] 테스트 유저 삭제"
  local SP="(SELECT id FROM sports_profiles WHERE user_id IN ($IDS_SQL))"
  local MA="(SELECT id FROM matches WHERE requester_profile_id IN $SP OR opponent_profile_id IN $SP)"
  local GA="(SELECT id FROM games WHERE match_id IN $MA)"
  db "
DELETE FROM auto_match_offers WHERE candidate_profile_id IN $SP OR match_id IN $MA OR request_id IN (SELECT id FROM match_requests WHERE requester_id IN ($IDS_SQL));
DELETE FROM result_confirmations WHERE game_id IN $GA;
DELETE FROM game_result_proofs WHERE game_id IN $GA;
DELETE FROM match_acceptances WHERE user_id IN ($IDS_SQL) OR match_id IN $MA;
DELETE FROM messages WHERE sender_id IN ($IDS_SQL) OR chat_room_id IN (SELECT chat_room_id FROM matches WHERE requester_profile_id IN $SP OR opponent_profile_id IN $SP);
DELETE FROM score_histories WHERE sports_profile_id IN $SP;
DELETE FROM games WHERE match_id IN $MA;
DELETE FROM matches WHERE requester_profile_id IN $SP OR opponent_profile_id IN $SP;
DELETE FROM match_requests WHERE requester_id IN ($IDS_SQL);
DELETE FROM pin_activities WHERE user_id IN ($IDS_SQL);
DELETE FROM ranking_entries WHERE sports_profile_id IN $SP;
DELETE FROM sports_profiles WHERE user_id IN ($IDS_SQL);
DELETE FROM user_locations WHERE user_id IN ($IDS_SQL);
DELETE FROM social_accounts WHERE user_id IN ($IDS_SQL);
DELETE FROM notification_settings WHERE user_id IN ($IDS_SQL);
DELETE FROM device_tokens WHERE user_id IN ($IDS_SQL);
DELETE FROM app_version_check_logs WHERE user_id IN ($IDS_SQL);
DELETE FROM notifications WHERE user_id IN ($IDS_SQL);
DELETE FROM screen_view_logs WHERE user_id IN ($IDS_SQL);
DELETE FROM users WHERE id IN ($IDS_SQL);
" >/dev/null 2>&1 || echo "    (cleanup 일부 실패 — 무시)"
}

# ── 6) 매칭 상대 조회 (DB 기반 검증) ────────────────────────────────────
opponent_of() { # role → echoes 상대 user_id (활성 매칭 기준), 없으면 빈값
  local id; id=$(role_id "$1")
  db "
SELECT CASE WHEN rp.user_id='$id' THEN op.user_id ELSE rp.user_id END
FROM matches m
JOIN sports_profiles rp ON rp.id=m.requester_profile_id
JOIN sports_profiles op ON op.id=m.opponent_profile_id
WHERE m.status IN ('PENDING_ACCEPT','CHAT','CONFIRMED')
  AND ('$id' IN (rp.user_id, op.user_id))
ORDER BY m.created_at DESC LIMIT 1;" 2>/dev/null | head -1
}
role_of_id() { # user_id → echoes role letter
  local uid="$1" r
  for r in $ROLES; do [ "$(role_id "$r")" = "$uid" ] && { echo "$r"; return; }; done
}
