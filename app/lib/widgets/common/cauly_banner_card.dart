import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:cauly_flutter_sdk/cauly_mobile_ads.dart' as cauly;

import '../../config/theme.dart';
import '../../core/version/version_check_service.dart';

/// Cauly 광고 배너 카드.
///
/// - Android: `cauly_flutter_sdk` 의 [cauly.BannerAd] + [cauly.AdWidget]
/// - iOS: Runner 에 통합된 `UiKitView('bannerViewType')` (네이티브 미통합 시 자동 폴백)
/// - [code] : 서버 adConfig.caulyCode (없으면 기본 키)
/// - [onFailed] : 로드 실패 시 호출 — [AdSlot] 의 waterfall 폴백에 사용
/// - [VersionCheckService.showAd] 가 false 면 렌더하지 않음.
class CaulyBannerCard extends StatefulWidget {
  final bool highlightAdLabel;
  final EdgeInsetsGeometry padding;
  final bool compact;
  final String? code;
  final VoidCallback? onFailed;

  const CaulyBannerCard({
    super.key,
    this.highlightAdLabel = false,
    this.padding = const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
    this.compact = false,
    this.code,
    this.onFailed,
  });

  @override
  State<CaulyBannerCard> createState() => _CaulyBannerCardState();
}

class _CaulyBannerCardState extends State<CaulyBannerCard> {
  static const String _defaultAndroidCode = 'Qqe2fxy7';
  static const String _defaultIosCode = 'd8NrBoPi';
  static const double _bannerHeight = 50;

  static const MethodChannel _iosChannel =
      MethodChannel('samples.flutter.dev/caulyIos');
  static const String _iosBannerViewType = 'bannerViewType';

  String get _appCode =>
      widget.code ?? (Platform.isAndroid ? _defaultAndroidCode : _defaultIosCode);

  cauly.BannerAd? _ad;
  bool _loaded = false;
  bool _failed = false;
  bool _iosInitialized = false;

  @override
  void initState() {
    super.initState();
    if (!VersionCheckService.showAd) return;
    if (Platform.isAndroid) {
      _loadAndroidBanner();
    } else if (Platform.isIOS) {
      _initIosBanner();
    } else {
      _fail();
    }
  }

  /// 로드 실패 — 숨김 처리 후 폴백 콜백 호출.
  void _fail() {
    if (!mounted) return;
    setState(() => _failed = true);
    widget.onFailed?.call();
  }

  void _loadAndroidBanner() {
    final ad = cauly.BannerAd(
      adInfo: cauly.AdInfo(
        _appCode,
        cauly.BannerHeightEnum.fixed_50,
        320,
        50,
      ),
      listener: cauly.BannerAdListener(
        onReceiveAd: (_) {
          if (mounted) setState(() => _loaded = true);
        },
        onFailedToReceiveAd: (ad, code, msg) {
          debugPrint('[Cauly] banner failed: $code $msg');
          _fail();
        },
      ),
    );
    _ad = ad;
    ad.load();
  }

  Future<void> _initIosBanner() async {
    try {
      await _iosChannel.invokeMethod('initialize', <String, dynamic>{
        'identifier': 'CAULY', // TODO: 실제 iTunes App ID 로 교체 (추적 정확도용)
        'code': _appCode,
        'useDynamicReload': true,
        'closeLanding': true,
      });
      if (mounted) setState(() => _iosInitialized = true);
    } on PlatformException catch (e) {
      debugPrint('[Cauly] iOS init failed: ${e.message}');
      _fail();
    } on MissingPluginException {
      // Runner 에 Cauly 네이티브가 아직 통합되지 않은 경우 — 폴백
      _fail();
    }
  }

  @override
  void dispose() {
    _ad?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!VersionCheckService.showAd || _failed) return const SizedBox.shrink();

    Widget? banner;
    if (Platform.isAndroid) {
      if (_loaded && _ad != null) {
        banner = SizedBox(
          height: _bannerHeight,
          child: cauly.AdWidget(ad: _ad!),
        );
      }
    } else if (Platform.isIOS) {
      if (_iosInitialized) {
        banner = const SizedBox(
          height: _bannerHeight,
          child: UiKitView(
            viewType: _iosBannerViewType,
            layoutDirection: TextDirection.ltr,
            creationParams: <String, dynamic>{},
            creationParamsCodec: StandardMessageCodec(),
          ),
        );
      }
    }

    if (banner == null) return const SizedBox.shrink();

    final content = ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: banner,
    );

    return Padding(
      padding: widget.padding,
      child: widget.highlightAdLabel
          ? Stack(
              children: [
                content,
                Positioned(top: 8, right: 8, child: _adLabel()),
              ],
            )
          : content,
    );
  }

  Widget _adLabel() => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(
          color: AppTheme.primaryColor,
          borderRadius: BorderRadius.circular(6),
        ),
        child: const Text(
          '광고',
          style: TextStyle(
            color: Colors.white,
            fontSize: 11,
            fontWeight: FontWeight.w700,
          ),
        ),
      );
}
