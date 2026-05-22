// 매칭 수락 타임아웃 E2E — staging 대상, 시뮬레이터 불필요
//
// 검증: 매칭 성사 후 A 만 수락, B 는 미응답 → 수락 타임아웃 시
//  - 미응답자(B) 의 매칭 요청 → CANCELLED (대기열에서 제거)
//  - 수락자(A) 의 매칭 요청 → WAITING (계속 매칭 대기)
//
// 실행: cd app && dart run tool/accept_timeout_e2e.dart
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
  print('=== 매칭 수락 타임아웃 E2E (staging) ${DateTime.now()} ===');
  final ts = DateTime.now().millisecondsSinceEpoch;

  // [1] 등록
  final a = await reg('acc_a_$ts@test.com');
  final b = await reg('acc_b_$ts@test.com');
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
    [tokenA, 'AccA'],
    [tokenB, 'AccB']
  ]) {
    await dio.patch('$apiUrl/users/me',
        data: {'nickname': '${e[1]}${ts % 100000}'}, options: auth(e[0]));
    await dio.post('$apiUrl/sports-profiles',
        data: {'sportType': 'GOLF', 'displayName': 'Acc', 'gHandicap': 30.0},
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

  // [4] 매칭 요청 → 성사
  final mr = {'sportType': 'GOLF', 'pinId': pinId, 'minOpponentScore': 100, 'maxOpponentScore': 3000};
  await dio.post('$apiUrl/matches/requests', data: mr, options: auth(tokenA));
  await dio.post('$apiUrl/matches/requests', data: mr, options: auth(tokenB));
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
  if (matchId == null) fail('매칭 성사 안 됨');
  ok('매칭 성사: $matchId');

  // [5] A 만 수락 (B 는 미응답)
  final accRes = await dio.post('$apiUrl/matches/$matchId/accept',
      data: {}, options: auth(tokenA));
  if (accRes.statusCode != 200 && accRes.statusCode != 201) {
    fail('A 수락 실패: ${accRes.statusCode} ${accRes.data}');
  }
  ok('A 수락 완료 — B 는 미응답 상태로 둠');

  // [6] 수락 타임아웃(staging ACCEPT_TIMEOUT_MS=15초) 대기
  print('  ... 수락 타임아웃 대기 (20초)');
  await Future.delayed(const Duration(seconds: 20));

  // [7] 양측 매칭 요청 상태 검증
  final statusA = await ssh(
      "SELECT status FROM match_requests WHERE requester_id='$idA' "
      "ORDER BY created_at DESC LIMIT 1;");
  final statusB = await ssh(
      "SELECT status FROM match_requests WHERE requester_id='$idB' "
      "ORDER BY created_at DESC LIMIT 1;");
  print('  A(수락) 매칭요청 status=$statusA / B(미응답) status=$statusB');

  if (statusB != 'CANCELLED') {
    fail('미응답자(B) 매칭 요청이 CANCELLED 아님 (실제: $statusB)');
  }
  ok('미응답자(B) 매칭 요청 CANCELLED — 대기열에서 제거됨');

  if (statusA != 'WAITING') {
    fail('수락자(A) 매칭 요청이 WAITING 아님 (실제: $statusA)');
  }
  ok('수락자(A) 매칭 요청 WAITING — 계속 매칭 대기');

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

  print('✅ 매칭 수락 타임아웃 E2E 전체 통과');
  exit(0);
}
