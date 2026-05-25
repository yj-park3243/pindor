/// 번개 모델 (v2.1)
library;

class OpenRoom {
  final String id;
  final String hostUserId;
  final String? hostNickname;
  final String? hostProfileImageUrl;
  final String sportType;
  final String? title;
  final String? description;
  final String venueName;
  final double venueLatitude;
  final double venueLongitude;
  final DateTime scheduledAt;
  final int maxMembers;
  final int currentMembers;
  final String status; // OPEN | CLOSED | ENDED | CANCELLED
  final String? closedReason; // FULL | SCHEDULED | null
  final DateTime? endedAt;
  final bool skipMannerRating;
  final bool isBetting;
  final String genderConstraint; // ANY | MALE_ONLY | FEMALE_ONLY
  final String? chatRoomId;
  final DateTime createdAt;
  final DateTime updatedAt;
  final List<OpenRoomMember> members;
  final bool isMuted;
  final int unreadCount;

  const OpenRoom({
    required this.id,
    required this.hostUserId,
    this.hostNickname,
    this.hostProfileImageUrl,
    required this.sportType,
    this.title,
    this.description,
    required this.venueName,
    required this.venueLatitude,
    required this.venueLongitude,
    required this.scheduledAt,
    required this.maxMembers,
    required this.currentMembers,
    required this.status,
    this.closedReason,
    this.endedAt,
    this.skipMannerRating = false,
    this.isBetting = false,
    this.genderConstraint = 'ANY',
    this.chatRoomId,
    required this.createdAt,
    required this.updatedAt,
    this.members = const [],
    this.isMuted = false,
    this.unreadCount = 0,
  });

  bool get isOpen => status == 'OPEN';
  bool get isClosed => status == 'CLOSED';
  bool get isEnded => status == 'ENDED';
  bool get isCancelled => status == 'CANCELLED';

  factory OpenRoom.fromJson(Map<String, dynamic> json) {
    final loc = json['venueLocation'] as Map<String, dynamic>?;
    final coords = json['venueCoordinates'] as Map<String, dynamic>?;

    double lat = 0.0;
    double lng = 0.0;

    // 서버가 venueLatitude/venueLongitude 플랫 필드로 보낼 수도 있고
    // GeoJSON Point로 보낼 수도 있음 — 둘 다 처리
    if (json['venueLatitude'] != null) {
      lat = (json['venueLatitude'] as num).toDouble();
      lng = (json['venueLongitude'] as num).toDouble();
    } else if (loc != null) {
      // GeoJSON: { type: 'Point', coordinates: [lng, lat] }
      final coordsList = loc['coordinates'] as List<dynamic>?;
      if (coordsList != null && coordsList.length >= 2) {
        lng = (coordsList[0] as num).toDouble();
        lat = (coordsList[1] as num).toDouble();
      }
    } else if (coords != null) {
      lat = (coords['latitude'] as num? ?? coords['lat'] as num? ?? 0).toDouble();
      lng = (coords['longitude'] as num? ?? coords['lng'] as num? ?? 0).toDouble();
    }

    final membersJson = json['members'] as List<dynamic>?;

    return OpenRoom(
      id: json['id'] as String,
      hostUserId: json['hostUserId'] as String? ?? '',
      hostNickname: json['hostNickname'] as String?,
      hostProfileImageUrl: json['hostProfileImageUrl'] as String?,
      sportType: json['sportType'] as String,
      title: json['title'] as String?,
      description: json['description'] as String?,
      venueName: json['venueName'] as String,
      venueLatitude: lat,
      venueLongitude: lng,
      scheduledAt: DateTime.parse(json['scheduledAt'] as String),
      maxMembers: (json['maxMembers'] as num).toInt(),
      currentMembers: (json['currentMembers'] as num? ?? 1).toInt(),
      status: json['status'] as String? ?? 'OPEN',
      closedReason: json['closedReason'] as String?,
      endedAt: json['endedAt'] != null
          ? DateTime.parse(json['endedAt'] as String)
          : null,
      skipMannerRating: json['skipMannerRating'] as bool? ?? false,
      isBetting: json['isBetting'] as bool? ?? false,
      genderConstraint: json['genderConstraint'] as String? ?? 'ANY',
      chatRoomId: json['chatRoomId'] as String?,
      createdAt: DateTime.parse(json['createdAt'] as String),
      updatedAt: DateTime.parse(json['updatedAt'] as String),
      members: membersJson
              ?.map((e) => OpenRoomMember.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      isMuted: json['isMuted'] as bool? ?? false,
      unreadCount: (json['unreadCount'] as num?)?.toInt() ?? 0,
    );
  }

  OpenRoom copyWith({
    String? status,
    String? closedReason,
    DateTime? endedAt,
    int? currentMembers,
    List<OpenRoomMember>? members,
    bool? isMuted,
    String? chatRoomId,
    int? unreadCount,
  }) {
    return OpenRoom(
      id: id,
      hostUserId: hostUserId,
      hostNickname: hostNickname,
      hostProfileImageUrl: hostProfileImageUrl,
      sportType: sportType,
      title: title,
      description: description,
      venueName: venueName,
      venueLatitude: venueLatitude,
      venueLongitude: venueLongitude,
      scheduledAt: scheduledAt,
      maxMembers: maxMembers,
      currentMembers: currentMembers ?? this.currentMembers,
      status: status ?? this.status,
      closedReason: closedReason ?? this.closedReason,
      endedAt: endedAt ?? this.endedAt,
      skipMannerRating: skipMannerRating,
      isBetting: isBetting,
      genderConstraint: genderConstraint,
      chatRoomId: chatRoomId ?? this.chatRoomId,
      createdAt: createdAt,
      updatedAt: updatedAt,
      members: members ?? this.members,
      isMuted: isMuted ?? this.isMuted,
      unreadCount: unreadCount ?? this.unreadCount,
    );
  }
}

class OpenRoomMember {
  final String id;
  final String openRoomId;
  final String userId;
  final String? nickname;
  final String? profileImageUrl;
  final DateTime joinedAt;
  final DateTime? leftAt;
  final DateTime? kickedAt;
  final String? kickReason;

  const OpenRoomMember({
    required this.id,
    required this.openRoomId,
    required this.userId,
    this.nickname,
    this.profileImageUrl,
    required this.joinedAt,
    this.leftAt,
    this.kickedAt,
    this.kickReason,
  });

  bool get isActive => leftAt == null && kickedAt == null;
  bool get isKicked => kickedAt != null;

  factory OpenRoomMember.fromJson(Map<String, dynamic> json) {
    // 서버는 member.user.{nickname, profileImageUrl} 중첩 구조로 반환.
    // 평탄화 키도 폴백으로 지원.
    final user = json['user'] as Map<String, dynamic>?;
    return OpenRoomMember(
      id: json['id'] as String,
      openRoomId: json['openRoomId'] as String? ?? '',
      userId: json['userId'] as String,
      nickname: (user?['nickname'] as String?) ?? (json['nickname'] as String?),
      profileImageUrl:
          (user?['profileImageUrl'] as String?) ?? (json['profileImageUrl'] as String?),
      joinedAt: DateTime.parse(json['joinedAt'] as String),
      leftAt: json['leftAt'] != null
          ? DateTime.parse(json['leftAt'] as String)
          : null,
      kickedAt: json['kickedAt'] != null
          ? DateTime.parse(json['kickedAt'] as String)
          : null,
      kickReason: json['kickReason'] as String?,
    );
  }
}

/// 장소 검색 결과
class PlaceSearchResult {
  final String name;
  final String roadAddress;
  final String jibunAddress;
  final double latitude;
  final double longitude;

  const PlaceSearchResult({
    required this.name,
    required this.roadAddress,
    required this.jibunAddress,
    required this.latitude,
    required this.longitude,
  });

  factory PlaceSearchResult.fromJson(Map<String, dynamic> json) {
    return PlaceSearchResult(
      name: json['name'] as String,
      roadAddress: json['roadAddress'] as String? ?? '',
      jibunAddress: json['jibunAddress'] as String? ?? '',
      latitude: (json['latitude'] as num).toDouble(),
      longitude: (json['longitude'] as num).toDouble(),
    );
  }
}
