import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:spots/widgets/common/tier_badge.dart';

/// 티어 아이콘이 7종 모두 정상 렌더되는지 검증하는 golden 테스트.
/// 실행: flutter test test/tier_icon_golden_test.dart --update-goldens
/// → test/goldens/tier_icons.png 생성 → 육안으로 모든 티어 아이콘 확인.
void main() {
  testWidgets('모든 티어 아이콘이 PNG 로 렌더된다', (tester) async {
    const tiers = [
      'IRON',
      'BRONZE',
      'SILVER',
      'GOLD',
      'PLATINUM',
      'MASTER',
      'GRANDMASTER',
    ];

    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        home: Scaffold(
          backgroundColor: Colors.white,
          body: Center(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                for (final t in tiers)
                  Padding(
                    padding: const EdgeInsets.all(6),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        TierIcon(tier: t, size: 48),
                        const SizedBox(width: 16),
                        TierTag(tier: t, size: TierTagSize.large),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );

    // Image.asset 는 비동기 로딩 — golden 캡처 전에 모든 이미지를 precache 한다.
    await tester.runAsync(() async {
      for (final element in find.byType(Image).evaluate()) {
        final image = element.widget as Image;
        await precacheImage(image.image, element);
      }
    });
    await tester.pumpAndSettle();

    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/tier_icons.png'),
    );
  });
}
