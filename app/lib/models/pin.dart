/// 지역 핀 모델
class Pin {
  final String id;
  final String name;
  final String? slug;
  final double centerLatitude;
  final double centerLongitude;
  final String level; // DONG | GU | CITY | PROVINCE
  final String? parentPinId;
  final bool isActive;
  final int userCount;
  final int? activeMatchRequests;
  /// 검색용 키워드 (예: 성남시청 → ['성남', '경기', '경기도'])
  final List<String> searchKeywords;
  final DateTime createdAt;

  /// 핀 상세 API에서 내려오는 접근 제약 필드 (null = 제한 없음)
  final List<String>? allowedSports;
  final int? minAge;
  final int? maxAge;

  /// 요청 유저 기준 자격 (핀 상세 API에서만 포함, null = 미로그인 또는 미포함)
  final bool? eligibilityOk;
  final String? eligibilityReason; // SPORT_NOT_ALLOWED | AGE_NOT_ALLOWED | VERIFY_REQUIRED

  const Pin({
    required this.id,
    required this.name,
    this.slug,
    required this.centerLatitude,
    required this.centerLongitude,
    required this.level,
    this.parentPinId,
    this.isActive = true,
    required this.userCount,
    this.activeMatchRequests,
    this.searchKeywords = const [],
    required this.createdAt,
    this.allowedSports,
    this.minAge,
    this.maxAge,
    this.eligibilityOk,
    this.eligibilityReason,
  });

  factory Pin.fromJson(Map<String, dynamic> json) {
    final center = json['center'] as Map<String, dynamic>?;
    return Pin(
      id: json['id'] as String,
      name: json['name'] as String,
      slug: json['slug'] as String?,
      centerLatitude: center != null
          ? (center['lat'] as num).toDouble()
          : (json['centerLatitude'] as num?)?.toDouble() ?? 0.0,
      centerLongitude: center != null
          ? (center['lng'] as num).toDouble()
          : (json['centerLongitude'] as num?)?.toDouble() ?? 0.0,
      level: json['level'] as String? ?? 'DONG',
      parentPinId: json['parentPinId'] as String?,
      isActive: json['isActive'] as bool? ?? true,
      userCount: json['userCount'] as int? ?? 0,
      activeMatchRequests: json['activeMatchRequests'] as int?,
      searchKeywords: (json['searchKeywords'] as List<dynamic>?)
              ?.whereType<String>()
              .toList() ??
          const [],
      createdAt: json['createdAt'] != null
          ? DateTime.parse(json['createdAt'] as String)
          : DateTime.now(),
      allowedSports: (json['allowedSports'] as List<dynamic>?)
          ?.whereType<String>()
          .toList(),
      minAge: json['minAge'] as int?,
      maxAge: json['maxAge'] as int?,
      eligibilityOk: (json['eligibility'] as Map<String, dynamic>?)?['ok'] as bool?,
      eligibilityReason: (json['eligibility'] as Map<String, dynamic>?)?['reason'] as String?,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'slug': slug,
        'center': {
          'lat': centerLatitude,
          'lng': centerLongitude,
        },
        'level': level,
        'parentPinId': parentPinId,
        'isActive': isActive,
        'userCount': userCount,
        'activeMatchRequests': activeMatchRequests,
        'searchKeywords': searchKeywords,
        'createdAt': createdAt.toIso8601String(),
      };

  // ─── 제약 관련 getter ───

  bool get hasSportRestriction =>
      allowedSports != null && allowedSports!.isNotEmpty;

  bool get hasAgeRestriction => minAge != null || maxAge != null;

  bool isSportAllowed(String sportType) {
    if (!hasSportRestriction) return true;
    return allowedSports!.contains(sportType);
  }

  /// 연령 제한 표시 문자열 (예: "16~19세", "19세 이상", "~18세")
  String get ageLabel {
    if (minAge != null && maxAge != null) return '$minAge~$maxAge세';
    if (minAge != null) return '$minAge세 이상';
    if (maxAge != null) return '~$maxAge세';
    return '';
  }

  String get levelDisplayName {
    switch (level) {
      case 'DONG':
        return '동';
      case 'GU':
        return '구';
      case 'CITY':
        return '시';
      case 'PROVINCE':
        return '광역';
      default:
        return level;
    }
  }
}
