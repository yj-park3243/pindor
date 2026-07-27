import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// 눌림에 반응하는 공용 래퍼.
///
/// 탭 다운 시 살짝 축소(기본 0.96) + 가벼운 햅틱, 손을 떼면 원복한다.
/// GestureDetector 기반이라 어떤 위젯이든 `Pressable(onTap: ..., child: ...)`로 감싸 쓴다.
/// [onTap]이 null이면 비활성 상태로 취급해 스케일/햅틱을 적용하지 않는다.
class Pressable extends StatefulWidget {
  final Widget child;
  final VoidCallback? onTap;
  final double scale;
  final Duration duration;
  final bool enableHaptic;
  final HitTestBehavior behavior;

  const Pressable({
    super.key,
    required this.child,
    this.onTap,
    this.scale = 0.96,
    this.duration = const Duration(milliseconds: 90),
    this.enableHaptic = true,
    this.behavior = HitTestBehavior.opaque,
  });

  @override
  State<Pressable> createState() => _PressableState();
}

class _PressableState extends State<Pressable> {
  bool _pressed = false;

  bool get _enabled => widget.onTap != null;

  void _setPressed(bool value) {
    if (!_enabled || _pressed == value) return;
    setState(() => _pressed = value);
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: widget.behavior,
      onTapDown: _enabled
          ? (_) {
              _setPressed(true);
              if (widget.enableHaptic) HapticFeedback.lightImpact();
            }
          : null,
      onTapUp: _enabled ? (_) => _setPressed(false) : null,
      onTapCancel: _enabled ? () => _setPressed(false) : null,
      onTap: widget.onTap,
      child: AnimatedScale(
        scale: _pressed ? widget.scale : 1.0,
        duration: widget.duration,
        curve: Curves.easeOut,
        child: widget.child,
      ),
    );
  }
}
