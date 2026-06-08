import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/network/api_client.dart';
import '../models/league_entry.dart';

class LeagueRepository {
  final ApiClient _api;

  const LeagueRepository(this._api);

  /// 활성/예정 리그 조회 (핀 + 종목 기준)
  Future<LeagueInfo?> getActiveLeague({
    required String pinId,
    required String sportType,
  }) async {
    final response = await _api.get(
      '/leagues/active',
      queryParameters: {'pinId': pinId, 'sportType': sportType},
    );
    final data = response['data'];
    if (data == null) return null;
    return LeagueInfo.fromJson(data as Map<String, dynamic>);
  }

  /// 리그 랭킹 조회
  Future<LeagueRankingData> getLeagueRankings(String slug) async {
    final response = await _api.get('/leagues/$slug/rankings');
    final data = response['data'] as Map<String, dynamic>;
    final league = LeagueInfo.fromJson(data['league'] as Map<String, dynamic>);
    final rawEntries = data['rankings'] as List<dynamic>? ?? [];
    final entries = rawEntries
        .map((e) => LeagueEntry.fromJson(e as Map<String, dynamic>))
        .toList();
    return LeagueRankingData(league: league, entries: entries);
  }
}

final leagueRepositoryProvider = Provider<LeagueRepository>((ref) {
  return LeagueRepository(ApiClient.instance);
});
