import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:spots/main.dart' as app;

/// 자동 추천 매칭 홈 카드 스크린샷 캡처용 통합 테스트.
///
/// 실행 전제(오케스트레이터가 준비):
///  - 시뮬레이터에 로그인된 세션(토큰) + 제안 대기 OFF 상태(신규 유저 기본)
///  - 호스트에서 127.0.0.1:9998 스크린샷 서버 실행 → 앱이 GET 하면 simctl 캡처
///  - `flutter drive --driver test_driver/integration_test.dart --target integration_test/auto_match_screenshot_test.dart -d <sim>`
final Dio _shotDio = Dio(BaseOptions(
  connectTimeout: const Duration(seconds: 2),
  receiveTimeout: const Duration(seconds: 3),
));

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('자동매칭 유도 카드 + ON 상태칩 스크린샷', (tester) async {
    Future<void> shot(String name) async {
      try {
        await _shotDio.get('http://127.0.0.1:9998/autoMatch_$name');
        await Future.delayed(const Duration(milliseconds: 600));
        debugPrint('[AutoMatch] 📸 autoMatch_$name');
      } catch (e) {
        debugPrint('[AutoMatch] 📸 FAILED autoMatch_$name: $e');
      }
    }

    app.main();

    // 로드 대기
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 500));
    }

    // 온보딩/권한/공지 팝업 닫고 홈 도달
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 400));
      for (final t in ['건너뛰기', '시작하기', '허용', '확인', '나중에', '닫기']) {
        final f = find.text(t);
        if (f.evaluate().isNotEmpty) {
          try {
            await tester.tap(f.first, warnIfMissed: false);
            await tester.pump(const Duration(milliseconds: 400));
          } catch (_) {}
        }
      }
      if (find.text('가만히 있어도 매칭이 와요').evaluate().isNotEmpty) break;
    }

    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(seconds: 1));
    }

    // ── 1. 홈 유도 카드 캡처 ──
    expect(
      find.text('가만히 있어도 매칭이 와요'),
      findsWidgets,
      reason: '홈에 자동매칭 유도 카드가 보여야 함 (로그인 세션 + 제안 대기 OFF)',
    );
    await shot('01_promo_card');

    // ── 2. "한 번에 켜기" → ON 상태칩 캡처 ──
    final enableBtn = find.text('한 번에 켜기');
    if (enableBtn.evaluate().isNotEmpty) {
      await tester.tap(enableBtn.first, warnIfMissed: false);
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(seconds: 1));
      }
      await shot('02_enabled_chip');
      expect(
        find.text('자동 추천 매칭 켜짐 · 상대를 찾는 중'),
        findsWidgets,
        reason: '켜기 후 상태칩으로 전환돼야 함',
      );
    }

    debugPrint('[AutoMatch] ===== 스크린샷 완료 =====');
  });
}
