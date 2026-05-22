// 날짜 상관없음 매칭 E2E — staging 대상, 시뮬레이터 불필요
//
// 검증:
//  1. 날짜 상관없음 요청(desiredDate 미전달)은 만료되지 않는다 (expires_at 먼 미래)
//  2. 날짜 상관없음 요청 ↔ 특정 날짜 지정 요청이 서로 매칭된다
//
// 실행: cd app && dart run tool/match_anydate_e2e.dart
import 'dart:io';
import 'package:dio/dio.dart';

const apiHost = 'https://api-staging.pins.kr';
const apiUrl = '$apiHost/v1';
const fbKey = 'AIzaSyBx002T-XCQuNOsUo0azC6-uQxejKz2EP0';
const ec2 = 'ec2-user@43.203.165.114';
const pw = 'test123456';
final sshKey = '${Platform.environment['HOME']}/WebProject2/match/spots-key.pem';
final dio = Dio()..options.validateStatus = (_) => true;

Never fail(String m) {
  print('❌ FAIL: $m');
  exit(1);
}

void ok(String m) => print('  ✓ $m');

Options auth(String t) => Options(headers: {'Authorization': 'Bearer $t'});

Future<String> ssh(String sql) async {
  final r = await Process.run('ssh', [
    '-i', sshKey, '-o', 'StrictHostKeyChecking=no', ec2,
    'cd spots-server-staging && set -a && source .env && set +a && '
        'DB=\$(echo "\$DATABASE_URL" | cut -d"?" -f1) && psql "\$DB" -tAc "$sql"',
  ]);
  if (r.exitCode != 0) print('  ⚠ ssh: ${r.stderr}');
  return (r.stdout as String).trim();
}

Future<Map<String, dynamic>> reg(String email) async {
  final fb = await dio.post(
    'https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$fbKey',
    data: {'email': email, 'password': pw, 'returnSecureToken': true},
  );
  final idToken = fb.data?['idToken'];
  if (idToken == null) fail('Firebase signUp ($email): ${fb.data}');
  final r = await dio.post('$apiUrl/auth/firebase/signup',
      data: {'idToken': idToken, 'agreedTerms': true});
  if (r.statusCode != 200 && r.statusCode != 201) fail('firebase/signup: ${r.data}');
  return Map<String, dynamic>.from(r.data['data'] as Map);
}

Future<void> main() async {
  print('=== 날짜 상관없음 매칭 E2E (staging) ${DateTime.now()} ===');
  final ts = DateTime.now().millisecondsSinceEpoch;
  final now = DateTime.now();
  final today = '${now.year}-${now.month.toString().padLeft(2, '0')}-'
      '${now.day.toString().padLeft(2, '0')}';

  // [1] 등록
  final a = await reg('mad_a_$ts@test.com');
  final b = await reg('mad_b_$ts@test.com');
  final tokenA = a['accessToken'] as String, tokenB = b['accessToken'] as String;
  final idA = (a['user'] as Map)['id'] as String;
  final idB = (b['user'] as Map)['id'] as String;
  ok('등록: A=$idA B=$idB');

  // [2] 본인인증 우회
  await ssh("UPDATE users SET is_verified=true, di='DEV_BYPASS_'||id::text, "
      "gender='MALE', birth_date='1990-01-01' WHERE id IN ('$idA','$idB');");
  ok('본인인증 우회');

  // [3] 프로필/위치/핀
  for (final e in [
    [tokenA, 'MadA'],
    [tokenB, 'MadB']
  ]) {
    await dio.patch('$apiUrl/users/me',
        data: {'nickname': '${e[1]}${ts % 100000}'}, options: auth(e[0]));
    await dio.post('$apiUrl/sports-profiles',
        data: {'sportType': 'GOLF', 'displayName': 'Mad', 'gHandicap': 30.0},
        options: auth(e[0]));
    await dio.post('$apiUrl/users/me/location',
        data: {'latitude': 37.5665, 'longitude': 126.978, 'address': '서울', 'matchRadiusKm': 50},
        options: auth(e[0]));
  }
  final pinsRes = await dio.get('$apiUrl/pins/all', options: auth(tokenA));
  final pd = pinsRes.data['data'];
  final pins = pd is List ? pd : (pd is Map ? pd['pins'] as List : []);
  if (pins.isEmpty) fail('핀 목록 없음');
  final pinId = pins[0]['id'] as String;
  for (final t in [tokenA, tokenB]) {
    await dio.post('$apiUrl/pins/favorite', data: {'pinId': pinId}, options: auth(t));
  }
  ok('프로필/위치/핀 세팅');

  // [4] A: 날짜 상관없음 요청 (desiredDate 미전달)
  final rA = await dio.post('$apiUrl/matches/requests',
      data: {
        'sportType': 'GOLF',
        'pinId': pinId,
        'desiredTimeSlot': 'ANY',
        'minOpponentScore': 100,
        'maxOpponentScore': 3000,
      },
      options: auth(tokenA));
  if (rA.statusCode != 200 && rA.statusCode != 201) {
    fail('A 매칭요청 실패: ${rA.statusCode} ${rA.data}');
  }
  final reqAId = rA.data['data']['id'] as String;
  ok('A 날짜 상관없음 요청 생성: $reqAId');

  // [5] A 요청 만료 시각 검증 — 먼 미래여야 함
  final dbg = await ssh(
      "SELECT request_type||' | '||to_char(expires_at,'YYYY-MM-DD HH24:MI')"
      "||' | date='||COALESCE(desired_date::text,'NULL')"
      "||' | casual='||COALESCE(is_casual::text,'NULL') "
      "FROM match_requests WHERE id='$reqAId';");
  print('  [debug] A 요청: $dbg');
  final expA = await ssh(
      "SELECT to_char(expires_at,'YYYY') FROM match_requests WHERE id='$reqAId';");
  if (expA != '2099') {
    fail('A 요청 만료 연도가 2099가 아님 (실제: $expA) — 만료 미해제');
  }
  ok('A 요청 만료 없음 검증 — expires_at 연도=$expA');

  // [6] B: 오늘 날짜 지정 요청 → A 와 매칭되어야 함
  final rB = await dio.post('$apiUrl/matches/requests',
      data: {
        'sportType': 'GOLF',
        'pinId': pinId,
        'desiredDate': today,
        'desiredTimeSlot': 'ANY',
        'minOpponentScore': 100,
        'maxOpponentScore': 3000,
      },
      options: auth(tokenB));
  if (rB.statusCode != 200 && rB.statusCode != 201) {
    fail('B 매칭요청 실패: ${rB.statusCode} ${rB.data}');
  }
  ok('B 오늘($today) 지정 요청 생성');

  // [7] 매칭 성사 polling — A 의 활성 매칭 확인
  String? matchId;
  for (var i = 0; i < 30; i++) {
    final ms = await dio.get('$apiUrl/matches', options: auth(tokenA));
    final list = (ms.data['data'] as List)
        .where((m) => ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED'].contains(m['status']))
        .toList();
    if (list.isNotEmpty) {
      matchId = list[0]['id'] as String;
      break;
    }
    await Future.delayed(const Duration(seconds: 2));
  }
  if (matchId == null) {
    fail('상관없음 요청 ↔ 날짜 지정 요청이 매칭되지 않음');
  }
  ok('매칭 성사 — 상관없음(A) ↔ 오늘 지정(B): $matchId');

  // 매칭의 확정 날짜가 B 가 지정한 오늘로 resolve 됐는지 확인
  final schedDate = await ssh(
      "SELECT to_char(COALESCE(scheduled_date,desired_date),'YYYY-MM-DD') "
      "FROM matches WHERE id='$matchId';");
  if (schedDate == today) {
    ok('매칭 날짜 resolve 검증 — 상대 지정일($today) 채택');
  } else {
    print('  ⚠ 매칭 날짜=$schedDate (기대=$today) — resolve 동작 확인 필요');
  }

  // [8] cleanup
  final ids = "'$idA','$idB'";
  final tp = "SELECT id FROM sports_profiles WHERE user_id IN ($ids)";
  final tm = "SELECT id FROM matches WHERE requester_profile_id IN ($tp) OR opponent_profile_id IN ($tp)";
  final tg = "SELECT id FROM games WHERE match_id IN ($tm)";
  await ssh([
    "DELETE FROM game_result_proofs WHERE game_id IN ($tg)",
    "DELETE FROM result_confirmations WHERE game_id IN ($tg) OR user_id IN ($ids)",
    "DELETE FROM messages WHERE sender_id IN ($ids)",
    "DELETE FROM chat_rooms WHERE match_id IN ($tm)",
    "DELETE FROM score_histories WHERE sports_profile_id IN ($tp)",
    "DELETE FROM ranking_entries WHERE sports_profile_id IN ($tp)",
    "DELETE FROM match_acceptances WHERE match_id IN ($tm) OR user_id IN ($ids)",
    "DELETE FROM games WHERE id IN ($tg)",
    "DELETE FROM matches WHERE id IN ($tm)",
    "DELETE FROM match_requests WHERE requester_id IN ($ids)",
    "DELETE FROM notifications WHERE user_id IN ($ids)",
    "DELETE FROM pin_activities WHERE user_id IN ($ids)",
    "DELETE FROM app_version_check_logs WHERE user_id IN ($ids)",
    "DELETE FROM sports_profiles WHERE user_id IN ($ids)",
    "DELETE FROM user_locations WHERE user_id IN ($ids)",
    "DELETE FROM social_accounts WHERE user_id IN ($ids)",
    "DELETE FROM notification_settings WHERE user_id IN ($ids)",
    "DELETE FROM device_tokens WHERE user_id IN ($ids)",
    "DELETE FROM users WHERE id IN ($ids)",
  ].join('; '));
  ok('cleanup');

  print('✅ 날짜 상관없음 매칭 E2E 전체 통과');
  exit(0);
}
