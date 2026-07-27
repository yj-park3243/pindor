import 'dart:math' as math;

import 'package:flutter/material.dart';

/// 전 화면 공통 다크 메탈 질감 배경.
/// - 짙은 차콜 베이스 + 대각선 미묘한 sheen(LinearGradient, 밝기 차 아주 작게)
/// - 브러시드 메탈 느낌의 미세 헤어라인(CustomPainter로 절차 생성, 정적)
/// - 애니메이션 없음. RepaintBoundary로 1회만 래스터 캐시.
/// - [seed]로 화면마다 헤어라인 분포가 조금씩 달라진다.
class AmbientGlowBackground extends StatelessWidget {
  final Widget child;
  final int seed;

  const AmbientGlowBackground({
    super.key,
    required this.child,
    this.seed = 0,
  });

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        // 베이스 차콜 + 대각선 sheen (밝기 차 아주 작게)
        const DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                Color(0xFF0C0E13),
                Color(0xFF08090D),
                Color(0xFF0A0C11),
              ],
              stops: [0.0, 0.55, 1.0],
            ),
          ),
        ),
        // 브러시드 메탈 헤어라인 (정적, 캐시)
        Positioned.fill(
          child: IgnorePointer(
            child: RepaintBoundary(
              child: CustomPaint(
                painter: _BrushedMetalPainter(seed: seed),
              ),
            ),
          ),
        ),
        child,
      ],
    );
  }
}

/// 수평 방향으로 촘촘한 미세 라인을 그려 브러시드 메탈 질감을 낸다.
/// 밝은 라인(sheen)과 어두운 라인(groove)을 아주 낮은 alpha로 섞는다.
class _BrushedMetalPainter extends CustomPainter {
  final int seed;
  const _BrushedMetalPainter({required this.seed});

  @override
  void paint(Canvas canvas, Size size) {
    final rnd = math.Random(seed * 131 + 7);
    final lineCount = (size.height / 3.5).clamp(80, 240).toInt();

    for (int i = 0; i < lineCount; i++) {
      final y = rnd.nextDouble() * size.height;
      final bright = rnd.nextBool();
      final alpha = 0.010 + rnd.nextDouble() * 0.020; // 0.010 ~ 0.030
      final paint = Paint()
        ..color = (bright ? Colors.white : Colors.black).withValues(alpha: alpha)
        ..strokeWidth = 0.6 + rnd.nextDouble() * 0.7;
      // 브러시 방향의 미세한 대각선 기울기
      final slope = (rnd.nextDouble() - 0.5) * 20;
      canvas.drawLine(Offset(0, y), Offset(size.width, y + slope), paint);
    }
  }

  @override
  bool shouldRepaint(covariant _BrushedMetalPainter oldDelegate) =>
      oldDelegate.seed != seed;
}
