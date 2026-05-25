import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../config/theme.dart';
import '../../providers/auth_provider.dart';
import '../../repositories/block_repository.dart';

/// 내가 차단/신고한 유저의 닉네임 옆에 태그를 표시하는 위젯
///
/// - 차단한 경우: "차단" 태그 (우선 표시)
/// - 신고한 경우: "신고" 태그
/// - 둘 다인 경우: "차단" 태그
/// - 태그는 나에게만 보임 (본인 userId === targetUserId이면 태그 없음)
///
/// v2.1 §8.4 적용 화면:
///   - 번개 참여자 목록, 채팅 발신자 [이번 PR 필수]
///   - 기타 화면은 1.3.11 마무리 단계에서 점진적 적용
class UserNicknameWithBadge extends ConsumerWidget {
  final String targetUserId;
  final String nickname;
  final TextStyle? style;
  final bool showBadge;

  const UserNicknameWithBadge({
    super.key,
    required this.targetUserId,
    required this.nickname,
    this.style,
    this.showBadge = true,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!showBadge) {
      return Text(nickname, style: style);
    }

    final myUserId = ref.watch(currentUserProvider)?.id;
    // 본인은 태그 없음
    if (myUserId == null || myUserId == targetUserId) {
      return Text(nickname, style: style);
    }

    final blockedUsersAsync = ref.watch(blockedUsersProvider);
    final isBlocked = blockedUsersAsync.valueOrNull
            ?.any((u) => u.id == targetUserId) ??
        false;

    // TODO(1.3.11): 신고 캐시 구현 후 isReported 연동
    // 현재는 차단 정보만 표시. 신고 여부는 별도 provider 구현 필요.
    const isReported = false;

    if (!isBlocked && !isReported) {
      return Text(nickname, style: style);
    }

    final badgeLabel = isBlocked ? '차단' : '신고';
    final badgeColor = isBlocked ? AppTheme.rejectColor : AppTheme.warningColor;

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Flexible(child: Text(nickname, style: style, overflow: TextOverflow.ellipsis)),
        const SizedBox(width: 4),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
          decoration: BoxDecoration(
            color: badgeColor.withValues(alpha: 0.15),
            borderRadius: BorderRadius.circular(4),
            border: Border.all(color: badgeColor.withValues(alpha: 0.4), width: 0.5),
          ),
          child: Text(
            badgeLabel,
            style: TextStyle(
              fontSize: 10,
              color: badgeColor,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ],
    );
  }
}
