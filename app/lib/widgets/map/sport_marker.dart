import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import '../../config/sports.dart';
import '../../config/theme.dart';
import '../../models/pin.dart';

/// 채팅 말풍선 스타일 핀 마커
/// 네모 사각형 안에 핀 이름, 아래 삼각형 꼬리
class SportPinMarker extends StatelessWidget {
  final String label;
  final bool isSelected;
  /// 자동매칭 대기 중인 다른 유저 수 (0이면 뱃지 미표시)
  final int autoWaiters;
  /// true = 선택 모드 (체크/강조 표시)
  final bool showSelectionCheck;

  const SportPinMarker({
    super.key,
    required this.label,
    this.isSelected = false,
    this.autoWaiters = 0,
    this.showSelectionCheck = false,
  });

  @override
  Widget build(BuildContext context) {
    final bgColor = isSelected ? AppTheme.primaryColor : const Color(0xFF1E1E1E);
    const textColor = Colors.white;
    final borderColor = isSelected && showSelectionCheck
        ? const Color(0xFF7C4DFF)
        : const Color(0xFF34A853);

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Stack(
          clipBehavior: Clip.none,
          children: [
            // 말풍선 사각형
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: bgColor,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: borderColor, width: 2),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.15),
                    blurRadius: 6,
                    offset: const Offset(0, 2),
                  ),
                ],
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (showSelectionCheck && isSelected) ...[
                    const Icon(Icons.check_circle, color: Color(0xFF7C4DFF), size: 14),
                    const SizedBox(width: 4),
                  ],
                  Text(
                    label,
                    style: const TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: textColor,
                      height: 1.2,
                    ),
                  ),
                ],
              ),
            ),
            // 자동매칭 대기 뱃지
            if (autoWaiters > 0)
              Positioned(
                top: -8,
                right: -8,
                child: _AutoWaitersBadge(count: autoWaiters),
              ),
          ],
        ),
        // 삼각형 꼬리
        CustomPaint(
          size: const Size(12, 7),
          painter: _TrianglePainter(
            color: bgColor,
            borderColor: borderColor,
          ),
        ),
      ],
    );
  }
}

/// 삼각형 꼬리 페인터
class _TrianglePainter extends CustomPainter {
  final Color color;
  final Color borderColor;

  _TrianglePainter({required this.color, required this.borderColor});

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()
      ..moveTo(0, 0)
      ..lineTo(size.width / 2, size.height)
      ..lineTo(size.width, 0)
      ..close();

    canvas.drawPath(path, Paint()..color = borderColor..style = PaintingStyle.stroke..strokeWidth = 2);
    canvas.drawPath(path, Paint()..color = color..style = PaintingStyle.fill);
  }

  @override
  bool shouldRepaint(covariant _TrianglePainter old) =>
      color != old.color || borderColor != old.borderColor;
}

/// NMarker 빌더
class SportMarkerBuilder {
  static Future<Set<NMarker>> buildMarkers({
    required BuildContext context,
    required List<Pin> pins,
    String? selectedPinId,
    String? sportType,
    void Function(Pin pin)? onTap,
  }) async {
    final markers = <NMarker>{};

    for (final pin in pins) {
      final isSelected = pin.id == selectedPinId;
      final width = (pin.name.length * 14.0 + 32).clamp(70.0, 220.0);
      const height = 46.0;

      final NOverlayImage icon;
      try {
        icon = await NOverlayImage.fromWidget(
          widget: SizedBox(
            width: width,
            height: height,
            child: SportPinMarker(
              label: pin.name,
              isSelected: isSelected,
            ),
          ),
          size: Size(width, height),
          context: context,
        );
      } catch (e) {
        debugPrint('[SportMarker] NOverlayImage 생성 실패: $e');
        continue;
      }

      final marker = NMarker(
        id: pin.id,
        position: NLatLng(pin.centerLatitude, pin.centerLongitude),
        icon: icon,
        anchor: const NPoint(0.5, 1.0),
      );

      if (onTap != null) {
        marker.setOnTapListener((_) => onTap(pin));
      }
      markers.add(marker);
    }

    return markers;
  }
}

/// 핫스팟 tier 반영 마커 위젯.
/// HOT: 불꽃 배지 + 강조색 + "N 대기중" 라벨
/// DENSE: 종목 이모지 크게 + 핀 이름
/// FAINT / 신호 없음(null): 기존 말풍선 흐리게
class SportHotspotMarker extends StatelessWidget {
  final String label;
  final String sportType;
  final String tier; // "HOT" | "DENSE" | "FAINT"
  final int waiters; // active + autoWaiters (HOT tier에서 표시)
  /// 자동매칭 대기 중인 다른 유저 수 (0이면 뱃지 미표시)
  final int autoWaiters;
  final bool isSelected;
  /// true = 선택 모드 (체크/강조 표시)
  final bool showSelectionCheck;

  const SportHotspotMarker({
    super.key,
    required this.label,
    required this.sportType,
    required this.tier,
    required this.waiters,
    this.autoWaiters = 0,
    this.isSelected = false,
    this.showSelectionCheck = false,
  });

  @override
  Widget build(BuildContext context) {
    if (tier == 'HOT') return _HotMarker(label: label, sportType: sportType, waiters: waiters, autoWaiters: autoWaiters, isSelected: isSelected, showSelectionCheck: showSelectionCheck);
    if (tier == 'DENSE') return _DenseMarker(label: label, sportType: sportType, autoWaiters: autoWaiters, isSelected: isSelected, showSelectionCheck: showSelectionCheck);
    return _FaintMarker(label: label, autoWaiters: autoWaiters, isSelected: isSelected, showSelectionCheck: showSelectionCheck);
  }
}

class _HotMarker extends StatelessWidget {
  final String label;
  final String sportType;
  final int waiters;
  final int autoWaiters;
  final bool isSelected;
  final bool showSelectionCheck;

  const _HotMarker({
    required this.label,
    required this.sportType,
    required this.waiters,
    this.autoWaiters = 0,
    required this.isSelected,
    this.showSelectionCheck = false,
  });

  @override
  Widget build(BuildContext context) {
    const bgColor = Color(0xFFB91C1C); // 강조 레드
    const borderColor = Color(0xFFEF4444);

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Stack(
          clipBehavior: Clip.none,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: bgColor,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: isSelected && showSelectionCheck ? const Color(0xFF7C4DFF) : borderColor,
                  width: 2,
                ),
                boxShadow: [
                  BoxShadow(color: Colors.red.withValues(alpha: 0.4), blurRadius: 8, offset: const Offset(0, 2)),
                ],
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (showSelectionCheck && isSelected) ...[
                        const Icon(Icons.check_circle, color: Color(0xFF7C4DFF), size: 13),
                        const SizedBox(width: 3),
                      ] else ...[
                        const Text('🔥', style: TextStyle(fontSize: 13, height: 1.1)),
                        const SizedBox(width: 4),
                      ],
                      Text(
                        label,
                        style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: Colors.white, height: 1.2),
                      ),
                    ],
                  ),
                  if (waiters > 0) ...[
                    const SizedBox(height: 2),
                    Text(
                      '$waiters명 대기중',
                      style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: Color(0xFFFCA5A5), height: 1.1),
                    ),
                  ],
                ],
              ),
            ),
            if (autoWaiters > 0)
              Positioned(
                top: -8,
                right: -8,
                child: _AutoWaitersBadge(count: autoWaiters),
              ),
          ],
        ),
        CustomPaint(
          size: const Size(12, 7),
          painter: _TrianglePainter(color: bgColor, borderColor: borderColor),
        ),
      ],
    );
  }
}

class _DenseMarker extends StatelessWidget {
  final String label;
  final String sportType;
  final int autoWaiters;
  final bool isSelected;
  final bool showSelectionCheck;

  const _DenseMarker({
    required this.label,
    required this.sportType,
    this.autoWaiters = 0,
    required this.isSelected,
    this.showSelectionCheck = false,
  });

  @override
  Widget build(BuildContext context) {
    final bgColor = isSelected ? AppTheme.primaryColor : const Color(0xFF1E2A1E);
    final borderColor = isSelected && showSelectionCheck
        ? const Color(0xFF7C4DFF)
        : const Color(0xFF34A853);

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Stack(
          clipBehavior: Clip.none,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: bgColor,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: borderColor, width: 2),
                boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.2), blurRadius: 6, offset: const Offset(0, 2))],
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (showSelectionCheck && isSelected)
                    const Icon(Icons.check_circle, color: Color(0xFF7C4DFF), size: 14)
                  else
                    Text(sportEmoji(sportType), style: const TextStyle(fontSize: 15, height: 1.1)),
                  const SizedBox(width: 5),
                  Text(
                    label,
                    style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Colors.white, height: 1.2),
                  ),
                ],
              ),
            ),
            if (autoWaiters > 0)
              Positioned(
                top: -8,
                right: -8,
                child: _AutoWaitersBadge(count: autoWaiters),
              ),
          ],
        ),
        CustomPaint(
          size: const Size(12, 7),
          painter: _TrianglePainter(color: bgColor, borderColor: borderColor),
        ),
      ],
    );
  }
}

class _FaintMarker extends StatelessWidget {
  final String label;
  final int autoWaiters;
  final bool isSelected;
  final bool showSelectionCheck;

  const _FaintMarker({
    required this.label,
    this.autoWaiters = 0,
    required this.isSelected,
    this.showSelectionCheck = false,
  });

  @override
  Widget build(BuildContext context) {
    final bgColor = isSelected ? AppTheme.primaryColor : const Color(0xFF1E1E1E);
    final borderColor = isSelected && showSelectionCheck
        ? const Color(0xFF7C4DFF)
        : const Color(0xFF444444);

    return Opacity(
      opacity: 0.55,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(
                  color: bgColor,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: borderColor, width: 1),
                  boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.1), blurRadius: 4)],
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (showSelectionCheck && isSelected) ...[
                      const Icon(Icons.check_circle, color: Color(0xFF7C4DFF), size: 12),
                      const SizedBox(width: 3),
                    ],
                    Text(
                      label,
                      style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: Colors.white70, height: 1.2),
                    ),
                  ],
                ),
              ),
              if (autoWaiters > 0)
                Positioned(
                  top: -8,
                  right: -8,
                  child: _AutoWaitersBadge(count: autoWaiters),
                ),
            ],
          ),
          CustomPaint(
            size: const Size(10, 6),
            painter: _TrianglePainter(color: bgColor, borderColor: borderColor),
          ),
        ],
      ),
    );
  }
}

/// 자동매칭 대기 유저 수 뱃지
class _AutoWaitersBadge extends StatelessWidget {
  final int count;
  const _AutoWaitersBadge({required this.count});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
      decoration: BoxDecoration(
        color: const Color(0xFF7C4DFF),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: Colors.white, width: 1),
      ),
      child: Text(
        '자동 $count',
        style: const TextStyle(
          fontSize: 9,
          fontWeight: FontWeight.w700,
          color: Colors.white,
          height: 1.1,
        ),
      ),
    );
  }
}

/// 근접 핀 필터 (선택적 사용)
List<Pin> filterNearbyPins(List<Pin> pins, {double radiusKm = 2.0}) {
  final sorted = [...pins]..sort((a, b) => b.userCount.compareTo(a.userCount));
  final kept = <Pin>[];

  for (final pin in sorted) {
    final tooClose = kept.any(
      (k) => _haversineKm(
            k.centerLatitude, k.centerLongitude,
            pin.centerLatitude, pin.centerLongitude,
          ) < radiusKm,
    );
    if (!tooClose) kept.add(pin);
  }
  return kept;
}

double _haversineKm(double lat1, double lng1, double lat2, double lng2) {
  const r = 6371.0;
  final dLat = _rad(lat2 - lat1);
  final dLng = _rad(lng2 - lng1);
  final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(_rad(lat1)) * math.cos(_rad(lat2)) *
      math.sin(dLng / 2) * math.sin(dLng / 2);
  return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
}

double _rad(double deg) => deg * math.pi / 180;
