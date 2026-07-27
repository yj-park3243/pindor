import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/open_room.dart';
import '../repositories/open_room_repository.dart';
import '../core/network/socket_service.dart';

// ─── 번개 목록 ───

final openRoomListProvider =
    AsyncNotifierProvider<OpenRoomListNotifier, List<OpenRoom>>(
        OpenRoomListNotifier.new);

class OpenRoomListNotifier extends AsyncNotifier<List<OpenRoom>> {
  String? _selectedSport;

  String? get selectedSport => _selectedSport;

  @override
  Future<List<OpenRoom>> build() async {
    return _fetch();
  }

  Future<List<OpenRoom>> _fetch() async {
    final repo = ref.read(openRoomRepositoryProvider);
    return repo.fetchRooms(sportType: _selectedSport);
  }

  Future<void> filterBySport(String? sport) async {
    _selectedSport = sport;
    state = const AsyncLoading();
    state = await AsyncValue.guard(_fetch);
  }

  Future<void> refresh() async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(_fetch);
  }

  /// 소켓 이벤트로 번개 상태를 로컬 캐시에 반영
  void applySocketUpdate(String openRoomId, Map<String, dynamic> changes) {
    final rooms = state.valueOrNull;
    if (rooms == null) return;
    final idx = rooms.indexWhere((r) => r.id == openRoomId);
    if (idx == -1) return;

    final room = rooms[idx];
    final updated = room.copyWith(
      status: changes['status'] as String?,
      closedReason: changes['closedReason'] as String?,
      currentMembers: (changes['currentMembers'] as num?)?.toInt(),
    );
    final newList = List<OpenRoom>.from(rooms);
    newList[idx] = updated;
    state = AsyncData(newList);
  }

  void removeRoom(String openRoomId) {
    final rooms = state.valueOrNull ?? [];
    state = AsyncData(rooms.where((r) => r.id != openRoomId).toList());
  }
}

// ─── 번개 상세 ───

final openRoomDetailProvider = AsyncNotifierProviderFamily<
    OpenRoomDetailNotifier, OpenRoom, String>(OpenRoomDetailNotifier.new);

class OpenRoomDetailNotifier extends FamilyAsyncNotifier<OpenRoom, String> {
  StreamSubscription<Map<String, dynamic>>? _socketSub;

  @override
  Future<OpenRoom> build(String arg) async {
    final repo = ref.read(openRoomRepositoryProvider);
    final room = await repo.fetchRoomDetail(arg);
    _subscribeSocketEvents(arg);
    ref.onDispose(() => _socketSub?.cancel());
    return room;
  }

  void _subscribeSocketEvents(String roomId) {
    _socketSub?.cancel();
    _socketSub =
        SocketService.instance.onOpenRoomEvent.listen((data) {
      final eventRoomId = data['openRoomId'] as String?;
      if (eventRoomId != roomId) return;

      final eventType = data['_type'] as String? ?? '';
      switch (eventType) {
        case 'OPEN_ROOM_MEMBER_JOINED':
          _onMemberJoined(data);
        case 'OPEN_ROOM_MEMBER_LEFT':
          _onMemberLeft(data);
        case 'OPEN_ROOM_KICKED':
          _onMemberKicked(data);
        case 'OPEN_ROOM_UPDATED':
          _onRoomUpdated(data);
        case 'OPEN_ROOM_CLOSED':
          _onRoomClosed(data);
        case 'OPEN_ROOM_ENDED':
          _onRoomEnded(data);
        case 'OPEN_ROOM_CANCELLED':
          _onRoomCancelled();
      }
    });
  }

  void _onMemberJoined(Map<String, dynamic> data) {
    final room = state.valueOrNull;
    if (room == null) return;
    final userMap = data['user'] as Map<String, dynamic>?;
    if (userMap == null) return;
    final newMember = OpenRoomMember(
      id: '',
      openRoomId: room.id,
      userId: userMap['id'] as String? ?? '',
      nickname: userMap['nickname'] as String?,
      profileImageUrl: userMap['profileImageUrl'] as String?,
      joinedAt: DateTime.now(),
    );
    final currentMembers = (data['currentMembers'] as num?)?.toInt();
    state = AsyncData(room.copyWith(
      currentMembers: currentMembers,
      members: [...room.members, newMember],
    ));
  }

  void _onMemberLeft(Map<String, dynamic> data) {
    final room = state.valueOrNull;
    if (room == null) return;
    final userId = data['userId'] as String?;
    final currentMembers = (data['currentMembers'] as num?)?.toInt();
    final updatedMembers = room.members.map((m) {
      if (m.userId == userId) {
        return OpenRoomMember(
          id: m.id,
          openRoomId: m.openRoomId,
          userId: m.userId,
          nickname: m.nickname,
          profileImageUrl: m.profileImageUrl,
          joinedAt: m.joinedAt,
          leftAt: DateTime.now(),
          kickedAt: m.kickedAt,
          kickReason: m.kickReason,
        );
      }
      return m;
    }).toList();
    state = AsyncData(room.copyWith(
      currentMembers: currentMembers,
      members: updatedMembers,
    ));
  }

  void _onMemberKicked(Map<String, dynamic> data) {
    final room = state.valueOrNull;
    if (room == null) return;
    final userId = data['userId'] as String?;
    final reason = data['reason'] as String?;
    final updatedMembers = room.members.map((m) {
      if (m.userId == userId) {
        return OpenRoomMember(
          id: m.id,
          openRoomId: m.openRoomId,
          userId: m.userId,
          nickname: m.nickname,
          profileImageUrl: m.profileImageUrl,
          joinedAt: m.joinedAt,
          leftAt: m.leftAt,
          kickedAt: DateTime.now(),
          kickReason: reason,
        );
      }
      return m;
    }).toList();
    state = AsyncData(room.copyWith(members: updatedMembers));
  }

  void _onRoomUpdated(Map<String, dynamic> data) {
    final room = state.valueOrNull;
    if (room == null) return;
    // 상세 재조회로 최신 데이터 동기화
    ref.invalidateSelf();
  }

  void _onRoomClosed(Map<String, dynamic> data) {
    final room = state.valueOrNull;
    if (room == null) return;
    state = AsyncData(room.copyWith(
      status: 'CLOSED',
      closedReason: data['closedReason'] as String?,
    ));
  }

  void _onRoomEnded(Map<String, dynamic> data) {
    final room = state.valueOrNull;
    if (room == null) return;
    state = AsyncData(room.copyWith(status: 'ENDED'));
  }

  void _onRoomCancelled() {
    final room = state.valueOrNull;
    if (room == null) return;
    state = AsyncData(room.copyWith(status: 'CANCELLED'));
  }

  Future<void> refresh() async {
    state = const AsyncLoading();
    final repo = ref.read(openRoomRepositoryProvider);
    state = await AsyncValue.guard(() => repo.fetchRoomDetail(arg));
  }

  Future<void> join() async {
    final repo = ref.read(openRoomRepositoryProvider);
    final chatRoomId = await repo.joinRoom(arg);
    // chatRoomId를 state에 반영
    final room = state.valueOrNull;
    if (room != null) {
      state = AsyncData(room.copyWith(chatRoomId: chatRoomId));
    }
    // 전체 상태 재조회
    await refresh();
  }

  Future<void> leave() async {
    final repo = ref.read(openRoomRepositoryProvider);
    await repo.leaveRoom(arg);
    await refresh();
  }

  Future<void> end() async {
    final repo = ref.read(openRoomRepositoryProvider);
    await repo.endRoom(arg);
    await refresh();
  }

  Future<void> cancel() async {
    final repo = ref.read(openRoomRepositoryProvider);
    await repo.cancelRoom(arg);
    await refresh();
  }

  Future<void> kick(String userId, {String? reason}) async {
    final repo = ref.read(openRoomRepositoryProvider);
    await repo.kickMember(arg, userId, reason: reason);
    await refresh();
  }

  Future<void> toggleMute() async {
    final room = state.valueOrNull;
    if (room == null) return;
    final repo = ref.read(openRoomRepositoryProvider);
    if (room.isMuted) {
      await repo.unmuteRoom(arg);
    } else {
      await repo.muteRoom(arg);
    }
    state = AsyncData(room.copyWith(isMuted: !room.isMuted));
  }
}

// ─── 채팅 메시지 ───

final openRoomMessagesProvider =
    AsyncNotifierProviderFamily<OpenRoomMessagesNotifier, List<Map<String, dynamic>>, String>(
        OpenRoomMessagesNotifier.new);

class OpenRoomMessagesNotifier
    extends FamilyAsyncNotifier<List<Map<String, dynamic>>, String> {
  String? _cursor;
  bool _hasMore = true;
  StreamSubscription<Map<String, dynamic>>? _messageSub;
  StreamSubscription<bool>? _connStateSub;

  @override
  Future<List<Map<String, dynamic>>> build(String arg) async {
    _cursor = null;
    _hasMore = true;
    final result = await _fetch();
    _subscribeMessages(arg);
    _subscribeReconnect(arg);
    ref.onDispose(() {
      _messageSub?.cancel();
      _connStateSub?.cancel();
    });
    return result;
  }

  void _subscribeMessages(String roomId) {
    _messageSub?.cancel();
    _messageSub = SocketService.instance.onNewMessage.listen((data) {
      final msgRoomId = data['roomId'] as String?;
      // open_room_chat_rooms의 chatRoomId와 매칭
      if (msgRoomId == null) return;
      final room = ref.read(openRoomDetailProvider(arg)).valueOrNull;
      if (room?.chatRoomId != msgRoomId) return;

      appendMessage(data);
    });
  }

  /// 소켓 재연결 시 끊긴 동안 놓친 메시지를 서버에서 다시 받아온다(채팅 화면과 동일 캐치업).
  /// 이 매칭 룸을 실제로 보고 있을 때(활성 소켓 룸 == 이 방의 chatRoomId)만 refresh 한다.
  void _subscribeReconnect(String roomId) {
    _connStateSub?.cancel();
    _connStateSub =
        SocketService.instance.onConnectionState.listen((connected) {
      if (!connected) return;
      final chatRoomId =
          ref.read(openRoomDetailProvider(roomId)).valueOrNull?.chatRoomId;
      if (chatRoomId == null) return;
      if (SocketService.instance.activeRoomId != chatRoomId) return;
      unawaited(_refreshLatest());
    });
  }

  /// 소켓/HTTP로 도착한 새 메시지를 id 기준 중복 제거 후 추가.
  /// 소켓 NEW_MESSAGE 중복 수신·HTTP 폴백 전송 결과의 이중 반영을 막는다.
  void appendMessage(Map<String, dynamic> msg) {
    final msgs = state.valueOrNull ?? [];
    final id = msg['id'];
    if (id != null && msgs.any((m) => m['id'] == id)) return;
    state = AsyncData([...msgs, msg]);
  }

  /// 최신 메시지 페이지를 재조회해 기존 목록에 없는(id 기준) 메시지만 뒤에 병합한다.
  /// cursor/hasMore 는 건드리지 않아 이미 로드한 과거 페이지의 페이지네이션을 보존한다.
  Future<void> _refreshLatest() async {
    try {
      final repo = ref.read(openRoomRepositoryProvider);
      final result = await repo.fetchMessages(arg);
      final data = result['data'] as List<dynamic>? ?? [];
      final latest = data.map((e) => e as Map<String, dynamic>).toList();
      final current = state.valueOrNull ?? [];
      final ids = current.map((m) => m['id']).whereType<Object>().toSet();
      final missed = latest
          .where((m) => m['id'] != null && !ids.contains(m['id']))
          .toList();
      if (missed.isEmpty) return;
      state = AsyncData([...current, ...missed]);
    } catch (e) {
      debugPrint('[OpenRoomMessages] refreshLatest 실패: $e');
    }
  }

  Future<List<Map<String, dynamic>>> _fetch() async {
    final repo = ref.read(openRoomRepositoryProvider);
    final result = await repo.fetchMessages(arg, cursor: _cursor);
    final data = result['data'] as List<dynamic>? ?? [];
    final meta = result['meta'] as Map<String, dynamic>?;
    _cursor = meta?['cursor'] as String?;
    _hasMore = meta?['hasMore'] as bool? ?? false;
    return data.map((e) => e as Map<String, dynamic>).toList();
  }

  bool get hasMore => _hasMore;

  Future<void> loadMore() async {
    if (!_hasMore) return;
    final repo = ref.read(openRoomRepositoryProvider);
    final result = await repo.fetchMessages(arg, cursor: _cursor);
    final data = result['data'] as List<dynamic>? ?? [];
    final meta = result['meta'] as Map<String, dynamic>?;
    _cursor = meta?['cursor'] as String?;
    _hasMore = meta?['hasMore'] as bool? ?? false;

    final older = data.map((e) => e as Map<String, dynamic>).toList();
    final current = state.valueOrNull ?? [];
    state = AsyncData([...older, ...current]);
  }
}

// ─── 선택된 종목 필터 ───

final openRoomSelectedSportProvider = StateProvider<String?>((ref) => null);

// ─── 탭 뷰 전환 (0=지도, 1=목록) ───

final openRoomViewModeProvider = StateProvider<int>((ref) => 0);
