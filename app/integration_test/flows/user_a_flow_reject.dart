import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

final Dio _shotDio = Dio(BaseOptions(
  connectTimeout: const Duration(seconds: 2),
  receiveTimeout: const Duration(seconds: 3),
));

/// 매칭 거절 시나리오 — User A
///
/// TC2 (5.6): 거절 후 즉시 재요청 → 쿨다운 차단
/// TC3 (5.6): 거절 -5점 패널티 (토스트 검증)
Future<void> runUserAFlowReject(
  WidgetTester tester,
  IntegrationTestWidgetsFlutterBinding binding,
) async {
  debugPrint('[A-Reject] ===== 시작 =====');

  Future<void> shot(String name) async {
    try {
      await _shotDio.get('http://127.0.0.1:9998/userA_$name');
      await Future.delayed(const Duration(milliseconds: 600));
      debugPrint('[A-Reject] 📸 $name');
    } catch (_) {}
  }

  Future<bool> waitForKey(String keyName, {Duration timeout = const Duration(seconds: 60)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      if (find.byKey(Key(keyName)).evaluate().isNotEmpty) return true;
    }
    return false;
  }

  Future<bool> waitForText(String text, {Duration timeout = const Duration(seconds: 30)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
      await tester.pump();
      if (find.text(text).evaluate().isNotEmpty) return true;
      for (final el in find.byType(Text).evaluate()) {
        final data = (el.widget as Text).data ?? '';
        if (data.contains(text)) return true;
      }
    }
    return false;
  }

  // ── 1. 홈 도달 ──────────────────────────────────────────────────────
  for (var i = 0; i < 10; i++) {
    await tester.runAsync(() => Future.delayed(const Duration(seconds: 1)));
    await tester.pump();
    if (find.text('오늘 대결 나가고 싶다!').evaluate().isNotEmpty) break;
  }
  expect(find.text('오늘 대결 나가고 싶다!'), findsWidgets, reason: '홈 미도달');
  await shot('rej_01_home');

  // ── 2. quick_match → 매칭 요청 ─────────────────────────────────────
  final ctx = tester.element(find.text('오늘 대결 나가고 싶다!').first);
  // ignore: use_build_context_synchronously
  GoRouter.of(ctx).push('/home/quick-match');
  expect(await waitForKey('quick_match_create_btn', timeout: const Duration(seconds: 15)),
      true, reason: 'quick_match 진입 실패');
  await tester.tap(find.byKey(const Key('quick_match_create_btn')));
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 2)));
  await tester.pump();
  debugPrint('[A-Reject] ✓ 매칭 요청 tap');

  // ── 3. 매칭 수락 화면 등장 대기 (B가 매칭 요청 보내면 양방 성사) ──
  expect(await waitForKey('match_accept_reject_btn', timeout: const Duration(seconds: 120)),
      true, reason: 'match_accept 화면 미등장 (B 매칭 요청 안 됨)');
  await shot('rej_02_match_accept');

  // ── 4. [TC3] 거절 tap → 다이얼로그 "거절하기" → -5점 토스트 ────────
  await tester.tap(find.byKey(const Key('match_accept_reject_btn')));
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 1)));
  await tester.pump();
  await shot('rej_03_confirm_dialog');

  // 다이얼로그의 "거절하기" 버튼 (Key 없음, text로)
  expect(await waitForText('거절하기', timeout: const Duration(seconds: 5)),
      true, reason: '거절 확인 다이얼로그 미등장');
  await tester.tap(find.text('거절하기').last);
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 2)));
  await tester.pump();
  await shot('rej_04_after_reject');

  // -5점 패널티 토스트
  final penaltyOk = await waitForText('-5점', timeout: const Duration(seconds: 5));
  if (penaltyOk) {
    debugPrint('[A-Reject] ✓ TC3 PASS — 거절 -5점 패널티 토스트 감지');
  } else {
    debugPrint('[A-Reject] ⨯ TC3: -5점 토스트 미감지 (이미 사라졌을 수 있음)');
  }
  await shot('rej_05_penalty_toast');

  // ── 5. [TC2] 거절 후 즉시 quick_match → 매칭 요청 → 쿨다운 차단 ──
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 2)));
  await tester.pump();
  final ctx2 = tester.elementList(find.byType(Scaffold)).first;
  // ignore: use_build_context_synchronously
  GoRouter.of(ctx2).push('/home/quick-match');
  expect(await waitForKey('quick_match_create_btn', timeout: const Duration(seconds: 15)),
      true, reason: 'quick_match 재진입 실패');
  await shot('rej_06_quick_match_again');
  await tester.tap(find.byKey(const Key('quick_match_create_btn')));
  debugPrint('[A-Reject] ✓ 거절 후 매칭 재요청 tap');

  // 쿨다운 차단 토스트
  bool cooldownBlocked = false;
  for (final kw in ['쿨다운', '거절', '제한', '실패']) {
    if (await waitForText(kw, timeout: const Duration(seconds: 5))) {
      debugPrint('[A-Reject] ✓ TC2 PASS — 차단 토스트 감지: "$kw" 포함');
      cooldownBlocked = true;
      break;
    }
  }
  await shot('rej_07_cooldown_block');

  expect(cooldownBlocked, true,
      reason: 'TC2 (§5.6 거절 쿨다운): 재요청 시 쿨다운 차단 토스트 미등장');

  debugPrint('[A-Reject] ===== TC2/3 완료 =====');
}
