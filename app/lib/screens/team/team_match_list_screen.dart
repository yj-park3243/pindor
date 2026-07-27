import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../config/theme.dart';
import '../../core/network/api_client.dart';
import '../../models/team.dart';
import '../../providers/team_provider.dart';
import '../../repositories/team_repository.dart';
import '../../widgets/common/app_toast.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/common/error_view.dart';
import '../../widgets/team/team_match_card.dart';

/// 팀 매칭 목록 화면
class TeamMatchListScreen extends ConsumerStatefulWidget {
  final String teamId;

  const TeamMatchListScreen({super.key, required this.teamId});

  @override
  ConsumerState<TeamMatchListScreen> createState() =>
      _TeamMatchListScreenState();
}

class _TeamMatchListScreenState extends ConsumerState<TeamMatchListScreen> {
  int _selectedIndex = 0;

  static const _tabs = ['신청', '진행중', '완료'];

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(teamMatchesProvider(widget.teamId));

    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        title: const Text('팀 매칭'),
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Container(
              height: 40,
              padding: const EdgeInsets.all(3),
              decoration: BoxDecoration(
                color: const Color(0xFF2A2A2A),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                children: List.generate(_tabs.length, (i) {
                  final selected = _selectedIndex == i;
                  return Expanded(
                    child: GestureDetector(
                      onTap: () => setState(() => _selectedIndex = i),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 180),
                        decoration: BoxDecoration(
                          color: selected
                              ? AppTheme.primaryColor
                              : Colors.transparent,
                          borderRadius: BorderRadius.circular(8),
                          boxShadow: selected
                              ? [
                                  BoxShadow(
                                    color: AppTheme.primaryColor
                                        .withOpacity(0.25),
                                    blurRadius: 6,
                                    offset: const Offset(0, 2),
                                  ),
                                ]
                              : null,
                        ),
                        alignment: Alignment.center,
                        child: Text(
                          _tabs[i],
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: selected
                                ? FontWeight.w700
                                : FontWeight.w500,
                            color: selected
                                ? Colors.white
                                : const Color(0xFF9CA3AF),
                          ),
                        ),
                      ),
                    ),
                  );
                }),
              ),
            ),
          ),
          Expanded(
            child: _selectedIndex == 0
                ? _RequestsTabView(teamId: widget.teamId)
                : state.isLoading
                    ? const FullScreenLoading()
                    : state.error != null
                        ? ErrorView(
                            message: '매칭 목록을 불러올 수 없습니다.',
                            onRetry: () => ref
                                .read(
                                    teamMatchesProvider(widget.teamId).notifier)
                                .refresh(),
                          )
                        : _selectedIndex == 1
                            ? _MatchListView(
                                matches: state.active,
                                teamId: widget.teamId,
                                emptyMessage: '진행중인 팀 매칭이 없습니다',
                              )
                            : _MatchListView(
                                matches: state.completed,
                                teamId: widget.teamId,
                                emptyMessage: '완료된 팀 매칭이 없습니다',
                              ),
          ),
        ],
      ),
    );
  }
}

/// 신청 탭 — 주변 받은 신청(수락) + 내 팀 보낸 신청(취소)
class _RequestsTabView extends ConsumerWidget {
  final String teamId;

  const _RequestsTabView({required this.teamId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final nearbyAsync = ref.watch(nearbyTeamMatchRequestsProvider(teamId));
    final mineAsync = ref.watch(teamMatchRequestsProvider(teamId));

    return RefreshIndicator(
      onRefresh: () async {
        ref.invalidate(nearbyTeamMatchRequestsProvider(teamId));
        ref.invalidate(teamMatchRequestsProvider(teamId));
      },
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text('받은 신청',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          const Text('같은 종목 · 주변 팀이 올린 매치 신청이에요',
              style:
                  TextStyle(fontSize: 12, color: AppTheme.textSecondary)),
          const SizedBox(height: 12),
          nearbyAsync.when(
            loading: () => const Padding(
              padding: EdgeInsets.symmetric(vertical: 24),
              child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
            ),
            error: (e, _) => const Padding(
              padding: EdgeInsets.symmetric(vertical: 16),
              child: Text('신청 목록을 불러올 수 없습니다.',
                  style: TextStyle(color: AppTheme.textSecondary)),
            ),
            data: (requests) => requests.isEmpty
                ? const Padding(
                    padding: EdgeInsets.symmetric(vertical: 16),
                    child: Text('아직 주변에 온 신청이 없어요.',
                        style: TextStyle(color: AppTheme.textSecondary)),
                  )
                : Column(
                    children: requests
                        .map((r) => _NearbyRequestCard(
                              request: r,
                              onAccept: () =>
                                  _acceptRequest(context, ref, r),
                            ))
                        .toList(),
                  ),
          ),
          const SizedBox(height: 24),
          const Text('보낸 신청',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
          const SizedBox(height: 12),
          mineAsync.when(
            loading: () => const SizedBox.shrink(),
            error: (e, _) => const SizedBox.shrink(),
            data: (requests) => requests.isEmpty
                ? const Padding(
                    padding: EdgeInsets.symmetric(vertical: 16),
                    child: Text('보낸 신청이 없어요.',
                        style: TextStyle(color: AppTheme.textSecondary)),
                  )
                : Column(
                    children: requests
                        .map((r) => _MyRequestTile(
                              request: r,
                              onCancel: r.isWaiting
                                  ? () => _cancelRequest(context, ref, r)
                                  : null,
                            ))
                        .toList(),
                  ),
          ),
        ],
      ),
    );
  }

  Future<void> _acceptRequest(
      BuildContext context, WidgetRef ref, TeamMatchRequest request) async {
    try {
      final match = await ref
          .read(teamRepositoryProvider)
          .acceptTeamMatchRequest(request.id, teamId);
      ref.invalidate(nearbyTeamMatchRequestsProvider(teamId));
      ref.read(teamMatchesProvider(teamId).notifier).refresh();
      if (context.mounted) {
        AppToast.success('매치가 성사됐어요! 채팅방에서 일정을 조율하세요.');
        context.push('/team-matches/${match.id}');
      }
    } catch (e) {
      if (context.mounted) {
        AppToast.error(extractErrorMessage(e, '수락에 실패했습니다.'));
        ref.invalidate(nearbyTeamMatchRequestsProvider(teamId));
      }
    }
  }

  Future<void> _cancelRequest(
      BuildContext context, WidgetRef ref, TeamMatchRequest request) async {
    try {
      await ref.read(teamRepositoryProvider).cancelTeamMatchRequest(request.id);
      ref.invalidate(teamMatchRequestsProvider(teamId));
      if (context.mounted) AppToast.success('신청을 취소했습니다.');
    } catch (e) {
      if (context.mounted) {
        AppToast.error(extractErrorMessage(e, '취소에 실패했습니다.'));
      }
    }
  }
}

class _NearbyRequestCard extends StatelessWidget {
  final TeamMatchRequest request;
  final VoidCallback onAccept;

  const _NearbyRequestCard({required this.request, required this.onAccept});

  @override
  Widget build(BuildContext context) {
    final team = request.requesterTeam;
    final distanceKm = request.distanceMeters != null
        ? (request.distanceMeters! / 1000).toStringAsFixed(1)
        : null;

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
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
              Expanded(
                child: Text(
                  team?.name ?? '팀',
                  style: const TextStyle(
                      fontSize: 15, fontWeight: FontWeight.w700),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              if (distanceKm != null)
                Text('${distanceKm}km',
                    style: const TextStyle(
                        fontSize: 12, color: AppTheme.textSecondary)),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            [
              if (team != null)
                '팀 점수 ${team.teamScore} · ${team.wins}승 ${team.draws}무 ${team.losses}패',
              if (request.desiredDate != null) '희망일 ${request.desiredDate}',
              if (request.locationName != null) request.locationName!,
            ].join('  ·  '),
            style: const TextStyle(
                fontSize: 12, color: AppTheme.textSecondary, height: 1.5),
          ),
          if (request.message != null && request.message!.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              request.message!,
              style: const TextStyle(fontSize: 13, height: 1.4),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
          ],
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            height: 40,
            child: ElevatedButton(
              onPressed: onAccept,
              child: const Text('매치 수락',
                  style:
                      TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
            ),
          ),
        ],
      ),
    );
  }
}

class _MyRequestTile extends StatelessWidget {
  final TeamMatchRequest request;
  final VoidCallback? onCancel;

  const _MyRequestTile({required this.request, this.onCancel});

  static const _statusLabels = {
    'WAITING': '상대 찾는 중',
    'MATCHED': '성사됨',
    'CANCELLED': '취소됨',
    'EXPIRED': '만료됨',
  };

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: const Color(0xFF1A1A1A),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _statusLabels[request.status] ?? request.status,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: request.isWaiting
                        ? AppTheme.primaryColor
                        : AppTheme.textSecondary,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  [
                    if (request.desiredDate != null)
                      '희망일 ${request.desiredDate}',
                    if (request.locationName != null) request.locationName!,
                  ].join(' · '),
                  style: const TextStyle(
                      fontSize: 12, color: AppTheme.textSecondary),
                ),
              ],
            ),
          ),
          if (onCancel != null)
            TextButton(
              onPressed: onCancel,
              child: const Text('취소',
                  style: TextStyle(fontSize: 13, color: AppTheme.errorColor)),
            ),
        ],
      ),
    );
  }
}

class _MatchListView extends StatelessWidget {
  final List matches;
  final String teamId;
  final String emptyMessage;

  const _MatchListView({
    required this.matches,
    required this.teamId,
    required this.emptyMessage,
  });

  @override
  Widget build(BuildContext context) {
    if (matches.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.sports, size: 48, color: AppTheme.textDisabled),
            const SizedBox(height: 12),
            Text(
              emptyMessage,
              style: const TextStyle(color: AppTheme.textSecondary),
            ),
          ],
        ),
      );
    }

    return ListView.builder(
      padding: const EdgeInsets.all(16),
      itemCount: matches.length,
      itemBuilder: (context, index) {
        final match = matches[index];
        return TeamMatchCard(
          match: match,
          myTeamId: teamId,
          onTap: () => context.push('/team-matches/${match.id}'),
        );
      },
    );
  }
}
