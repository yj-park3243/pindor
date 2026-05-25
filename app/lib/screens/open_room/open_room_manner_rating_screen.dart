import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../config/router.dart';
import '../../config/theme.dart';
import '../../core/network/api_client.dart';
import '../../models/open_room.dart';
import '../../providers/auth_provider.dart';
import '../../providers/open_room_provider.dart';
import '../../repositories/open_room_repository.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/user/user_nickname_with_badge.dart';

/// 번개 매너 평가 화면 (§5.6)
///
/// - 참여자 명단 (본인 제외, 퇴장·강퇴자 포함)
/// - 1~5점 별점 선택
/// - 제출 → POST /open-rooms/:id/manner-ratings
class OpenRoomMannerRatingScreen extends ConsumerStatefulWidget {
  final String roomId;
  const OpenRoomMannerRatingScreen({super.key, required this.roomId});

  @override
  ConsumerState<OpenRoomMannerRatingScreen> createState() =>
      _OpenRoomMannerRatingScreenState();
}

class _OpenRoomMannerRatingScreenState
    extends ConsumerState<OpenRoomMannerRatingScreen> {
  /// userId → score (1~5)
  final Map<String, int> _scores = {};
  bool _isSubmitting = false;

  @override
  Widget build(BuildContext context) {
    final roomAsync = ref.watch(openRoomDetailProvider(widget.roomId));

    return roomAsync.when(
      loading: () => Scaffold(
        backgroundColor: AppTheme.backgroundDark,
        appBar: _appBar(),
        body: const Center(child: LoadingIndicator()),
      ),
      error: (e, _) => Scaffold(
        backgroundColor: AppTheme.backgroundDark,
        appBar: _appBar(),
        body: Center(
          child: Text(extractErrorMessage(e, '불러오기 실패'),
              style: const TextStyle(color: AppTheme.textSecondary)),
        ),
      ),
      data: (room) {
        final myUserId = ref.watch(currentUserProvider)?.id ?? '';
        // 본인 제외, 중간 퇴장·강퇴자 포함한 전체 참여자
        final targets = room.members
            .where((m) => m.userId != myUserId)
            .toList();

        return Scaffold(
          backgroundColor: AppTheme.backgroundDark,
          appBar: _appBar(),
          body: Column(
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(20),
                  children: [
                    const Text(
                      '함께한 분들을 평가해 주세요',
                      style: TextStyle(
                        color: AppTheme.textPrimary,
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      '평가는 선택 사항이며, 상대방에게 공개되지 않습니다.',
                      style: TextStyle(
                          color: AppTheme.textTertiary, fontSize: 13),
                    ),
                    const SizedBox(height: 24),
                    if (targets.isEmpty)
                      const Center(
                        child: Padding(
                          padding: EdgeInsets.symmetric(vertical: 32),
                          child: Text(
                            '평가할 참여자가 없습니다.',
                            style: TextStyle(color: AppTheme.textSecondary),
                          ),
                        ),
                      )
                    else
                      ...targets.map(
                        (member) => _buildRatingRow(member),
                      ),
                  ],
                ),
              ),
              if (targets.isNotEmpty) _buildSubmitButton(room, targets),
            ],
          ),
        );
      },
    );
  }

  PreferredSizeWidget _appBar() {
    return AppBar(
      backgroundColor: AppTheme.surfaceDark,
      elevation: 0,
      leading: IconButton(
        icon: const Icon(Icons.arrow_back_ios, color: AppTheme.textPrimary),
        onPressed: () => context.pop(),
      ),
      title: const Text(
        '매너 평가',
        style: TextStyle(
            color: AppTheme.textPrimary, fontWeight: FontWeight.w700),
      ),
    );
  }

  Widget _buildRatingRow(OpenRoomMember member) {
    final score = _scores[member.userId] ?? 0;

    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.cardLight,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.borderColor, width: 0.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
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
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    UserNicknameWithBadge(
                      targetUserId: member.userId,
                      nickname: member.nickname ?? '알 수 없음',
                      style: const TextStyle(
                          color: AppTheme.textPrimary,
                          fontSize: 14,
                          fontWeight: FontWeight.w500),
                    ),
                    if (member.isKicked)
                      const Text(
                        '(강퇴됨)',
                        style: TextStyle(
                            color: AppTheme.rejectColor, fontSize: 11),
                      )
                    else if (member.leftAt != null)
                      const Text(
                        '(퇴장)',
                        style: TextStyle(
                            color: AppTheme.textTertiary, fontSize: 11),
                      ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          // 별점 선택
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: List.generate(5, (i) {
              final starScore = i + 1;
              return GestureDetector(
                onTap: () {
                  setState(() {
                    // 같은 별 재탭 시 선택 해제
                    if (_scores[member.userId] == starScore) {
                      _scores.remove(member.userId);
                    } else {
                      _scores[member.userId] = starScore;
                    }
                  });
                },
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  child: Icon(
                    starScore <= score ? Icons.star_rounded : Icons.star_outline_rounded,
                    color: starScore <= score
                        ? AppTheme.warningColor
                        : AppTheme.textTertiary,
                    size: 36,
                  ),
                ),
              );
            }),
          ),
          if (score > 0)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Center(
                child: Text(
                  _scoreLabel(score),
                  style: TextStyle(
                    color: AppTheme.warningColor,
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildSubmitButton(OpenRoom room, List<OpenRoomMember> targets) {
    final ratedCount = _scores.length;
    final totalCount = targets.length;

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (ratedCount > 0)
              Text(
                '$ratedCount / $totalCount명 평가 완료',
                style: const TextStyle(
                    color: AppTheme.textSecondary, fontSize: 13),
              ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: _isSubmitting || ratedCount == 0
                    ? null
                    : () => _submit(room),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.primaryColor,
                  disabledBackgroundColor: AppTheme.textDisabled,
                  padding: const EdgeInsets.symmetric(vertical: 16),
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12)),
                ),
                child: _isSubmitting
                    ? const SizedBox(
                        width: 24,
                        height: 24,
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white))
                    : Text(
                        ratedCount == 0 ? '별점을 선택해주세요' : '평가 제출',
                        style: const TextStyle(
                            color: Colors.white,
                            fontSize: 16,
                            fontWeight: FontWeight.w700),
                      ),
              ),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: () => context.go(AppRoutes.home),
              child: const Text(
                '나중에 하기',
                style: TextStyle(color: AppTheme.textTertiary),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _submit(OpenRoom room) async {
    if (_scores.isEmpty) return;

    setState(() => _isSubmitting = true);
    try {
      final ratings = _scores.entries
          .map((e) => {'ratedUserId': e.key, 'score': e.value})
          .toList();

      final repo = ref.read(openRoomRepositoryProvider);
      await repo.submitMannerRating(room.id, ratings);

      if (mounted) {
        AppToast.success('매너 평가가 제출되었습니다!');
        context.go(AppRoutes.home);
      }
    } catch (e) {
      if (mounted) AppToast.error(extractErrorMessage(e, '평가 제출에 실패했습니다.'));
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  String _scoreLabel(int score) {
    switch (score) {
      case 1: return '별로예요';
      case 2: return '아쉬웠어요';
      case 3: return '보통이에요';
      case 4: return '좋았어요';
      case 5: return '최고예요!';
      default: return '';
    }
  }
}
