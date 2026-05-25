import 'dart:math' as math;
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show MissingPluginException;
import 'package:flutter_naver_map/flutter_naver_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../config/theme.dart';
import '../../config/sport_rules.dart';
import '../../core/auth/verification_gate.dart';
import '../../core/utils/location_utils.dart';
import '../../models/open_room.dart';
import '../../providers/open_room_provider.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/common/app_toast.dart';
import 'open_room_preview_sheet.dart';

/// 번개 탭 (인덱스 2) 진입점
///
/// - 상단: 종목 카테고리 필터 바 (OPEN_ROOM_SPORTS 화이트리스트)
/// - 탭 전환: 지도 뷰 / 목록 뷰
/// - FAB: 번개 만들기 → /open-rooms/create
class OpenRoomTabScreen extends ConsumerStatefulWidget {
  const OpenRoomTabScreen({super.key});

  @override
  ConsumerState<OpenRoomTabScreen> createState() => _OpenRoomTabScreenState();
}

class _OpenRoomTabScreenState extends ConsumerState<OpenRoomTabScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  NaverMapController? _mapController;
  bool _mapReady = false;
  bool _isAddingMarkers = false;
  double _currentZoom = 10.0;
  double? _userLat;
  double? _userLng;
  bool _sortByDistance = true; // 거리순 정렬 기본값
  static final Map<String, NOverlayImage> _roomMarkerCache = {};

  @override
  void initState() {
    super.initState();
    // 기본 탭: 목록 (인덱스 1) — 사용자 요청
    _tabController = TabController(length: 2, vsync: this, initialIndex: 1);
    _tabController.addListener(() {
      if (!_tabController.indexIsChanging) setState(() {});
    });
    _fetchUserLocation();
  }

  Future<void> _fetchUserLocation() async {
    try {
      final pos = await LocationUtils.getCurrentPosition();
      if (pos != null && mounted) {
        setState(() {
          _userLat = pos.latitude;
          _userLng = pos.longitude;
        });
      }
    } catch (_) {}
  }

  @override
  void dispose() {
    _tabController.dispose();
    // native view 사라진 뒤 stale controller 호출 방지 (MissingPluginException)
    _mapController = null;
    super.dispose();
  }

  // ─── 클러스터링 (map_screen.dart 패턴 재사용) ───

  double _clusterRadius() {
    if (_currentZoom >= 13) return 0;
    if (_currentZoom >= 11) return 0.008;
    if (_currentZoom >= 9) return 0.03;
    if (_currentZoom >= 7) return 0.15;
    if (_currentZoom >= 5) return 0.7;
    return 1.5;
  }

  List<_RoomCluster> _computeClusters(List<OpenRoom> rooms) {
    final radius = _clusterRadius();
    if (radius == 0) return rooms.map((r) => _RoomCluster(room: r)).toList();

    final results = <_RoomCluster>[];
    final used = List.filled(rooms.length, false);

    for (int i = 0; i < rooms.length; i++) {
      if (used[i]) continue;
      final group = <OpenRoom>[rooms[i]];
      used[i] = true;
      for (int j = i + 1; j < rooms.length; j++) {
        if (used[j]) continue;
        final dx = rooms[i].venueLatitude - rooms[j].venueLatitude;
        final dy = rooms[i].venueLongitude - rooms[j].venueLongitude;
        if (math.sqrt(dx * dx + dy * dy) < radius) {
          group.add(rooms[j]);
          used[j] = true;
        }
      }
      if (group.length == 1) {
        results.add(_RoomCluster(room: group.first));
      } else {
        final avgLat =
            group.fold<double>(0, (s, r) => s + r.venueLatitude) / group.length;
        final avgLng =
            group.fold<double>(0, (s, r) => s + r.venueLongitude) / group.length;
        results.add(_RoomCluster(
          clusterLat: avgLat,
          clusterLng: avgLng,
          count: group.length,
          rooms: group,
        ));
      }
    }
    return results;
  }

  Future<NOverlayImage> _createClusterIcon(int count) async {
    final key = 'cluster_$count';
    if (_roomMarkerCache.containsKey(key)) return _roomMarkerCache[key]!;

    const double size = 180;
    const double fontSize = 52;
    final color = AppTheme.primaryColor;

    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    const center = Offset(size / 2, size / 2);

    canvas.drawCircle(
        center, size / 2, Paint()..color = color.withValues(alpha: 0.25));
    canvas.drawCircle(
        center, size / 2 - 9, Paint()..color = color);

    final textPainter = TextPainter(
        textDirection: ui.TextDirection.ltr, textAlign: TextAlign.center);
    textPainter.text = TextSpan(
      text: count > 99 ? '99+' : '$count',
      style: const TextStyle(
          fontSize: fontSize,
          fontWeight: FontWeight.w800,
          color: Colors.white),
    );
    textPainter.layout();
    textPainter.paint(
        canvas,
        Offset((size - textPainter.width) / 2,
            (size - textPainter.height) / 2));

    final picture = recorder.endRecording();
    final image = await picture.toImage(size.toInt(), size.toInt());
    final byteData = await image.toByteData(format: ui.ImageByteFormat.png);
    final icon =
        await NOverlayImage.fromByteArray(byteData!.buffer.asUint8List());
    _roomMarkerCache[key] = icon;
    return icon;
  }

  Future<NOverlayImage> _createRoomMarkerIcon(OpenRoom room) async {
    final cacheKey = '${room.sportType}_${room.status}';
    if (_roomMarkerCache.containsKey(cacheKey)) {
      return _roomMarkerCache[cacheKey]!;
    }

    final colors = AppTheme.sportGradient(room.sportType);
    final color = colors.first;

    const double w = 160;
    const double h = 52;

    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);

    final rRect = RRect.fromRectAndRadius(
        const Rect.fromLTWH(0, 0, w, h), const Radius.circular(12));

    final paint = Paint()
      ..shader = LinearGradient(colors: colors)
          .createShader(const Rect.fromLTWH(0, 0, w, h));
    canvas.drawRRect(rRect, paint);

    // 작은 사각형 핀 모양 꼬리
    final path = Path()
      ..moveTo(w / 2 - 6, h)
      ..lineTo(w / 2, h + 8)
      ..lineTo(w / 2 + 6, h)
      ..close();
    canvas.drawPath(path, Paint()..color = color);

    final textPainter = TextPainter(
        textDirection: ui.TextDirection.ltr, textAlign: TextAlign.center);
    final label = sportDisplayName(room.sportType);
    textPainter.text = TextSpan(
      text: label,
      style: const TextStyle(
          fontSize: 22, fontWeight: FontWeight.w700, color: Colors.white),
    );
    textPainter.layout(maxWidth: w - 16);
    textPainter.paint(
        canvas,
        Offset((w - textPainter.width) / 2,
            (h - textPainter.height) / 2));

    final picture = recorder.endRecording();
    final image = await picture.toImage(w.toInt(), (h + 8).toInt());
    final byteData = await image.toByteData(format: ui.ImageByteFormat.png);
    final icon =
        await NOverlayImage.fromByteArray(byteData!.buffer.asUint8List());
    _roomMarkerCache[cacheKey] = icon;
    return icon;
  }

  void _addRoomMarkers(List<OpenRoom> rooms) async {
    if (!_mapReady || _mapController == null || !mounted) return;
    if (_isAddingMarkers) return;
    _isAddingMarkers = true;

    try {
      // native view dispose race로 MissingPluginException 가능 — 무해하게 흡수
      try {
        _mapController!.clearOverlays();
      } on MissingPluginException catch (_) {
        return;
      }
      final clusters = _computeClusters(rooms);

      for (final item in clusters) {
        if (!mounted || !_isAddingMarkers || _mapController == null) return;

        if (item.isCluster) {
          final icon = await _createClusterIcon(item.count!);
          if (!mounted || !_isAddingMarkers || _mapController == null) return;
          final marker = NMarker(
            id: 'room_cluster_${item.clusterLat}_${item.clusterLng}',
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
          try {
            _mapController!.addOverlay(marker);
          } on MissingPluginException catch (_) {
            return;
          }
        } else {
          final room = item.room!;
          if (!mounted || !_isAddingMarkers || _mapController == null) return;
          NOverlayImage icon;
          try {
            icon = await _createRoomMarkerIcon(room);
          } catch (e) {
            debugPrint('[OpenRoomTab] 마커 생성 실패: $e');
            continue;
          }
          if (!mounted || !_isAddingMarkers || _mapController == null) return;
          final marker = NMarker(
            id: 'room_${room.id}',
            position: NLatLng(room.venueLatitude, room.venueLongitude),
            icon: icon,
            anchor: const NPoint(0.5, 1.0),
          );
          marker.setOnTapListener((_) => _showRoomPreview(room));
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
  }

  void _showRoomPreview(OpenRoom room) {
    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      builder: (_) => OpenRoomPreviewSheet(room: room),
    );
  }

  // ─── 빌드 ───

  @override
  Widget build(BuildContext context) {
    final selectedSport = ref.watch(openRoomSelectedSportProvider);
    final roomsAsync = ref.watch(openRoomListProvider);

    return Scaffold(
      backgroundColor: AppTheme.backgroundDark,
      body: SafeArea(
        child: Column(
          children: [
            // 종목 필터 2줄
            Container(
              color: AppTheme.surfaceDark,
              child: _buildSportFilterBar(selectedSport),
            ),
            // 탭 전환 바 (아이콘만, 슬림)
            Container(
              color: AppTheme.surfaceDark,
              height: 42,
              child: TabBar(
                controller: _tabController,
                labelColor: AppTheme.primaryColor,
                unselectedLabelColor: AppTheme.textSecondary,
                indicatorColor: AppTheme.primaryColor,
                indicatorWeight: 2,
                tabs: const [
                  Tab(icon: Icon(Icons.map_outlined, size: 20), iconMargin: EdgeInsets.zero),
                  Tab(icon: Icon(Icons.list_rounded, size: 20), iconMargin: EdgeInsets.zero),
                ],
              ),
            ),
            Expanded(
              child: TabBarView(
                controller: _tabController,
                // 지도 탭에서 드래그 시 탭 전환 방지 — 상단 아이콘으로만 전환
                physics: const NeverScrollableScrollPhysics(),
                children: [
                  _buildMapView(roomsAsync),
                  _buildListView(roomsAsync),
                ],
              ),
            ),
          ],
        ),
      ),
      floatingActionButton: Padding(
        padding: const EdgeInsets.only(bottom: 80), // 바텀 네비 높이 회피
        child: FloatingActionButton.extended(
          onPressed: () async {
            final verified = await ensurePhoneVerified(context, ref);
            if (!verified) return;
            if (context.mounted) context.push('/open-rooms/create');
          },
          backgroundColor: AppTheme.primaryColor,
          icon: const Icon(Icons.add, color: Colors.white),
          label: const Text(
            '번개 만들기',
            style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
          ),
        ),
      ),
    );
  }

  Widget _buildSportFilterBar(String? selectedSport) {
    // 전체 포함 전체 아이템 목록
    final items = <String?>[null, ...kOpenRoomSports];
    // 2줄 그리드: 가로 스크롤, 열 단위 배치 (짝수 인덱스 → 위, 홀수 인덱스 → 아래)
    final colCount = (items.length / 2).ceil();

    return SizedBox(
      height: 78, // 2줄 분량 (칩 30 * 2 + 간격 8 + 상하 패딩 10)
      child: ListView.builder(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
        itemCount: colCount,
        itemBuilder: (context, colIndex) {
          final topIdx = colIndex * 2;
          final botIdx = topIdx + 1;
          final topSport = items[topIdx];
          final botSport = botIdx < items.length ? items[botIdx] : null;
          final hasBotItem = botIdx < items.length;

          return Padding(
            padding: const EdgeInsets.only(right: 6),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                _buildFilterChip(topSport, selectedSport),
                if (hasBotItem) ...[
                  const SizedBox(height: 6),
                  _buildFilterChip(botSport, selectedSport),
                ],
              ],
            ),
          );
        },
      ),
    );
  }

  Widget _buildFilterChip(String? sport, String? selectedSport) {
    final isAll = sport == null;
    final isSelected = isAll ? selectedSport == null : sport == selectedSport;
    final label = isAll ? '전체' : sportDisplayName(sport);

    return GestureDetector(
      onTap: () {
        final newSport = isSelected && !isAll ? null : sport;
        ref.read(openRoomSelectedSportProvider.notifier).state = newSport;
        ref.read(openRoomListProvider.notifier).filterBySport(newSport);
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
        decoration: BoxDecoration(
          color: isSelected
              ? AppTheme.primaryColor.withValues(alpha: 0.18)
              : Colors.transparent,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: isSelected ? AppTheme.primaryColor : AppTheme.borderColor,
            width: 0.5,
          ),
        ),
        alignment: Alignment.center,
        child: Text(
          label,
          style: TextStyle(
            color: isSelected ? AppTheme.primaryColor : AppTheme.textSecondary,
            fontSize: 12,
            fontWeight: isSelected ? FontWeight.w500 : FontWeight.w300,
          ),
        ),
      ),
    );
  }

  Widget _buildMapView(AsyncValue<List<OpenRoom>> roomsAsync) {
    return Stack(
      children: [
        NaverMap(
          options: NaverMapViewOptions(
            initialCameraPosition: const NCameraPosition(
              target: NLatLng(37.5665, 126.9780),
              zoom: 11,
            ),
            extent: const NLatLngBounds(
              southWest: NLatLng(33.0, 124.5),
              northEast: NLatLng(38.7, 132.0),
            ),
            minZoom: 6,
            maxZoom: 19,
            locationButtonEnable: false, // 직접 FAB 제공
          ),
          onMapReady: (controller) async {
            _mapController = controller;
            _mapReady = true;
            final rooms = roomsAsync.valueOrNull ?? [];
            if (rooms.isNotEmpty) _addRoomMarkers(rooms);
            // 내 위치 활성화
            controller.setLocationTrackingMode(NLocationTrackingMode.noFollow);
            // 내 위치 자동 포커스 + 줌아웃
            if (_userLat == null || _userLng == null) {
              await _fetchUserLocation();
            }
            if (_userLat != null && _userLng != null && mounted) {
              await controller.updateCamera(
                NCameraUpdate.withParams(
                  target: NLatLng(_userLat!, _userLng!),
                  zoom: 10,
                ),
              );
            }
          },
          onCameraChange: (reason, isAnimated) async {
            final pos = await _mapController?.getCameraPosition();
            if (pos != null) {
              _currentZoom = pos.zoom;
              final rooms = roomsAsync.valueOrNull ?? [];
              if (rooms.isNotEmpty) _addRoomMarkers(rooms);
            }
          },
        ),
        // 내 위치로 이동 버튼
        Positioned(
          right: 12,
          top: 12,
          child: FloatingActionButton.small(
            heroTag: 'my_location_fab',
            onPressed: () async {
              if (_mapController == null) {
                AppToast.info('지도 로드 대기 중');
                return;
              }
              if (_userLat == null || _userLng == null) {
                await _fetchUserLocation();
              }
              if (_userLat != null && _userLng != null && mounted) {
                await _mapController!.updateCamera(
                  NCameraUpdate.withParams(
                    target: NLatLng(_userLat!, _userLng!),
                    zoom: 10,
                  ),
                );
              }
            },
            backgroundColor: AppTheme.surfaceDark,
            elevation: 2,
            child: const Icon(Icons.my_location, color: AppTheme.primaryColor, size: 20),
          ),
        ),
        roomsAsync.when(
          data: (rooms) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (mounted) _addRoomMarkers(rooms);
            });
            return const SizedBox.shrink();
          },
          loading: () => const Positioned(
            top: 16,
            left: 0,
            right: 0,
            child: Center(child: LoadingIndicator()),
          ),
          error: (e, _) => Positioned(
            top: 16,
            left: 16,
            right: 16,
            child: Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppTheme.rejectColor.withValues(alpha: 0.9),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                '불러오기 실패',
                style: const TextStyle(color: Colors.white),
                textAlign: TextAlign.center,
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildListView(AsyncValue<List<OpenRoom>> roomsAsync) {
    return roomsAsync.when(
      loading: () => const Center(child: LoadingIndicator()),
      error: (e, _) => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.error_outline, color: AppTheme.textSecondary, size: 48),
            const SizedBox(height: 12),
            Text('불러오기 실패', style: const TextStyle(color: AppTheme.textSecondary)),
            const SizedBox(height: 12),
            TextButton(
              onPressed: () => ref.read(openRoomListProvider.notifier).refresh(),
              child: const Text('다시 시도'),
            ),
          ],
        ),
      ),
      data: (rooms) {
        if (rooms.isEmpty) {
          return Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.meeting_room_outlined,
                    color: AppTheme.textTertiary, size: 64),
                const SizedBox(height: 16),
                const Text(
                  '근처에 열린 번개가 없습니다',
                  style: TextStyle(color: AppTheme.textSecondary, fontSize: 16),
                ),
                const SizedBox(height: 8),
                const Text(
                  '새 번개를 만들어 참여자를 모집해보세요!',
                  style: TextStyle(color: AppTheme.textTertiary, fontSize: 14),
                ),
              ],
            ),
          );
        }

        // 거리순 정렬 적용 (위치 있을 때만, 없으면 서버 순 유지)
        final sortedRooms = List<OpenRoom>.from(rooms);
        if (_sortByDistance && _userLat != null && _userLng != null) {
          double haversine(double lat1, double lng1, double lat2, double lng2) {
            const r = 6371.0;
            final dLat = (lat2 - lat1) * math.pi / 180;
            final dLng = (lng2 - lng1) * math.pi / 180;
            final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
                math.cos(lat1 * math.pi / 180) *
                    math.cos(lat2 * math.pi / 180) *
                    math.sin(dLng / 2) *
                    math.sin(dLng / 2);
            return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
          }

          sortedRooms.sort((a, b) {
            final da = haversine(_userLat!, _userLng!, a.venueLatitude, a.venueLongitude);
            final db = haversine(_userLat!, _userLng!, b.venueLatitude, b.venueLongitude);
            return da.compareTo(db);
          });
        }

        return RefreshIndicator(
          onRefresh: () =>
              ref.read(openRoomListProvider.notifier).refresh(),
          color: AppTheme.primaryColor,
          child: Column(
            children: [
              // 정렬 토글 바
              Container(
                color: AppTheme.surfaceDark,
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                child: Row(
                  children: [
                    GestureDetector(
                      onTap: () => setState(() => _sortByDistance = true),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 150),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                        decoration: BoxDecoration(
                          color: _sortByDistance
                              ? AppTheme.primaryColor.withValues(alpha: 0.15)
                              : Colors.transparent,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: _sortByDistance
                                ? AppTheme.primaryColor
                                : AppTheme.borderColor,
                            width: 0.5,
                          ),
                        ),
                        child: Text(
                          '가까운 순',
                          style: TextStyle(
                            color: _sortByDistance
                                ? AppTheme.primaryColor
                                : AppTheme.textTertiary,
                            fontSize: 12,
                            fontWeight: _sortByDistance
                                ? FontWeight.w600
                                : FontWeight.w400,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    GestureDetector(
                      onTap: () => setState(() => _sortByDistance = false),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 150),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                        decoration: BoxDecoration(
                          color: !_sortByDistance
                              ? AppTheme.primaryColor.withValues(alpha: 0.15)
                              : Colors.transparent,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: !_sortByDistance
                                ? AppTheme.primaryColor
                                : AppTheme.borderColor,
                            width: 0.5,
                          ),
                        ),
                        child: Text(
                          '최신 순',
                          style: TextStyle(
                            color: !_sortByDistance
                                ? AppTheme.primaryColor
                                : AppTheme.textTertiary,
                            fontSize: 12,
                            fontWeight: !_sortByDistance
                                ? FontWeight.w600
                                : FontWeight.w400,
                          ),
                        ),
                      ),
                    ),
                    if (_sortByDistance && _userLat == null) ...[
                      const SizedBox(width: 8),
                      const Text(
                        '(위치 권한 필요)',
                        style: TextStyle(
                            color: AppTheme.textTertiary, fontSize: 11),
                      ),
                    ],
                  ],
                ),
              ),
              Expanded(
                child: ListView.builder(
                  padding: const EdgeInsets.all(16),
                  itemCount: sortedRooms.length,
                  itemBuilder: (context, index) => _OpenRoomCard(
                    room: sortedRooms[index],
                    userLat: _userLat,
                    userLng: _userLng,
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

// ─── 번개 카드 ───

class _OpenRoomCard extends StatelessWidget {
  final OpenRoom room;
  final double? userLat;
  final double? userLng;
  const _OpenRoomCard({required this.room, this.userLat, this.userLng});

  String? _distanceLabel() {
    if (userLat == null || userLng == null) return null;
    if (room.venueLatitude == 0.0 && room.venueLongitude == 0.0) return null;
    const r = 6371.0; // km
    final lat1 = userLat! * math.pi / 180;
    final lat2 = room.venueLatitude * math.pi / 180;
    final dLat = (room.venueLatitude - userLat!) * math.pi / 180;
    final dLng = (room.venueLongitude - userLng!) * math.pi / 180;
    final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(lat1) * math.cos(lat2) * math.sin(dLng / 2) * math.sin(dLng / 2);
    final km = r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
    if (km < 1) return '${(km * 1000).round()}m';
    if (km < 10) return '${km.toStringAsFixed(1)}km';
    return '${km.round()}km';
  }

  @override
  Widget build(BuildContext context) {
    final distance = _distanceLabel();
    final colors = AppTheme.sportGradient(room.sportType);
    final statusLabel = _statusLabel(room.status);
    final statusColor = _statusColor(room.status);

    return GestureDetector(
      onTap: () => context.push('/open-rooms/${room.id}'),
      child: Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: AppTheme.cardLight,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppTheme.borderColor, width: 0.5),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                // 종목 배지
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    gradient: LinearGradient(colors: colors),
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(
                    sportDisplayName(room.sportType),
                    style: const TextStyle(
                        color: Colors.white,
                        fontSize: 11,
                        fontWeight: FontWeight.w700),
                  ),
                ),
                const SizedBox(width: 8),
                // 상태 배지
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  decoration: BoxDecoration(
                    color: statusColor.withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(6),
                    border: Border.all(
                        color: statusColor.withValues(alpha: 0.4), width: 0.5),
                  ),
                  child: Text(
                    statusLabel,
                    style: TextStyle(
                        color: statusColor,
                        fontSize: 11,
                        fontWeight: FontWeight.w600),
                  ),
                ),
                const Spacer(),
                // 미읽음 배지 (내가 참여 중인 번개에만 표시)
                if (room.unreadCount > 0) ...[
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(
                      color: AppTheme.rejectColor,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      room.unreadCount > 99 ? '99+' : '${room.unreadCount}',
                      style: const TextStyle(
                          color: Colors.white,
                          fontSize: 10,
                          fontWeight: FontWeight.w700),
                    ),
                  ),
                  const SizedBox(width: 8),
                ],
                // 거리 (사용자 위치 있을 때만)
                if (distance != null) ...[
                  const Icon(Icons.directions_walk,
                      color: AppTheme.primaryColor, size: 14),
                  const SizedBox(width: 2),
                  Text(
                    distance,
                    style: const TextStyle(
                        color: AppTheme.primaryColor,
                        fontSize: 12,
                        fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(width: 10),
                ],
                // 인원
                Text(
                  '${room.currentMembers}/${room.maxMembers}명',
                  style: const TextStyle(
                      color: AppTheme.textSecondary, fontSize: 13),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Text(
              room.title ?? '${sportDisplayName(room.sportType)} 같이해요!',
              style: const TextStyle(
                  color: AppTheme.textPrimary,
                  fontSize: 15,
                  fontWeight: FontWeight.w600),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                const Icon(Icons.location_on_outlined,
                    color: AppTheme.textTertiary, size: 14),
                const SizedBox(width: 4),
                Flexible(
                  child: Text(
                    room.venueName,
                    style: const TextStyle(
                        color: AppTheme.textTertiary, fontSize: 13),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: 12),
                const Icon(Icons.access_time,
                    color: AppTheme.textTertiary, size: 14),
                const SizedBox(width: 4),
                Text(
                  _formatDateTime(room.scheduledAt),
                  style: const TextStyle(
                      color: AppTheme.textTertiary, fontSize: 13),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  String _statusLabel(String status) {
    switch (status) {
      case 'OPEN':
        return '모집중';
      case 'CLOSED':
        return '모집마감';
      case 'ENDED':
        return '종료';
      case 'CANCELLED':
        return '취소';
      default:
        return status;
    }
  }

  Color _statusColor(String status) {
    switch (status) {
      case 'OPEN':
        return AppTheme.secondaryColor;
      case 'CLOSED':
        return AppTheme.warningColor;
      case 'ENDED':
        return AppTheme.textTertiary;
      case 'CANCELLED':
        return AppTheme.rejectColor;
      default:
        return AppTheme.textTertiary;
    }
  }

  String _formatDateTime(DateTime dt) {
    final now = DateTime.now();
    final diff = dt.difference(now);
    if (diff.inDays == 0) {
      return '오늘 ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
    } else if (diff.inDays == 1) {
      return '내일 ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
    }
    return '${dt.month}/${dt.day} ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
  }
}

// ─── 클러스터 데이터 ───

class _RoomCluster {
  final OpenRoom? room;
  final double? clusterLat;
  final double? clusterLng;
  final int? count;
  final List<OpenRoom>? rooms;

  const _RoomCluster({
    this.room,
    this.clusterLat,
    this.clusterLng,
    this.count,
    this.rooms,
  });

  bool get isCluster => room == null;
}
