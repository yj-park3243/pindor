import 'dart:async';
import 'dart:io' show Platform;

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:spots/main.dart' as app;

import 'flows/remote_control_flow.dart';

/// 4 디바이스 매칭 시나리오 E2E — remote-control 방식
///
/// ⚠️ 역할(A/B/C/D)과 토큰을 컴파일타임 dart-define 으로 받으면, flutter 가
/// `--dart-define` 변경에도 커널 스냅샷을 캐시 재사용하는 버그 때문에 4개 디바이스가
/// 같은 role/token 으로 빌드될 수 있다. 그래서 **런타임에 coord 서버에서** 역할과
/// 토큰을 받아온다. (coordUrl/API 는 모든 디바이스 공통이라 dart-define 으로 OK)
///
/// orchestrator(run_match4_scenarios.sh):
///   - 디바이스 실행 직전 POST /nextrole?role=R 로 다음 역할 지정
///   - 사전에 POST /auth?role=R 로 역할별 토큰 등록
/// 디바이스: GET /nextrole → 역할, GET /auth?role → 토큰 주입 → 앱 실행 → 명령 루프
void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  const coordUrl =
      String.fromEnvironment('TEST_COORD_URL', defaultValue: 'http://127.0.0.1:9998');
  const fbRole = String.fromEnvironment('TEST_ROLE', defaultValue: 'A');

  testWidgets(
    '4디바이스 매칭 — remote-control (런타임 역할/인증)',
    (tester) async {
      // ── 1. 역할 결정: 시뮬레이터 이름 우선 (타이밍 무관·레이스 없음) ──
      // iOS 시뮬레이터는 앱 프로세스 환경에 SIMULATOR_DEVICE_NAME 을 넣어준다.
      // match/match2/match3/match4 → A/B/C/D. 이게 가장 안정적인 self-identify.
      var role = '';
      try {
        final name = Platform.environment['SIMULATOR_DEVICE_NAME'] ?? '';
        const map = {'match': 'A', 'match2': 'B', 'match3': 'C', 'match4': 'D'};
        debugPrint('[4dev] SIMULATOR_DEVICE_NAME="$name"');
        role = map[name] ?? '';
      } catch (e) {
        debugPrint('[4dev] device name 읽기 실패: $e');
      }

      var token = '';
      var refresh = '';
      var userId = '';
      var sportLabel = '';
      var pinName = '';

      await tester.runAsync(() async {
        final dio = Dio(BaseOptions(
          connectTimeout: const Duration(seconds: 3),
          receiveTimeout: const Duration(seconds: 4),
          responseType: ResponseType.json,
        ));

        // 역할 폴백: 시뮬레이터 이름으로 못 정하면 /nextrole(연결순서) → fbRole
        if (role.isEmpty) {
          for (var i = 0; i < 40; i++) {
            try {
              final r = await dio.get('$coordUrl/nextrole');
              final v = (r.data is Map) ? (r.data['role'] as String? ?? '') : '';
              if (v.isNotEmpty) {
                role = v;
                break;
              }
            } catch (_) {}
            await Future.delayed(const Duration(seconds: 1));
          }
        }
        if (role.isEmpty) role = fbRole;

        // 인증 (/auth?role)
        for (var i = 0; i < 40; i++) {
          try {
            final r = await dio.get('$coordUrl/auth', queryParameters: {'role': role});
            if (r.data is Map && ((r.data['token'] as String?) ?? '').isNotEmpty) {
              token = r.data['token'] as String;
              refresh = (r.data['refresh'] as String?) ?? '';
              userId = (r.data['userId'] as String?) ?? '';
              sportLabel = (r.data['sportLabel'] as String?) ?? '';
              pinName = (r.data['pinName'] as String?) ?? '';
              break;
            }
          } catch (_) {}
          await Future.delayed(const Duration(seconds: 1));
        }
      });

      debugPrint('[4dev] role=$role userId=$userId (runtime)');
      expect(token.isNotEmpty, true, reason: 'coord 에서 토큰 수신 실패 (role=$role)');
      expect(userId.isNotEmpty, true, reason: 'coord 에서 userId 수신 실패 (role=$role)');

      // ── 2. SecureStorage 토큰 주입 ──────────────────────────────────
      const storage = FlutterSecureStorage(
        aOptions: AndroidOptions(encryptedSharedPreferences: true),
        iOptions: IOSOptions(
          accessibility: KeychainAccessibility.first_unlock_this_device,
        ),
      );
      await storage.deleteAll();
      await storage.write(key: 'access_token', value: token);
      if (refresh.isNotEmpty) {
        await storage.write(key: 'refresh_token', value: refresh);
      }
      await storage.write(key: 'user_id', value: userId);

      // ── 3. 앱 실행 (자동 로그인) ─────────────────────────────────────
      unawaited(Future(() => app.main()));
      await tester.pump(const Duration(seconds: 2));

      // ── 4. remote-control 루프 ───────────────────────────────────────
      await runRemoteControlFlow(
        tester,
        binding,
        role: role,
        coordUrl: coordUrl,
        targetSportLabel: sportLabel,
        targetPinName: pinName,
      );
    },
    timeout: const Timeout(Duration(minutes: 55)),
  );
}
