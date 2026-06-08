/// 리그 참가자 랭킹 항목
class LeagueEntry {
  final int rank;
  final int score;
  final String nickname;
  final int gamesPlayed;

  const LeagueEntry({
    required this.rank,
    required this.score,
    required this.nickname,
    required this.gamesPlayed,
  });

  factory LeagueEntry.fromJson(Map<String, dynamic> json) {
    return LeagueEntry(
      rank: json['rank'] as int? ?? 0,
      score: json['score'] as int? ?? 0,
      nickname: json['nickname'] as String? ?? '',
      gamesPlayed: json['gamesPlayed'] as int? ?? 0,
    );
  }
}

/// 리그 메타 정보
class LeagueInfo {
  final String name;
  final String slug;
  final String status; // SCHEDULED | ACTIVE
  final String sportType;
  final DateTime startsAt;
  final DateTime endsAt;
  final String? prizeDescription;
  final String? bannerImageUrl;
  final String? pinName;
  final String? winnerUserId;

  const LeagueInfo({
    required this.name,
    required this.slug,
    required this.status,
    required this.sportType,
    required this.startsAt,
    required this.endsAt,
    this.prizeDescription,
    this.bannerImageUrl,
    this.pinName,
    this.winnerUserId,
  });

  factory LeagueInfo.fromJson(Map<String, dynamic> json) {
    return LeagueInfo(
      name: json['name'] as String,
      slug: json['slug'] as String,
      status: json['status'] as String? ?? 'SCHEDULED',
      sportType: json['sportType'] as String? ?? '',
      startsAt: DateTime.parse(json['startsAt'] as String),
      endsAt: DateTime.parse(json['endsAt'] as String),
      prizeDescription: json['prizeDescription'] as String?,
      bannerImageUrl: json['bannerImageUrl'] as String?,
      pinName: json['pinName'] as String?,
      winnerUserId: json['winnerUserId'] as String?,
    );
  }

  bool get isActive => status == 'ACTIVE';
}

/// 리그 랭킹 응답 (리그 정보 + 참가자 순위)
class LeagueRankingData {
  final LeagueInfo league;
  final List<LeagueEntry> entries;

  const LeagueRankingData({
    required this.league,
    required this.entries,
  });
}
