import 'package:flutter/material.dart';
import '../core/version/version_check_service.dart';

/// 앱 전체에서 사용하는 종목 목록 (단일 소스)
class SportItem {
  final String value;
  final String label;
  final IconData icon;

  const SportItem(this.value, this.label, this.icon);
}

/// value → IconData 맵 (아이콘은 서버가 변경 불가, 로컬에서만 관리)
const _sportIconMap = <String, IconData>{
  'GOLF': Icons.sports_golf_rounded,
  'BILLIARDS_4BALL': Icons.sports_bar_rounded,
  'BILLIARDS_3CUSHION': Icons.sports_bar_rounded,
  'TENNIS': Icons.sports_tennis_rounded,
  'TABLE_TENNIS': Icons.sports_handball_rounded,
  'BADMINTON': Icons.sports_cricket_rounded,
  'BOWLING': Icons.sports_baseball_rounded,
  'ROCK_PAPER_SCISSORS': Icons.pan_tool_rounded,
  'ARM_WRESTLING': Icons.fitness_center_rounded,
};

/// 하드코딩 기본 종목 목록 — sportConfig가 null일 때 fallback으로 사용
const allSports = [
  SportItem('GOLF', '골프', Icons.sports_golf_rounded),
  SportItem('BILLIARDS_4BALL', '당구 4구', Icons.sports_bar_rounded),
  SportItem('BILLIARDS_3CUSHION', '당구 3쿠션', Icons.sports_bar_rounded),
  SportItem('TENNIS', '테니스', Icons.sports_tennis_rounded),
  SportItem('TABLE_TENNIS', '탁구', Icons.sports_handball_rounded),
  SportItem('BADMINTON', '배드민턴', Icons.sports_cricket_rounded),
  SportItem('BOWLING', '볼링', Icons.sports_baseball_rounded),
  SportItem('ROCK_PAPER_SCISSORS', '가위바위보', Icons.pan_tool_rounded),
  SportItem('ARM_WRESTLING', '팔씨름', Icons.fitness_center_rounded),
];

/// 서버 sportConfig가 있으면 그 순서·label·visible을 반영한 종목 목록을 반환.
/// sportConfig가 null이면 [allSports] 그대로 반환 (하위호환).
List<SportItem> activeSports() {
  final config = VersionCheckService.sportConfig;
  if (config == null) return allSports;
  return config
      .where((c) => c.visible)
      .map((c) => SportItem(
            c.value,
            c.label,
            _sportIconMap[c.value] ?? Icons.sports,
          ))
      .toList();
}

String sportLabel(String value) {
  // visible 무관하게 라벨 조회 — 숨긴 종목 프로필을 가진 회원도 이름이 보이게.
  final config = VersionCheckService.sportConfig;
  if (config != null) {
    for (final c in config) {
      if (c.value == value) return c.label;
    }
  }
  return allSports.firstWhere((s) => s.value == value, orElse: () => SportItem(value, value, Icons.sports)).label;
}

IconData sportIcon(String value) {
  return _sportIconMap[value] ?? Icons.sports;
}

/// value → 이모지 맵. Material 아이콘에 당구·탁구·배드민턴·볼링 전용이 없어
/// 종목을 정확히 표현하기 위해 이모지로 표시한다.
const _sportEmojiMap = <String, String>{
  'GOLF': '⛳',
  'BILLIARDS_4BALL': '🎱',
  'BILLIARDS_3CUSHION': '🎱',
  'TENNIS': '🎾',
  'TABLE_TENNIS': '🏓',
  'BADMINTON': '🏸',
  'BOWLING': '🎳',
  'ROCK_PAPER_SCISSORS': '✊',
  'ARM_WRESTLING': '💪',
};

/// 종목 → 이모지 문자열.
String sportEmoji(String value) => _sportEmojiMap[value] ?? '🏅';

/// 종목 이모지를 아이콘처럼 렌더하는 공용 위젯.
/// 기존 `Icon(sportIcon(value), size: s)` 자리를 `SportGlyph(value, size: s)` 로 대체.
/// (이모지는 컬러 글리프라 color 는 적용되지 않는다.)
class SportGlyph extends StatelessWidget {
  final String value;
  final double size;
  final Color? color; // Icon 호환용 — 이모지는 컬러 글리프라 실제로는 미적용

  const SportGlyph(this.value, {super.key, this.size = 20, this.color});

  @override
  Widget build(BuildContext context) {
    return Text(
      sportEmoji(value),
      style: TextStyle(fontSize: size * 0.92, height: 1.1),
      textAlign: TextAlign.center,
    );
  }
}
