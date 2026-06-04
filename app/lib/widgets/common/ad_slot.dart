import 'package:flutter/material.dart';

import '../../core/version/version_check_service.dart';
import 'cauly_banner_card.dart';
import 'native_ad_card.dart';

/// 광고 슬롯 — 서버 `adConfig.order` 순서대로 광고 네트워크를 시도하고
/// 실패하면 다음 네트워크로 폴백하는 waterfall 위젯.
///
/// 기존 `NativeAdCard` 호출부를 이 위젯으로 교체해 사용한다.
/// - `adConfig` 가 없으면 기본 순서 `['admob']` 로 동작(기존 AdMob 동작 유지).
/// - 우선순위/키는 서버에서 내려오므로 앱 배포 없이 네트워크 전환 가능.
class AdSlot extends StatefulWidget {
  final bool highlightAdLabel;
  final EdgeInsetsGeometry padding;
  final bool compact;

  const AdSlot({
    super.key,
    this.highlightAdLabel = false,
    this.padding = const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
    this.compact = false,
  });

  @override
  State<AdSlot> createState() => _AdSlotState();
}

class _AdSlotState extends State<AdSlot> {
  int _idx = 0;

  /// 광고 노출 순서. 서버 설정이 없으면 기존 동작(AdMob)으로 폴백.
  List<String> get _order {
    final o = VersionCheckService.adConfig?.order;
    if (o == null || o.isEmpty) return const ['admob'];
    return o;
  }

  /// 현재 네트워크 로드 실패 → 다음 네트워크로.
  void _next() {
    if (!mounted) return;
    setState(() => _idx++);
  }

  @override
  Widget build(BuildContext context) {
    if (!VersionCheckService.showAd) return const SizedBox.shrink();

    final order = _order;
    if (_idx >= order.length) return const SizedBox.shrink(); // 전부 실패

    final network = order[_idx];
    final cfg = VersionCheckService.adConfig;

    switch (network) {
      case 'cauly':
        return CaulyBannerCard(
          key: ValueKey('ad_cauly_$_idx'),
          highlightAdLabel: widget.highlightAdLabel,
          padding: widget.padding,
          compact: widget.compact,
          code: cfg?.caulyCode,
          onFailed: _next,
        );
      case 'admob':
        return NativeAdCard(
          key: ValueKey('ad_admob_$_idx'),
          highlightAdLabel: widget.highlightAdLabel,
          padding: widget.padding,
          compact: widget.compact,
          adUnitId: cfg?.admobNativeId,
          onFailed: _next,
        );
      default:
        // 알 수 없는 네트워크 — 빌드 후 다음으로 폴백
        WidgetsBinding.instance.addPostFrameCallback((_) => _next());
        return const SizedBox.shrink();
    }
  }
}
