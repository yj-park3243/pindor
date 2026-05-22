// 소켓 채팅 E2E — staging 대상, 시뮬레이터 불필요 (순수 Dart 소켓 클라이언트)
//
// 검증:
//  1. 채팅 씹힘 — A가 메시지 5개 연속 전송 → B가 5개 전부 수신하는가
//  2. 결과 알림 — A가 경기 결과 제출 → B가 GAME_RESULT_SUBMITTED 알림 수신하는가
//
// 실행: cd app && dart run tool/socket_chat_e2e.dart
import 'dart:async';
import 'dart:io';
import 'package:dio/dio.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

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

Future<void> ssh(String sql) async {
  final r = await Process.run('ssh', [
    '-i', sshKey, '-o', 'StrictHostKeyChecking=no', ec2,
    'cd spots-server-staging && set -a && source .env && set +a && '
        'DB=\$(echo "\$DATABASE_URL" | cut -d"?" -f1) && psql "\$DB" -c "$sql"',
  ]);
  if (r.exitCode != 0) print('  ⚠ ssh: ${r.stderr}');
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
  print('=== 소켓 채팅 E2E (staging) ${DateTime.now()} ===');
  final ts = DateTime.now().millisecondsSinceEpoch;

  // [1] 등록
  final a = await reg('skt_a_$ts@test.com');
  final b = await reg('skt_b_$ts@test.com');
  final tokenA = a['accessToken'] as String, tokenB = b['accessToken'] as String;
  final idA = (a['user'] as Map)['id'] as String;
  final idB = (b['user'] as Map)['id'] as String;
  ok('등록: A=$idA B=$idB');

  // [2] 본인인증 우회 (staging 은 setup_step 컬럼 없음 — 제외)
  await ssh("UPDATE users SET is_verified=true, di='DEV_BYPASS_'||id::text, "
      "gender='MALE', birth_date='1990-01-01' WHERE id IN ('$idA','$idB');");
  ok('본인인증 우회');

  // [3] 닉네임/스포츠/위치
  for (final e in [
    [tokenA, 'SktA'],
    [tokenB, 'SktB']
  ]) {
    await dio.patch('$apiUrl/users/me',
        data: {'nickname': '${e[1]}${ts % 100000}'}, options: auth(e[0]));
    await dio.post('$apiUrl/sports-profiles',
        data: {'sportType': 'GOLF', 'displayName': 'Skt', 'gHandicap': 30.0},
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

  // [4] 매칭 → 수락 → 채팅방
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
  await dio.post('$apiUrl/matches/$matchId/accept', data: {}, options: auth(tokenA));
  await dio.post('$apiUrl/matches/$matchId/accept', data: {}, options: auth(tokenB));
  String? roomId, gameId;
  for (var i = 0; i < 30; i++) {
    final d = await dio.get('$apiUrl/matches/$matchId', options: auth(tokenA));
    roomId = d.data['data']['chatRoomId'] as String?;
    gameId = d.data['data']['gameId'] as String?;
    if (roomId != null) break;
    await Future.delayed(const Duration(seconds: 2));
  }
  if (roomId == null) fail('채팅방 생성 안 됨');
  ok('매칭 성사 + 채팅방: $roomId');

  // [5] 소켓 A/B 연결
  io.Socket mkSocket(String token) => io.io(
        apiHost,
        io.OptionBuilder()
            .setTransports(['websocket'])
            .setPath('/ws')
            .setAuth({'token': token})
            .enableForceNew() // A/B 가 같은 물리 connection 을 공유하지 않도록
            .disableAutoConnect()
            .build(),
      );
  final sa = mkSocket(tokenA), sb = mkSocket(tokenB);
  final recvB = <String>[];
  final recvA = <String>[];
  final notifB = <String>[];
  sa.on('NEW_MESSAGE', (d) {
    if (d['roomId'] == roomId) recvA.add(d['content']?.toString() ?? '');
  });
  sb.on('NEW_MESSAGE', (d) {
    if (d['roomId'] == roomId) recvB.add(d['content']?.toString() ?? '');
  });
  sb.on('notification', (d) => notifB.add(d['type']?.toString() ?? ''));
  final caConn = Completer<void>(), cbConn = Completer<void>();
  sa.onConnect((_) => caConn.isCompleted ? null : caConn.complete());
  sb.onConnect((_) => cbConn.isCompleted ? null : cbConn.complete());
  sa.connect();
  sb.connect();
  await Future.wait([caConn.future, cbConn.future])
      .timeout(const Duration(seconds: 15), onTimeout: () => fail('소켓 연결 실패'));
  ok('소켓 A/B 연결');
  sa.emit('JOIN_ROOM', {'roomId': roomId});
  sb.emit('JOIN_ROOM', {'roomId': roomId});
  await Future.delayed(const Duration(seconds: 2));

  // [6] 채팅 씹힘 테스트 — A가 5개 연속 전송
  final sent = <String>[];
  for (var i = 1; i <= 5; i++) {
    final c = 'skt_msg_${ts}_$i';
    sent.add(c);
    sa.emit('SEND_MESSAGE', {'roomId': roomId, 'content': c, 'messageType': 'TEXT'});
    await Future.delayed(const Duration(milliseconds: 150));
  }
  await Future.delayed(const Duration(seconds: 6));
  final missB = sent.where((c) => !recvB.contains(c)).toList();
  if (missB.isNotEmpty) {
    print('  B 수신: $recvB');
    fail('채팅 씹힘 — B가 ${missB.length}/5 미수신: $missB');
  }
  ok('채팅 씹힘 검증 — B가 5/5 수신');
  print('  (참고) A 본인 NEW_MESSAGE 수신: ${recvA.length}/5');

  // [6.5] SEND_MESSAGE ACK 검증 — 서버가 전송 성공 ACK 를 반환하는가
  //       (앱의 좀비 연결 감지 = ACK 타임아웃 기반이므로 ACK 응답이 필수)
  final ackC = Completer<dynamic>();
  sa.emitWithAck(
    'SEND_MESSAGE',
    {'roomId': roomId, 'content': 'skt_ack_$ts', 'messageType': 'TEXT'},
    ack: (res) {
      if (!ackC.isCompleted) ackC.complete(res);
    },
  );
  final ackRes = await ackC.future
      .timeout(const Duration(seconds: 5), onTimeout: () => null);
  if (ackRes is Map && ackRes['ok'] == true && ackRes['id'] != null) {
    ok('SEND_MESSAGE ACK 검증 — 서버 ACK ok=true id=${ackRes['id']}');
  } else {
    fail('SEND_MESSAGE ACK 미수신/실패: $ackRes');
  }

  // [6.6] 재연결 후 송수신 검증 — A 소켓을 끊었다 재연결 → JOIN_ROOM → 메시지 → B 수신
  recvB.clear();
  sa.disconnect();
  await Future.delayed(const Duration(seconds: 2));
  sa.connect();
  await Future.delayed(const Duration(seconds: 3));
  sa.emit('JOIN_ROOM', {'roomId': roomId});
  await Future.delayed(const Duration(seconds: 2));
  final reconnectMsg = 'skt_reconnect_$ts';
  sa.emit('SEND_MESSAGE',
      {'roomId': roomId, 'content': reconnectMsg, 'messageType': 'TEXT'});
  await Future.delayed(const Duration(seconds: 5));
  if (recvB.contains(reconnectMsg)) {
    ok('재연결 후 송수신 검증 — B가 재연결 메시지 수신');
  } else {
    print('  B 수신: $recvB');
    fail('재연결 후 메시지 — B 미수신');
  }

  // [7] 결과 알림 테스트 — A 결과 제출 → B 알림
  for (final t in [tokenA, tokenB]) {
    await dio.post('$apiUrl/matches/$matchId/confirm-met',
        data: {'latitude': 37.5665, 'longitude': 126.978}, options: auth(t));
  }
  await Future.delayed(const Duration(seconds: 2));
  for (var i = 0; i < 12; i++) {
    final r = await dio.post('$apiUrl/games/$gameId/result',
        data: {'myScore': 80, 'opponentScore': 90, 'claimedResult': 'WIN'},
        options: auth(tokenA));
    if (r.statusCode == 200 || r.statusCode == 201) break;
    await Future.delayed(const Duration(seconds: 2));
  }
  await Future.delayed(const Duration(seconds: 6));
  if (notifB.any((n) => n.contains('GAME_RESULT'))) {
    ok('결과 알림 검증 — B가 GAME_RESULT 알림 수신');
  } else {
    print('  B notification 수신 목록: $notifB');
    fail('결과 알림 — B가 GAME_RESULT_SUBMITTED 미수신');
  }
  // 채팅방 결과 시스템 메시지 검증 — 결과 입력 시 채팅방에 NEW_MESSAGE(SYSTEM) 가 와야 함
  final sysB = recvB.where((c) => c.contains('결과를 입력')).toList();
  final sysA = recvA.where((c) => c.contains('결과를 입력')).toList();
  if (sysB.isNotEmpty && sysA.isNotEmpty) {
    ok('채팅방 결과 시스템 메시지 — A/B 모두 수신');
  } else {
    print('  recvA SYSTEM: $sysA / recvB SYSTEM: $sysB');
    fail('채팅방 결과 시스템 메시지 미수신 (A=${sysA.length} B=${sysB.length})');
  }

  sa.dispose();
  sb.dispose();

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

  print('✅ 소켓 채팅 E2E 전체 통과');
  exit(0);
}
