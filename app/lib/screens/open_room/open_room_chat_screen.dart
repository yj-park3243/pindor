import 'dart:async';
import 'dart:math';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_naver_map/flutter_naver_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import '../../config/theme.dart';
import '../../config/sport_rules.dart';
import '../../core/network/api_client.dart' show extractErrorMessage;
import '../../core/network/socket_service.dart';
import '../../models/open_room.dart';
import '../../providers/auth_provider.dart';
import '../../providers/open_room_provider.dart';
import '../../repositories/open_room_repository.dart';
import '../../models/message.dart' show LocationData;
import '../../repositories/upload_repository.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/user/user_nickname_with_badge.dart';
import '../chat/location_picker_screen.dart';
import '../chat/location_view_screen.dart';

/// 번개 단체 채팅 화면 (§5.5)
///
/// 기존 ChatRoomScreen 레이아웃 재활용.
/// - 상단에 방 정보 요약 카드 고정
/// - ENDED/CANCELLED 상태이면 입력창 비활성화
/// - 음소거 상태이면 "알림 음소거 중" 배지 표시
class OpenRoomChatScreen extends ConsumerStatefulWidget {
  final String roomId;
  const OpenRoomChatScreen({super.key, required this.roomId});

  @override
  ConsumerState<OpenRoomChatScreen> createState() =>
      _OpenRoomChatScreenState();
}

class _OpenRoomChatScreenState extends ConsumerState<OpenRoomChatScreen>
    with WidgetsBindingObserver {
  final _scrollController = ScrollController();
  final _inputController = TextEditingController();
  bool _isSending = false;
  int _lastMsgCount = 0;
  bool _didInitialScroll = false;
  // dispose 시점에 ref.read 불가 → build/initState에서 chatRoomId를 캐싱해 사용
  String? _cachedChatRoomId;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // 채팅 소켓 룸 입장
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final room =
          ref.read(openRoomDetailProvider(widget.roomId)).valueOrNull;
      _cachedChatRoomId = room?.chatRoomId ?? _cachedChatRoomId;
      if (room?.chatRoomId != null) {
        SocketService.instance.joinRoom(room!.chatRoomId!);
      }
      // 채팅방 진입 시 읽음 처리
      SocketService.instance.markOpenRoomRead(widget.roomId);
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _scrollController.dispose();
    _inputController.dispose();
    // 화면 나갈 때 마지막 읽음 처리 (안전망)
    SocketService.instance.markOpenRoomRead(widget.roomId);
    // dispose 단계에선 ref.read 불가 → build()에서 캐싱해둔 값 사용
    final chatRoomId = _cachedChatRoomId;
    if (chatRoomId != null) {
      SocketService.instance.leaveRoom(chatRoomId);
    }
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);
    final room =
        ref.read(openRoomDetailProvider(widget.roomId)).valueOrNull;
    final chatRoomId = room?.chatRoomId;
    if (chatRoomId == null) return;
    if (state == AppLifecycleState.paused) {
      SocketService.instance.leaveRoom(chatRoomId);
    } else if (state == AppLifecycleState.resumed) {
      SocketService.instance.joinRoom(chatRoomId);
      // 포그라운드 복귀 시 읽음 처리
      SocketService.instance.markOpenRoomRead(widget.roomId);
    }
  }

  bool _isNearBottom() {
    if (!_scrollController.hasClients) return true;
    final pos = _scrollController.position;
    return pos.maxScrollExtent - pos.pixels <= 120;
  }

  void _maybeAutoScroll(int count) {
    final isInitial = !_didInitialScroll;
    final hasNew = count > _lastMsgCount;
    final wasAtBottom = _isNearBottom();
    _lastMsgCount = count;

    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      if (isInitial) {
        _scrollController.jumpTo(_scrollController.position.maxScrollExtent);
        _didInitialScroll = true;
      } else if (hasNew && wasAtBottom) {
        _scrollController.animateTo(
          _scrollController.position.maxScrollExtent,
          duration: const Duration(milliseconds: 300),
          curve: Curves.easeOut,
        );
      }
    });
  }

  Future<void> _sendMessage(OpenRoom room) async {
    final text = _inputController.text.trim();
    if (text.isEmpty || _isSending) return;
    if (room.chatRoomId == null) return;

    setState(() => _isSending = true);
    _inputController.clear();
    try {
      await _sendViaSocketOrHttp(room, text, failMessage: '전송 실패');
    } finally {
      if (mounted) setState(() => _isSending = false);
    }
  }

  /// 매칭 룸 메시지 전송 — 소켓 ACK → HTTP 폴백 (1:1 채팅과 동일 패턴).
  /// 소켓 미연결/좀비(ACK 미확인)면 HTTP(POST /open-rooms/:id/messages)로 재전송하고
  /// 반환된 메시지를 로컬에 즉시 반영한다(소켓 재수신 시 id 로 dedupe). 최종 실패 시에만 토스트.
  Future<void> _sendViaSocketOrHttp(
    OpenRoom room,
    String content, {
    String type = 'TEXT',
    Map<String, dynamic>? extraData,
    required String failMessage,
  }) async {
    bool delivered = false;
    try {
      // 매칭 룸 전용 소켓 이벤트 사용 — open_room_chat_messages 테이블에 저장됨
      delivered = await SocketService.instance
          .sendOpenRoomMessage(room.id, content, type: type, extraData: extraData);
    } catch (_) {
      delivered = false;
    }
    if (delivered) return;
    try {
      final repo = ref.read(openRoomRepositoryProvider);
      final msg = await repo.sendMessageHttp(
        room.id,
        content: content,
        messageType: type,
        extraData: extraData,
      );
      ref
          .read(openRoomMessagesProvider(widget.roomId).notifier)
          .appendMessage(msg);
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, failMessage));
    }
  }

  /// 갤러리에서 이미지를 선택해 업로드 후 IMAGE 메시지로 전송
  Future<void> _sendImage(OpenRoom room) async {
    if (!mounted) return;
    final picker = ImagePicker();
    final image = await picker.pickImage(
      source: ImageSource.gallery,
      imageQuality: 70,
      maxWidth: 1200,
      maxHeight: 1200,
    );
    if (image == null) return;
    try {
      final uploadRepo = ref.read(uploadRepositoryProvider);
      final url = await uploadRepo.uploadChatImage(image.path);
      await _sendViaSocketOrHttp(
        room,
        '',
        type: 'IMAGE',
        extraData: {'imageUrl': url},
        failMessage: '이미지 전송 실패',
      );
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '이미지 전송 실패'));
    }
  }

  /// 위치 선택 화면으로 이동 후 LOCATION 메시지 전송
  Future<void> _sendLocation(OpenRoom room) async {
    final result = await Navigator.of(context).push<Map<String, dynamic>>(
      MaterialPageRoute(builder: (_) => const LocationPickerScreen()),
    );
    if (result == null || !mounted) return;

    final lat = (result['latitude'] as num?)?.toDouble();
    final lng = (result['longitude'] as num?)?.toDouble();
    final address = result['address'] as String?;
    final placeName = result['placeName'] as String?;

    if (lat == null || lng == null) return;

    await _sendViaSocketOrHttp(
      room,
      '',
      type: 'LOCATION',
      extraData: {
        'latitude': lat,
        'longitude': lng,
        if (address != null) 'address': address,
        if (placeName != null) 'placeName': placeName,
      },
      failMessage: '위치 전송 실패',
    );
  }

  /// 동전 던지기: 클라이언트에서 결과 결정 후 SYSTEM 메시지 전송
  Future<void> _flipCoin(OpenRoom room) async {
    final result = Random().nextBool() ? 'HEADS' : 'TAILS';
    final label = result == 'HEADS' ? '앞면' : '뒷면';
    try {
      final myNickname = ref.read(currentUserProvider)?.nickname ?? '';
      final ok = await SocketService.instance.sendOpenRoomMessage(
        room.id,
        '$myNickname 님의 동전 던지기: $label',
        type: 'SYSTEM',
        extraData: {
          'systemType': 'COIN_FLIP',
          'result': result,
          'drawnByNickname': myNickname,
        },
      );
      if (!ok && mounted) {
        AppToast.warning('전송 확인이 늦어집니다. 잠시 후 다시 시도해주세요');
      }
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '동전 던지기 실패'));
    }
  }

  /// 숫자 뽑기: 다이얼로그로 범위 입력 후 클라이언트에서 결과 결정 → SYSTEM 메시지 전송
  Future<void> _drawRandomNumber(OpenRoom room) async {
    final rangeResult = await showDialog<Map<String, int>>(
      context: context,
      builder: (ctx) => _NumberRangeDialog(),
    );
    if (rangeResult == null || !mounted) return;

    final min = rangeResult['min']!;
    final max = rangeResult['max']!;
    final value = min + Random().nextInt(max - min + 1);
    try {
      final myNickname = ref.read(currentUserProvider)?.nickname ?? '';
      final ok = await SocketService.instance.sendOpenRoomMessage(
        room.id,
        '$myNickname 님의 숫자 뽑기: $value ($min ~ $max)',
        type: 'SYSTEM',
        extraData: {
          'systemType': 'NUMBER_DRAW',
          'min': min,
          'max': max,
          'value': value,
          'drawnByNickname': myNickname,
        },
      );
      if (!ok && mounted) {
        AppToast.warning('전송 확인이 늦어집니다. 잠시 후 다시 시도해주세요');
      }
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '숫자 뽑기 실패'));
    }
  }

  /// "+" 버튼 탭 시 첨부 옵션 바텀 시트 표시
  void _showAttachmentSheet(OpenRoom room) {
    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      builder: (ctx) => Container(
        decoration: const BoxDecoration(
          color: Color(0xFF1E1E1E),
          borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
        ),
        padding: EdgeInsets.fromLTRB(
            24, 20, 24, MediaQuery.of(ctx).padding.bottom + 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 36,
              height: 4,
              decoration: BoxDecoration(
                color: const Color(0xFF2A2A2A),
                borderRadius: BorderRadius.circular(2),
              ),
            ),
            const SizedBox(height: 24),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: [
                _AttachmentOption(
                  icon: Icons.photo_library_rounded,
                  label: '사진',
                  onTap: () {
                    Navigator.pop(ctx);
                    _sendImage(room);
                  },
                ),
                _AttachmentOption(
                  icon: Icons.location_on_rounded,
                  label: '위치 전송',
                  color: AppTheme.primaryColor,
                  onTap: () {
                    Navigator.pop(ctx);
                    _sendLocation(room);
                  },
                ),
                _AttachmentOption(
                  icon: Icons.casino_rounded,
                  label: '숫자 뽑기',
                  color: AppTheme.secondaryColor,
                  onTap: () {
                    Navigator.pop(ctx);
                    _drawRandomNumber(room);
                  },
                ),
                _AttachmentOption(
                  icon: Icons.monetization_on_rounded,
                  label: '동전 던지기',
                  color: const Color(0xFFFFC107),
                  onTap: () {
                    Navigator.pop(ctx);
                    _flipCoin(room);
                  },
                ),
              ],
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final roomAsync = ref.watch(openRoomDetailProvider(widget.roomId));
    final messagesAsync =
        ref.watch(openRoomMessagesProvider(widget.roomId));
    // dispose 시점에 ref.read가 불가하므로, room 데이터가 들어올 때마다 캐싱
    _cachedChatRoomId =
        roomAsync.valueOrNull?.chatRoomId ?? _cachedChatRoomId;

    return roomAsync.when(
      loading: () => _scaffold(
          appBar: _appBar(null),
          body: const Center(child: LoadingIndicator())),
      error: (e, _) => _scaffold(
          appBar: _appBar(null),
          body: Center(
            child: Text(extractErrorMessage(e, '불러오기 실패'),
                style: const TextStyle(color: AppTheme.textSecondary)),
          )),
      data: (room) {
        final myUserId = ref.watch(currentUserProvider)?.id ?? '';
        final canInput =
            room.isOpen || room.isClosed;
        final isMuted = room.isMuted;

        return _scaffold(
          appBar: _appBar(room),
          body: Column(
            children: [
              if (isMuted) _mutedBanner(),
              _roomSummaryCard(room),
              Expanded(
                child: messagesAsync.when(
                  loading: () =>
                      const Center(child: LoadingIndicator()),
                  error: (e, _) => Center(
                    child: Text(
                      extractErrorMessage(e, '메시지 불러오기 실패'),
                      style: const TextStyle(
                          color: AppTheme.textSecondary),
                    ),
                  ),
                  data: (msgs) {
                    _maybeAutoScroll(msgs.length);
                    if (msgs.isEmpty) {
                      return const Center(
                        child: Text(
                          '아직 메시지가 없습니다.',
                          style: TextStyle(
                              color: AppTheme.textTertiary),
                        ),
                      );
                    }
                    return ListView.builder(
                      controller: _scrollController,
                      padding: const EdgeInsets.symmetric(
                          vertical: 12, horizontal: 16),
                      itemCount: msgs.length,
                      itemBuilder: (ctx, i) =>
                          _buildMessageBubble(msgs[i], myUserId),
                    );
                  },
                ),
              ),
              if (!canInput) _closedInputBanner(room),
              if (canInput) _inputBar(room),
            ],
          ),
        );
      },
    );
  }

  Widget _scaffold({required PreferredSizeWidget appBar, required Widget body}) {
    return Scaffold(
      backgroundColor: AppTheme.backgroundDark,
      appBar: appBar,
      body: body,
    );
  }

  PreferredSizeWidget _appBar(OpenRoom? room) {
    return AppBar(
      backgroundColor: AppTheme.surfaceDark,
      elevation: 0,
      leading: IconButton(
        icon: const Icon(Icons.arrow_back_ios, color: AppTheme.textPrimary),
        onPressed: () => context.pop(),
      ),
      title: Text(
        room != null
            ? (room.title ?? sportDisplayName(room.sportType))
            : '채팅',
        style: const TextStyle(
            color: AppTheme.textPrimary, fontWeight: FontWeight.w700),
      ),
      actions: [
        if (room != null)
          IconButton(
            icon: const Icon(Icons.info_outline, color: AppTheme.textSecondary),
            onPressed: () => context.push('/open-rooms/${room.id}'),
          ),
      ],
    );
  }

  Widget _mutedBanner() {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 16),
      color: AppTheme.textTertiary.withValues(alpha: 0.1),
      child: const Row(
        children: [
          Icon(Icons.notifications_off, size: 14, color: AppTheme.textTertiary),
          SizedBox(width: 6),
          Text('알림 음소거 중',
              style: TextStyle(
                  color: AppTheme.textTertiary, fontSize: 12)),
        ],
      ),
    );
  }

  Widget _roomSummaryCard(OpenRoom room) {
    final colors = AppTheme.sportGradient(room.sportType);
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: colors.map((c) => c.withValues(alpha: 0.15)).toList(),
        ),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: colors.first.withValues(alpha: 0.3)),
      ),
      child: Row(
        children: [
          Text(
            sportDisplayName(room.sportType),
            style: TextStyle(
                color: colors.first,
                fontSize: 13,
                fontWeight: FontWeight.w700),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              room.venueName,
              style: const TextStyle(
                  color: AppTheme.textSecondary, fontSize: 12),
              overflow: TextOverflow.ellipsis,
            ),
          ),
          const SizedBox(width: 8),
          Text(
            _formatDateTime(room.scheduledAt),
            style: const TextStyle(
                color: AppTheme.textTertiary, fontSize: 11),
          ),
          const SizedBox(width: 8),
          Text(
            '${room.currentMembers}/${room.maxMembers}명',
            style: const TextStyle(
                color: AppTheme.textTertiary, fontSize: 11),
          ),
        ],
      ),
    );
  }

  Widget _buildMessageBubble(Map<String, dynamic> msg, String myUserId) {
    final senderId = msg['senderId'] as String?;
    final isMe = senderId == myUserId;
    final senderNickname = msg['sender']?['nickname'] as String? ??
        msg['senderNickname'] as String? ??
        '알 수 없음';
    final senderProfileImageUrl = msg['sender']?['profileImageUrl'] as String?;
    final content = msg['content'] as String? ?? '';
    final createdAt = msg['createdAt'] as String?;
    final messageType = (msg['messageType'] as String? ?? 'TEXT').toUpperCase();
    final extraData = msg['extraData'] as Map<String, dynamic>?;

    // SYSTEM 메시지 (동전/숫자) — 가운데 정렬, 발신자 정보 없음
    if (messageType == 'SYSTEM') {
      final systemType = extraData?['systemType'] as String?;
      if (systemType == 'COIN_FLIP') {
        return _OpenRoomCoinFlipBubble(extraData: extraData ?? {});
      }
      if (systemType == 'NUMBER_DRAW') {
        return _OpenRoomNumberDrawBubble(extraData: extraData ?? {});
      }
      // 일반 시스템 메시지 (fallback)
      return _OpenRoomSystemBubble(content: content);
    }

    Widget bubbleContent;
    if (messageType == 'IMAGE') {
      final imageUrl = extraData?['imageUrl'] as String? ?? content;
      bubbleContent = _OpenRoomImageBubble(imageUrl: imageUrl, isMe: isMe);
    } else if (messageType == 'LOCATION') {
      bubbleContent = _OpenRoomLocationBubble(
        extraData: extraData ?? {},
        isMe: isMe,
        msgId: msg['id'] as String? ?? '',
      );
    } else {
      // TEXT
      bubbleContent = Container(
        constraints: BoxConstraints(
          maxWidth: MediaQuery.of(context).size.width * 0.65,
        ),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          color: isMe ? AppTheme.primaryColor : AppTheme.cardHiLight,
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(16),
            topRight: const Radius.circular(16),
            bottomLeft: Radius.circular(isMe ? 16 : 4),
            bottomRight: Radius.circular(isMe ? 4 : 16),
          ),
        ),
        child: Text(
          content,
          style: TextStyle(
            color: isMe ? Colors.white : AppTheme.textPrimary,
            fontSize: 14,
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(
        mainAxisAlignment:
            isMe ? MainAxisAlignment.end : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (!isMe) ...[
            CircleAvatar(
              radius: 16,
              backgroundColor: AppTheme.cardHiLight,
              backgroundImage: senderProfileImageUrl != null
                  ? CachedNetworkImageProvider(senderProfileImageUrl)
                  : null,
              child: senderProfileImageUrl == null
                  ? const Icon(Icons.person_outline,
                      color: AppTheme.textTertiary, size: 16)
                  : null,
            ),
            const SizedBox(width: 8),
          ],
          Column(
            crossAxisAlignment:
                isMe ? CrossAxisAlignment.end : CrossAxisAlignment.start,
            children: [
              if (!isMe)
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: UserNicknameWithBadge(
                    targetUserId: senderId ?? '',
                    nickname: senderNickname,
                    style: const TextStyle(
                        color: AppTheme.textTertiary, fontSize: 12),
                  ),
                ),
              bubbleContent,
              if (createdAt != null)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    _formatTime(createdAt),
                    style: const TextStyle(
                        color: AppTheme.textTertiary, fontSize: 10),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _closedInputBanner(OpenRoom room) {
    final msg = room.isEnded ? '이 번개는 종료되었습니다.' : '이 번개는 취소되었습니다.';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      color: AppTheme.cardLight,
      child: Row(
        children: [
          const Icon(Icons.info_outline,
              color: AppTheme.textTertiary, size: 16),
          const SizedBox(width: 8),
          Text(msg,
              style: const TextStyle(
                  color: AppTheme.textTertiary, fontSize: 13)),
        ],
      ),
    );
  }

  Widget _inputBar(OpenRoom room) {
    return SafeArea(
      child: Container(
        padding: const EdgeInsets.fromLTRB(8, 8, 12, 8),
        color: AppTheme.surfaceDark,
        child: Row(
          children: [
            // 첨부 버튼
            IconButton(
              icon: const Icon(Icons.add_circle_outline_rounded,
                  color: AppTheme.textSecondary, size: 26),
              onPressed: () => _showAttachmentSheet(room),
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
            ),
            const SizedBox(width: 4),
            Expanded(
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14),
                decoration: BoxDecoration(
                  color: AppTheme.cardHiLight,
                  borderRadius: BorderRadius.circular(24),
                  border: Border.all(color: AppTheme.borderColor),
                ),
                child: TextField(
                  controller: _inputController,
                  style: const TextStyle(
                      color: AppTheme.textPrimary, fontSize: 14),
                  decoration: const InputDecoration(
                    border: InputBorder.none,
                    hintText: '메시지 입력',
                    hintStyle: TextStyle(color: AppTheme.textTertiary),
                  ),
                  onSubmitted: (_) => _sendMessage(room),
                  maxLines: null,
                ),
              ),
            ),
            const SizedBox(width: 8),
            GestureDetector(
              onTap: _isSending ? null : () => _sendMessage(room),
              child: Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(
                  color: _isSending
                      ? AppTheme.textDisabled
                      : AppTheme.primaryColor,
                  shape: BoxShape.circle,
                ),
                child: _isSending
                    ? const Padding(
                        padding: EdgeInsets.all(12),
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white))
                    : const Icon(Icons.send_rounded,
                        color: Colors.white, size: 20),
              ),
            ),
          ],
        ),
      ),
    );
  }

  String _formatDateTime(DateTime dt) {
    final now = DateTime.now();
    final diff = dt.difference(now);
    if (diff.inDays == 0) {
      return '오늘 ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
    }
    return '${dt.month}/${dt.day} ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
  }

  String _formatTime(String isoString) {
    try {
      final dt = DateTime.parse(isoString).toLocal();
      return '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
    } catch (_) {
      return '';
    }
  }
}

// ─── 첨부 옵션 버튼 (아이콘 + 텍스트 세로 배치) ───

class _AttachmentOption extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color? color;

  const _AttachmentOption({
    required this.icon,
    required this.label,
    required this.onTap,
    this.color,
  });

  @override
  Widget build(BuildContext context) {
    final iconColor = color ?? AppTheme.primaryColor;
    return GestureDetector(
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 64,
            height: 64,
            decoration: BoxDecoration(
              color: iconColor.withOpacity(0.18),
              shape: BoxShape.circle,
              border: Border.all(color: iconColor.withOpacity(0.5), width: 1.5),
            ),
            child: Icon(icon, color: iconColor, size: 30),
          ),
          const SizedBox(height: 8),
          Text(
            label,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w500,
              color: Colors.white,
            ),
          ),
        ],
      ),
    );
  }
}

// ─── 숫자 뽑기 범위 입력 다이얼로그 ───

class _NumberRangeDialog extends StatefulWidget {
  @override
  State<_NumberRangeDialog> createState() => _NumberRangeDialogState();
}

class _NumberRangeDialogState extends State<_NumberRangeDialog> {
  final _minController = TextEditingController(text: '1');
  final _maxController = TextEditingController(text: '100');

  @override
  void dispose() {
    _minController.dispose();
    _maxController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: const Color(0xFF1E1E1E),
      title: const Text('숫자 뽑기 범위',
          style: TextStyle(color: Colors.white, fontSize: 16)),
      content: Row(
        children: [
          Expanded(
            child: TextField(
              controller: _minController,
              keyboardType: TextInputType.number,
              style: const TextStyle(color: Colors.white),
              decoration: const InputDecoration(
                labelText: '최솟값',
                labelStyle: TextStyle(color: AppTheme.textTertiary),
                enabledBorder: UnderlineInputBorder(
                    borderSide: BorderSide(color: AppTheme.borderColor)),
                focusedBorder: UnderlineInputBorder(
                    borderSide: BorderSide(color: AppTheme.primaryColor)),
              ),
            ),
          ),
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: 12),
            child:
                Text('~', style: TextStyle(color: Colors.white, fontSize: 18)),
          ),
          Expanded(
            child: TextField(
              controller: _maxController,
              keyboardType: TextInputType.number,
              style: const TextStyle(color: Colors.white),
              decoration: const InputDecoration(
                labelText: '최댓값',
                labelStyle: TextStyle(color: AppTheme.textTertiary),
                enabledBorder: UnderlineInputBorder(
                    borderSide: BorderSide(color: AppTheme.borderColor)),
                focusedBorder: UnderlineInputBorder(
                    borderSide: BorderSide(color: AppTheme.primaryColor)),
              ),
            ),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('취소',
              style: TextStyle(color: AppTheme.textTertiary)),
        ),
        TextButton(
          onPressed: () {
            final min = int.tryParse(_minController.text.trim()) ?? 1;
            final max = int.tryParse(_maxController.text.trim()) ?? 100;
            if (min >= max) {
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(content: Text('최솟값은 최댓값보다 작아야 합니다.')),
              );
              return;
            }
            Navigator.pop(context, {'min': min, 'max': max});
          },
          child: Text('뽑기',
              style: TextStyle(color: AppTheme.secondaryColor)),
        ),
      ],
    );
  }
}

// ─── 번개 전용 메시지 버블 위젯들 ───

class _OpenRoomSystemBubble extends StatelessWidget {
  final String content;
  const _OpenRoomSystemBubble({required this.content});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 8),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: const Color(0xFF2A2A2A),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Text(
          content,
          style: const TextStyle(fontSize: 12, color: AppTheme.textSecondary),
        ),
      ),
    );
  }
}

class _OpenRoomCoinFlipBubble extends StatelessWidget {
  final Map<String, dynamic> extraData;
  const _OpenRoomCoinFlipBubble({required this.extraData});

  @override
  Widget build(BuildContext context) {
    final result = extraData['result'] as String?;
    final isHeads = result == 'HEADS';
    final label = isHeads ? '앞면' : '뒷면';
    final emoji = isHeads ? '🪙' : '🌑';
    final nickname = (extraData['drawnByNickname'] as String?) ?? '상대';
    const gold = Color(0xFFFFC107);
    return Center(
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 10),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              gold.withValues(alpha: 0.18),
              const Color(0xFF1E1E1E),
            ],
          ),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: gold.withValues(alpha: 0.6), width: 1),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.monetization_on_rounded, size: 16, color: gold),
                const SizedBox(width: 6),
                Text(
                  '$nickname 님의 동전 던지기',
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppTheme.textSecondary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(emoji, style: const TextStyle(fontSize: 32, height: 1.1)),
            const SizedBox(height: 4),
            Text(
              label,
              style: const TextStyle(
                fontSize: 22,
                fontWeight: FontWeight.w900,
                color: Colors.white,
                letterSpacing: 1.2,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OpenRoomNumberDrawBubble extends StatelessWidget {
  final Map<String, dynamic> extraData;
  const _OpenRoomNumberDrawBubble({required this.extraData});

  @override
  Widget build(BuildContext context) {
    final value = extraData['value'];
    final min = extraData['min'];
    final max = extraData['max'];
    final nickname = (extraData['drawnByNickname'] as String?) ?? '상대';
    return Center(
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 10),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              AppTheme.secondaryColor.withValues(alpha: 0.18),
              const Color(0xFF1E1E1E),
            ],
          ),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: AppTheme.secondaryColor.withValues(alpha: 0.6),
            width: 1,
          ),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.casino_rounded,
                    size: 16, color: AppTheme.secondaryColor),
                const SizedBox(width: 6),
                Text(
                  '$nickname 님의 숫자 뽑기',
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppTheme.textSecondary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              '$value',
              style: const TextStyle(
                fontSize: 34,
                fontWeight: FontWeight.w900,
                color: Colors.white,
                height: 1.1,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              '$min ~ $max',
              style: const TextStyle(
                fontSize: 10,
                color: AppTheme.textDisabled,
                letterSpacing: 0.6,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OpenRoomImageBubble extends StatelessWidget {
  final String imageUrl;
  final bool isMe;
  const _OpenRoomImageBubble({required this.imageUrl, required this.isMe});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => _OpenRoomFullScreenImageView(imageUrl: imageUrl),
        ),
      ),
      child: ConstrainedBox(
        constraints: const BoxConstraints(
          maxWidth: 220,
          maxHeight: 320,
          minWidth: 100,
          minHeight: 80,
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(14),
            topRight: const Radius.circular(14),
            bottomLeft: Radius.circular(isMe ? 14 : 4),
            bottomRight: Radius.circular(isMe ? 4 : 14),
          ),
          child: CachedNetworkImage(
            imageUrl: imageUrl,
            fit: BoxFit.contain,
            memCacheWidth: 440,
            placeholder: (context, url) => Container(
              width: 200,
              height: 200,
              color: const Color(0xFF2A2A2A),
              child: const Center(
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
            errorWidget: (context, url, error) => Container(
              width: 200,
              height: 200,
              color: const Color(0xFF2A2A2A),
              child: const Icon(Icons.broken_image, color: Colors.grey),
            ),
          ),
        ),
      ),
    );
  }
}

class _OpenRoomFullScreenImageView extends StatelessWidget {
  final String imageUrl;
  const _OpenRoomFullScreenImageView({required this.imageUrl});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        iconTheme: const IconThemeData(color: Colors.white),
      ),
      extendBodyBehindAppBar: true,
      body: Center(
        child: InteractiveViewer(
          minScale: 0.5,
          maxScale: 4.0,
          child: CachedNetworkImage(
            imageUrl: imageUrl,
            fit: BoxFit.contain,
            placeholder: (_, __) => const Center(
              child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
            ),
            errorWidget: (_, __, ___) =>
                const Icon(Icons.broken_image, color: Colors.grey, size: 48),
          ),
        ),
      ),
    );
  }
}

class _OpenRoomLocationBubble extends StatelessWidget {
  final Map<String, dynamic> extraData;
  final bool isMe;
  final String msgId;

  const _OpenRoomLocationBubble({
    required this.extraData,
    required this.isMe,
    required this.msgId,
  });

  @override
  Widget build(BuildContext context) {
    final lat = (extraData['latitude'] as num?)?.toDouble();
    final lng = (extraData['longitude'] as num?)?.toDouble();
    final address = extraData['address'] as String?;
    final placeName = extraData['placeName'] as String?;

    String addressText;
    if (placeName != null && placeName.isNotEmpty) {
      addressText = placeName;
    } else if (address != null && address.isNotEmpty) {
      addressText = address;
    } else if (lat != null && lng != null) {
      addressText =
          '위도 ${lat.toStringAsFixed(4)}, 경도 ${lng.toStringAsFixed(4)}';
    } else {
      addressText = '위치 정보 없음';
    }

    final hasLocation = lat != null && lng != null;

    return GestureDetector(
      onTap: hasLocation
          ? () => Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => LocationViewScreen(
                    locationData: LocationData(
                      latitude: lat,
                      longitude: lng,
                      address: address,
                      placeName: placeName,
                    ),
                  ),
                ),
              )
          : null,
      child: Container(
        width: 220,
        decoration: BoxDecoration(
          color: isMe
              ? AppTheme.primaryColor.withOpacity(0.9)
              : const Color(0xFF1E1E1E),
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(16),
            topRight: const Radius.circular(16),
            bottomLeft: Radius.circular(isMe ? 16 : 4),
            bottomRight: Radius.circular(isMe ? 4 : 16),
          ),
          border: Border.all(
            color:
                isMe ? Colors.transparent : const Color(0xFF2A2A2A),
            width: 1,
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ClipRRect(
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(15),
              ),
              child: SizedBox(
                width: double.infinity,
                height: 120,
                child: hasLocation
                    ? IgnorePointer(
                        child: NaverMap(
                          options: NaverMapViewOptions(
                            initialCameraPosition: NCameraPosition(
                              target: NLatLng(lat, lng),
                              zoom: 15,
                            ),
                            mapType: NMapType.basic,
                            nightModeEnable: true,
                            liteModeEnable: true,
                            logoClickEnable: false,
                            scrollGesturesEnable: false,
                            zoomGesturesEnable: false,
                            rotationGesturesEnable: false,
                            tiltGesturesEnable: false,
                            locationButtonEnable: false,
                            scaleBarEnable: false,
                            logoAlign: NLogoAlign.leftTop,
                          ),
                          onMapReady: (controller) {
                            controller.addOverlay(
                              NMarker(
                                id: 'loc_$msgId',
                                position: NLatLng(lat, lng),
                              ),
                            );
                          },
                        ),
                      )
                    : Container(
                        color: const Color(0xFF2A2A2A),
                        child: const Center(
                          child: Icon(Icons.location_off_rounded,
                              size: 32, color: Color(0xFF9CA3AF)),
                        ),
                      ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    addressText,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: isMe ? Colors.white : AppTheme.textPrimary,
                    ),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  if (placeName != null &&
                      placeName.isNotEmpty &&
                      address != null &&
                      address.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      address,
                      style: TextStyle(
                        fontSize: 11,
                        color: isMe
                            ? Colors.white.withOpacity(0.7)
                            : const Color(0xFF9CA3AF),
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
