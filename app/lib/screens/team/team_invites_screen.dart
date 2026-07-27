import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../config/theme.dart';
import '../../config/sports.dart';
import '../../core/network/api_client.dart';
import '../../models/team.dart';
import '../../providers/team_provider.dart';
import '../../repositories/team_repository.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/common/error_view.dart';

/// 받은 팀 초대함
class TeamInvitesScreen extends ConsumerWidget {
  const TeamInvitesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final invitesAsync = ref.watch(myTeamInvitesProvider);

    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        title: const Text('받은 팀 초대'),
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
      ),
      body: invitesAsync.when(
        loading: () => const FullScreenLoading(),
        error: (e, _) => ErrorView(
          message: '초대 목록을 불러올 수 없습니다.',
          onRetry: () => ref.invalidate(myTeamInvitesProvider),
        ),
        data: (invites) {
          if (invites.isEmpty) {
            return const Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.mail_outline,
                      size: 48, color: AppTheme.textDisabled),
                  SizedBox(height: 12),
                  Text('받은 초대가 없어요',
                      style: TextStyle(color: AppTheme.textSecondary)),
                ],
              ),
            );
          }
          return RefreshIndicator(
            onRefresh: () async => ref.invalidate(myTeamInvitesProvider),
            child: ListView.builder(
              padding: const EdgeInsets.all(16),
              itemCount: invites.length,
              itemBuilder: (context, index) => _InviteCard(
                invite: invites[index],
                onAccept: () => _accept(context, ref, invites[index]),
                onDecline: () => _decline(context, ref, invites[index]),
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _accept(
      BuildContext context, WidgetRef ref, TeamInvite invite) async {
    try {
      await ref.read(teamRepositoryProvider).acceptInvite(invite.id);
      ref.invalidate(myTeamInvitesProvider);
      ref.invalidate(myTeamsProvider);
      if (context.mounted) {
        AppToast.success('${invite.team?.name ?? '팀'}에 합류했어요!');
        context.go('/teams/${invite.teamId}');
      }
    } catch (e) {
      if (context.mounted) {
        AppToast.error(extractErrorMessage(e, '초대 수락에 실패했습니다.'));
        ref.invalidate(myTeamInvitesProvider);
      }
    }
  }

  Future<void> _decline(
      BuildContext context, WidgetRef ref, TeamInvite invite) async {
    try {
      await ref.read(teamRepositoryProvider).declineInvite(invite.id);
      ref.invalidate(myTeamInvitesProvider);
      if (context.mounted) AppToast.success('초대를 거절했습니다.');
    } catch (e) {
      if (context.mounted) {
        AppToast.error(extractErrorMessage(e, '처리에 실패했습니다.'));
      }
    }
  }
}

class _InviteCard extends StatelessWidget {
  final TeamInvite invite;
  final VoidCallback onAccept;
  final VoidCallback onDecline;

  const _InviteCard({
    required this.invite,
    required this.onAccept,
    required this.onDecline,
  });

  @override
  Widget build(BuildContext context) {
    final team = invite.team;

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: const Color(0xFF1A1A1A),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFF2A2A2A)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              if (team != null) SportGlyph(team.sportType, size: 22),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  team?.name ?? '팀',
                  style: const TextStyle(
                      fontSize: 16, fontWeight: FontWeight.w700),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            [
              if (team != null) sportLabel(team.sportType),
              if (team != null) '${team.currentMembers}/${team.maxMembers}명',
              if (invite.inviter != null) '${invite.inviter!.nickname}님의 초대',
            ].join(' · '),
            style: const TextStyle(
                fontSize: 12, color: AppTheme.textSecondary),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: onDecline,
                  child: const Text('거절',
                      style: TextStyle(color: AppTheme.textSecondary)),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: ElevatedButton(
                  onPressed: onAccept,
                  child: const Text('수락',
                      style: TextStyle(fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
