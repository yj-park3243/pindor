import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:spots/main.dart' as app;

import 'helpers/test_config.dart';
import 'flows/user_a_flow_constraints.dart';

/// 매칭 제약 검증 E2E (design-matching.md §5)
///
/// orchestrator(run_constraints_test.sh)가 사전 준비:
///   1. API로 유저 등록 + is_verified=true + 프로필/스포츠/위치 세팅
///   2. 발급된 토큰을 --dart-define으로 주입
///
/// TC1: §5.3 desiredDate 없는 요청 + WAITING 존재 시 차단
void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  const accessToken = String.fromEnvironment('TEST_ACCESS_TOKEN');
  const refreshToken = String.fromEnvironment('TEST_REFRESH_TOKEN');
  const userId = String.fromEnvironment('TEST_USER_ID');

  testWidgets(
    '제약 검증 — TC1: 중복 매칭 요청 차단 (§5.3)',
    (tester) async {
      expect(accessToken.isNotEmpty, true, reason: 'TEST_ACCESS_TOKEN 필수');
      expect(userId.isNotEmpty, true, reason: 'TEST_USER_ID 필수');

      // SecureStorage 토큰 주입
      const storage = FlutterSecureStorage(
        aOptions: AndroidOptions(encryptedSharedPreferences: true),
        iOptions: IOSOptions(
          accessibility: KeychainAccessibility.first_unlock_this_device,
        ),
      );
      await storage.deleteAll();
      await storage.write(key: 'access_token', value: accessToken);
      if (refreshToken.isNotEmpty) {
        await storage.write(key: 'refresh_token', value: refreshToken);
      }
      await storage.write(key: 'user_id', value: userId);

      // 앱 실행
      unawaited(Future(() => app.main()));

      // 홈 도달 대기
      bool reachedHome = false;
      for (var i = 0; i < 60; i++) {
        try {
          await tester.pumpAndSettle(const Duration(milliseconds: 800));
        } catch (_) {
          await tester.pump(const Duration(seconds: 1));
        }
        if (find.text('오늘 대결 나가고 싶다!').evaluate().isNotEmpty) {
          reachedHome = true;
          debugPrint('[Constraints] 홈 도달 (${i + 1}초)');
          break;
        }
      }
      expect(reachedHome, true, reason: '홈 미도달 (자동 로그인 실패?)');

      // 제약 flow 실행
      await runConstraintsFlow(tester, binding);
    },
    timeout: const Timeout(TestConfig.testTimeout),
  );
}
