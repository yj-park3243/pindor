// 핀 매칭 요청 푸시 알림 E2E — staging 대상, 시뮬레이터 불필요
//
// 검증:
//  1. 핀을 즐겨찾기한 유저(C)는, 그 핀에 매칭 요청이 올라오면 PIN_MATCH_REQUEST 알림 수신
//  2. 핀당 4시간 1회 제한 — 같은 핀에 또 매칭 요청이 와도 추가 푸시 없음
//
// 실행: cd app && dart run tool/pin_match_push_e2e.dart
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

Future<void> setup(String token, String nick, int ts) async {
  await dio.patch('$apiUrl/users/me',
      data: {'nickname': '$nick${ts % 100000}'}, options: auth(token));
  await dio.post('$apiUrl/sports-profiles',
      data: {'sportType': 'GOLF', 'displayName': 'Pmp', 'gHandicap': 30.0},
      options: auth(token));
  await dio.post('$apiUrl/users/me/location',
      data: {'latitude': 37.5665, 'longitude': 126.978, 'address': '서울', 'matchRadiusKm': 50},
      options: auth(token));
}

Future<void> main() async {
  print('=== 핀 매칭 푸시 E2E (staging) ${DateTime.now()} ===');
  final ts = DateTime.now().millisecondsSinceEpoch;

  // [1] 등록 — A(요청자), C(핀 즐겨찾기 유저), D(rate limit 검증용 2차 요청자)
  final a = await reg('pmp_a_$ts@test.com');
  final c = await reg('pmp_c_$ts@test.com');
  final d = await reg('pmp_d_$ts@test.com');
  final tokenA = a['accessToken'] as String;
  final tokenC = c['accessToken'] as String;
  final tokenD = d['accessToken'] as String;
  final idA = (a['user'] as Map)['id'] as String;
  final idC = (c['user'] as Map)['id'] as String;
  final idD = (d['user'] as Map)['id'] as String;
  ok('등록: A=$idA C=$idC D=$idD');

  // [2] 본인인증 우회
  await ssh("UPDATE users SET is_verified=true, di='DEV_BYPASS_'||id::text, "
      "gender='MALE', birth_date='1990-01-01' WHERE id IN ('$idA','$idC','$idD');");
  ok('본인인증 우회');

  // [3] 프로필/위치
  await setup(tokenA, 'PmpA', ts);
  await setup(tokenC, 'PmpC', ts);
  await setup(tokenD, 'PmpD', ts);
  ok('프로필/위치 세팅');

  // [4] 핀 선택 — C 는 핀X 를 홈그라운드로 등록, D 는 홈그라운드 미설정
  final pinsRes = await dio.get('$apiUrl/pins/all', options: auth(tokenA));
  final pd = pinsRes.data['data'];
  final pins = pd is List ? pd : (pd is Map ? pd['pins'] as List : []);
  if (pins.isEmpty) fail('핀 목록 없음');
  final pinId = pins[0]['id'] as String; // 핀X — A 가 매칭 올릴 핀
  await dio.post('$apiUrl/pins/favorite', data: {'pinId': pinId}, options: auth(tokenC));
  // D 는 홈그라운드를 설정하지 않음 (favorite_pin_id NULL — 알림 대상 아님)
  ok('C → 핀X 홈그라운드 / D → 홈그라운드 미설정');

  // 이전 실행에서 cleanup 누락으로 남은 rate limit 키 제거
  final delRes = await Process.run('ssh', [
    '-i', sshKey, '-o', 'StrictHostKeyChecking=no', ec2,
    'redis6-cli -n 1 DEL pin_match_push:$pinId',
  ]);
  print('  rate키 삭제: ${(delRes.stdout as String).trim()}');

  // [5] A 가 핀X 에 매칭 요청 → 핀X 홈그라운드 유저(C)만 알림, D 는 받지 않아야 함
  final mr = {'sportType': 'GOLF', 'pinId': pinId, 'minOpponentScore': 100, 'maxOpponentScore': 3000};
  final rA = await dio.post('$apiUrl/matches/requests', data: mr, options: auth(tokenA));
  if (rA.statusCode != 200 && rA.statusCode != 201) {
    fail('A 매칭요청 실패: ${rA.statusCode} ${rA.data}');
  }
  await Future.delayed(const Duration(seconds: 4));

  final cntC1 = await ssh(
      "SELECT count(*) FROM notifications WHERE user_id='$idC' AND type='PIN_MATCH_REQUEST';");
  if (cntC1 != '1') {
    fail('핀X 홈그라운드 유저(C) 가 PIN_MATCH_REQUEST 미수신 (count=$cntC1)');
  }
  ok('대상 검증 — 핀X 홈그라운드 유저(C) 알림 1건 수신');

  final cntD = await ssh(
      "SELECT count(*) FROM notifications WHERE user_id='$idD' AND type='PIN_MATCH_REQUEST';");
  if (cntD != '0') {
    fail('핀X 홈그라운드가 아닌 유저(D) 가 잘못 알림 수신 (count=$cntD)');
  }
  ok('대상 검증 — 핀X 홈그라운드가 아닌 유저(D) 는 알림 미수신');

  // [6] A 가 핀X 에 또 매칭 요청 가능하도록 기존 요청 취소 후 재요청 → 4시간 제한 확인
  final reqId = rA.data['data']['id'] as String;
  await ssh("UPDATE match_requests SET status='CANCELLED' WHERE id='$reqId';");
  final rA2 = await dio.post('$apiUrl/matches/requests', data: mr, options: auth(tokenA));
  if (rA2.statusCode != 200 && rA2.statusCode != 201) {
    fail('A 2차 매칭요청 실패: ${rA2.statusCode} ${rA2.data}');
  }
  await Future.delayed(const Duration(seconds: 4));

  final cntC2 = await ssh(
      "SELECT count(*) FROM notifications WHERE user_id='$idC' AND type='PIN_MATCH_REQUEST';");
  if (cntC2 != '1') {
    fail('핀당 4시간 1회 제한 실패 — 추가 푸시 발생 (count=$cntC2)');
  }
  ok('4시간 1회 제한 검증 — 2차 요청에도 C 알림 1건 유지');

  // [7] cleanup
  final ids = "'$idA','$idC','$idD'";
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
  // Redis rate limit 키 정리 (다음 테스트 영향 방지)
  await Process.run('ssh', [
    '-i', sshKey, '-o', 'StrictHostKeyChecking=no', ec2,
    'redis6-cli -n 1 DEL pin_match_push:$pinId',
  ]);
  ok('cleanup');

  print('✅ 핀 매칭 푸시 E2E 전체 통과');
  exit(0);
}
