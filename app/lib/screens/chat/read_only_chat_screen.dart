import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../config/theme.dart';
import '../../core/network/api_client.dart';
import '../../models/message.dart';
import '../../providers/auth_provider.dart';
import '../../widgets/chat/message_bubble.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/common/error_view.dart';

/// 지난 전적의 채팅을 읽기 전용으로 보여주는 화면.
/// 입력바·소켓 조인 없이 HTTP 로 메시지를 한 번 불러와 표시만 한다 (송수신 불가).
class ReadOnlyChatScreen extends ConsumerStatefulWidget {
  final String roomId;

  const ReadOnlyChatScreen({super.key, required this.roomId});

  @override
  ConsumerState<ReadOnlyChatScreen> createState() => _ReadOnlyChatScreenState();
}

class _ReadOnlyChatScreenState extends ConsumerState<ReadOnlyChatScreen> {
  late Future<List<Message>> _future;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<List<Message>> _load() async {
    final response = await ApiClient.instance.get(
      '/chat-rooms/${widget.roomId}/messages',
      queryParameters: {'limit': 200},
    );
    final data = response['data'] as List<dynamic>;
    // 서버는 오래된 → 최신 순으로 반환한다.
    return data
        .map((e) => Message.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  @override
  Widget build(BuildContext context) {
    final currentUser = ref.watch(currentUserProvider);

    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        title: const Text('지난 대화'),
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
      ),
      body: Column(
        children: [
          // 읽기 전용 안내
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
            color: const Color(0xFF161616),
            child: const Text(
              '지난 경기의 대화입니다 · 읽기 전용',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 12,
                color: AppTheme.textSecondary,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          Expanded(
            child: FutureBuilder<List<Message>>(
              future: _future,
              builder: (context, snapshot) {
                if (snapshot.connectionState == ConnectionState.waiting) {
                  return const FullScreenLoading();
                }
                if (snapshot.hasError) {
                  return ErrorView(
                    message: '대화를 불러올 수 없습니다.',
                    onRetry: () => setState(() => _future = _load()),
                  );
                }
                final messages = snapshot.data ?? const [];
                if (messages.isEmpty) {
                  return const Center(
                    child: Text(
                      '주고받은 메시지가 없습니다.',
                      style: TextStyle(color: AppTheme.textSecondary),
                    ),
                  );
                }
                return ListView.builder(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                  itemCount: messages.length,
                  itemBuilder: (context, index) {
                    final msg = messages[index];
                    final isMine = msg.senderId == currentUser?.id;
                    final showSenderInfo = !isMine &&
                        (index == 0 ||
                            messages[index - 1].senderId != msg.senderId ||
                            messages[index - 1].isSystem);
                    return MessageBubble(
                      message: msg,
                      isMine: isMine,
                      showSenderInfo: showSenderInfo,
                    );
                  },
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
