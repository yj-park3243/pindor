import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/league_entry.dart';
import '../repositories/league_repository.dart';

/// 활성/예정 리그 프로바이더 (pinId + sportType)
final activeLeagueProvider =
    FutureProvider.autoDispose.family<LeagueInfo?, ({String pinId, String sportType})>(
  (ref, params) async {
    final repo = ref.read(leagueRepositoryProvider);
    return repo.getActiveLeague(pinId: params.pinId, sportType: params.sportType);
  },
);

/// 리그 랭킹 프로바이더 (slug)
final leagueRankingProvider =
    FutureProvider.autoDispose.family<LeagueRankingData, String>(
  (ref, slug) async {
    final repo = ref.read(leagueRepositoryProvider);
    return repo.getLeagueRankings(slug);
  },
);
