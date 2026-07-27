import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/network/api_client.dart';
import '../models/message.dart';
import '../models/open_room.dart';

class OpenRoomRepository {
  final ApiClient _api;
  const OpenRoomRepository(this._api);

  // ─── 번개 CRUD ───

  Future<OpenRoom> createRoom(Map<String, dynamic> body) async {
    final res = await _api.post('/open-rooms', body: body);
    return OpenRoom.fromJson(res['data'] as Map<String, dynamic>);
  }

  Future<List<OpenRoom>> fetchRooms({
    String? sportType,
    double? lat,
    double? lng,
    double? radiusKm,
    String? status,
    int limit = 50,
  }) async {
    final params = <String, dynamic>{};
    if (sportType != null) params['sportType'] = sportType;
    if (lat != null) params['lat'] = lat;
    if (lng != null) params['lng'] = lng;
    if (radiusKm != null) params['radiusKm'] = radiusKm;
    if (status != null) params['status'] = status;
    params['limit'] = limit;

    final res = await _api.get('/open-rooms', queryParameters: params);
    final data = res['data'] as List<dynamic>;
    return data
        .map((e) => OpenRoom.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<OpenRoom> fetchRoomDetail(String id) async {
    final res = await _api.get('/open-rooms/$id');
    return OpenRoom.fromJson(res['data'] as Map<String, dynamic>);
  }

  Future<OpenRoom> updateRoom(String id, Map<String, dynamic> body) async {
    final res = await _api.patch('/open-rooms/$id', body: body);
    return OpenRoom.fromJson(res['data'] as Map<String, dynamic>);
  }

  Future<String> joinRoom(String id) async {
    final res = await _api.post('/open-rooms/$id/join');
    return res['data']['chatRoomId'] as String? ?? '';
  }

  Future<void> leaveRoom(String id) async {
    await _api.post('/open-rooms/$id/leave');
  }

  Future<void> endRoom(String id) async {
    await _api.post('/open-rooms/$id/end');
  }

  Future<void> cancelRoom(String id) async {
    await _api.delete('/open-rooms/$id');
  }

  // ─── 참여자 ───

  Future<List<OpenRoomMember>> fetchMembers(String id) async {
    final res = await _api.get('/open-rooms/$id/members');
    final data = res['data'] as List<dynamic>;
    return data
        .map((e) => OpenRoomMember.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> kickMember(String roomId, String userId,
      {String? reason}) async {
    await _api.delete(
      '/open-rooms/$roomId/members/$userId',
      body: reason != null ? {'reason': reason} : null,
    );
  }

  // ─── 채팅 ───

  Future<Map<String, dynamic>> fetchMessages(
    String roomId, {
    String? cursor,
    int limit = 50,
  }) async {
    final params = <String, dynamic>{'limit': limit};
    if (cursor != null) params['cursor'] = cursor;

    final res =
        await _api.get('/open-rooms/$roomId/messages', queryParameters: params);
    return res as Map<String, dynamic>;
  }

  /// HTTP 폴백 메시지 전송 (소켓 ACK 실패 시) — POST /open-rooms/:id/messages.
  /// 저장된 메시지 객체를 반환한다(소켓 NEW_MESSAGE 페이로드와 동일 필드).
  Future<Map<String, dynamic>> sendMessageHttp(
    String roomId, {
    required String content,
    String messageType = 'TEXT',
    Map<String, dynamic>? extraData,
  }) async {
    final body = <String, dynamic>{
      'messageType': messageType,
      'content': content,
    };
    if (extraData != null) {
      body['extraData'] = extraData;
    }
    final res = await _api.post('/open-rooms/$roomId/messages', body: body);
    return res['data'] as Map<String, dynamic>;
  }

  // ─── 매너 평가 ───

  Future<void> submitMannerRating(
      String roomId, List<Map<String, dynamic>> ratings) async {
    await _api.post(
      '/open-rooms/$roomId/manner-ratings',
      body: {'ratings': ratings},
    );
  }

  // ─── 음소거 ───

  Future<void> muteRoom(String id) async {
    await _api.post('/open-rooms/$id/mute');
  }

  Future<void> unmuteRoom(String id) async {
    await _api.delete('/open-rooms/$id/mute');
  }

  // ─── 장소 검색 ───

  Future<List<PlaceSearchResult>> searchPlaces(String query) async {
    final res = await _api.get(
      '/places/search',
      queryParameters: {'query': query},
    );
    final data = res['data'] as List<dynamic>;
    return data
        .map((e) => PlaceSearchResult.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// 주소 문자열 → 좌표 변환 (카카오 address API)
  /// Daum 우편번호 결과의 roadAddress / jibunAddress 를 입력
  Future<Map<String, dynamic>> geocodeAddress(String address) async {
    final res = await _api.get(
      '/places/geocode',
      queryParameters: {'query': address},
    );
    return res['data'] as Map<String, dynamic>;
  }
}

final openRoomRepositoryProvider = Provider<OpenRoomRepository>((ref) {
  return OpenRoomRepository(ApiClient.instance);
});
