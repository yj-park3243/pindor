import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:webview_flutter/webview_flutter.dart';
import '../../config/theme.dart';
import '../../models/league_entry.dart';
import '../../providers/league_provider.dart';
import '../../widgets/common/loading_indicator.dart';
import '../../widgets/common/error_view.dart';

/// 리그 랭킹 화면
class LeagueRankingScreen extends ConsumerWidget {
  final String slug;

  const LeagueRankingScreen({super.key, required this.slug});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rankingAsync = ref.watch(leagueRankingProvider(slug));

    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        title: rankingAsync.maybeWhen(
          data: (data) => Text(data.league.name),
          orElse: () => const Text('리그 랭킹'),
        ),
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
      ),
      body: rankingAsync.when(
        loading: () => const FullScreenLoading(),
        error: (e, _) => ErrorView(
          message: '랭킹을 불러올 수 없습니다.',
          onRetry: () => ref.invalidate(leagueRankingProvider(slug)),
        ),
        data: (data) => _LeagueRankingBody(data: data),
      ),
    );
  }
}

class _LeagueRankingBody extends StatelessWidget {
  final dynamic data; // LeagueRankingData

  const _LeagueRankingBody({required this.data});

  @override
  Widget build(BuildContext context) {
    final league = data.league as LeagueInfo;
    final entries = data.entries as List<LeagueEntry>;

    return Column(
      children: [
        // ─── 리그 정보 카드 ───
        _LeagueInfoCard(league: league),

        const Divider(height: 1, color: Color(0xFF1A1A1A)),

        // ─── 랭킹 리스트 ───
        Expanded(
          child: entries.isEmpty
              ? const Center(
                  child: Text(
                    '아직 참가자가 없습니다.',
                    style: TextStyle(color: AppTheme.textSecondary),
                  ),
                )
              : ListView.builder(
                  padding: const EdgeInsets.only(top: 8, bottom: 16),
                  itemCount: entries.length,
                  itemBuilder: (context, index) {
                    return _LeagueEntryTile(entry: entries[index]);
                  },
                ),
        ),

        // ─── 대회 정보 보기 버튼 ───
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
            child: SizedBox(
              width: double.infinity,
              height: 48,
              child: OutlinedButton.icon(
                onPressed: () => _openLeagueWeb(context, league.slug),
                icon: const Icon(Icons.open_in_new_rounded, size: 16),
                label: const Text('대회 정보 보기'),
                style: OutlinedButton.styleFrom(
                  foregroundColor: AppTheme.textPrimary,
                  side: const BorderSide(color: Color(0xFF2A2A2A)),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  void _openLeagueWeb(BuildContext context, String slug) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => _LeagueWebView(slug: slug),
      ),
    );
  }
}

/// 리그 정보 카드 (상품, 종료일 카운트다운)
class _LeagueInfoCard extends StatelessWidget {
  final LeagueInfo league;

  const _LeagueInfoCard({required this.league});

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final remaining = league.endsAt.difference(now);
    final daysLeft = remaining.inDays;
    final hoursLeft = remaining.inHours % 24;

    String countdownText;
    if (remaining.isNegative) {
      countdownText = '종료됨';
    } else if (daysLeft > 0) {
      countdownText = '$daysLeft일 $hoursLeft시간 남음';
    } else if (remaining.inHours > 0) {
      countdownText = '$hoursLeft시간 남음';
    } else {
      countdownText = '곧 종료';
    }

    return Container(
      margin: const EdgeInsets.all(16),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [
            AppTheme.primaryColor.withValues(alpha: 0.12),
            AppTheme.primaryColor.withValues(alpha: 0.04),
          ],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: AppTheme.primaryColor.withValues(alpha: 0.2),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 리그 상태 칩
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: league.isActive
                  ? const Color(0xFF10B981).withValues(alpha: 0.2)
                  : AppTheme.primaryColor.withValues(alpha: 0.2),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              league.isActive ? '진행 중' : '시작 예정',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                color: league.isActive
                    ? const Color(0xFF10B981)
                    : AppTheme.primaryColor,
              ),
            ),
          ),
          const SizedBox(height: 10),
          // 종료 카운트다운
          Row(
            children: [
              const Icon(
                Icons.timer_outlined,
                size: 14,
                color: AppTheme.textSecondary,
              ),
              const SizedBox(width: 4),
              Text(
                countdownText,
                style: const TextStyle(
                  fontSize: 13,
                  color: AppTheme.textSecondary,
                ),
              ),
            ],
          ),
          // 상품 설명
          if (league.prizeDescription != null &&
              league.prizeDescription!.isNotEmpty) ...[
            const SizedBox(height: 8),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(
                  Icons.emoji_events_rounded,
                  size: 14,
                  color: Color(0xFFF59E0B),
                ),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    league.prizeDescription!,
                    style: const TextStyle(
                      fontSize: 13,
                      color: AppTheme.textPrimary,
                      height: 1.4,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

/// 리그 참가자 순위 타일
class _LeagueEntryTile extends StatelessWidget {
  final LeagueEntry entry;

  const _LeagueEntryTile({required this.entry});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      decoration: BoxDecoration(
        color: const Color(0xFF1E1E1E),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: const Color(0xFF2A2A2A), width: 1),
      ),
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
        leading: _RankBadge(rank: entry.rank),
        title: Text(
          entry.nickname,
          style: const TextStyle(
            fontWeight: FontWeight.w600,
            fontSize: 15,
            color: AppTheme.textPrimary,
          ),
          overflow: TextOverflow.ellipsis,
        ),
        subtitle: Text(
          '${entry.gamesPlayed}경기',
          style: const TextStyle(
            fontSize: 12,
            color: AppTheme.textSecondary,
          ),
        ),
        trailing: Text(
          '${entry.score}점',
          style: const TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w800,
            color: AppTheme.primaryColor,
          ),
        ),
      ),
    );
  }
}

class _RankBadge extends StatelessWidget {
  final int rank;

  const _RankBadge({required this.rank});

  @override
  Widget build(BuildContext context) {
    if (rank >= 1 && rank <= 3) {
      final colors = [
        const Color(0xFFFFD700),
        const Color(0xFFC0C0C0),
        const Color(0xFFCD7F32),
      ];
      return Container(
        width: 28,
        height: 28,
        decoration: BoxDecoration(
          color: colors[(rank - 1).clamp(0, 2)],
          shape: BoxShape.circle,
        ),
        child: Center(
          child: Text(
            '$rank',
            style: const TextStyle(
              color: Colors.white,
              fontSize: 13,
              fontWeight: FontWeight.w900,
            ),
          ),
        ),
      );
    }

    return SizedBox(
      width: 28,
      child: Text(
        '$rank',
        textAlign: TextAlign.center,
        style: const TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.w700,
          color: AppTheme.textSecondary,
        ),
      ),
    );
  }
}

/// 인앱 웹뷰 — 대회 정보 페이지 (https://pins.kr/cup/:slug)
class _LeagueWebView extends StatefulWidget {
  final String slug;

  const _LeagueWebView({required this.slug});

  @override
  State<_LeagueWebView> createState() => _LeagueWebViewState();
}

class _LeagueWebViewState extends State<_LeagueWebView> {
  late final WebViewController _controller;
  bool _isLoading = true;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageStarted: (_) => setState(() => _isLoading = true),
          onPageFinished: (_) => setState(() => _isLoading = false),
        ),
      )
      ..loadRequest(Uri.parse('https://pins.kr/cup/${widget.slug}'));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0A0A0A),
      appBar: AppBar(
        title: const Text('대회 정보'),
        backgroundColor: const Color(0xFF0A0A0A),
        elevation: 0,
      ),
      body: Stack(
        children: [
          WebViewWidget(controller: _controller),
          if (_isLoading) const FullScreenLoading(),
        ],
      ),
    );
  }
}
