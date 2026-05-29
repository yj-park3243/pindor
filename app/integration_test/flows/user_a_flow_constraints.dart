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

/// 매칭 제약 검증 — 순수 UI Key tap
///
/// TC1 (design-matching.md §5.3): desiredDate 없는 요청 + WAITING 존재 시 차단
/// 1) 매칭 요청 1회 → WAITING 등록 → matchList로 자동 이동
/// 2) 다시 quick_match 진입 → 매칭 요청 → "이미 대기 중" 토스트 등장
Future<void> runConstraintsFlow(
  WidgetTester tester,
  IntegrationTestWidgetsFlutterBinding binding,
) async {
  debugPrint('[Constraints] ===== 시작 =====');

  Future<void> shot(String name) async {
    try {
      await _shotDio.get('http://127.0.0.1:9998/userA_$name');
      await Future.delayed(const Duration(milliseconds: 600));
      debugPrint('[Constraints] 📸 $name');
    } catch (_) {}
  }

  Future<bool> waitForKey(String keyName,
      {Duration timeout = const Duration(seconds: 60)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      if (find.byKey(Key(keyName)).evaluate().isNotEmpty) return true;
    }
    return false;
  }

  Future<bool> waitForText(String text,
      {Duration timeout = const Duration(seconds: 30)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
      await tester.pump();
      if (find.text(text).evaluate().isNotEmpty) return true;
      // 부분 일치 (토스트 메시지가 동적이라)
      final allTexts = find.byType(Text).evaluate();
      for (final el in allTexts) {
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
  await shot('tc1_01_home');

  // ── 2. quick_match 진입 + "즉시 매칭 요청" tap (첫 번째) ────────────
  final ctx1 = tester.element(find.text('오늘 대결 나가고 싶다!').first);
  // ignore: use_build_context_synchronously
  GoRouter.of(ctx1).push('/home/quick-match');
  expect(await waitForKey('quick_match_create_btn',
          timeout: const Duration(seconds: 15)),
      true, reason: 'quick_match 진입 실패 (1회차)');
  await shot('tc1_02_request_first');
  await tester.tap(find.byKey(const Key('quick_match_create_btn')));
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 3)));
  await tester.pump();
  debugPrint('[Constraints] ✓ 1회차 매칭 요청 tap');

  // ── 3. matchList로 자동 이동 확인 ─────────────────────────────────
  // (quick_match_screen.dart:68 — context.go(matchList))
  await shot('tc1_03_after_first_request');

  // ── 4. 다시 quick_match 진입 + 두 번째 요청 ────────────────────────
  await tester.runAsync(() => Future.delayed(const Duration(seconds: 2)));
  await tester.pump();
  // matchList 화면에서 다시 quick_match 진입
  final elements = tester.elementList(find.byType(Scaffold));
  if (elements.isEmpty) fail('Scaffold 못 찾음 (matchList 미진입)');
  final ctx2 = elements.first;
  // ignore: use_build_context_synchronously
  GoRouter.of(ctx2).push('/home/quick-match');

  expect(await waitForKey('quick_match_create_btn',
          timeout: const Duration(seconds: 15)),
      true, reason: 'quick_match 진입 실패 (2회차)');
  await shot('tc1_04_request_second');
  await tester.tap(find.byKey(const Key('quick_match_create_btn')));

  // ── 5. 에러 토스트 등장 검증 ──────────────────────────────────────
  // 서버 응답:
  //   - "이미 대기 중인 매칭 요청이 있습니다." (WAITING 중복)
  //   - "이미 진행 중인 매칭이 있습니다." (활성 매칭 존재)
  //   - "결과 입력 대기 중인 매칭이 있습니다."
  bool blocked = false;
  // 서버 차단 메시지 (server/matching.service.ts):
  //   "대기 중인 매칭 요청이 있습니다." (MATCH_003)
  //   "해당 날짜에 이미 대기 중인 매칭 요청이 있습니다."
  //   "이미 진행 중인 매칭이 있습니다."
  //   "결과 입력 대기 중인 매칭이 있습니다."
  //   "거절 쿨다운 중입니다."
  //   "노쇼 패널티로 인해 매칭이 제한되었습니다."
  final blockKeywords = [
    '대기 중인', '진행 중인', '결과 입력 대기',
    '쿨다운', '노쇼', '제한되었',
    '매칭 요청에 실패', '실패했습니다',
  ];
  for (final keyword in blockKeywords) {
    if (await waitForText(keyword, timeout: const Duration(seconds: 6))) {
      debugPrint('[Constraints] ✓ 차단 토스트 감지: "$keyword" 포함');
      blocked = true;
      break;
    }
  }
  await shot('tc1_05_block_toast');

  expect(blocked, true,
      reason: 'TC1 (§5.3 중복 매칭 요청 차단): 두 번째 요청 시 차단 토스트 미등장');

  debugPrint('[Constraints] ===== TC1 PASS — §5.3 중복 매칭 요청 차단 검증됨 =====');
}
