import 'dart:math' as math;
import 'dart:math' show sin, cos, sqrt, atan2, pi;
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import 'package:geolocator/geolocator.dart';
import '../../config/theme.dart';
import '../../core/utils/location_utils.dart';
import '../../core/utils/permission_helper.dart';
import '../../models/pin.dart';
import '../../providers/pin_provider.dart';
import '../../widgets/map/sport_marker.dart';
import '../../widgets/map/map_zoom_buttons.dart';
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
    // 자주가는 핀으로 이미 이동했으면 GPS 위치로 덮어쓰지 않음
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

    try {
      _mapController!.clearOverlays();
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
          if (!mounted || !_isAddingMarkers) return;
          _mapController!.addOverlay(marker);
        } else {
          final pin = item.pin!;
          final isSelected = pin.id == _selectedPin?.id;
          final width = (pin.name.length * 14.0 + 32).clamp(70.0, 220.0);
          const height = 46.0;

          if (!mounted || !_isAddingMarkers) return;

          // fromWidget 전 context 유효성 재확인
          final NOverlayImage icon;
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
          } catch (e) {
            debugPrint('[MapScreen] NOverlayImage 생성 실패: $e');
            continue;
          }

          if (!mounted || !_isAddingMarkers) return;
          final marker = NMarker(
            id: pin.id,
            position: NLatLng(pin.centerLatitude, pin.centerLongitude),
            icon: icon,
            anchor: const NPoint(0.5, 1.0),
          );
          marker.setOnTapListener((_) => _onPinTap(pin));
          _mapController!.addOverlay(marker);
        }
      }
    } finally {
      _isAddingMarkers = false;
    }

    _lastPins = pins;

    // focusPinId 우선 처리: 매칭 카드 등에서 특정 핀으로 진입한 경우 해당 핀 포커스 + 상세 시트 오픈
    if (!_didAutoNavigateToFavoritePin && widget.focusPinId != null) {
      final target = pins.firstWhere(
        (p) => p.id == widget.focusPinId,
        orElse: () => pins.first,
      );
      if (target.id == widget.focusPinId) {
        _didAutoNavigateToFavoritePin = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          _onPinTap(target);
        });
        return;
      }
    }

    if (!_didAutoNavigateToFavoritePin) {
      final favoritePin = ref.read(selectedPinProvider);
      if (favoritePin != null) {
        _didAutoNavigateToFavoritePin = true;
        // 자주 가는 핀 위치로 이동하고 상세 바텀시트 자동 오픈 (세션 1회)
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          _onPinTap(favoritePin);
        });
      }
      // favoritePin이 null이면 _didAutoNavigateToFavoritePin은 false 유지
      // → ref.listen에서 로드 완료 시 이동
    }
  }

  void _goToMyLocation() async {
    if (!_hasLocation) {
      await _initLocation();
      return;
    }

    // 현재 카메라가 내 위치 근처(약 500m 이내)인지 확인 → 자주 가는 핀으로 토글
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
      builder: (sheetContext) => _PinSearchSheet(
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
              mapType: NMapType.navi,
              nightModeEnable: true,
              locationButtonEnable: false,
              rotationGesturesEnable: false,
              minZoom: 6,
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

/// 핀 검색 바텀 시트
class _PinSearchSheet extends StatefulWidget {
  final List<Pin> allPins;
  final void Function(Pin pin) onPinSelected;
  final NLatLng? userLocation;

  const _PinSearchSheet({required this.allPins, required this.onPinSelected, this.userLocation});

  @override
  State<_PinSearchSheet> createState() => _PinSearchSheetState();
}

class _PinSearchSheetState extends State<_PinSearchSheet> {
  final _searchController = TextEditingController();
  List<Pin> _filtered = [];

  @override
  void initState() {
    super.initState();
    _filtered = _sortedByDistance(widget.allPins);
    _searchController.addListener(_onSearchChanged);
  }

  @override
  void dispose() {
    _searchController.removeListener(_onSearchChanged);
    _searchController.dispose();
    super.dispose();
  }

  double _distanceTo(Pin pin) {
    final loc = widget.userLocation;
    if (loc == null) return double.maxFinite;
    const r = 6371.0;
    final dLat = (pin.centerLatitude - loc.latitude) * pi / 180;
    final dLng = (pin.centerLongitude - loc.longitude) * pi / 180;
    final a = sin(dLat / 2) * sin(dLat / 2) +
        cos(loc.latitude * pi / 180) * cos(pin.centerLatitude * pi / 180) * sin(dLng / 2) * sin(dLng / 2);
    return r * 2 * atan2(sqrt(a), sqrt(1 - a));
  }

  List<Pin> _sortedByDistance(List<Pin> pins) {
    final sorted = List<Pin>.from(pins);
    sorted.sort((a, b) => _distanceTo(a).compareTo(_distanceTo(b)));
    return sorted;
  }

  void _onSearchChanged() {
    final query = _searchController.text.trim().toLowerCase();
    setState(() {
      if (query.isEmpty) {
        _filtered = _sortedByDistance(widget.allPins);
      } else {
        _filtered = _sortedByDistance(widget.allPins.where((p) {
          if (p.name.toLowerCase().contains(query)) return true;
          for (final k in p.searchKeywords) {
            if (k.toLowerCase().contains(query)) return true;
          }
          return false;
        }).toList());
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: true,
      bottom: false,
      child: Container(
        height: MediaQuery.of(context).size.height * 0.75,
        decoration: const BoxDecoration(
          color: Color(0xFF1A1A1A),
          borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
        ),
        child: Column(
          children: [
            Container(
              margin: const EdgeInsets.only(top: 12),
              width: 40, height: 4,
              decoration: BoxDecoration(color: const Color(0xFF555555), borderRadius: BorderRadius.circular(2)),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 8, 12),
              child: Row(children: [
                const Icon(Icons.search_rounded, color: AppTheme.primaryColor),
                const SizedBox(width: 8),
                const Text('핀 검색', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: Colors.white)),
                const Spacer(),
                IconButton(icon: const Icon(Icons.close, color: Colors.white70), onPressed: () => Navigator.of(context).pop()),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: TextField(
                controller: _searchController,
                autofocus: true,
                style: const TextStyle(color: Colors.white),
                decoration: InputDecoration(
                  hintText: '핀 이름으로 검색',
                  hintStyle: TextStyle(color: Colors.white.withValues(alpha: 0.4)),
                  prefixIcon: Icon(Icons.search_rounded, color: Colors.white.withValues(alpha: 0.5)),
                  suffixIcon: _searchController.text.isNotEmpty
                      ? IconButton(icon: const Icon(Icons.clear, size: 18, color: Colors.white70), onPressed: () => _searchController.clear())
                      : null,
                  filled: true,
                  fillColor: const Color(0xFF2A2A2A),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
                  contentPadding: const EdgeInsets.symmetric(vertical: 12),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 4),
              child: Row(children: [
                Text('${_filtered.length}개', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.textSecondary)),
              ]),
            ),
            Divider(height: 1, color: Colors.white.withValues(alpha: 0.1)),
            Expanded(
              child: _filtered.isEmpty
                  ? const Center(child: Text('검색 결과가 없습니다.', style: TextStyle(color: AppTheme.textSecondary)))
                  : ListView.separated(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      itemCount: _filtered.length,
                      separatorBuilder: (_, __) => Divider(height: 1, indent: 16, endIndent: 16, color: Colors.white.withValues(alpha: 0.08)),
                      itemBuilder: (context, index) {
                        final pin = _filtered[index];
                        return ListTile(
                          leading: Container(
                            width: 40, height: 40,
                            decoration: BoxDecoration(color: AppTheme.primaryColor.withOpacity(0.08), shape: BoxShape.circle),
                            child: const Icon(Icons.push_pin_outlined, size: 20, color: AppTheme.primaryColor),
                          ),
                          title: Text(pin.name, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14, color: Colors.white)),
                          subtitle: Text('${pin.levelDisplayName} · 유저 ${pin.userCount}명',
                              style: const TextStyle(fontSize: 11, color: AppTheme.textSecondary)),
                          trailing: Icon(Icons.chevron_right, color: Colors.white.withValues(alpha: 0.3)),
                          onTap: () => widget.onPinSelected(pin),
                        );
                      },
                    ),
            ),
            SizedBox(height: MediaQuery.of(context).padding.bottom + 8),
          ],
        ),
      ),
    );
  }
}
