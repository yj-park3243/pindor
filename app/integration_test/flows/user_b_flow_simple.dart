import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// User B — 매칭 요청만 보내고 대기 (A의 거절 시나리오용 partner)
Future<void> runUserBFlowSimple(
  WidgetTester tester,
  IntegrationTestWidgetsFlutterBinding binding,
) async {
  debugPrint('[B-Simple] ===== 시작 =====');

  Future<bool> waitForKey(String keyName, {Duration timeout = const Duration(seconds: 60)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      if (find.byKey(Key(keyName)).evaluate().isNotEmpty) return true;
    }
    return false;
  }

  // 홈 도달
  for (var i = 0; i < 10; i++) {
    await tester.runAsync(() => Future.delayed(const Duration(seconds: 1)));
    await tester.pump();
    if (find.text('오늘 대결 나가고 싶다!').evaluate().isNotEmpty) break;
  }
  expect(find.text('오늘 대결 나가고 싶다!'), findsWidgets, reason: '홈 미도달');

  // quick_match → 매칭 요청
  final ctx = tester.element(find.text('오늘 대결 나가고 싶다!').first);
  // ignore: use_build_context_synchronously
  GoRouter.of(ctx).push('/home/quick-match');
  expect(await waitForKey('quick_match_create_btn', timeout: const Duration(seconds: 15)),
      true, reason: 'quick_match 진입 실패');
  await tester.tap(find.byKey(const Key('quick_match_create_btn')));
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 2)));
  await tester.pump();
  debugPrint('[B-Simple] ✓ 매칭 요청 tap');

  // A가 거절할 때까지 대기 (대략 90초)
  for (var i = 0; i < 60; i++) {
    await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 1500)));
    await tester.pump();
  }
  debugPrint('[B-Simple] ===== 완료 =====');
}
