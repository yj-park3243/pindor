import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

final Dio _shotDio = Dio(BaseOptions(
  connectTimeout: const Duration(seconds: 2),
  receiveTimeout: const Duration(seconds: 3),
));

/// Key 기반 순수 UI 탭 플로우 — User A (요청자)
///
/// 모든 동작은 find.byKey() / find.text() 로 위젯을 찾아서 tap.
/// API 직접 호출 없음 (앱 내부에서 알아서 호출됨).
Future<void> runUserAFlowKeys(
  WidgetTester tester,
  IntegrationTestWidgetsFlutterBinding binding,
) async {
  debugPrint('[UserA-Keys] ===== 시작 =====');

  Future<void> shot(String name) async {
    try {
      await _shotDio.get('http://127.0.0.1:9998/userA_$name');
      await Future.delayed(const Duration(milliseconds: 600));
      debugPrint('[UserA-Keys] 📸 $name');
    } catch (_) {}
  }

  Future<void> settle({Duration d = const Duration(seconds: 1)}) async {
    try {
      await tester.pumpAndSettle(d);
    } catch (_) {
      await tester.pump(d);
    }
  }

  /// 위젯이 나타날 때까지 최대 timeout 만큼 대기
  Future<bool> waitForKey(String keyName,
      {Duration timeout = const Duration(seconds: 60)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      // runAsync로 real-time 시간 흐름 (socket io 이벤트 처리 가능)
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      if (find.byKey(Key(keyName)).evaluate().isNotEmpty) return true;
    }
    return false;
  }

  Future<bool> waitForText(String text,
      {Duration timeout = const Duration(seconds: 60)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      if (find.text(text).evaluate().isNotEmpty) return true;
    }
    return false;
  }

  // ── 1. 홈 도달 + 권한 팝업 닫기 ──────────────────────────────────────
  for (var i = 0; i < 10; i++) {
    await settle();
    for (final label in ['허용', '확인', '나중에', '닫기']) {
      final f = find.text(label);
      if (f.evaluate().isNotEmpty) {
        try {
          await tester.tap(f.first, warnIfMissed: false);
          await tester.pump(const Duration(milliseconds: 400));
        } catch (_) {}
      }
    }
    if (find.text('오늘 대결 나가고 싶다!').evaluate().isNotEmpty) break;
  }
  expect(find.text('오늘 대결 나가고 싶다!'), findsWidgets, reason: '홈 미도달');
  await shot('01_home');

  // ── 2. quick_match 화면 진입 (deep link) → "즉시 매칭 요청" Key tap ──
  // 홈에서 quick_match로의 직접 button이 없어 router.go로 진입
  // (앱 내 navigation 메커니즘 사용 — API 호출 아님)
  final ctx = tester.element(find.text('오늘 대결 나가고 싶다!').first);
  if (ctx.mounted) {
    // ignore: use_build_context_synchronously
    GoRouter.of(ctx).push('/home/quick-match');
  }
  await settle(d: const Duration(seconds: 2));

  // "즉시 매칭 요청" 버튼 Key tap
  expect(await waitForKey('quick_match_create_btn', timeout: const Duration(seconds: 10)),
      true, reason: 'quick_match_create_btn 미등장');
  await shot('02_quick_match');
  await tester.tap(find.byKey(const Key('quick_match_create_btn')));
  await settle(d: const Duration(seconds: 2));
  debugPrint('[UserA-Keys] ✓ 매칭 요청 tap');

  // ── 3. 매칭 요청 성공 → 자동으로 match_accept 화면 등장 ─────────────
  // (서버 매칭 알고리즘이 양쪽 묶으면 양쪽에 수락 화면이 뜸)
  expect(await waitForKey('match_accept_accept_btn',
          timeout: const Duration(seconds: 90)),
      true, reason: 'match_accept 화면 미등장 (서버 매칭 안 됨)');
  await shot('03_match_accept');

  // ── 4. 수락 Key tap ────────────────────────────────────────────────
  await tester.tap(find.byKey(const Key('match_accept_accept_btn')));
  await settle(d: const Duration(seconds: 3));
  await shot('04_after_accept');
  debugPrint('[UserA-Keys] ✓ 수락 tap');

  // ── 6. "우리 만났어요" Key tap → 확인 다이얼로그 Key tap ────────────
  if (await waitForKey('match_detail_confirm_met_btn',
      timeout: const Duration(seconds: 60))) {
    await tester.tap(find.byKey(const Key('match_detail_confirm_met_btn')));
    // native AlertDialog 등장 대기
    expect(await waitForKey('met_dialog_confirm_btn',
            timeout: const Duration(seconds: 5)),
        true, reason: '만났어요 확인 다이얼로그 미등장');
    await tester.tap(find.byKey(const Key('met_dialog_confirm_btn')));
    await settle(d: const Duration(seconds: 3));
    await shot('06_met_confirmed');
    debugPrint('[UserA-Keys] ✓ 우리 만났어요 + 다이얼로그 확인 tap');
  }

  // ── 7. "승부 결과 입력" Key tap (양쪽 만남 확인 후 활성화) ─────────
  if (await waitForKey('match_detail_submit_result_btn',
      timeout: const Duration(seconds: 60))) {
    await tester.tap(find.byKey(const Key('match_detail_submit_result_btn')));
    await settle(d: const Duration(seconds: 2));
    await shot('07_result_sheet');
    debugPrint('[UserA-Keys] ✓ 결과 입력 시트 open');

    // ── 8. 결과 시트: WIN 선택 + 제출 ────────────────────────────────
    if (await waitForKey('game_result_option_WIN',
        timeout: const Duration(seconds: 10))) {
      await tester.tap(find.byKey(const Key('game_result_option_WIN')));
      await settle();
      await shot('08_win_selected');

      if (await waitForKey('game_result_submit_btn',
          timeout: const Duration(seconds: 5))) {
        await tester.tap(find.byKey(const Key('game_result_submit_btn')));
        await settle(d: const Duration(seconds: 3));
        await shot('09_result_submitted');
        debugPrint('[UserA-Keys] ✓ 결과 제출 (WIN)');
      }
    }
  }

  // ── 9. VERIFIED 대기 (상대 제출 후 자동 확정) ──────────────────────
  await settle(d: const Duration(seconds: 5));
  await shot('10_verified');

  // ── 10. 마이 탭 → 점수 확인 ────────────────────────────────────────
  if (find.text('마이').evaluate().isNotEmpty) {
    await tester.tap(find.text('마이').first);
    await settle(d: const Duration(seconds: 2));
    await shot('11_profile_score');
  }

  debugPrint('[UserA-Keys] ===== 완료 =====');
}
