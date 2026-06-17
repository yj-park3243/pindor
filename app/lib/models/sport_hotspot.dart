/// 지도 핫스팟 — GET /v1/pins/hotspots?sport= 응답 핀 단위
class SportHotspot {
  final String pinId;
  final int active;
  final int autoWaiters;
  final int population;
  final String tier; // "HOT" | "DENSE" | "FAINT"

  const SportHotspot({
    required this.pinId,
    required this.active,
    required this.autoWaiters,
    required this.population,
    required this.tier,
  });

  factory SportHotspot.fromJson(Map<String, dynamic> json) {
    return SportHotspot(
      pinId: json['pinId'] as String,
      active: (json['active'] as num?)?.toInt() ?? 0,
      autoWaiters: (json['autoWaiters'] as num?)?.toInt() ?? 0,
      population: (json['population'] as num?)?.toInt() ?? 0,
      tier: json['tier'] as String? ?? 'FAINT',
    );
  }
}

/// 핀 상세 종목별 현황 — GET /v1/pins/:id/sport-stats 응답 종목 단위
class PinSportStat {
  final String sportType;
  final int active;
  final int autoWaiters;
  final int population;

  const PinSportStat({
    required this.sportType,
    required this.active,
    required this.autoWaiters,
    required this.population,
  });

  factory PinSportStat.fromJson(Map<String, dynamic> json) {
    return PinSportStat(
      sportType: json['sportType'] as String,
      active: (json['active'] as num?)?.toInt() ?? 0,
      autoWaiters: (json['autoWaiters'] as num?)?.toInt() ?? 0,
      population: (json['population'] as num?)?.toInt() ?? 0,
    );
  }
}
