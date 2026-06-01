import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import '../helpers/api_helper.dart';
import '../helpers/test_config.dart';

final Dio _shotDio = Dio(BaseOptions(
  connectTimeout: const Duration(seconds: 2),
  receiveTimeout: const Duration(seconds: 3),
));

/// 탭을 시도하되 실패해도 무시 (UI 다양성 대응)
Future<bool> _safeTap(WidgetTester tester, Finder f, String label,
    {Duration settle = const Duration(seconds: 2)}) async {
  try {
    if (f.evaluate().isEmpty) {
      debugPrint('[UserA] ⨯ tap skip ($label) — not found');
      return false;
    }
    await tester.tap(f.first, warnIfMissed: false);
    await tester.pumpAndSettle(settle);
    debugPrint('[UserA] ✓ tap ($label)');
    return true;
  } catch (e) {
    debugPrint('[UserA] ⨯ tap fail ($label): $e');
    return false;
  }
}

Future<void> runUserAFlowUI(
  WidgetTester tester,
  IntegrationTestWidgetsFlutterBinding binding, {
  required ApiHelper api,
  required String token,
  required String userId,
}) async {
  debugPrint('[UserA] ===== 시작 =====');

  Future<void> shot(String name) async {
    try {
      await _shotDio.get('http://127.0.0.1:9998/userA_$name');
      await Future.delayed(const Duration(milliseconds: 600));
      debugPrint('[UserA] 📸 userA_$name');
    } catch (e) {
      debugPrint('[UserA] 📸 FAILED userA_$name: $e');
    }
  }

  // ── 1. 홈 도달 + 권한/공지 팝업 닫기 ─────────────────────────────────
  for (var i = 0; i < 8; i++) {
    try {
      await tester.pumpAndSettle(const Duration(seconds: 1));
    } catch (_) {
      await tester.pump(const Duration(seconds: 1));
    }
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
  expect(find.text('오늘 대결 나가고 싶다!'), findsWidgets,
      reason: '자동 로그인 실패 (홈 화면 미도달)');
  await shot('01_home');

  // ── 1.5 자동 추천 매칭 카드 캡처 (Key 기반) ─────────────────────────
  if (find.byKey(const Key('autoMatchPromoCard')).evaluate().isNotEmpty) {
    await shot('01b_auto_promo'); // OFF: 유도 카드
    final enableBtn = find.byKey(const Key('autoMatchEnableButton'));
    if (enableBtn.evaluate().isNotEmpty) {
      await tester.tap(enableBtn.first, warnIfMissed: false);
      await tester.pumpAndSettle(const Duration(seconds: 2));
      await shot('01c_auto_enabled'); // ON: 상태칩
      // 테스트 격리 — 다시 끄기 (이후 일반 매칭 흐름에 영향 없도록)
      final disableBtn = find.byKey(const Key('autoMatchDisableButton'));
      if (disableBtn.evaluate().isNotEmpty) {
        await tester.tap(disableBtn.first, warnIfMissed: false);
        await tester.pumpAndSettle(const Duration(seconds: 1));
      }
    }
    debugPrint('[UserA] ✓ 자동매칭 카드 캡처');
  } else {
    debugPrint('[UserA] ⨯ 자동매칭 카드 미발견');
  }

  // ── 2. 매칭 요청 (API) ──────────────────────────────────────────────
  final pins = await api.getAllPins(token);
  if (pins.isEmpty) throw Exception('[UserA] 핀 데이터 없음');
  final selected = pins.firstWhere(
    (p) => p['name'] == TestConfig.testPinName,
    orElse: () => pins.first,
  );
  final pinId = selected['id'] as String;
  debugPrint('[UserA] 핀: $pinId (${selected['name']})');

  final matchReq = await api.createMatchRequest(
    token,
    sportType: TestConfig.testSportType,
    pinId: pinId,
    message: 'E2E User A',
  );
  debugPrint('[UserA] 매칭 요청 생성: ${matchReq['id']}');

  // ── 3. 매칭 성사 폴링 + 매칭 탭 이동 ─────────────────────────────────
  final pending = await api.pollUntil<Map<String, dynamic>>(
    fetcher: () async {
      final ms = await api.getMyMatches(token);
      final f = ms
          .where((m) => ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED']
              .contains(m['status']))
          .toList();
      if (f.isEmpty) throw Exception('no match yet');
      return f.first;
    },
    condition: (m) => ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED']
        .contains(m['status'] as String? ?? ''),
  );
  final matchId = pending['id'] as String;
  debugPrint('[UserA] 매칭 성사: $matchId (${pending['status']})');

  // 바텀 네비 '매칭' 탭
  await _safeTap(tester, find.text('매칭'), 'nav-match');
  await shot('02_match_list');

  // ── 4. API로 매칭 수락 (UI 거절 시트가 뜨지 않도록 직접 API) ─────
  if (pending['status'] == 'PENDING_ACCEPT') {
    await api.acceptMatch(token, matchId);
    debugPrint('[UserA] 수락 완료');
  }
  await tester.pumpAndSettle(const Duration(seconds: 2));
  await shot('03_match_accept');

  // ── 6. CHAT 상태 대기 + UI 갱신 ─────────────────────────────────────
  final accepted = await api.pollUntil<Map<String, dynamic>>(
    fetcher: () => api.getMatchDetail(token, matchId),
    condition: (m) => ['CHAT', 'CONFIRMED', 'COMPLETED']
        .contains(m['status'] as String? ?? ''),
  );
  debugPrint('[UserA] CHAT 상태: ${accepted['status']}');
  await tester.pumpAndSettle(const Duration(seconds: 2));
  await shot('04_chat_detail');

  // ── 7. Game 생성 대기 ───────────────────────────────────────────────
  final withGame = await api.pollUntil<Map<String, dynamic>>(
    fetcher: () => api.getMatchDetail(token, matchId),
    condition: (m) {
      final g = m['gameId'] as String?;
      return g != null && g.isNotEmpty;
    },
  );
  final gameId = withGame['gameId'] as String;
  debugPrint('[UserA] Game: $gameId');

  // ── 8. 결과 입력 시트 열기 (UI) → 내용 캡처 → 닫기 ────────────────
  await _safeTap(tester, find.text('승부 결과'), 'result-btn');
  await shot('05_result_sheet');
  // 시트 닫기 (dismiss로 뒤로가기)
  await tester.tap(find.byType(Scaffold).first, warnIfMissed: false);
  await tester.pumpAndSettle(const Duration(seconds: 1));

  // ── 9. API 결과 제출 ────────────────────────────────────────────────
  final myCode = withGame['myVerificationCode'] as String?;
  final reqCode = withGame['requesterVerificationCode'] as String?;
  final oppCode = withGame['opponentVerificationCode'] as String?;
  final counterpartCode =
      (myCode == reqCode ? oppCode : reqCode) ?? '';
  debugPrint(
      '[UserA] myCode=$myCode, counterpartCode=$counterpartCode');

  // 만남 확인 — 양쪽 confirmMet 후에만 결과 입력 가능 (MATCH_004 방지)
  await api.confirmMet(token, matchId);
  debugPrint('[UserA] confirmMet 완료');

  // 상대(B)의 confirmMet 완료까지 결과 제출 재시도 (최대 ~30초)
  for (var attempt = 0;; attempt++) {
    try {
      await api.submitGameResult(
        token,
        gameId,
        myScore: TestConfig.userAScore,
        opponentScore: TestConfig.userBScore,
        claimedResult: 'WIN',
      );
      debugPrint('[UserA] 결과 제출 (A 승)');
      break;
    } catch (e) {
      if (attempt >= 14) rethrow;
      await Future.delayed(const Duration(seconds: 2));
    }
  }

  // ── 10. VERIFIED 대기 ──────────────────────────────────────────────
  await api.pollUntil<Map<String, dynamic>>(
    fetcher: () => api.getGameDetail(token, gameId),
    condition: (g) {
      final s = g['resultStatus'] as String? ?? g['status'] as String? ?? '';
      return ['VERIFIED', 'COMPLETED'].contains(s);
    },
  );
  debugPrint('[UserA] 결과 확정됨');
  await tester.pumpAndSettle(const Duration(seconds: 2));
  await shot('06_verified');

  // ── 11. 마이 탭 이동 → 점수 확인 ────────────────────────────────────
  await _safeTap(tester, find.text('마이'), 'nav-profile');
  await tester.pumpAndSettle(const Duration(seconds: 2));
  await shot('07_profile_score');

  // API로도 검증 — FR-004-4: 경기 결과 점수 반영
  final me = await api.getMe(token);
  final profiles = (me['sportsProfiles'] as List?) ?? [];
  expect(profiles.isNotEmpty, true,
      reason: '경기 후 스포츠 프로필이 존재해야 함');
  final p = profiles.first as Map<String, dynamic>;
  final wins = p['wins'] as int? ?? 0;
  debugPrint(
      '[UserA] 점수: ${p['currentScore']} (승 $wins, 패 ${p['losses']})');
  expect(wins >= 1, true,
      reason: 'A 승리 → 경기 결과 반영 시 wins>=1 이어야 함 (FR-004-4)');

  debugPrint('[UserA] ===== 완료 =====');
}
