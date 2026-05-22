import 'package:flutter/material.dart';
import '../../config/theme.dart';

/// 티어별 PNG 아이콘 경로
String tierAssetPath(String tier) {
  switch (tier.toUpperCase()) {
    case 'GRANDMASTER':
      return 'assets/icons/tiers/grandmaster.png';
    case 'MASTER':
      return 'assets/icons/tiers/master.png';
    case 'PLATINUM':
      return 'assets/icons/tiers/platinum.png';
    case 'GOLD':
      return 'assets/icons/tiers/gold.png';
    case 'SILVER':
      return 'assets/icons/tiers/silver.png';
    case 'BRONZE':
      return 'assets/icons/tiers/bronze.png';
    case 'IRON':
    default:
      return 'assets/icons/tiers/iron.png';
  }
}

/// 티어 아이콘만 단독으로 — 사이즈만 받음
class TierIcon extends StatelessWidget {
  final String tier;
  final double size;

  const TierIcon({super.key, required this.tier, this.size = 24});

  @override
  Widget build(BuildContext context) {
    // 티어 아이콘 SVG 는 pattern + base64 PNG 구조라 flutter_svg 가 렌더하지
    // 못하므로 모든 티어를 PNG 로 사용한다.
    return Image.asset(
      tierAssetPath(tier),
      width: size,
      height: size,
    );
  }
}

/// 공통 티어 태그 — SVG 아이콘 + 한글 티어명 (피그마 디자인)
///
/// 사이즈 3종:
/// - small : 리스트 인라인, 작은 칩 (icon 16 / text 11)
/// - medium: 카드/리스트 우측 배지 (icon 22 / text 13)
/// - large : 프로필/결과 화면 강조 (icon 32 / text 17)
///
/// ```dart
/// TierTag(tier: 'GOLD')                          // medium
/// TierTag(tier: 'MASTER', size: TierTagSize.large)
/// ```
class TierTag extends StatelessWidget {
  final String tier;
  final TierTagSize size;

  const TierTag({
    super.key,
    required this.tier,
    this.size = TierTagSize.medium,
  });

  @override
  Widget build(BuildContext context) {
    final color = AppTheme.tierColor(tier);
    final spec = _TierTagSpec.forSize(size);

    return Container(
      padding: spec.padding,
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(spec.radius),
        border: Border.all(color: color.withValues(alpha: 0.32), width: 1),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          TierIcon(tier: tier, size: spec.iconSize),
          SizedBox(width: spec.gap),
          Text(
            AppTheme.tierName(tier),
            style: TextStyle(
              fontSize: spec.fontSize,
              fontWeight: FontWeight.w800,
              color: color,
              height: 1.0,
            ),
          ),
        ],
      ),
    );
  }
}

enum TierTagSize { small, medium, large }

class _TierTagSpec {
  final EdgeInsets padding;
  final double radius;
  final double iconSize;
  final double fontSize;
  final double gap;

  const _TierTagSpec({
    required this.padding,
    required this.radius,
    required this.iconSize,
    required this.fontSize,
    required this.gap,
  });

  static _TierTagSpec forSize(TierTagSize size) {
    switch (size) {
      case TierTagSize.small:
        return const _TierTagSpec(
          padding: EdgeInsets.symmetric(horizontal: 6, vertical: 3),
          radius: 8,
          iconSize: 16,
          fontSize: 11,
          gap: 3,
        );
      case TierTagSize.medium:
        return const _TierTagSpec(
          padding: EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          radius: 12,
          iconSize: 22,
          fontSize: 13,
          gap: 5,
        );
      case TierTagSize.large:
        return const _TierTagSpec(
          padding: EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          radius: 16,
          iconSize: 32,
          fontSize: 17,
          gap: 8,
        );
    }
  }
}

/// 약어 배지 (리스트, 닉네임 옆 등 — 가장 작은 사이즈, 아이콘 없음)
///
/// ```dart
/// TierBadge(tier: 'GOLD')  // → [GD] 금색 배지
/// ```
class TierBadge extends StatelessWidget {
  final String tier;

  const TierBadge({super.key, required this.tier});

  @override
  Widget build(BuildContext context) {
    final color = AppTheme.tierColor(tier);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.15),
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: color.withValues(alpha: 0.35), width: 0.5),
      ),
      child: Text(
        AppTheme.tierShort(tier),
        style: TextStyle(
          fontSize: 9,
          fontWeight: FontWeight.w900,
          color: color,
          letterSpacing: 0.5,
        ),
      ),
    );
  }
}

/// 인라인 점 + 한글명 (텍스트 사이에 끼워넣기용)
///
/// ```dart
/// TierDot(tier: 'GOLD')  // → ● 골드
/// ```
class TierDot extends StatelessWidget {
  final String tier;
  final double fontSize;

  const TierDot({super.key, required this.tier, this.fontSize = 11});

  @override
  Widget build(BuildContext context) {
    final color = AppTheme.tierColor(tier);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 7,
          height: 7,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 4),
        Text(
          AppTheme.tierName(tier),
          style: TextStyle(
            fontSize: fontSize,
            fontWeight: FontWeight.w600,
            color: color,
          ),
        ),
      ],
    );
  }
}

/// 대형 티어 배지 (결과 화면용) — SVG 아이콘 사용
class LargeTierBadge extends StatelessWidget {
  final String tier;
  final int score;

  const LargeTierBadge({
    super.key,
    required this.tier,
    required this.score,
  });

  @override
  Widget build(BuildContext context) {
    final color = AppTheme.tierColor(tier);

    return Column(
      children: [
        Container(
          width: 84,
          height: 84,
          decoration: BoxDecoration(
            gradient: RadialGradient(
              colors: [color.withValues(alpha: 0.3), color.withValues(alpha: 0.08)],
            ),
            shape: BoxShape.circle,
            border: Border.all(color: color, width: 2.5),
            boxShadow: [
              BoxShadow(
                color: color.withValues(alpha: 0.3),
                blurRadius: 16,
                spreadRadius: 2,
              ),
            ],
          ),
          child: Center(
            child: TierIcon(tier: tier, size: 56),
          ),
        ),
        const SizedBox(height: 10),
        TierTag(tier: tier, size: TierTagSize.medium),
        const SizedBox(height: 4),
        Text(
          '$score점',
          style: TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.w800,
            color: color,
          ),
        ),
      ],
    );
  }
}
