import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pull_down_button/pull_down_button.dart';
import '../../config/theme.dart';
import '../../config/sport_rules.dart';
import '../../core/auth/verification_gate.dart';
import '../../core/network/api_client.dart';
import '../../core/network/socket_service.dart';
import '../../core/widgets/app_dialog.dart';
import '../../models/open_room.dart';
import '../../providers/auth_provider.dart';
import '../../providers/open_room_provider.dart';
import '../../repositories/open_room_repository.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/user/user_nickname_with_badge.dart';
import 'edit_open_room_sheet.dart';

/// 방 상세 화면 (§5.3)
class OpenRoomDetailScreen extends ConsumerStatefulWidget {
  final String roomId;
  const OpenRoomDetailScreen({super.key, required this.roomId});

  @override
  ConsumerState<OpenRoomDetailScreen> createState() =>
      _OpenRoomDetailScreenState();
}

class _OpenRoomDetailScreenState
    extends ConsumerState<OpenRoomDetailScreen> {
  @override
  void initState() {
    super.initState();
    // 번개 상태 변경 이벤트 수신 시작
    WidgetsBinding.instance.addPostFrameCallback((_) {
      SocketService.instance.joinOpenRoom(widget.roomId);
    });
  }

  @override
  void dispose() {
    SocketService.instance.leaveOpenRoom(widget.roomId);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final roomAsync =
        ref.watch(openRoomDetailProvider(widget.roomId));

    return roomAsync.when(
      loading: () => Scaffold(
        backgroundColor: AppTheme.backgroundDark,
        appBar: AppBar(
          backgroundColor: AppTheme.surfaceDark,
          leading: IconButton(
            icon:
                const Icon(Icons.arrow_back_ios, color: AppTheme.textPrimary),
            onPressed: () => context.pop(),
          ),
        ),
        body: const Center(child: LoadingIndicator()),
      ),
      error: (e, _) => Scaffold(
        backgroundColor: AppTheme.backgroundDark,
        appBar: AppBar(
          backgroundColor: AppTheme.surfaceDark,
          leading: IconButton(
            icon:
                const Icon(Icons.arrow_back_ios, color: AppTheme.textPrimary),
            onPressed: () => context.pop(),
          ),
        ),
        body: Center(
          child: Text(
            extractErrorMessage(e, '불러오기 실패'),
            style: const TextStyle(color: AppTheme.textSecondary),
          ),
        ),
      ),
      data: (room) => _buildDetail(room),
    );
  }

  Widget _buildDetail(OpenRoom room) {
    final myUserId = ref.watch(currentUserProvider)?.id ?? '';
    final isHost = room.hostUserId == myUserId;
    final isMember =
        room.members.any((m) => m.userId == myUserId && m.isActive);

    return Scaffold(
      backgroundColor: AppTheme.backgroundDark,
      appBar: AppBar(
        backgroundColor: AppTheme.surfaceDark,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios, color: AppTheme.textPrimary),
          onPressed: () => context.pop(),
        ),
        title: Text(
          room.title ?? sportDisplayName(room.sportType),
          style: const TextStyle(
              color: AppTheme.textPrimary, fontWeight: FontWeight.w700),
        ),
        actions: [
          _buildMenuButton(room, isHost, isMember, myUserId),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _buildStatusHeader(room),
            const SizedBox(height: 20),
            _buildInfoSection(room),
            const SizedBox(height: 20),
            _buildMembersSection(room, isHost, myUserId),
          ],
        ),
      ),
      bottomNavigationBar: _buildBottomAction(room, isHost, isMember, myUserId),
    );
  }

  Widget _buildMenuButton(
      OpenRoom room, bool isHost, bool isMember, String myUserId) {
    // 방장 메뉴
    if (isHost) {
      final items = [
        if (room.isOpen)
          PullDownMenuItem(
            title: '번개 정보 편집',
            icon: Icons.edit_outlined,
            onTap: () => _editRoom(room),
          ),
        PullDownMenuItem(
          title: room.isMuted ? '알림 음소거 해제' : '알림 음소거',
          icon: room.isMuted
              ? Icons.notifications_outlined
              : Icons.notifications_off_outlined,
          onTap: () => _toggleMute(room),
        ),
        if (room.isOpen || room.isClosed)
          PullDownMenuItem(
            title: '일정 종료',
            icon: Icons.stop_circle_outlined,
            isDestructive: true,
            onTap: () => _endRoom(room),
          ),
      ];
      if (items.isEmpty) return const SizedBox.shrink();
      return PullDownButton(
        itemBuilder: (_) => items,
        buttonBuilder: (_, showMenu) => IconButton(
          icon: const Icon(Icons.more_vert, color: AppTheme.textPrimary),
          onPressed: showMenu,
        ),
      );
    }

    // 참여자 메뉴
    if (isMember) {
      return PullDownButton(
        itemBuilder: (_) => [
          PullDownMenuItem(
            title: room.isMuted ? '알림 음소거 해제' : '알림 음소거',
            icon: room.isMuted
                ? Icons.notifications_outlined
                : Icons.notifications_off_outlined,
            onTap: () => _toggleMute(room),
          ),
          PullDownMenuItem(
            title: '번개 나가기',
            icon: Icons.exit_to_app,
            isDestructive: true,
            onTap: () => _leaveRoom(room),
          ),
        ],
        buttonBuilder: (_, showMenu) => IconButton(
          icon: const Icon(Icons.more_vert, color: AppTheme.textPrimary),
          onPressed: showMenu,
        ),
      );
    }

    return const SizedBox.shrink();
  }

  Widget _buildStatusHeader(OpenRoom room) {
    final colors = AppTheme.sportGradient(room.sportType);
    final statusLabel = _statusLabel(room.status);
    final statusColor = _statusColor(room.status);

    return Row(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          decoration: BoxDecoration(
            gradient: LinearGradient(colors: colors),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Text(
            sportDisplayName(room.sportType),
            style: const TextStyle(
                color: Colors.white,
                fontWeight: FontWeight.w700,
                fontSize: 13),
          ),
        ),
        const SizedBox(width: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          decoration: BoxDecoration(
            color: statusColor.withValues(alpha: 0.15),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: statusColor.withValues(alpha: 0.4)),
          ),
          child: Text(
            statusLabel,
            style: TextStyle(
                color: statusColor,
                fontSize: 13,
                fontWeight: FontWeight.w600),
          ),
        ),
        if (room.isMuted) ...[
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
            decoration: BoxDecoration(
              color: AppTheme.textTertiary.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(8),
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.notifications_off,
                    size: 12, color: AppTheme.textTertiary),
                SizedBox(width: 4),
                Text('음소거 중',
                    style: TextStyle(
                        color: AppTheme.textTertiary, fontSize: 11)),
              ],
            ),
          ),
        ],
        const Spacer(),
        Text(
          '${room.currentMembers}/${room.maxMembers}명',
          style: const TextStyle(
              color: AppTheme.textSecondary,
              fontSize: 16,
              fontWeight: FontWeight.w600),
        ),
      ],
    );
  }

  Widget _buildInfoSection(OpenRoom room) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.cardLight,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.borderColor, width: 0.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _InfoRow(
            icon: Icons.sports_soccer,
            label: '종목',
            value: _sportLabel(room.sportType),
          ),
          const SizedBox(height: 12),
          _InfoRow(
            icon: Icons.location_on_outlined,
            label: '장소',
            value: room.venueName,
          ),
          const SizedBox(height: 12),
          _InfoRow(
            icon: Icons.access_time,
            label: '일시',
            value: _formatDateTime(room.scheduledAt),
          ),
          const SizedBox(height: 12),
          _InfoRow(
            icon: Icons.groups_outlined,
            label: '인원',
            value: '${room.currentMembers}/${room.maxMembers}명',
          ),
          const SizedBox(height: 12),
          _InfoRow(
            icon: Icons.attach_money,
            label: '내기',
            value: room.isBetting ? '있음' : '없음',
            highlightValue: room.isBetting,
          ),
          const SizedBox(height: 12),
          _InfoRow(
            icon: Icons.wc_outlined,
            label: '성별 조건',
            value: _genderLabel(room.genderConstraint),
          ),
          const SizedBox(height: 12),
          _InfoRow(
            icon: Icons.event_outlined,
            label: '생성일',
            value: _formatDateTime(room.createdAt),
          ),
          if (room.description != null && room.description!.isNotEmpty) ...[
            const SizedBox(height: 12),
            const Divider(color: AppTheme.borderColor, height: 1),
            const SizedBox(height: 12),
            Text(
              room.description!,
              style: const TextStyle(
                  color: AppTheme.textSecondary, fontSize: 14, height: 1.6),
            ),
          ],
        ],
      ),
    );
  }

  String _sportLabel(String s) {
    const map = {
      'GOLF': '골프', 'BILLIARDS': '당구', 'BILLIARDS_4BALL': '당구 4구',
      'BILLIARDS_3CUSHION': '당구 3쿠션', 'TENNIS': '테니스', 'TABLE_TENNIS': '탁구',
      'BADMINTON': '배드민턴', 'BOWLING': '볼링', 'SOCCER': '축구',
      'BASKETBALL': '농구', 'BASEBALL': '야구', 'POLICE_AND_THIEF': '경찰과 도둑',
    };
    return map[s] ?? s;
  }

  String _genderLabel(String g) {
    switch (g) {
      case 'MALE_ONLY': return '남자만';
      case 'FEMALE_ONLY': return '여자만';
      default: return '상관없음';
    }
  }

  Widget _buildMembersSection(
      OpenRoom room, bool isHost, String myUserId) {
    final activeMembers = room.members.where((m) => m.isActive).toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          '참여자',
          style: TextStyle(
              color: AppTheme.textPrimary,
              fontSize: 16,
              fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 12),
        if (activeMembers.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 16),
            child: Text(
              '아직 참여자가 없습니다.',
              style: TextStyle(color: AppTheme.textTertiary),
            ),
          )
        else
          ...activeMembers.map((member) => _buildMemberTile(
              member, isHost, myUserId, room)),
      ],
    );
  }

  Widget _buildMemberTile(
      OpenRoomMember member, bool isHost, String myUserId, OpenRoom room) {
    final isMe = member.userId == myUserId;
    final isRoomHost = member.userId == room.hostUserId;

    return GestureDetector(
      onLongPress: isHost && !isMe
          ? () => _showKickDialog(room.id, member)
          : null,
      child: Container(
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: AppTheme.cardLight,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppTheme.borderColor, width: 0.5),
        ),
        child: Row(
          children: [
            CircleAvatar(
              radius: 20,
              backgroundColor: AppTheme.cardHiLight,
              backgroundImage: member.profileImageUrl != null
                  ? NetworkImage(member.profileImageUrl!)
                  : null,
              child: member.profileImageUrl == null
                  ? const Icon(Icons.person_outline,
                      color: AppTheme.textTertiary)
                  : null,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Row(
                children: [
                  UserNicknameWithBadge(
                    targetUserId: member.userId,
                    nickname: member.nickname ?? '알 수 없음',
                    style: const TextStyle(
                        color: AppTheme.textPrimary,
                        fontSize: 14,
                        fontWeight: FontWeight.w500),
                  ),
                  if (isRoomHost) ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: AppTheme.primaryColor.withValues(alpha: 0.15),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: const Text(
                        '방장',
                        style: TextStyle(
                            color: AppTheme.primaryColor,
                            fontSize: 10,
                            fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                  if (isMe) ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: AppTheme.acceptColor.withValues(alpha: 0.15),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: const Text(
                        '나',
                        style: TextStyle(
                            color: AppTheme.acceptColor,
                            fontSize: 10,
                            fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (isHost && !isMe)
              const Icon(Icons.more_vert,
                  color: AppTheme.textTertiary, size: 18),
          ],
        ),
      ),
    );
  }

  Widget _buildBottomAction(
      OpenRoom room, bool isHost, bool isMember, String myUserId) {
    const padding =
        EdgeInsets.fromLTRB(20, 12, 20, 32);

    // CANCELLED
    if (room.isCancelled) {
      return SafeArea(
        child: Padding(
          padding: padding,
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 14),
            decoration: BoxDecoration(
              color: AppTheme.rejectColor.withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                  color: AppTheme.rejectColor.withValues(alpha: 0.3)),
            ),
            child: const Center(
              child: Text('취소된 번개입니다',
                  style: TextStyle(
                      color: AppTheme.rejectColor,
                      fontWeight: FontWeight.w600)),
            ),
          ),
        ),
      );
    }

    // ENDED
    if (room.isEnded) {
      return SafeArea(
        child: Padding(
          padding: padding,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (isMember && !room.skipMannerRating)
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: () => context
                        .push('/open-rooms/${room.id}/manner-ratings'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.primaryColor,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12)),
                    ),
                    child: const Text('매너 평가',
                        style: TextStyle(
                            color: Colors.white,
                            fontWeight: FontWeight.w700)),
                  ),
                ),
              const SizedBox(height: 8),
              if (room.chatRoomId != null && isMember)
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton(
                    onPressed: () => context
                        .push('/open-rooms/${room.id}/chat'),
                    style: OutlinedButton.styleFrom(
                      side: const BorderSide(color: AppTheme.borderHiColor),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12)),
                    ),
                    child: const Text('채팅 내역 보기',
                        style: TextStyle(color: AppTheme.textSecondary)),
                  ),
                ),
            ],
          ),
        ),
      );
    }

    // CLOSED (FULL or SCHEDULED)
    if (room.isClosed) {
      return SafeArea(
        child: Padding(
          padding: padding,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(vertical: 14),
                decoration: BoxDecoration(
                  color: AppTheme.warningColor.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                      color: AppTheme.warningColor.withValues(alpha: 0.3)),
                ),
                child: const Center(
                  child: Text(
                    '모집 마감',
                    style: TextStyle(
                        color: AppTheme.warningColor,
                        fontWeight: FontWeight.w600),
                  ),
                ),
              ),
              if (room.chatRoomId != null && isMember) ...[
                const SizedBox(height: 8),
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: () =>
                        context.push('/open-rooms/${room.id}/chat'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.cardHiLight,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12)),
                    ),
                    child: const Text('채팅방 입장',
                        style: TextStyle(color: AppTheme.textPrimary)),
                  ),
                ),
              ],
            ],
          ),
        ),
      );
    }

    // OPEN
    if (isMember) {
      return SafeArea(
        child: Padding(
          padding: padding,
          child: SizedBox(
            width: double.infinity,
            child: ElevatedButton(
              onPressed: () => context.push('/open-rooms/${room.id}/chat'),
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.primaryColor,
                padding: const EdgeInsets.symmetric(vertical: 16),
                shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12)),
              ),
              child: const Text('채팅방 입장',
                  style: TextStyle(
                      color: Colors.white,
                      fontSize: 16,
                      fontWeight: FontWeight.w700)),
            ),
          ),
        ),
      );
    }

    // 비참여자 (OPEN 상태)
    return SafeArea(
      child: Padding(
        padding: padding,
        child: SizedBox(
          width: double.infinity,
          child: ElevatedButton(
            onPressed: () => _joinRoom(room),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.primaryColor,
              padding: const EdgeInsets.symmetric(vertical: 16),
              shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12)),
            ),
            child: const Text('참여하기',
                style: TextStyle(
                    color: Colors.white,
                    fontSize: 16,
                    fontWeight: FontWeight.w700)),
          ),
        ),
      ),
    );
  }

  // ─── 액션 ───

  Future<void> _joinRoom(OpenRoom room) async {
    final verified = await ensurePhoneVerified(context, ref);
    if (!verified) return;

    try {
      await ref
          .read(openRoomDetailProvider(room.id).notifier)
          .join();
      if (mounted) {
        AppToast.success('번개에 참여했습니다!');
        context.push('/open-rooms/${room.id}/chat');
      }
    } catch (e) {
      if (!mounted) return;
      final handled = await handleVerificationError(context, e);
      if (!handled) AppToast.error(extractErrorMessage(e, '참여에 실패했습니다.'));
    }
  }

  Future<void> _leaveRoom(OpenRoom room) async {
    final ok = await AppDialog.confirm(
      context,
      title: '번개 나가기',
      desc: '번개에서 나가시겠습니까?',
      okLabel: '나가기',
      type: DialogType.warning,
    );
    if (!ok || !mounted) return;

    try {
      await ref
          .read(openRoomDetailProvider(room.id).notifier)
          .leave();
      if (mounted) {
        AppToast.info('번개에서 나갔습니다.');
        context.pop();
      }
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '나가기에 실패했습니다.'));
    }
  }

  Future<void> _endRoom(OpenRoom room) async {
    final ok = await AppDialog.confirm(
      context,
      title: '일정 종료',
      desc: '번개를 종료하시겠습니까?\n종료 후에는 새 참여자를 받을 수 없습니다.',
      okLabel: '종료',
      type: DialogType.warning,
    );
    if (!ok || !mounted) return;

    try {
      await ref
          .read(openRoomDetailProvider(room.id).notifier)
          .end();
      if (mounted) AppToast.success('번개가 종료되었습니다.');
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '종료에 실패했습니다.'));
    }
  }

  Future<void> _toggleMute(OpenRoom room) async {
    try {
      await ref
          .read(openRoomDetailProvider(room.id).notifier)
          .toggleMute();
      if (mounted) {
        AppToast.info(room.isMuted ? '알림 음소거를 해제했습니다.' : '알림을 음소거했습니다.');
      }
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '설정 변경 실패'));
    }
  }

  Future<void> _editRoom(OpenRoom room) async {
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => EditOpenRoomSheet(room: room),
    );
  }

  Future<void> _showKickDialog(
      String roomId, OpenRoomMember member) async {
    String? selectedReason;
    final reasons = [
      ('RULE_VIOLATION', '규칙 위반'),
      ('NO_SHOW_INTENT', '노쇼 의도'),
      ('OTHER', '기타'),
    ];

    final ok = await AppDialog.confirm(
      context,
      title: '${member.nickname ?? '유저'}님을 강퇴하시겠습니까?',
      body: StatefulBuilder(
        builder: (ctx, setState) => Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            Text(
              '${member.nickname ?? '유저'}님을 강퇴하시겠습니까?',
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            ...reasons.map((r) {
              return RadioListTile<String>(
                value: r.$1,
                groupValue: selectedReason,
                onChanged: (v) => setState(() => selectedReason = v),
                title: Text(r.$2, style: const TextStyle(fontSize: 14)),
                activeColor: AppTheme.rejectColor,
                contentPadding: EdgeInsets.zero,
                dense: true,
              );
            }),
            const SizedBox(height: 8),
          ],
        ),
      ),
      okLabel: '강퇴',
      type: DialogType.warning,
      okColor: AppTheme.rejectColor,
    );

    if (!ok || selectedReason == null || !mounted) return;

    try {
      await ref
          .read(openRoomDetailProvider(roomId).notifier)
          .kick(member.userId, reason: selectedReason);
      if (mounted) AppToast.success('강퇴되었습니다.');
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '강퇴에 실패했습니다.'));
    }
  }

  // ─── 유틸 ───

  String _statusLabel(String status) {
    switch (status) {
      case 'OPEN': return '모집중';
      case 'CLOSED': return '모집마감';
      case 'ENDED': return '종료';
      case 'CANCELLED': return '취소';
      default: return status;
    }
  }

  Color _statusColor(String status) {
    switch (status) {
      case 'OPEN': return AppTheme.secondaryColor;
      case 'CLOSED': return AppTheme.warningColor;
      case 'ENDED': return AppTheme.textTertiary;
      case 'CANCELLED': return AppTheme.rejectColor;
      default: return AppTheme.textTertiary;
    }
  }

  String _formatDateTime(DateTime dt) {
    return '${dt.year}.${dt.month.toString().padLeft(2, '0')}.${dt.day.toString().padLeft(2, '0')} '
        '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
  }
}

class _InfoRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;
  final bool highlightValue;

  const _InfoRow({
    required this.icon,
    required this.label,
    required this.value,
    this.highlightValue = false,
  });

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, color: AppTheme.textTertiary, size: 16),
        const SizedBox(width: 8),
        Text(
          '$label  ',
          style: const TextStyle(
              color: AppTheme.textTertiary, fontSize: 13),
        ),
        Expanded(
          child: Text(
            value,
            style: TextStyle(
              color: highlightValue ? AppTheme.primaryColor : AppTheme.textPrimary,
              fontSize: 13,
              fontWeight: highlightValue ? FontWeight.w700 : FontWeight.w400,
            ),
          ),
        ),
      ],
    );
  }
}
