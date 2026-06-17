import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/network/api_client.dart';
import '../models/sport_hotspot.dart';
import 'sport_preference_provider.dart';

/// 지도에서 현재 선택된 종목.
/// 초기값은 sportPreferenceProvider에서 읽는다.
/// 사용자가 종목 칩을 탭하면 이 값이 바뀐다.
final mapSportProvider = StateProvider<String>((ref) {
  // 초기값만 read — watch 면 백그라운드 user 새로고침(getMe)이 사용자가 고른 칩을 덮어쓴다.
  return ref.read(sportPreferenceProvider);
});

/// GET /v1/pins/hotspots?sport={sport}
/// pinId → SportHotspot 맵으로 반환
final hotspotsProvider =
    FutureProvider.autoDispose.family<Map<String, SportHotspot>, String>(
  (ref, sport) async {
    final response = await ApiClient.instance.get(
      '/pins/hotspots',
      queryParameters: {'sport': sport},
    );
    final data = response['data'] as Map<String, dynamic>;
    final pins = data['pins'] as List<dynamic>;
    return {
      for (final p in pins)
        (p['pinId'] as String): SportHotspot.fromJson(p as Map<String, dynamic>),
    };
  },
);

/// GET /v1/pins/:id/sport-stats
/// 활성도 내림차순 종목 목록 반환
final pinSportStatsProvider =
    FutureProvider.autoDispose.family<List<PinSportStat>, String>(
  (ref, pinId) async {
    final response = await ApiClient.instance.get('/pins/$pinId/sport-stats');
    final data = response['data'] as Map<String, dynamic>;
    final stats = data['stats'] as List<dynamic>;
    return stats
        .map((s) => PinSportStat.fromJson(s as Map<String, dynamic>))
        .toList();
  },
);
