import 'dart:math' as math;
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show MissingPluginException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import '../../config/theme.dart';
import '../../core/utils/location_utils.dart';
import '../../core/utils/permission_helper.dart';
import '../../models/pin.dart';
import '../../providers/pin_provider.dart';
import '../../widgets/map/sport_marker.dart';
import '../../widgets/map/map_zoom_buttons.dart';
import '../../widgets/map/pin_search_sheet.dart';
import '../../widgets/common/safe_bottom_sheet.dart';
import '../profile/profile_screen.dart';
import 'pin_detail_sheet.dart';

/// 핀 지도 탭 화면
class MapScreen extends ConsumerStatefulWidget {
  /// 진입 시 강제로 포커싱할 핀 ID (selectedPinProvider보다 우선)
  final String? focusPinId;

  const MapScreen({super.key, this.focusPinId});

  @override
  ConsumerState<MapScreen> createState() => _MapScreenState();
}

class _MapScreenState extends ConsumerState<MapScreen> {
  NaverMapController? _mapController;
  NLatLng _currentLocation = const NLatLng(37.5665, 126.9780);
  bool _hasLocation = false;
  bool _locationDenied = false;
  bool _mapReady = false;
  bool _isAddingMarkers = false; // 마커 생성 진행 중 플래그
  Pin? _selectedPin;
  List<Pin>? _lastPins;
  bool _didAutoNavigateToFavoritePin = false;

  // 클러스터링 관련
  double _currentZoom = 11.0;
  static final Map<int, NOverlayImage> _clusterIconCache = {};
  // 핀 마커 아이콘 캐시 — 같은 (label, isSelected) 조합은 한 번만 렌더링한다.
  // fromWidget(await) 가 마커마다 메인 isolate를 점유해 시트 호출까지 막는 게
  // "지도 다 그리고 시트 뜨는" 증상의 원인이었다.
  static final Map<String, NOverlayImage> _pinIconCache = {};


  @override
  void initState() {
    super.initState();
    _initLocation();
  }

  Future<void> _initLocation() async {
    // E2E 테스트에선 권한 다이얼로그 차단
    const isE2E = bool.fromEnvironment('TEST_MODE', defaultValue: false);
    if (isE2E) {
      if (mounted) setState(() => _locationDenied = true);
      return;
    }

    final serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      if (mounted) setState(() => _locationDenied = true);
      return;
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }

    if (permission == LocationPermission.deniedForever) {
      if (mounted) {
        setState(() => _locationDenied = true);
        await PermissionHelper.showLocationDeniedDialog(context);
      }
      return;
    }

    if (permission == LocationPermission.denied) {
      if (mounted) setState(() => _locationDenied = true);
      return;
    }

    final pos = await LocationUtils.getCurrentPosition();
    if (pos == null || !mounted) return;
    setState(() {
      _currentLocation = NLatLng(pos.latitude, pos.longitude);
      _hasLocation = true;
      _locationDenied = false;
    });
    // 홈그라운드로 이미 이동했으면 GPS 위치로 덮어쓰지 않음
    if (!_didAutoNavigateToFavoritePin) {
      _mapController?.updateCamera(
        NCameraUpdate.scrollAndZoomTo(target: _currentLocation, zoom: 13),
      );
    }
  }

  // ─── 클러스터링 ───────────────────────────────────────────────────

  /// 줌 레벨에 따른 클러스터 반경 (도 단위)
  double _clusterRadius() {
    if (_currentZoom >= 13) return 0;
    if (_currentZoom >= 11) return 0.008;
    if (_currentZoom >= 9) return 0.03;
    if (_currentZoom >= 7) return 0.15;
    if (_currentZoom >= 5) return 0.7;
    return 1.5;
  }

  /// 그리드 기반 클러스터링 (레퍼런스 앱 mongol-community/places_map_page 패턴)
  List<_ClusterOrPin> _computeClusters(List<Pin> pins) {
    final radius = _clusterRadius();
    if (radius == 0) return pins.map((p) => _ClusterOrPin(pin: p)).toList();

    final results = <_ClusterOrPin>[];
    final used = List.filled(pins.length, false);

    for (int i = 0; i < pins.length; i++) {
      if (used[i]) continue;
      final group = <Pin>[pins[i]];
      used[i] = true;
      for (int j = i + 1; j < pins.length; j++) {
        if (used[j]) continue;
        final dx = pins[i].centerLatitude - pins[j].centerLatitude;
        final dy = pins[i].centerLongitude - pins[j].centerLongitude;
        if (math.sqrt(dx * dx + dy * dy) < radius) {
          group.add(pins[j]);
          used[j] = true;
        }
      }
      if (group.length == 1) {
        results.add(_ClusterOrPin(pin: group.first));
      } else {
        final avgLat = group.fold<double>(0, (s, p) => s + p.centerLatitude) / group.length;
        final avgLng = group.fold<double>(0, (s, p) => s + p.centerLongitude) / group.length;
        results.add(_ClusterOrPin(clusterLat: avgLat, clusterLng: avgLng, clusterCount: group.length, pins: group));
      }
    }
    return results;
  }

  /// 클러스터 원형 아이콘 Canvas 렌더링
  /// count < 5: 오렌지(primary), 5 ≤ count < 10: 블루(accept), count ≥ 10: 레드(reject)
  static Future<NOverlayImage> _createClusterIcon(int count) async {
    final cached = _clusterIconCache[count];
    if (cached != null) return cached;

    final double size = count >= 10 ? 220 : (count >= 5 ? 200 : 175);
    final double fontSize = count >= 10 ? 68 : (count >= 5 ? 60 : 52);

    // 구간별 색상
    final Color clusterColor = count >= 10
        ? AppTheme.rejectColor          // 10개 이상: 레드
        : (count >= 5
            ? AppTheme.acceptColor      // 5~9: 블루
            : AppTheme.primaryColor);   // 1~4: 오렌지

    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    final center = Offset(size / 2, size / 2);
    final r = size / 2;

    // 외곽 글로우
    canvas.drawCircle(center, r, Paint()..color = clusterColor.withValues(alpha: 0.25));
    // 메인 원
    canvas.drawCircle(center, r - 9, Paint()..color = clusterColor);

    // 숫자
    final textPainter = TextPainter(textDirection: ui.TextDirection.ltr, textAlign: TextAlign.center);
    textPainter.text = TextSpan(
      text: count > 99 ? '99+' : '$count',
      style: TextStyle(fontSize: fontSize, fontWeight: FontWeight.w800, color: Colors.white),
    );
    textPainter.layout();
    textPainter.paint(canvas, Offset((size - textPainter.width) / 2, (size - textPainter.height) / 2));

    final picture = recorder.endRecording();
    final image = await picture.toImage(size.toInt(), size.toInt());
    final byteData = await image.toByteData(format: ui.ImageByteFormat.png);
    final icon = await NOverlayImage.fromByteArray(byteData!.buffer.asUint8List());
    _clusterIconCache[count] = icon;
    return icon;
  }

  // ─── 마커 ─────────────────────────────────────────────────────────

  void _onPinTap(Pin pin) {
    setState(() => _selectedPin = pin);
    _mapController?.updateCamera(
      NCameraUpdate.scrollAndZoomTo(
        target: NLatLng(pin.centerLatitude, pin.centerLongitude),
        zoom: 14,
      ),
    );
    _showPinDetail(pin);
  }

  void _showPinDetail(Pin pin) {
    showAppBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      useRootNavigator: true,
      insetForBottomNav: false,
      builder: (sheetCtx) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => Navigator.of(sheetCtx).pop(),
        child: DraggableScrollableSheet(
          initialChildSize: 0.5,
          minChildSize: 0.3,
          maxChildSize: 0.85,
          builder: (context, scrollController) => GestureDetector(
            onTap: () {},
            child: Container(
              decoration: const BoxDecoration(
                color: Color(0xFF1A1A1A),
                borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
              ),
              child: SingleChildScrollView(
                controller: scrollController,
                child: PinDetailSheet(pin: pin),
              ),
            ),
          ),
        ),
      ),
    );
  }

  void _addPinMarkers(List<Pin> pins) async {
    if (!_mapReady || _mapController == null || !mounted) return;
    if (_isAddingMarkers) return; // 이전 작업 진행 중이면 스킵
    _isAddingMarkers = true;

    // ★ 자동 시트 호출은 마커 그리기보다 먼저 — 마커 그리기는 비동기로 시간이
    //   걸려, 그 사이 사용자가 다른 탭으로 가버리면 시트가 다른 탭 위에 떠 보이는
    //   race 가 발생한다. (마커는 백그라운드에서 계속 그려져도 무해.)
    _tryAutoOpenFavoriteSheet(pins);

    try {
      // native view dispose race로 MissingPluginException 가능 — 무해하게 흡수
      try {
        _mapController!.clearOverlays();
      } on MissingPluginException catch (_) {
        return;
      }
      final clusters = _computeClusters(pins);

      for (final item in clusters) {
        // 매 반복마다 취소 조건 체크
        if (!mounted || !_isAddingMarkers) return;

        if (item.isCluster) {
          final icon = await _createClusterIcon(item.clusterCount!);
          if (!mounted || !_isAddingMarkers) return;
          final marker = NMarker(
            id: 'cluster_${item.clusterLat}_${item.clusterLng}',
            position: NLatLng(item.clusterLat!, item.clusterLng!),
            icon: icon,
            anchor: const NPoint(0.5, 0.5),
          );
          marker.setOnTapListener((_) {
            _mapController?.updateCamera(
              NCameraUpdate.scrollAndZoomTo(
                target: NLatLng(item.clusterLat!, item.clusterLng!),
                zoom: _currentZoom + 2,
              ),
            );
          });
          if (!mounted || !_isAddingMarkers || _mapController == null) return;
          try {
            _mapController!.addOverlay(marker);
          } on MissingPluginException catch (_) {
            return;
          }
        } else {
          final pin = item.pin!;
          final isSelected = pin.id == _selectedPin?.id;
          final width = (pin.name.length * 14.0 + 32).clamp(70.0, 220.0);
          const height = 46.0;

          if (!mounted || !_isAddingMarkers) return;

          // 캐시 우선 — 같은 (label, isSelected) 면 fromWidget 을 호출하지 않는다.
          final cacheKey = '${pin.name}|$isSelected';
          NOverlayImage? icon = _pinIconCache[cacheKey];
          if (icon == null) {
            try {
              if (!mounted) return;
              icon = await NOverlayImage.fromWidget(
                widget: SizedBox(
                  width: width, height: height,
                  child: SportPinMarker(label: pin.name, isSelected: isSelected),
                ),
                size: Size(width, height),
                context: context,
              );
              _pinIconCache[cacheKey] = icon;
            } catch (e) {
              debugPrint('[MapScreen] NOverlayImage 생성 실패: $e');
              continue;
            }
          }

          if (!mounted || !_isAddingMarkers || _mapController == null) return;
          final marker = NMarker(
            id: pin.id,
            position: NLatLng(pin.centerLatitude, pin.centerLongitude),
            icon: icon,
            anchor: const NPoint(0.5, 1.0),
          );
          marker.setOnTapListener((_) => _onPinTap(pin));
          try {
            _mapController!.addOverlay(marker);
          } on MissingPluginException catch (_) {
            return;
          }
        }
      }
    } finally {
      _isAddingMarkers = false;
    }

    _lastPins = pins;
  }

  /// 진입 시 자동으로 핀 상세 시트를 띄운다 (세션 1회).
  /// - focusPinId(매칭 카드 등에서 전달) 우선
  /// - 없으면 selectedPinProvider(홈그라운드)
  /// 시트가 마커 생성 race로 다른 탭에 뜨지 않도록 마커 그리기 전에 호출되며,
  /// 발화 시점에 핀 탭(/map) 라우트에서 벗어났으면 띄우지 않는다.
  void _tryAutoOpenFavoriteSheet(List<Pin> pins) {
    if (_didAutoNavigateToFavoritePin) return;

    Pin? target;
    if (widget.focusPinId != null) {
      for (final p in pins) {
        if (p.id == widget.focusPinId) {
          target = p;
          break;
        }
      }
    }
    target ??= ref.read(selectedPinProvider);
    if (target == null) return;

    _didAutoNavigateToFavoritePin = true;
    final pin = target;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      // PostFrame 사이 사용자가 다른 탭으로 떠났으면 시트를 띄우지 않는다.
      final loc = GoRouterState.of(context).uri.path;
      if (!loc.startsWith('/map')) return;
      _onPinTap(pin);
    });
  }

  void _goToMyLocation() async {
    if (!_hasLocation) {
      await _initLocation();
      return;
    }

    // 현재 카메라가 내 위치 근처(약 500m 이내)인지 확인 → 홈그라운드로 토글
    final pos = await _mapController?.getCameraPosition();
    final favoritePin = ref.read(selectedPinProvider);
    final atMyLocation = pos != null &&
        (pos.target.latitude - _currentLocation.latitude).abs() < 0.005 &&
        (pos.target.longitude - _currentLocation.longitude).abs() < 0.005;

    if (atMyLocation && favoritePin != null) {
      _mapController?.updateCamera(
        NCameraUpdate.scrollAndZoomTo(
          target: NLatLng(favoritePin.centerLatitude, favoritePin.centerLongitude),
          zoom: 14,
        ),
      );
    } else {
      _mapController?.updateCamera(
        NCameraUpdate.scrollAndZoomTo(target: _currentLocation, zoom: 13),
      );
    }
  }

  void _showSearchSheet(List<Pin> allPins) {
    showAppBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (sheetContext) => PinSearchSheet(
        allPins: allPins,
        userLocation: _hasLocation ? _currentLocation : null,
        onPinSelected: (pin) {
          Navigator.of(sheetContext).pop();
          _onPinTap(pin);
        },
      ),
    );
  }

  @override
  void dispose() {
    _isAddingMarkers = false; // 마커 생성 중이면 취소
    _mapController = null;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pinsAsync = ref.watch(allPinsProvider);

    ref.listen(allPinsProvider, (_, next) {
      next.whenData((pins) {
        if (mounted && _mapReady) _addPinMarkers(pins);
      });
    });

    return Scaffold(
      body: Stack(
        children: [
          Builder(builder: (context) {
            final favoritePin = ref.read(selectedPinProvider);
            final initialTarget = favoritePin != null
                ? NLatLng(favoritePin.centerLatitude, favoritePin.centerLongitude)
                : _currentLocation;
            final initialZoom = favoritePin != null ? 14.0 : (_hasLocation ? 13.0 : 11.0);
            return NaverMap(
            options: NaverMapViewOptions(
              initialCameraPosition: NCameraPosition(target: initialTarget, zoom: initialZoom),
              extent: const NLatLngBounds(
                southWest: NLatLng(33.0, 124.5),
                northEast: NLatLng(38.7, 132.0),
              ),
              mapType: NMapType.navi,
              nightModeEnable: true,
              locationButtonEnable: false,
              rotationGesturesEnable: false,
              minZoom: 6,
              maxZoom: 19,
            ),
            onMapReady: (controller) async {
              _mapController = controller;
              _mapReady = true;
              // 1) 내 위치 점 표시 먼저
              try {
                if (await LocationUtils.hasPermission() && mounted) {
                  controller.setLocationTrackingMode(NLocationTrackingMode.noFollow);
                }
              } catch (e) {
                debugPrint('[MapScreen] 위치 트래킹 설정 실패: $e');
              }
              if (!mounted) return;
              // 2) 마커 (async, 백그라운드에서 진행 — 자동 바텀시트는 _addPinMarkers 내부에서 처리)
              final pins = pinsAsync.valueOrNull;
              if (pins != null && pins.isNotEmpty) _addPinMarkers(pins);
              // 3) 카메라 강제 — favoritePin은 initialCameraPosition에서 이미 처리됨.
              //    favoritePin이 없을 때만 GPS 위치로 카메라 보정.
              //    (favoritePin이 있으면 _addPinMarkers가 _onPinTap을 통해 카메라 이동 + 바텀시트 동시 처리)
              if (favoritePin == null && _hasLocation) {
                controller.updateCamera(NCameraUpdate.scrollAndZoomTo(target: _currentLocation, zoom: 13));
              }
            },
            onCameraIdle: () async {
              final pos = await _mapController?.getCameraPosition();
              if (pos == null) return;
              final newZoom = pos.zoom;
              if ((_currentZoom - newZoom).abs() > 0.5) {
                _currentZoom = newZoom;
                final pins = _lastPins ?? pinsAsync.valueOrNull;
                if (pins != null && mounted) _addPinMarkers(pins);
              }
            },
            );
          }),

          // 상단 오버레이
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: Row(
                children: [
                  Container(
                    width: 44, height: 44,
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(
                        begin: Alignment.topLeft, end: Alignment.bottomRight,
                        colors: [AppTheme.primaryColor, AppTheme.primaryDark],
                      ),
                      borderRadius: BorderRadius.circular(12),
                      boxShadow: [BoxShadow(color: AppTheme.primaryColor.withValues(alpha: 0.3), blurRadius: 8, offset: const Offset(0, 2))],
                    ),
                    child: const Center(child: Text('P', style: TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.w900))),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: GestureDetector(
                      onTap: () {
                        final pins = pinsAsync.valueOrNull;
                        if (pins != null) _showSearchSheet(pins);
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(12),
                          boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.1), blurRadius: 10, offset: const Offset(0, 2))],
                        ),
                        child: const Row(children: [
                          Icon(Icons.search_rounded, color: AppTheme.textSecondary, size: 18),
                          SizedBox(width: 8),
                          Text('지역 검색', style: TextStyle(color: AppTheme.textDisabled, fontSize: 14)),
                        ]),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),

          // 위치 권한 안내 배너
          if (_locationDenied)
            Positioned(
              top: 0, left: 0, right: 0,
              child: SafeArea(
                child: Padding(
                  padding: const EdgeInsets.only(top: 68),
                  child: Center(
                    child: GestureDetector(
                      onTap: () => Geolocator.openAppSettings(),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                        decoration: BoxDecoration(
                          color: Colors.orange.shade50,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: Colors.orange.shade200),
                          boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.1), blurRadius: 8)],
                        ),
                        child: const Row(mainAxisSize: MainAxisSize.min, children: [
                          Icon(Icons.location_off, color: Colors.orange, size: 16),
                          SizedBox(width: 8),
                          Text('위치 권한을 허용해주세요 (탭하여 설정)', style: TextStyle(fontSize: 12, color: Colors.orange)),
                        ]),
                      ),
                    ),
                  ),
                ),
              ),
            ),

          // 핀 로딩/에러 인디케이터
          pinsAsync.when(
            loading: () => Positioned(
              top: 0, left: 0, right: 0,
              child: SafeArea(
                child: Padding(
                  padding: const EdgeInsets.only(top: 68),
                  child: Center(
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                      decoration: BoxDecoration(
                        color: Colors.white, borderRadius: BorderRadius.circular(20),
                        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.1), blurRadius: 8)],
                      ),
                      child: const Row(mainAxisSize: MainAxisSize.min, children: [
                        SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: AppTheme.primaryColor)),
                        SizedBox(width: 8),
                        Text('핀 로딩 중...', style: TextStyle(fontSize: 12, color: AppTheme.textSecondary)),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
            error: (e, _) => Positioned(
              top: 0, left: 0, right: 0,
              child: SafeArea(
                child: Padding(
                  padding: const EdgeInsets.only(top: 68),
                  child: Center(
                    child: GestureDetector(
                      onTap: () => ref.invalidate(allPinsProvider),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                        decoration: BoxDecoration(
                          color: Colors.red.shade50, borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: Colors.red.shade200),
                        ),
                        child: Row(mainAxisSize: MainAxisSize.min, children: [
                          Icon(Icons.error_outline, color: Colors.red.shade400, size: 16),
                          const SizedBox(width: 8),
                          const Text('핀 로드 실패 (탭하여 재시도)', style: TextStyle(fontSize: 12, color: Colors.red)),
                        ]),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            data: (_) => const SizedBox(),
          ),

          // 현재 위치 버튼
          Positioned(
            right: 16, top: MediaQuery.of(context).padding.top + 68,
            child: FloatingActionButton.small(
              heroTag: 'location',
              onPressed: _goToMyLocation,
              backgroundColor: const Color(0xFF1E1E1E),
              foregroundColor: _hasLocation ? AppTheme.primaryColor : AppTheme.textSecondary,
              elevation: 6,
              child: const Icon(Icons.my_location_rounded),
            ),
          ),

          // 줌 버튼
          Positioned(
            right: 16,
            bottom: 120,
            child: MapZoomButtons(mapController: _mapController),
          ),

          // 핀 개수 표시
          if (pinsAsync.valueOrNull != null)
            Positioned(
              left: 16, top: MediaQuery.of(context).padding.top + 72,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: Colors.white, borderRadius: BorderRadius.circular(16),
                  boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.1), blurRadius: 6)],
                ),
                child: Text(
                  '핀 ${pinsAsync.valueOrNull!.length}개',
                  style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.textSecondary),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 클러스터 또는 개별 핀을 나타내는 헬퍼 클래스
class _ClusterOrPin {
  final Pin? pin;
  final double? clusterLat;
  final double? clusterLng;
  final int? clusterCount;
  final List<Pin>? pins;

  _ClusterOrPin({this.pin, this.clusterLat, this.clusterLng, this.clusterCount, this.pins});

  bool get isCluster => clusterCount != null;
}
