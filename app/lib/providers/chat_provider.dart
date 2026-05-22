import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/chat_room.dart';
import '../models/message.dart';
import '../providers/auth_provider.dart';
import '../repositories/chat_repository.dart';
import '../core/network/socket_service.dart';
import '../core/offline/offline_queue_service.dart';

/// 채팅방 목록 프로바이더 (SWR 패턴)
///
/// 1. 로컬 DB에서 즉시 반환 (있을 때)
/// 2. 항상 백그라운드로 API 갱신 (새 채팅방 누락 방지)
/// 3. keepAlive 유지하되, 30분 후 자동 만료하여 스테일 데이터 방지
final chatRoomListProvider =
    FutureProvider.autoDispose<List<ChatRoom>>((ref) async {
  // 채팅방 목록은 앱 전역에서 유지하되, 30분 후 자동 만료
  final link = ref.keepAlive();
  Timer(const Duration(minutes: 30), () {
    link.close();
  });

  final repo = ref.read(chatRepositoryProvider);

  final hasCache = await repo.hasChatRoomsCache();

  if (hasCache) {
    unawaited(repo.fetchAndCacheChatRooms().then((rooms) {
      final map = <String, int>{};
      for (final room in rooms) {
        map[room.id] = room.unreadCount;
      }
      ref.read(_unreadMapProvider.notifier).state = map;
    }).catchError((e) {
      debugPrint('[ChatProvider] rooms refresh failed: $e');
    }));
    return repo.getChatRoomsLocal();
  }

  final rooms = await repo.fetchAndCacheChatRooms();
  final map = <String, int>{};
  for (final room in rooms) {
    map[room.id] = room.unreadCount;
  }
  ref.read(_unreadMapProvider.notifier).state = map;
  return rooms;
});

// ─── 읽지 않은 메시지 수 프로바이더 ────────────────────────────

/// roomId → unreadCount 맵 (실시간 업데이트)
final _unreadMapProvider = StateProvider<Map<String, int>>((ref) => {});

/// 서버에서 가져온 unreadCount로 맵 초기화 + 실시간 증감
void syncUnreadFromServer(WidgetRef ref, List<ChatRoom> rooms) {
  final map = <String, int>{};
  for (final room in rooms) {
    map[room.id] = room.unreadCount;
  }
  ref.read(_unreadMapProvider.notifier).state = map;
}

void incrementUnread(dynamic ref, String roomId) {
  final map = Map<String, int>.from((ref as dynamic).read(_unreadMapProvider) as Map);
  map[roomId] = (map[roomId] ?? 0) + 1;
  (ref as dynamic).read(_unreadMapProvider.notifier).state = map;
}

void clearUnread(dynamic ref, String roomId) {
  final map = Map<String, int>.from((ref as dynamic).read(_unreadMapProvider) as Map);
  map[roomId] = 0;
  (ref as dynamic).read(_unreadMapProvider.notifier).state = map;
}

Future<void> refreshUnreadCounts(dynamic ref) async {
  try {
    final repo = (ref as dynamic).read(chatRepositoryProvider) as ChatRepository;
    final rooms = await repo.fetchAndCacheChatRooms();
    final map = <String, int>{};
    for (final room in rooms) {
      map[room.id] = room.unreadCount;
    }
    (ref as dynamic).read(_unreadMapProvider.notifier).state = map;
  } catch (_) {}
}

/// 전체 읽지 않은 메시지 총 수 (바텀 네비 배지용)
final totalUnreadCountProvider = Provider<int>((ref) {
  final map = ref.watch(_unreadMapProvider);
  return map.values.fold<int>(0, (sum, v) => sum + v);
});

/// 특정 채팅방의 읽지 않은 메시지 수
final roomUnreadCountProvider = Provider.family<int, String>((ref, roomId) {
  final map = ref.watch(_unreadMapProvider);
  return map[roomId] ?? 0;
});

// ─── 타이핑 상태 프로바이더 ────────────────────────────

/// roomId별 타이핑 중인 userId 집합을 관리
/// { roomId: Set<userId> }
class SocketTypingNotifier extends AutoDisposeFamilyNotifier<bool, String> {
  Timer? _clearTimer;

  @override
  bool build(String roomId) {
    final subscription = SocketService.instance.onTyping.listen((data) {
      if (data['roomId'] == roomId) {
        state = true;
        _resetTimer();
      }
    });

    ref.onDispose(() {
      subscription.cancel();
      _clearTimer?.cancel();
    });

    return false;
  }

  void _resetTimer() {
    _clearTimer?.cancel();
    _clearTimer = Timer(const Duration(seconds: 3), () {
      state = false;
    });
  }
}

/// roomId별 상대방 타이핑 여부 (true: 타이핑 중)
final socketTypingProvider =
    NotifierProvider.autoDispose.family<SocketTypingNotifier, bool, String>(
  SocketTypingNotifier.new,
);

// ─── 채팅 메시지 Notifier ─────────────────────────────

/// 채팅 메시지 Notifier (SWR 패턴)
///
/// 1. 로컬 DB 메시지 즉시 표시
/// 2. API에서 최신 메시지 fetch → DB 저장 → state 갱신
/// 3. 소켓 수신 메시지 → DB 저장 → state에 추가
class ChatMessagesNotifier
    extends AutoDisposeFamilyAsyncNotifier<List<Message>, String> {
  String? _cursor;
  bool _hasMore = true;
  late String _roomId;
  StreamSubscription<Map<String, dynamic>>? _messageSubscription;
  StreamSubscription<Map<String, dynamic>>? _messagesReadSubscription;
  StreamSubscription<bool>? _connStateSubscription;
  Timer? _keepAliveTimer;

  @override
  Future<List<Message>> build(String roomId) async {
    _roomId = roomId;
    SocketService.instance.joinRoom(roomId);

    // 소켓 연결 상태가 바뀔 때마다 룸 재입장을 보장한다.
    // - 끊김(false): joinRoom 이 _ensureConnected 로 재연결을 트리거
    // - 재연결됨(true): onConnect 핸들러 내부의 JOIN_ROOM emit 이 간헐적으로 유실되므로,
    //   일반 코드 흐름에서 joinRoom 을 한 번 더 호출해 emit 을 확실히 전송한다.
    // build() 는 keepAlive 로 한 번만 실행되므로 이 감시가 없으면 채팅방에 머무는 동안
    // 소켓이 끊긴 채 복구되지 않아 메시지 송수신이 막힌다 (앱 재시작 전까지).
    _connStateSubscription?.cancel();
    _connStateSubscription =
        SocketService.instance.onConnectionState.listen((connected) {
      // 사용자가 채팅방 화면을 떠나면 leaveRoom 으로 activeRoomId 가 null 이 된다.
      // keepAlive(30분) 동안 notifier 가 살아 있어도 화면 밖에서는 자동 재입장 금지.
      // (화면 떠난 후 소켓 재연결 시 JOIN_ROOM 이 다시 emit 되어 서버 측 푸시 스킵/읽음 로직이
      //  잘못 트리거되던 문제 방지)
      if (SocketService.instance.activeRoomId != roomId) return;
      SocketService.instance.joinRoom(roomId);
      // 재연결 시 끊긴 동안 누락된 메시지·읽음(MESSAGES_READ) 상태를 서버에서 다시 받아온다.
      // (서버는 끊긴 동안의 MESSAGES_READ 이벤트를 재전송하지 않으므로 "1"이 남는 문제 해소)
      if (connected) {
        unawaited(refreshFromServer());
      }
    });

    // 화면이 잠시 unmount되어도 30분간 캐시 유지 → autoDispose GC로 인한
    // leaveRoom/rejoinRoom race condition (읽음 처리 누락) 방지.
    // E2E(TEST_MODE)에선 스킵 — 30분 Timer 가 테스트 종료까지 pending 으로 남아
    // provider 가 dispose 되지 않고 finalize assertion 을 유발한다.
    const isE2E = bool.fromEnvironment('TEST_MODE', defaultValue: false);
    if (!isE2E) {
      final link = ref.keepAlive();
      _keepAliveTimer?.cancel();
      _keepAliveTimer = Timer(const Duration(minutes: 30), () {
        link.close();
      });
    }

    ref.onDispose(() {
      _messageSubscription?.cancel();
      _messageSubscription = null;
      _messagesReadSubscription?.cancel();
      _messagesReadSubscription = null;
      _connStateSubscription?.cancel();
      _connStateSubscription = null;
      _keepAliveTimer?.cancel();
      _keepAliveTimer = null;
      SocketService.instance.leaveRoom(roomId);
    });

    _setupSocketListener(roomId);
    _setupMessagesReadListener(roomId);

    // 채팅방 입장 → 즉시 배지 제거 + 서버 읽음 처리
    // build() 중 다른 provider 수정 불가 → microtask로 지연
    Future.microtask(() => clearUnread(ref, roomId));
    _markAsRead(roomId);

    final repo = ref.read(chatRepositoryProvider);

    // 1) 로컬 DB에서 먼저 로드
    final localMessages = await repo.getMessagesLocal(roomId);

    // 2) API에서 최신 메시지 fetch → DB 저장
    unawaited(_fetchAndMerge(roomId, localMessages).catchError((e) {
      debugPrint('[ChatMessages] fetch failed: $e');
    }));

    // 로컬에 있으면 즉시 반환
    if (localMessages.isNotEmpty) {
      return localMessages;
    }

    // 없으면 API 조회 대기
    final messages = await _fetchInitialMessages(roomId);
    return messages;
  }

  Future<List<Message>> _fetchInitialMessages(String roomId) async {
    final repo = ref.read(chatRepositoryProvider);
    final result = await repo.fetchAndCacheMessages(roomId, limit: 50);
    _cursor = result.nextCursor;
    _hasMore = result.hasMore;
    return result.messages.reversed.toList();
  }

  /// 로컬 데이터 있을 때 백그라운드로 최신 메시지만 fetch
  Future<void> _fetchAndMerge(String roomId, List<Message> existing) async {
    final repo = ref.read(chatRepositoryProvider);
    final result = await repo.fetchAndCacheMessages(roomId, limit: 50);
    _cursor = result.nextCursor;
    _hasMore = result.hasMore;

    // DB에 저장된 상태에서 다시 전체 조회
    final updated = await repo.getMessagesLocal(roomId);
    if (updated.isNotEmpty && state.hasValue) {
      state = AsyncData(updated);
    }
  }

  /// 서버 최신 메시지 강제 병합 — 소켓 누락(결과 입력 SYSTEM 메시지 등) 대비.
  /// keepAlive 로 notifier 가 살아있어 build 가 재실행되지 않는 경우에도
  /// 채팅방 재진입·결과 제출 직후 누락분을 즉시 반영한다.
  Future<void> refreshFromServer() async {
    try {
      await _fetchAndMerge(_roomId, state.valueOrNull ?? []);
    } catch (e) {
      debugPrint('[ChatMessages] refreshFromServer 실패: $e');
    }
  }

  void _setupSocketListener(String roomId) {
    _messageSubscription?.cancel();
    _messageSubscription = SocketService.instance.onNewMessage.listen((data) async {
      debugPrint('[Chat] onNewMessage 콜백: data.roomId=${data['roomId']} 기대=$roomId 일치=${data['roomId'] == roomId}');
      if (data['roomId'] == roomId) {
        final message = Message.fromSocketData(data);

        // 로컬 DB에 저장
        final repo = ref.read(chatRepositoryProvider);
        await repo.saveSocketMessage(message);

        // state에 즉시 추가 — 내가 보낸 메시지면 optimistic 임시 메시지 1개만 제거
        // (같은 내용 연속 전송 시 임시 메시지가 전부 사라지는 것 방지)
        final currentMessages = state.valueOrNull ?? [];
        final me = ref.read(currentUserProvider);
        List<Message> base = currentMessages;
        if (message.senderId == me?.id) {
          final idx = currentMessages.indexWhere((m) =>
              m.id.startsWith('temp_') && m.content == message.content);
          if (idx >= 0) {
            base = [...currentMessages]..removeAt(idx);
          }
        }
        // 중복 방지
        if (!base.any((m) => m.id == message.id)) {
          state = AsyncData([...base, message]);
          debugPrint('[Chat] state 갱신: content=${message.content}');
        } else {
          debugPrint('[Chat] state 갱신 스킵(중복): content=${message.content}');
        }

        // 채팅방 목록의 lastMessage도 업데이트
        await repo.updateLocalLastMessage(
          roomId,
          content: message.content,
          messageType: message.messageType,
          createdAt: message.createdAt,
        );

        // 자동 읽음 처리: 사용자가 현재 이 채팅방 화면을 보고 있을 때만.
        // (keepAlive 30분으로 인해 화면을 떠난 후에도 notifier 가 살아있어
        //  화면 밖에서 새 메시지 도착 시 잘못 markRead 되던 버그 차단)
        final currentUser = ref.read(currentUserProvider);
        final isActiveScreen =
            SocketService.instance.activeRoomId == roomId;
        if (message.senderId != currentUser?.id && isActiveScreen) {
          _markAsRead(roomId);
        }
      }
    });
  }

  /// MESSAGES_READ 이벤트 수신 → 내 메시지 읽음 상태 업데이트
  void _setupMessagesReadListener(String roomId) {
    _messagesReadSubscription?.cancel();
    _messagesReadSubscription =
        SocketService.instance.onMessagesRead.listen((data) async {
      if (data['roomId'] != roomId) return;

      // 내가 읽은 경우는 이미 처리됨, 상대가 읽었을 때만 UI 업데이트
      final currentUser = ref.read(currentUserProvider);
      final readByUserId = data['readByUserId'] as String?;
      if (readByUserId == currentUser?.id) return;

      final rawIds = data['messageIds'];
      if (rawIds == null) return;
      final messageIds = (rawIds as List<dynamic>).cast<String>();
      if (messageIds.isEmpty) return;

      final readAt = DateTime.now();
      final repo = ref.read(chatRepositoryProvider);

      // 로컬 DB 읽음 처리
      await repo.updateMessagesReadAt(messageIds, readAt);

      // state에서 해당 메시지 readAt 업데이트
      final currentMessages = state.valueOrNull;
      if (currentMessages == null) return;

      final idSet = messageIds.toSet();
      final updated = currentMessages.map((m) {
        if (idSet.contains(m.id) && m.readAt == null) {
          return m.copyWithReadAt(readAt);
        }
        return m;
      }).toList();

      state = AsyncData(updated);
    });
  }

  /// 화면 진입·포그라운드 복귀 시 호출하는 공개 읽음 처리 진입점.
  /// build() 가 keepAlive(30분)로 재실행되지 않을 때 누락된 읽음 처리를 보정한다.
  void markRoomRead() => unawaited(_markAsRead(_roomId));

  /// 읽음 처리 (소켓 우선, 실패 시 HTTP 폴백)
  Future<void> _markAsRead(String roomId) async {
    if (SocketService.instance.isConnected) {
      SocketService.instance.sendMarkRead(roomId);
    } else {
      try {
        final api = ref.read(chatRepositoryProvider);
        await api.markAsReadHttp(roomId);
      } catch (e) {
        debugPrint('[ChatMessages] markAsRead HTTP failed: $e');
      }
    }
  }

  /// 이전 메시지 로드 (스크롤 위로)
  Future<void> loadMore() async {
    if (!_hasMore || state.isLoading) return;

    try {
      final repo = ref.read(chatRepositoryProvider);
      final result = await repo.fetchAndCacheMessages(
        _roomId,
        cursor: _cursor,
        limit: 50,
      );
      _cursor = result.nextCursor;
      _hasMore = result.hasMore;

      final currentMessages = state.valueOrNull ?? [];
      state = AsyncData([
        ...result.messages.reversed.toList(),
        ...currentMessages,
      ]);
    } catch (e) {
      debugPrint('[ChatMessages] loadMore failed: $e');
    }
  }

  /// optimistic 임시 메시지 생성 — 전송 즉시 내 화면에 표시
  Message _buildOptimisticMessage(String content, String type) {
    final me = ref.read(currentUserProvider);
    return Message(
      id: 'temp_${DateTime.now().microsecondsSinceEpoch}',
      chatRoomId: _roomId,
      senderId: me?.id ?? '',
      senderNickname: me?.nickname ?? '',
      senderProfileImageUrl: me?.profileImageUrl,
      messageType: type,
      content: content,
      isRead: false,
      createdAt: DateTime.now(),
    );
  }

  /// 메시지 전송 (소켓 ACK → HTTP → 오프라인 큐 폴백)
  Future<void> sendTextMessage(String content) async {
    // optimistic — 소켓이 sender 본인에게 NEW_MESSAGE 를 안 보내도 즉시 보이도록
    state = AsyncData([...(state.valueOrNull ?? []), _buildOptimisticMessage(content, 'TEXT')]);
    bool delivered = false;
    try {
      delivered =
          await SocketService.instance.sendMessage(_roomId, content, type: 'TEXT');
    } catch (_) {
      delivered = false;
    }
    if (delivered) return;
    // 소켓 전송 실패(미연결·좀비 연결·ACK 타임아웃) → HTTP 폴백 → 오프라인 큐
    try {
      final repo = ref.read(chatRepositoryProvider);
      await repo.sendMessage(_roomId, content: content, messageType: 'TEXT');
    } catch (_) {
      await ref.read(offlineQueueServiceProvider).enqueue(
        action: 'SEND_MESSAGE',
        payload: {'roomId': _roomId, 'content': content, 'messageType': 'TEXT'},
      );
    }
  }

  /// 이미지 메시지 전송 (소켓 ACK → HTTP → 오프라인 큐 폴백)
  Future<void> sendImageMessage(String imageUrl) async {
    state = AsyncData([...(state.valueOrNull ?? []), _buildOptimisticMessage(imageUrl, 'IMAGE')]);
    bool delivered = false;
    try {
      delivered =
          await SocketService.instance.sendMessage(_roomId, imageUrl, type: 'IMAGE');
    } catch (_) {
      delivered = false;
    }
    if (delivered) return;
    try {
      final repo = ref.read(chatRepositoryProvider);
      await repo.sendMessage(_roomId, content: imageUrl, messageType: 'IMAGE');
    } catch (_) {
      await ref.read(offlineQueueServiceProvider).enqueue(
        action: 'SEND_MESSAGE',
        payload: {'roomId': _roomId, 'content': imageUrl, 'messageType': 'IMAGE'},
      );
    }
  }

  /// 위치 메시지 전송
  Future<void> sendLocationMessage({
    required double latitude,
    required double longitude,
    String? address,
    String? placeName,
  }) async {
    final extraData = <String, dynamic>{
      'latitude': latitude,
      'longitude': longitude,
      if (address != null) 'address': address,
      if (placeName != null) 'placeName': placeName,
    };

    bool delivered = false;
    try {
      delivered = await SocketService.instance.sendMessage(
        _roomId,
        '위치를 공유했습니다',
        type: 'LOCATION',
        extraData: extraData,
      );
    } catch (_) {
      delivered = false;
    }
    if (delivered) return;
    try {
      final repo = ref.read(chatRepositoryProvider);
      final message = await repo.sendMessage(
        _roomId,
        content: '위치를 공유했습니다',
        messageType: 'LOCATION',
        extraData: extraData,
      );
      final currentMessages = state.valueOrNull ?? [];
      state = AsyncData([...currentMessages, message]);
    } catch (_) {
      await ref.read(offlineQueueServiceProvider).enqueue(
        action: 'SEND_MESSAGE',
        payload: {
          'roomId': _roomId,
          'content': '위치를 공유했습니다',
          'messageType': 'LOCATION',
          'extraData': extraData,
        },
      );
    }
  }
}

final chatMessagesProvider = AsyncNotifierProvider.autoDispose
    .family<ChatMessagesNotifier, List<Message>, String>(
  ChatMessagesNotifier.new,
);

/// 메시지 페이지네이션 결과
class MessageResult {
  final List<Message> messages;
  final String? nextCursor;
  final bool hasMore;

  const MessageResult({
    required this.messages,
    this.nextCursor,
    required this.hasMore,
  });
}
