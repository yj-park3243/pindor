import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:spots/config/sports.dart';

/// 종목 아이콘 검토용 — allSports 의 현재 아이콘을 그리드로 렌더링해 스크린샷 생성.
/// 실행: flutter test --update-goldens test/sport_icons_golden_test.dart
void main() {
  testWidgets('sport icons grid (검토용)', (tester) async {
    await tester.binding.setSurfaceSize(const Size(440, 520));
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        home: Scaffold(
          backgroundColor: const Color(0xFF141414),
          body: Padding(
            padding: const EdgeInsets.all(16),
            child: GridView.count(
              crossAxisCount: 3,
              childAspectRatio: 0.95,
              children: allSports
                  .map((s) => Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(s.icon, size: 46, color: Colors.white),
                          const SizedBox(height: 8),
                          Text(
                            s.label,
                            style: const TextStyle(color: Colors.white, fontSize: 13),
                          ),
                        ],
                      ))
                  .toList(),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await expectLater(
      find.byType(GridView),
      matchesGoldenFile('goldens/current_sport_icons.png'),
    );
  });
}
