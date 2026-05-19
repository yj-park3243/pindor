import 'package:flutter/material.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import '../../config/theme.dart';

/// 지도 + / - 줌 버튼 (모든 지도 인스턴스에서 재사용)
class MapZoomButtons extends StatelessWidget {
  final NaverMapController? mapController;

  const MapZoomButtons({super.key, required this.mapController});

  Future<void> _zoom(double delta) async {
    final ctrl = mapController;
    if (ctrl == null) return;
    await ctrl.updateCamera(
      NCameraUpdate.zoomBy(delta),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        _ZoomButton(
          icon: Icons.add,
          onTap: () => _zoom(1),
        ),
        const SizedBox(height: 1),
        _ZoomButton(
          icon: Icons.remove,
          onTap: () => _zoom(-1),
        ),
      ],
    );
  }
}

class _ZoomButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;

  const _ZoomButton({required this.icon, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(
          color: const Color(0xFF1E1E1E),
          borderRadius: BorderRadius.circular(8),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.25),
              blurRadius: 4,
              offset: const Offset(0, 2),
            ),
          ],
        ),
        child: Icon(icon, size: 20, color: AppTheme.textPrimary),
      ),
    );
  }
}
