import 'dart:async';
import 'dart:io';

import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/widgets/app_dialog.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import '../../config/theme.dart';
import '../../models/match.dart';
import '../../providers/matching_provider.dart';
import '../../repositories/matching_repository.dart';
import '../../repositories/upload_repository.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/common/error_view.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/safe_bottom_sheet.dart';
import '../../core/network/api_client.dart';
import '../../core/utils/location_utils.dart';
import 'package:pull_down_button/pull_down_button.dart';
import 'package:bottom_picker/bottom_picker.dart';
import 'package:bottom_picker/resources/time.dart';

import '../../widgets/common/user_avatar.dart';
import '../../widgets/common/game_result_sheet.dart';
import '../../widgets/common/score_display.dart';
import '../../widgets/common/tier_badge.dart';
import '../../providers/auth_provider.dart';
import '../../providers/profile_provider.dart';
import '../../providers/chat_provider.dart';
import '../../repositories/chat_repository.dart';
import '../../core/network/socket_service.dart';
import '../../widgets/report/report_bottom_sheet.dart';
import 'opponent_profile_sheet.dart';
import '../../repositories/block_repository.dart';

/// 노쇼 신고 확인 바텀시트 (사진 필수)
void _showNoshowConfirmDialog(
    BuildContext context, WidgetRef ref, String matchId) {
  showAppBottomSheet(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    builder: (_) => _NoshowReportSheet(matchId: matchId),
  );
}

/// 노쇼 신고 바텀시트 (사진 필수 첨부)
class _NoshowReportSheet extends ConsumerStatefulWidget {
  final String matchId;
  const _NoshowReportSheet({required this.matchId});

  @override
  ConsumerState<_NoshowReportSheet> createState() => _NoshowReportSheetState();
}

class _NoshowReportSheetState extends ConsumerState<_NoshowReportSheet> {
  final List<File> _images = [];
  bool _isSubmitting = false;
  static const _maxImages = 3;

  Future<void> _pickImage(ImageSource source) async {
    if (_images.length >= _maxImages) {
      AppToast.warning('사진은 최대 ${_maxImages}장까지 첨부 가능합니다.');
      return;
    }
    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: source,
      imageQuality: 80,
      maxWidth: 1200,
    );
    if (picked != null) {
      setState(() => _images.add(File(picked.path)));
    }
  }

  void _removeImage(int index) {
    setState(() => _images.removeAt(index));
  }

  void _showImageSourcePicker() {
    showAppCupertinoModalPopup(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        actions: [
          CupertinoActionSheetAction(
            onPressed: () {
              Navigator.pop(ctx);
              _pickImage(ImageSource.camera);
            },
            child: const Text('카메라로 촬영'),
          ),
          CupertinoActionSheetAction(
            onPressed: () {
              Navigator.pop(ctx);
              _pickImage(ImageSource.gallery);
            },
            child: const Text('갤러리에서 선택'),
          ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.pop(ctx),
          isDestructiveAction: true,
          child: const Text('취소'),
        ),
      ),
    );
  }

  Future<void> _submit() async {
    if (_images.isEmpty) {
      AppToast.warning('증거 사진을 1장 이상 첨부해주세요.');
      return;
    }
    setState(() => _isSubmitting = true);
    try {
      // 1) 사진 업로드
      final imageUrls = await ref
          .read(uploadRepositoryProvider)
          .uploadGameProofs(_images.map((f) => f.path).toList());
      // 2) 노쇼 신고 (이미지 URL 포함)
      await ref
          .read(matchingRepositoryProvider)
          .reportNoshow(widget.matchId, imageUrls: imageUrls);
      if (mounted) {
        Navigator.pop(context);
        AppToast.success('노쇼 신고가 접수되었습니다. 관리자 검토 후 알려드릴게요.');
        ref.invalidate(matchListProvider(null));
        context.go('/matches');
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(extractErrorMessage(e, '신고에 실패했습니다.'));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomPadding = MediaQuery.of(context).padding.bottom;
    return Container(
      decoration: const BoxDecoration(
        color: AppTheme.cardDark,
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      padding: EdgeInsets.fromLTRB(24, 20, 24, bottomPadding + 20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 36,
            height: 4,
            decoration: BoxDecoration(
              color: AppTheme.borderColor,
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(height: 20),
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: Colors.red.withOpacity(0.1),
              shape: BoxShape.circle,
            ),
            child:
                const Icon(Icons.report_outlined, color: Colors.red, size: 28),
          ),
          const SizedBox(height: 16),
          const Text(
            '노쇼 신고',
            style: TextStyle(
                fontSize: 17, fontWeight: FontWeight.w700, color: Colors.white),
          ),
          const SizedBox(height: 8),
          const Text(
            '상대방: -30점 + 7일 매칭 제한\n나: +15점 보상\n\n허위 신고 시 제재를 받을 수 있습니다.',
            textAlign: TextAlign.center,
            style:
                TextStyle(fontSize: 13, color: Color(0xFF9CA3AF), height: 1.6),
          ),
          const SizedBox(height: 20),

          // 사진 첨부 영역
          Align(
            alignment: Alignment.centerLeft,
            child: Text(
              '증거 사진 (필수, 최대 ${_maxImages}장)',
              style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: Colors.white),
            ),
          ),
          const SizedBox(height: 10),
          SizedBox(
            height: 80,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                // 추가 버튼
                if (_images.length < _maxImages)
                  GestureDetector(
                    onTap: _showImageSourcePicker,
                    child: Container(
                      width: 80,
                      height: 80,
                      decoration: BoxDecoration(
                        color: AppTheme.borderColor,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: const Color(0xFF3A3A3A)),
                      ),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          const Icon(Icons.camera_alt_outlined,
                              color: Color(0xFF9CA3AF), size: 24),
                          const SizedBox(height: 4),
                          Text(
                            '${_images.length}/$_maxImages',
                            style: const TextStyle(
                                fontSize: 11, color: Color(0xFF9CA3AF)),
                          ),
                        ],
                      ),
                    ),
                  ),
                // 첨부된 이미지 미리보기
                ..._images.asMap().entries.map((entry) {
                  return Padding(
                    padding: const EdgeInsets.only(left: 8),
                    child: Stack(
                      children: [
                        ClipRRect(
                          borderRadius: BorderRadius.circular(12),
                          child: Image.file(
                            entry.value,
                            width: 80,
                            height: 80,
                            fit: BoxFit.cover,
                          ),
                        ),
                        Positioned(
                          top: 4,
                          right: 4,
                          child: GestureDetector(
                            onTap: () => _removeImage(entry.key),
                            child: Container(
                              width: 22,
                              height: 22,
                              decoration: const BoxDecoration(
                                color: Colors.black54,
                                shape: BoxShape.circle,
                              ),
                              child: const Icon(Icons.close,
                                  size: 14, color: Colors.white),
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                }),
              ],
            ),
          ),
          const SizedBox(height: 24),

          // 버튼
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed:
                      _isSubmitting ? null : () => Navigator.pop(context),
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    side: const BorderSide(color: AppTheme.borderColor),
                    shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12)),
                  ),
                  child: const Text('취소',
                      style: TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                          color: Color(0xFF9CA3AF))),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: ElevatedButton(
                  onPressed: _isSubmitting ? null : _submit,
                  style: ElevatedButton.styleFrom(
                    backgroundColor:
                        _images.isEmpty ? const Color(0xFF3A3A3A) : Colors.red,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12)),
                    elevation: 0,
                  ),
                  child: _isSubmitting
                      ? const SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                              strokeWidth: 2, color: Colors.white),
                        )
                      : const Text('신고하기',
                          style: TextStyle(
                              fontSize: 15, fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 유저 차단 확인 다이얼로그
void _showBlockConfirmDialog(BuildContext context, WidgetRef ref,
    String opponentId, String opponentNickname) {
  () async {
    final ok = await AppDialog.confirm(
      context,
      title: '유저 차단',
      desc: '차단하면 해당 유저와 더 이상 매칭되지 않습니다.\n차단하시겠습니까?',
      okLabel: '차단하기',
      type: DialogType.warning,
      okColor: Colors.red,
    );
    if (!ok || !context.mounted) return;
    try {
      await ref.read(blockRepositoryProvider).blockUser(opponentId);
      if (context.mounted) {
        AppToast.success('차단되었습니다.');
      }
    } catch (e) {
      if (context.mounted) {
        AppToast.error(extractErrorMessage(e, '차단에 실패했습니다.'));
      }
    }
  }();
}

/// 경기 포기 확인 다이얼로그
void _showForfeitConfirmDialog(
    BuildContext context, WidgetRef ref, String matchId) {
  () async {
    final ok = await AppDialog.confirm(
      context,
      title: '경기 포기',
      desc: '포기하면 본인의 패배로 기록됩니다.\n점수가 하락할 수 있습니다. 정말 포기하시겠습니까?',
      okLabel: '포기하기',
      type: DialogType.warning,
      okColor: Colors.orange,
    );
    if (!ok || !context.mounted) return;
    try {
      await ref.read(matchingRepositoryProvider).forfeitMatch(matchId);
      if (context.mounted) {
        AppToast.info('경기를 포기했습니다. 패배로 기록됩니다.');
        ref.invalidate(matchListProvider(null));
        // 포기 직후 본인 점수 즉시 갱신 (소켓 이벤트 도착 전 stale 방지)
        ref.invalidate(sportsProfilesProvider);
        context.go('/matches');
      }
    } catch (e) {
      if (context.mounted) {
        AppToast.error(extractErrorMessage(e, '포기 처리에 실패했습니다.'));
      }
    }
  }();
}

/// 매칭 상태에 따라 적절한 탭으로 뒤로가기
void _navigateBackFromDetail(BuildContext context, String? status) {
  if (context.canPop()) {
    context.pop();
  } else if (status == 'COMPLETED') {
    context.go('/matches', extra: {'initialTab': 1});
  } else if (status == 'CANCELLED') {
    context.go('/matches', extra: {'initialTab': 2});
  } else {
    context.go('/matches');
  }
}

/// 매칭 상세 화면
/// VS 레이아웃 + 매칭 정보 + 액션 버튼
class MatchDetailScreen extends ConsumerWidget {
  final String matchId;

  const MatchDetailScreen({super.key, required this.matchId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final matchAsync = ref.watch(matchDetailProvider(matchId));

    return matchAsync.when(
      // socket 이벤트로 invalidate 될 때 loading 화면으로 전환하지 않음.
      // _MatchDetailContent 가 dispose 되면 socket 구독이 끊겨 이벤트가 유실됨.
      skipLoadingOnReload: true,
      loading: () => const Scaffold(
        backgroundColor: AppTheme.backgroundDark,
        body: FullScreenLoading(),
      ),
      error: (e, _) => Scaffold(
        backgroundColor: AppTheme.backgroundDark,
        appBar: AppBar(
          title: const Text('매칭 상세'),
          backgroundColor: const Color(0xFF0A0A0A),
          elevation: 0,
          leading: IconButton(
            icon: const Icon(Icons.arrow_back_ios_new_rounded, size: 20),
            onPressed: () {
              if (context.canPop()) {
                context.pop();
              } else {
                context.go('/matches');
              }
            },
          ),
        ),
        body: ErrorView(
          message: '매칭 정보를 불러올 수 없습니다.',
          onRetry: () => ref.invalidate(matchDetailProvider(matchId)),
        ),
      ),
      data: (match) {
        // PENDING_ACCEPT 매칭에 진입한 경우 — redirect 안 하고 그냥 그대로 표시.
        // (이전엔 accept 페이지로 push했으나 무한 mount/redirect 루프 유발).
        // accept 화면 진입은 main_tab_screen의 socket 이벤트/폴링 listener가 담당.

        final shouldLock = false;
        // 노쇼 신고 가능 상태: CHAT 또는 CONFIRMED
        final shouldShowNoshow = match.isChat || match.isConfirmed;

        return PopScope(
          canPop: !shouldLock,
          child: Scaffold(
            backgroundColor: AppTheme.backgroundDark,
            appBar: AppBar(
              title: const Text('매칭 상세'),
              backgroundColor: const Color(0xFF0A0A0A),
              elevation: 0,
              leading: shouldLock
                  ? null
                  : IconButton(
                      icon: const Icon(Icons.arrow_back_ios_new_rounded,
                          size: 20),
                      onPressed: () =>
                          _navigateBackFromDetail(context, match.status),
                    ),
              actions: [
                PullDownButton(
                  itemBuilder: (ctx) => [
                    if (shouldShowNoshow) ...[
                      PullDownMenuItem(
                        title: '경기 포기',
                        icon: Icons.flag_rounded,
                        iconColor: Colors.orange,
                        onTap: () =>
                            _showForfeitConfirmDialog(context, ref, matchId),
                      ),
                      const PullDownMenuDivider(),
                      PullDownMenuItem(
                        title: '노쇼 신고',
                        icon: Icons.warning_amber,
                        isDestructive: true,
                        onTap: () =>
                            _showNoshowConfirmDialog(context, ref, matchId),
                      ),
                      const PullDownMenuDivider(),
                    ],
                    PullDownMenuItem(
                      title: '차단',
                      icon: Icons.block,
                      isDestructive: true,
                      onTap: () => _showBlockConfirmDialog(
                        context,
                        ref,
                        match.opponent.id,
                        match.opponent.nickname,
                      ),
                    ),
                    const PullDownMenuDivider(),
                    PullDownMenuItem(
                      title: '신고',
                      icon: Icons.flag_outlined,
                      isDestructive: true,
                      onTap: () => showReportBottomSheet(
                        context,
                        targetType: 'USER',
                        targetId: match.opponent.id,
                        insetForBottomNav: true,
                      ),
                    ),
                  ],
                  buttonBuilder: (ctx, showMenu) => IconButton(
                    icon: const Icon(Icons.more_vert),
                    onPressed: showMenu,
                  ),
                ),
              ],
            ),
            body: _MatchDetailContent(match: match, matchId: matchId),
          ),
        );
      },
    );
  }
}

class _MatchDetailContent extends ConsumerStatefulWidget {
  final Match match;
  final String matchId;

  const _MatchDetailContent({required this.match, required this.matchId});

  @override
  ConsumerState<_MatchDetailContent> createState() =>
      _MatchDetailContentState();
}

class _MatchDetailContentState extends ConsumerState<_MatchDetailContent> {
  bool _isCancelling = false;
  bool _resultSubmitted = false;
  String? _lastKnownStatus;
  StreamSubscription<Map<String, dynamic>>? _statusSub;
  StreamSubscription<Map<String, dynamic>>? _metSub;

  @override
  void initState() {
    super.initState();
    // 매칭 룸 join/leave는 글로벌 activeMatchRoomsProvider 가 관리.
    // 본 화면에서는 별도 join 호출 없음 (이미 매니저가 보장).

    // 소켓 매칭 상태 변경 이벤트 구독
    _statusSub = SocketService.instance.onMatchStatusChanged
        .where((data) => data['matchId'] == widget.matchId)
        .listen((data) {
      final status = data['status'] as String?;
      ref.invalidate(matchDetailProvider(widget.matchId));

      if (status == 'COMPLETED' && mounted) {
        _lastKnownStatus = 'COMPLETED';
      } else if (status == 'CANCELLED' && mounted) {
        _lastKnownStatus = 'CANCELLED';
        AppToast.info('상대방이 매칭을 취소했습니다.');
      }
    });

    // 만남 확인 이벤트 구독 — 양쪽 confirm 상태 실시간 갱신
    _metSub = SocketService.instance.onMatchMetUpdated
        .where((data) => data['matchId'] == widget.matchId)
        .listen((_) {
      ref.invalidate(matchDetailProvider(widget.matchId));
    });
  }

  @override
  void dispose() {
    _statusSub?.cancel();
    _metSub?.cancel();
    // 매칭 룸 leave는 activeMatchRoomsProvider 가 매칭 상태 변경(COMPLETED/CANCELLED)을 감지해 처리.
    super.dispose();
  }

  void _goBack(BuildContext context) {
    final status = _lastKnownStatus ?? widget.match.status;
    ref.invalidate(matchListProvider(null));
    _navigateBackFromDetail(context, status);
  }

  @override
  Widget build(BuildContext context) {
    final match = widget.match;
    final isResultSubmitted = match.myResultSubmitted || _resultSubmitted;

    return SingleChildScrollView(
      child: Column(
        children: [
          const SizedBox(height: 8),

          // ─── 매칭 카드 ───
          _MatchupCard(match: match),

          const SizedBox(height: 16),

          // ─── 액션 버튼들 ───
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Column(
              children: [
                // CHAT / CONFIRMED: 채팅 + 메인 액션 가로 배치
                if (match.isChat || match.isConfirmed)
                  _ChatPlusMainAction(
                    match: match,
                    isResultSubmitted: isResultSubmitted,
                    onResultSubmitted: () =>
                        setState(() => _resultSubmitted = true),
                  ),

                // 매칭 취소 버튼 (PENDING_ACCEPT 상태에서만 표시)
                if (match.isPendingAccept) ...[
                  SizedBox(
                    width: double.infinity,
                    height: 52,
                    child: ElevatedButton.icon(
                      onPressed:
                          _isCancelling ? null : () => _cancelMatch(context),
                      icon: _isCancelling
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.cancel_outlined, size: 18),
                      label: const Text('매칭 취소'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppTheme.errorColor,
                        foregroundColor: Colors.white,
                      ),
                    ),
                  ),
                ],

                // COMPLETED: 그때 나눈 채팅방 입장 + 이의 제기 가로 배치
                if (match.status == 'COMPLETED') ...[
                  Row(
                    children: [
                      // 채팅방 입장 (종료된 매칭이라 읽기 전용)
                      if (match.chatRoomId.isNotEmpty) ...[
                        Expanded(
                          child: SizedBox(
                            height: 52,
                            child: ElevatedButton.icon(
                              onPressed: () => context
                                  .push('/past-chat/${match.chatRoomId}'),
                              icon: const Icon(Icons.chat_bubble_outline,
                                  size: 18),
                              label: const Text('채팅방'),
                              style: ElevatedButton.styleFrom(
                                backgroundColor: AppTheme.primaryColor,
                                foregroundColor: Colors.white,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 12),
                      ],
                      // 이의 제기
                      Expanded(
                        child: SizedBox(
                          height: 52,
                          child: OutlinedButton.icon(
                            onPressed: () => context.push(
                                '/disputes/create?matchId=${match.id}'),
                            icon: const Icon(Icons.gavel, size: 18),
                            label: const Text('이의 제기'),
                            style: OutlinedButton.styleFrom(
                              foregroundColor: Colors.orange,
                              side: const BorderSide(color: Colors.orange),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),

          SizedBox(height: MediaQuery.of(context).padding.bottom + 100),
        ],
      ),
    );
  }

  void _showOpponentProfile(BuildContext context, MatchOpponent opponent) {
    showAppBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => OpponentProfileSheet(opponent: opponent),
    );
  }

  Future<void> _cancelMatch(BuildContext context) async {
    final confirmed = await showAppCardSheet<bool>(
      context: context,
      backgroundColor: AppTheme.cardDark,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(24, 24, 24, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 56,
              height: 56,
              decoration: BoxDecoration(
                color: AppTheme.errorColor.withOpacity(0.1),
                shape: BoxShape.circle,
              ),
              child: Icon(Icons.cancel_outlined,
                  color: AppTheme.errorColor, size: 28),
            ),
            const SizedBox(height: 16),
            const Text(
              '매칭 취소',
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w700,
                color: Colors.white,
              ),
            ),
            const SizedBox(height: 8),
            const Text(
              '이 매칭을 취소하시겠습니까?\n취소 후에는 되돌릴 수 없습니다.',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 14,
                color: Color(0xFF9CA3AF),
                height: 1.5,
              ),
            ),
            const SizedBox(height: 28),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => Navigator.pop(ctx, false),
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      side: const BorderSide(color: AppTheme.borderColor),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12)),
                    ),
                    child: const Text('아니오',
                        style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: Color(0xFF9CA3AF))),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: ElevatedButton(
                    onPressed: () => Navigator.pop(ctx, true),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.errorColor,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12)),
                      elevation: 0,
                    ),
                    child: const Text('취소하기',
                        style: TextStyle(
                            fontSize: 15, fontWeight: FontWeight.w700)),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );

    if (confirmed != true) return;

    setState(() => _isCancelling = true);
    try {
      final repo = ref.read(matchingRepositoryProvider);
      await repo.cancelMatch(widget.matchId, reason: '사용자 취소');

      if (mounted) {
        AppToast.success('매칭이 취소되었습니다.');
        ref.invalidate(matchListProvider(null));
        // 매칭 목록으로 이동하고 목록 갱신
        context.go('/matches');
      }
    } catch (e) {
      if (mounted) {
        AppToast.error(extractErrorMessage(e, '매칭 취소에 실패했습니다.'));
      }
      if (mounted) setState(() => _isCancelling = false);
    }
  }
}

/// 매칭 카드 (VS 레이아웃 + 경기 정보 통합)
class _MatchupCard extends ConsumerWidget {
  final Match match;

  const _MatchupCard({required this.match});

  String? _formatDateOnly(String? dateRaw) {
    if (dateRaw == null || dateRaw.isEmpty) return null;
    try {
      final d = dateRaw.length >= 10 ? dateRaw.substring(0, 10) : dateRaw;
      final parts = d.split('-');
      if (parts.length != 3) return dateRaw;
      final month = int.parse(parts[1]);
      final day = int.parse(parts[2]);
      final date = DateTime(int.parse(parts[0]), month, day);
      final now = DateTime.now();
      final today = DateTime(now.year, now.month, now.day);
      final diff = date.difference(today).inDays;
      final dayLabel = diff == 0
          ? '(오늘)'
          : diff == 1
              ? '(내일)'
              : '';
      return dayLabel.isEmpty
          ? '${month}월 ${day}일'
          : '${month}월 ${day}일$dayLabel';
    } catch (_) {
      return dateRaw;
    }
  }

  String? _formatTimeOnly(String? scheduledTime, String? timeSlot) {
    if (scheduledTime != null && scheduledTime.isNotEmpty) return scheduledTime;
    if (timeSlot == null || timeSlot.isEmpty) return null;
    if (timeSlot == 'ANY') return '하루 종일';
    return match.desiredTimeSlotDisplayName;
  }

  Widget _buildResultTag(String? gameResult, bool isMe) {
    if (!match.isCompleted || gameResult == null) {
      return const SizedBox.shrink();
    }

    String label;
    Color color;

    IconData icon;
    if (gameResult == 'DRAW') {
      label = '무승부';
      color = const Color(0xFF9CA3AF);
      icon = Icons.handshake_rounded;
    } else if (gameResult == 'DISPUTED') {
      label = '분쟁중';
      color = const Color(0xFFF59E0B);
      icon = Icons.gavel_rounded;
    } else if (gameResult == 'NO_RESULT') {
      label = '결과없음';
      color = const Color(0xFF9CA3AF);
      icon = Icons.help_outline_rounded;
    } else if ((gameResult == 'WIN' && isMe) ||
        (gameResult == 'LOSS' && !isMe)) {
      label = '승리';
      color = AppTheme.secondaryColor;
      icon = Icons.emoji_events_rounded;
    } else if ((gameResult == 'LOSS' && isMe) ||
        (gameResult == 'WIN' && !isMe)) {
      label = '패배';
      color = AppTheme.errorColor;
      icon = Icons.sentiment_very_dissatisfied_rounded;
    } else {
      return const SizedBox.shrink();
    }

    return Container(
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withOpacity(0.15),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: color.withOpacity(0.4), width: 1),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: color),
          const SizedBox(width: 3),
          Text(
            label,
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w800,
              color: color,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStatusChip(String status, String label) {
    Color color;
    IconData icon;
    switch (status) {
      case 'PENDING_ACCEPT':
        color = Colors.orange;
        icon = Icons.hourglass_top_rounded;
        break;
      case 'CHAT':
      case 'CONFIRMED':
        color = Colors.blue;
        icon = Icons.chat_bubble_rounded;
        break;
      case 'COMPLETED':
        color = const Color(0xFF9CA3AF);
        icon = Icons.sports_score_rounded;
        break;
      case 'CANCELLED':
        color = AppTheme.errorColor;
        icon = Icons.cancel_rounded;
        break;
      default:
        color = const Color(0xFF6B7280);
        icon = Icons.info_rounded;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        color: color.withOpacity(0.1),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: color),
          const SizedBox(width: 4),
          Text(
            label,
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w600,
              color: color,
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final opponent = match.opponent;
    final tierColor = AppTheme.tierColor(opponent.tier);
    // 내 스포츠 프로필 (해당 종목)
    final myProfiles = ref.watch(sportsProfilesProvider).valueOrNull ?? [];
    final myProfile =
        myProfiles.where((p) => p.sportType == match.sportType).toList();
    final mySportProfile = myProfile.isNotEmpty ? myProfile.first : null;

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 16),
      decoration: BoxDecoration(
        color: const Color(0xFF141414),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: const Color(0xFF252525), width: 1),
      ),
      child: Column(
        children: [
          // ── 상단: 상태 칩 (우측 정렬) ──
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 14, 14, 0),
            child: Row(
              children: [
                const Spacer(),
                _buildStatusChip(match.status, match.statusDisplayName),
              ],
            ),
          ),

          const SizedBox(height: 20),

          // ── 매치업 영역: [프로필+닉네임/전적/티어] | 가운데 종목·VS·유형 | [동일] ──
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // 왼쪽: 내 프로필 + 닉네임/전적/티어 (세로 정렬)
                Expanded(
                  child: Builder(builder: (context) {
                    final me = ref.watch(currentUserProvider);
                    final myTierColor = mySportProfile != null
                        ? AppTheme.tierColor(mySportProfile.tier)
                        : const Color(0xFF3A3A3A);
                    return Column(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(3),
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            border: Border.all(
                              color: myTierColor.withOpacity(0.7),
                              width: 2.5,
                            ),
                            boxShadow: [
                              BoxShadow(
                                color: myTierColor.withOpacity(0.2),
                                blurRadius: 12,
                                spreadRadius: 1,
                              ),
                            ],
                          ),
                          child: UserAvatar(
                            imageUrl: me?.profileImageUrl,
                            size: 84,
                            nickname: me?.nickname ?? '나',
                          ),
                        ),
                        const SizedBox(height: 14),
                        _PlayerInfoBlock(
                          nickname: me?.nickname ?? '나',
                          gamesPlayed: mySportProfile?.gamesPlayed ?? 0,
                          wins: mySportProfile?.wins ?? 0,
                          losses: mySportProfile?.losses ?? 0,
                          tier: mySportProfile?.tier,
                          resultTag: _buildResultTag(match.gameResult, true),
                        ),
                      ],
                    );
                  }),
                ),
                // 가운데: 종목 / VS / 매칭 유형 — 프로필 높이(90)에 맞춰 중앙 정렬
                SizedBox(
                  height: 90,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            match.sportTypeDisplayName,
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: AppTheme.textSecondary,
                            ),
                          ),
                          const SizedBox(height: 4),
                          const Text(
                            'VS',
                            style: TextStyle(
                              fontSize: 20,
                              fontWeight: FontWeight.w900,
                              color: Colors.white,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            match.isCasual ? '친선 매칭' : '랭크 매칭',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w800,
                              color: match.isCasual
                                  ? AppTheme.secondaryColor
                                  : AppTheme.errorColor,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
                // 오른쪽: 상대 프로필 + 닉네임/전적/티어 (세로 정렬)
                Expanded(
                  child: Column(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(3),
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: tierColor.withOpacity(0.7),
                            width: 2.5,
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: tierColor.withOpacity(0.2),
                              blurRadius: 12,
                              spreadRadius: 1,
                            ),
                          ],
                        ),
                        child: UserAvatar(
                          imageUrl: opponent.profileImageUrl,
                          size: 84,
                          nickname: opponent.nickname,
                        ),
                      ),
                      const SizedBox(height: 14),
                      _PlayerInfoBlock(
                        nickname: opponent.nickname,
                        gamesPlayed: opponent.gamesPlayed,
                        wins: opponent.wins,
                        losses: opponent.losses,
                        tier: opponent.tier,
                        resultTag: _buildResultTag(match.gameResult, false),
                        gender: match.isCasual ? opponent.gender : null,
                        age: match.isCasual ? opponent.age : null,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 20),

          // ── 정보 박스: 위치 / 날짜 / 시간 / 대결 기록 ──
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
              decoration: BoxDecoration(
                color: const Color(0xFF1C1C1C),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: AppTheme.borderColor, width: 0.5),
              ),
              child: Column(
                children: [
                  _InfoRow(
                    icon: Icons.location_on_rounded,
                    iconColor: AppTheme.primaryColor,
                    label: '위치',
                    value: match.pinName ?? match.venueName ?? '-',
                  ),
                  _InfoRow(
                    icon: Icons.calendar_today_rounded,
                    iconColor: const Color(0xFF60A5FA),
                    label: '날짜',
                    value: _formatDateOnly(
                            match.scheduledDate ?? match.desiredDate) ??
                        '-',
                  ),
                  _InfoRow(
                    icon: Icons.access_time_rounded,
                    iconColor: const Color(0xFFA78BFA),
                    label: '시간',
                    value: _formatTimeOnly(
                            match.scheduledTime, match.desiredTimeSlot) ??
                        '-',
                  ),
                  _InfoRow(
                    icon: Icons.history_rounded,
                    iconColor: const Color(0xFF34D399),
                    label: '대결 기록',
                    value: match.encounterCount > 0
                        ? '${match.encounterCount}번째 경기'
                        : '첫 경기',
                    isLast: true,
                  ),
                ],
              ),
            ),
          ),

          // 상대전적 카드 (head-to-head): 누적 승률 + 마지막 대결일 + 최근 폼
          if (match.headToHead != null && match.headToHead!.totalGames > 0)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: _HeadToHeadCard(
                headToHead: match.headToHead!,
                opponentNickname: opponent.nickname,
              ),
            ),
        ],
      ),
    );
  }
}

/// 상대전적 카드 — A vs B 누적 승률, 마지막 대결일, 최근 폼 (최근 10경기)
class _HeadToHeadCard extends StatefulWidget {
  final HeadToHead headToHead;
  final String opponentNickname;

  const _HeadToHeadCard({
    required this.headToHead,
    required this.opponentNickname,
  });

  @override
  State<_HeadToHeadCard> createState() => _HeadToHeadCardState();
}

class _HeadToHeadCardState extends State<_HeadToHeadCard> {
  bool _expanded = false; // 초기 접힘

  String _formatLastMet(DateTime? dt) {
    if (dt == null) return '-';
    final now = DateTime.now();
    final diff = now.difference(dt);
    if (diff.inDays == 0) return '오늘';
    if (diff.inDays == 1) return '어제';
    if (diff.inDays < 7) return '${diff.inDays}일 전';
    if (diff.inDays < 30) return '${diff.inDays ~/ 7}주 전';
    if (diff.inDays < 365) return '${diff.inDays ~/ 30}달 전';
    return '${diff.inDays ~/ 365}년 전';
  }

  Color _formColor(String r) {
    switch (r) {
      case 'W':
        return AppTheme.stateCompleted;
      case 'L':
        return AppTheme.rejectColor;
      default:
        return AppTheme.textSecondary;
    }
  }

  String _formatGameDate(DateTime? dt) {
    if (dt == null) return '-';
    return '${dt.year}.${dt.month}.${dt.day}';
  }

  @override
  Widget build(BuildContext context) {
    final h = widget.headToHead;
    final chatGames = h.pastGames.where((g) => g.chatRoomId != null).toList();
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.cardDark,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppTheme.borderColor, width: 0.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            onTap: () => setState(() => _expanded = !_expanded),
            borderRadius: BorderRadius.circular(8),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Row(
                children: [
                  const Icon(Icons.history_rounded,
                      size: 18, color: AppTheme.primaryColor),
                  const SizedBox(width: 6),
                  const Text(
                    '상대전적',
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w800,
                      color: Colors.white,
                    ),
                  ),
                  const Spacer(),
                  Text(
                    '${h.totalGames}경기',
                    style: const TextStyle(
                      fontSize: 12,
                      color: AppTheme.textSecondary,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(width: 6),
                  AnimatedRotation(
                    turns: _expanded ? 0.5 : 0,
                    duration: const Duration(milliseconds: 200),
                    child: const Icon(
                      Icons.keyboard_arrow_down_rounded,
                      size: 20,
                      color: AppTheme.textSecondary,
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (_expanded) ...[
            const SizedBox(height: 14),

            // 승/패/무 + 승률
            Row(
              children: [
                Expanded(
                  child: Column(
                    children: [
                      Text(
                        '${h.winRate}%',
                        style: const TextStyle(
                          fontSize: 24,
                          fontWeight: FontWeight.w900,
                          color: AppTheme.primaryColor,
                        ),
                      ),
                      const SizedBox(height: 2),
                      const Text(
                        '내 승률',
                        style: TextStyle(
                          fontSize: 11,
                          color: AppTheme.textSecondary,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                ),
                Container(
                  height: 40,
                  width: 1,
                  color: AppTheme.borderColor,
                ),
                Expanded(
                  flex: 2,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                    children: [
                      _RecordCol(
                          label: '승',
                          value: h.wins,
                          color: AppTheme.stateCompleted),
                      _RecordCol(
                          label: '패',
                          value: h.losses,
                          color: AppTheme.rejectColor),
                      _RecordCol(
                          label: '무',
                          value: h.draws,
                          color: AppTheme.textSecondary),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            const Divider(height: 1),
            const SizedBox(height: 14),

            // 최근 폼 (가장 최근이 왼쪽)
            Row(
              children: [
                const Text(
                  '최근 폼',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: AppTheme.textSecondary,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Row(
                    children: [
                      for (final r in h.recentForm)
                        Padding(
                          padding: const EdgeInsets.only(right: 4),
                          child: Container(
                            width: 22,
                            height: 22,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: _formColor(r).withValues(alpha: 0.18),
                              borderRadius: BorderRadius.circular(6),
                              border: Border.all(
                                color: _formColor(r).withValues(alpha: 0.6),
                                width: 1,
                              ),
                            ),
                            child: Text(
                              r,
                              style: TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w800,
                                color: _formColor(r),
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),

            // 마지막 대결일
            Row(
              children: [
                const Icon(Icons.event_rounded,
                    size: 14, color: AppTheme.textSecondary),
                const SizedBox(width: 4),
                const Text(
                  '마지막 대결',
                  style: TextStyle(
                    fontSize: 11,
                    color: AppTheme.textSecondary,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const Spacer(),
                Text(
                  _formatLastMet(h.lastMetAt),
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: Colors.white,
                  ),
                ),
              ],
            ),

            // 지난 대화 (읽기 전용) — 채팅방이 있는 과거 경기만
            if (chatGames.isNotEmpty) ...[
              const SizedBox(height: 14),
              const Divider(height: 1),
              const SizedBox(height: 12),
              const Text(
                '지난 대화',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: AppTheme.textSecondary,
                ),
              ),
              const SizedBox(height: 4),
              for (final g in chatGames)
                InkWell(
                  onTap: () => context.push('/past-chat/${g.chatRoomId}'),
                  borderRadius: BorderRadius.circular(8),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Row(
                      children: [
                        Container(
                          width: 22,
                          height: 22,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: _formColor(g.result).withValues(alpha: 0.18),
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(
                              color:
                                  _formColor(g.result).withValues(alpha: 0.6),
                              width: 1,
                            ),
                          ),
                          child: Text(
                            g.result,
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w800,
                              color: _formColor(g.result),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Text(
                          _formatGameDate(g.date),
                          style: const TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: Colors.white,
                          ),
                        ),
                        const Spacer(),
                        const Text(
                          '채팅 보기',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: AppTheme.primaryColor,
                          ),
                        ),
                        const Icon(Icons.chevron_right_rounded,
                            size: 16, color: AppTheme.primaryColor),
                      ],
                    ),
                  ),
                ),
            ],
          ],
        ],
      ),
    );
  }
}

class _RecordCol extends StatelessWidget {
  final String label;
  final int value;
  final Color color;

  const _RecordCol({
    required this.label,
    required this.value,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Text(
          '$value',
          style: TextStyle(
            fontSize: 18,
            fontWeight: FontWeight.w800,
            color: color,
          ),
        ),
        const SizedBox(height: 2),
        Text(
          label,
          style: const TextStyle(
            fontSize: 11,
            color: AppTheme.textSecondary,
            fontWeight: FontWeight.w600,
          ),
        ),
      ],
    );
  }
}

/// 정보 행 — 좌측 아이콘+라벨, 우측 값
class _InfoRow extends StatelessWidget {
  final IconData icon;
  final Color iconColor;
  final String label;
  final String value;
  final bool isLast;

  const _InfoRow({
    required this.icon,
    required this.iconColor,
    required this.label,
    required this.value,
    this.isLast = false,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 12),
      decoration: isLast
          ? null
          : const BoxDecoration(
              border: Border(
                bottom: BorderSide(color: Color(0xFF252525), width: 0.5),
              ),
            ),
      child: Row(
        children: [
          Icon(icon, size: 16, color: iconColor),
          const SizedBox(width: 8),
          Text(
            label,
            style: const TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: AppTheme.textSecondary,
            ),
          ),
          const Spacer(),
          Flexible(
            child: Text(
              value,
              style: const TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w700,
                color: Colors.white,
              ),
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.right,
            ),
          ),
        ],
      ),
    );
  }
}

/// 플레이어 정보 블록 — 닉네임 + 전적 + 티어 배지
class _PlayerInfoBlock extends StatelessWidget {
  final String nickname;
  final int gamesPlayed;
  final int wins;
  final int losses;
  final String? tier;
  final Widget resultTag;
  final String? gender;
  final int? age;

  const _PlayerInfoBlock({
    required this.nickname,
    required this.gamesPlayed,
    required this.wins,
    required this.losses,
    required this.tier,
    required this.resultTag,
    this.gender,
    this.age,
  });

  @override
  Widget build(BuildContext context) {
    final draws = (gamesPlayed - wins - losses).clamp(0, gamesPlayed);
    final hasRecord = gamesPlayed > 0;
    return Column(
      children: [
        Text(
          nickname,
          style: const TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w800,
            color: Colors.white,
          ),
          overflow: TextOverflow.ellipsis,
          maxLines: 1,
        ),
        const SizedBox(height: 4),
        Text(
          hasRecord
              ? (draws > 0
                  ? '${wins}승 ${losses}패 ${draws}무'
                  : '${wins}승 ${losses}패')
              : '전적 없음',
          style: const TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w500,
            color: AppTheme.textSecondary,
          ),
        ),
        if (gender != null || age != null) ...[
          const SizedBox(height: 4),
          Row(
            mainAxisSize: MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (gender != null) ...[
                Icon(
                  gender == 'FEMALE'
                      ? Icons.female_rounded
                      : (gender == 'MALE'
                          ? Icons.male_rounded
                          : Icons.transgender_rounded),
                  size: 12,
                  color: gender == 'FEMALE'
                      ? Colors.pinkAccent
                      : (gender == 'MALE'
                          ? Colors.lightBlueAccent
                          : AppTheme.textSecondary),
                ),
                Text(
                  gender == 'FEMALE' ? '여' : (gender == 'MALE' ? '남' : '기타'),
                  style: const TextStyle(
                      fontSize: 11, color: AppTheme.textSecondary),
                ),
              ],
              if (gender != null && age != null)
                const Text(' · ',
                    style:
                        TextStyle(fontSize: 11, color: AppTheme.textDisabled)),
              if (age != null)
                Text('${age}세',
                    style: const TextStyle(
                        fontSize: 11, color: AppTheme.textSecondary)),
            ],
          ),
        ],
        resultTag,
        if (tier != null) ...[
          const SizedBox(height: 8),
          TierTag(tier: tier!, size: TierTagSize.small),
        ],
      ],
    );
  }
}

/// 채팅 + 메인 액션 가로 배치 (CHAT / CONFIRMED 상태)
class _ChatPlusMainAction extends ConsumerStatefulWidget {
  final Match match;
  final bool isResultSubmitted;
  final VoidCallback onResultSubmitted;

  const _ChatPlusMainAction({
    required this.match,
    required this.isResultSubmitted,
    required this.onResultSubmitted,
  });

  @override
  ConsumerState<_ChatPlusMainAction> createState() =>
      _ChatPlusMainActionState();
}

class _ChatPlusMainActionState extends ConsumerState<_ChatPlusMainAction> {
  bool _submittingMet = false;

  Future<void> _confirmMet() async {
    final confirmed = await AppDialog.confirm(
      context,
      title: '우리 만났어요',
      desc: '한 번 누르면 취소할 수 없습니다. 정말 상대를 만나셨나요?',
      okLabel: '만났어요',
      type: DialogType.warning,
      okKey: const Key('met_dialog_confirm_btn'),
      cancelKey: const Key('met_dialog_cancel_btn'),
    );
    if (!confirmed || !mounted) return;

    setState(() => _submittingMet = true);
    try {
      double? lat;
      double? lng;
      try {
        final pos = await LocationUtils.getCurrentPosition();
        if (pos != null) {
          lat = pos.latitude;
          lng = pos.longitude;
        }
      } catch (_) {}

      await ref.read(matchingRepositoryProvider).confirmMet(
            widget.match.id,
            latitude: lat,
            longitude: lng,
          );
      ref.invalidate(matchDetailProvider(widget.match.id));
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '만남 확인에 실패했습니다'));
    } finally {
      if (mounted) setState(() => _submittingMet = false);
    }
  }

  void _openResultSheet() {
    final m = widget.match;
    if (m.chatRoomId.isEmpty) {
      AppToast.info('채팅방이 아직 생성되지 않았습니다. 상대방과 먼저 채팅을 시작해주세요.');
      return;
    }
    showGameResultSheet(
      context,
      ref: ref,
      matchId: m.id,
      opponentNickname: m.opponent.nickname,
      insetForBottomNav: true,
      onSubmitted: widget.onResultSubmitted,
    );
  }

  /// 현재 상황에 맞는 메인 액션 스펙
  _MainActionSpec _resolveMainAction() {
    final m = widget.match;
    if (m.bothMetConfirmed) {
      if (widget.isResultSubmitted) {
        return const _MainActionSpec(
          label: '결과 제출 완료 (상대 대기중)',
          icon: Icons.check_circle_rounded,
          enabled: false,
        );
      }
      return _MainActionSpec(
        label: '승부 결과 입력',
        icon: Icons.emoji_events_rounded,
        enabled: true,
        onPressed: _openResultSheet,
        key: const Key('match_detail_submit_result_btn'),
      );
    }
    if (m.myMetConfirmed) {
      return const _MainActionSpec(
        label: '상대 응답 대기중',
        icon: Icons.hourglass_top_rounded,
        enabled: false,
        showSpinner: true,
      );
    }
    return _MainActionSpec(
      label: '우리 만났어요',
      icon: Icons.handshake_rounded,
      enabled: !_submittingMet,
      onPressed: _confirmMet,
      key: const Key('match_detail_confirm_met_btn'),
      busy: _submittingMet,
    );
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.match;
    final chatUnread = ref.watch(roomUnreadCountProvider(m.chatRoomId));
    final spec = _resolveMainAction();

    return Row(
      children: [
        // 메인 액션 (왼쪽, 채팅과 1:1)
        Expanded(
          child: SizedBox(
            height: 56,
            child: ElevatedButton.icon(
              key: spec.key,
              onPressed: spec.enabled ? spec.onPressed : null,
              icon: spec.busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                          strokeWidth: 2, color: Colors.white),
                    )
                  : (spec.showSpinner
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            valueColor:
                                AlwaysStoppedAnimation(AppTheme.textSecondary),
                          ),
                        )
                      : Icon(spec.icon, size: 18)),
              label: Text(
                spec.label,
                textAlign: TextAlign.center,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style:
                    const TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
              ),
              style: ElevatedButton.styleFrom(
                backgroundColor: spec.enabled
                    ? AppTheme.secondaryColor
                    : const Color(0xFF2A2A2A),
                foregroundColor:
                    spec.enabled ? Colors.white : AppTheme.textSecondary,
                disabledBackgroundColor: const Color(0xFF2A2A2A),
                disabledForegroundColor: AppTheme.textSecondary,
                elevation: 0,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(28),
                ),
              ),
            ),
          ),
        ),
        const SizedBox(width: 10),
        // 채팅 (오른쪽) — 미읽음 배지를 아이콘 위 Stack 으로 그려 버튼 크기 고정
        Expanded(
          child: SizedBox(
            height: 56,
            child: ElevatedButton.icon(
              onPressed: () => context.push('/chats/${m.chatRoomId}'),
              icon: Stack(
                clipBehavior: Clip.none,
                children: [
                  const Icon(Icons.chat_bubble_outline_rounded, size: 18),
                  if (chatUnread > 0)
                    Positioned(
                      right: -7,
                      top: -6,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 4, vertical: 1),
                        constraints: const BoxConstraints(minWidth: 15),
                        decoration: BoxDecoration(
                          color: Colors.red,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          chatUnread > 99 ? '99+' : '$chatUnread',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.w800,
                              color: Colors.white),
                        ),
                      ),
                    ),
                ],
              ),
              label: const Text(
                '채팅',
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
              ),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF2A2A2A),
                foregroundColor: Colors.white,
                elevation: 0,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(28),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _MainActionSpec {
  final String label;
  final IconData icon;
  final bool enabled;
  final VoidCallback? onPressed;
  final Key? key;
  final bool busy;
  final bool showSpinner;

  const _MainActionSpec({
    required this.label,
    required this.icon,
    required this.enabled,
    this.onPressed,
    this.key,
    this.busy = false,
    this.showSpinner = false,
  });
}
