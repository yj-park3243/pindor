import 'package:flutter_test/flutter_test.dart';
import 'package:spots/config/sports.dart';

/// 종목 → 이모지 매핑 단위 테스트.
/// (golden 테스트는 flutter test 기본 폰트가 이모지를 tofu 로 렌더해 무의미하므로,
///  매핑 값 자체를 검증한다.)
void main() {
  test('sportEmoji: 종목별 정확한 이모지 반환', () {
    expect(sportEmoji('GOLF'), '⛳');
    expect(sportEmoji('BILLIARDS_4BALL'), '🎱');
    expect(sportEmoji('BILLIARDS_3CUSHION'), '🎱');
    expect(sportEmoji('TENNIS'), '🎾');
    expect(sportEmoji('TABLE_TENNIS'), '🏓');
    expect(sportEmoji('BADMINTON'), '🏸');
    expect(sportEmoji('BOWLING'), '🎳');
    expect(sportEmoji('ROCK_PAPER_SCISSORS'), '✊');
    expect(sportEmoji('ARM_WRESTLING'), '💪');
  });

  test('sportEmoji: 알 수 없는 종목은 기본 이모지(🏅)', () {
    expect(sportEmoji('UNKNOWN_SPORT'), '🏅');
    expect(sportEmoji(''), '🏅');
  });

  test('당구가 더 이상 맥주잔이 아니다 (이번 버그 회귀)', () {
    // 과거 sports_bar(🍺) → 🎱 로 교체된 것을 보장
    expect(sportEmoji('BILLIARDS_4BALL'), isNot('🍺'));
    expect(sportEmoji('BILLIARDS_4BALL'), '🎱');
  });
}
