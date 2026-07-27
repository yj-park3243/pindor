import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';
import 'package:spots/main.dart' as app;
import 'package:spots/widgets/common/app_toast.dart';

/// UI 비주얼 투어 — 주요 화면을 순회하며 정지(외부에서 롤링 스크린샷 캡처)
///
/// dart-define: TEST_MODE/API_HOST/TEST_ACCESS_TOKEN/TEST_USER_ID +
///   TOUR_TEAM_ID, TOUR_MATCH_ID, TOUR_ROOM_ID
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  const accessToken = String.fromEnvironment('TEST_ACCESS_TOKEN');
  const userId = String.fromEnvironment('TEST_USER_ID');
  const teamId = String.fromEnvironment('TOUR_TEAM_ID');
  const matchId = String.fromEnvironment('TOUR_MATCH_ID');
  const roomId = String.fromEnvironment('TOUR_ROOM_ID');

  testWidgets('UI 투어', (tester) async {
    final prevOnError = FlutterError.onError;
    FlutterError.onError = (details) {
      if (details.exception.toString().contains('_overlay != null')) return;
      prevOnError?.call(details);
    };

    const storage = FlutterSecureStorage(
      iOptions: IOSOptions(
        accessibility: KeychainAccessibility.first_unlock_this_device,
      ),
    );
    await storage.deleteAll();
    await storage.write(key: 'access_token', value: accessToken);
    await storage.write(key: 'refresh_token', value: accessToken);
    await storage.write(key: 'user_id', value: userId);

    unawaited(Future(() => app.main()));

    Future<void> pumpFor(int ms) async {
      final end = DateTime.now().add(Duration(milliseconds: ms));
      while (DateTime.now().isBefore(end)) {
        try {
          await tester.pump(const Duration(milliseconds: 250));
        } catch (_) {}
      }
    }

    // 홈 도달 대기
    for (var i = 0; i < 60; i++) {
      if (find.text('오늘 대결 나가고 싶다!').evaluate().isNotEmpty) break;
      await pumpFor(800);
    }
    debugPrint('[TOUR] 00_home');
    await pumpFor(4500);

    Future<void> visit(String tag, String path) async {
      final ctx = AppToast.navigatorKey.currentContext;
      if (ctx != null) {
        try {
          GoRouter.of(ctx).go(path);
        } catch (e) {
          debugPrint('[TOUR] $tag 이동 실패: $e');
        }
      }
      await pumpFor(1200);
      debugPrint('[TOUR] $tag');
      await pumpFor(4500);
    }

    await visit('01_map_pin', '/map');
    await visit('02_match_list', '/matches');
    await visit('03_team_home', '/teams');
    await visit('04_profile_my', '/profile');
    await visit('05_settings', '/profile/settings');
    await visit('06_notifications', '/profile/notifications');
    await visit('07_team_detail', '/teams/$teamId');
    await visit('08_team_manage', '/teams/$teamId/manage');
    await visit('09_team_match_list', '/teams/$teamId/matches');
    // 신청 탭 전환
    final tab = find.text('신청');
    if (tab.evaluate().isNotEmpty) {
      await tester.tap(tab.first, warnIfMissed: false);
      await pumpFor(1500);
      debugPrint('[TOUR] 10_team_request_inbox');
      await pumpFor(4500);
    }
    await visit('11_team_match_detail', '/team-matches/$matchId');
    await visit('12_team_chat', '/team-chats/$roomId');
    await visit('13_team_invites', '/teams/invites');
    await visit('14_team_nearby', '/teams/nearby');
    await visit('15_team_create', '/teams/create');
    await visit('16_match_create', '/matches/create');
    await visit('17_notices', '/notices');
    await visit('18_home_end', '/home');

    debugPrint('[TOUR] 완료');
  });
}
