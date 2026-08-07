import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../providers/auth_provider.dart';
import '../widgets/common/app_toast.dart';
import '../core/analytics/screen_analytics_service.dart';
import '../screens/auth/splash_screen.dart';
import '../screens/auth/onboarding_screen.dart';
import '../screens/auth/login_screen.dart';
import '../screens/auth/email_login_screen.dart';
import '../screens/auth/email_signup_screen.dart';
import '../screens/auth/email_password_reset_screen.dart';
import '../screens/auth/phone_verification_screen.dart';
import '../screens/auth/profile_setup_screen.dart';
import '../screens/auth/font_size_setup_screen.dart';
import '../screens/auth/sport_profile_setup_screen.dart';
import '../screens/auth/location_setup_screen.dart';
import '../screens/main_tab_screen.dart';
import '../screens/home/home_screen.dart';
import '../screens/home/quick_match_screen.dart';
import '../screens/matching/match_list_screen.dart';
import '../screens/matching/create_match_screen.dart';
import '../screens/matching/match_request_list_screen.dart';
import '../screens/matching/match_detail_screen.dart';
import '../screens/matching/match_accept_screen.dart';
import '../screens/chat/chat_room_screen.dart';
import '../screens/chat/read_only_chat_screen.dart';
import '../screens/game/game_result_input_screen.dart';
import '../screens/game/score_result_screen.dart';
import '../screens/ranking/map_screen.dart';
import '../screens/ranking/pin_ranking_screen.dart';
import '../screens/ranking/my_ranking_screen.dart';
import '../screens/community/pin_board_screen.dart';
import '../screens/community/post_detail_screen.dart';
import '../screens/community/create_post_screen.dart';
import '../screens/profile/profile_screen.dart';
import '../screens/profile/edit_profile_screen.dart';
import '../screens/profile/sports_profile_screen.dart';
import '../screens/profile/notification_list_screen.dart';
import '../screens/profile/settings_screen.dart';
import '../screens/profile/notification_settings_screen.dart';
import '../screens/profile/auto_match_settings_screen.dart';
import '../screens/profile/inquiry_screen.dart';
import '../screens/profile/secret_screen.dart';
import '../screens/dev/ad_test_screen.dart';
// [임시 숨김] 팀 탭 Branch 주석과 함께 비활성 — 나중에 복구
// import '../screens/team/team_home_screen.dart';
// import '../screens/team/create_team_screen.dart';
// import '../screens/team/team_detail_screen.dart';
// import '../screens/team/team_manage_screen.dart';
// import '../screens/team/team_match_request_screen.dart';
// import '../screens/team/team_match_list_screen.dart';
import '../screens/team/team_match_detail_screen.dart';
import '../screens/team/team_chat_screen.dart';
// import '../screens/team/team_board_screen.dart';
// import '../screens/team/team_post_detail_screen.dart';
// import '../screens/team/team_create_post_screen.dart';
// import '../screens/team/nearby_teams_screen.dart';
// import '../screens/team/team_invites_screen.dart';
import '../screens/notices/notice_list_screen.dart';
import '../screens/notices/notice_detail_screen.dart';
import '../screens/ranking/league_ranking_screen.dart';
import '../screens/disputes/create_dispute_screen.dart';
import '../screens/disputes/dispute_list_screen.dart';
import '../screens/profile/blocked_users_screen.dart';
import '../screens/open_room/open_room_tab_screen.dart';
import '../screens/open_room/create_open_room_screen.dart';
import '../screens/open_room/open_room_detail_screen.dart';
import '../screens/open_room/open_room_chat_screen.dart';
import '../screens/open_room/open_room_manner_rating_screen.dart';

/// GoRouter의 refreshListenable로 사용할 ChangeNotifier
/// authStateProvider 변경 시 GoRouter의 redirect만 재실행 (GoRouter 재생성 안 함)
class _AuthChangeNotifier extends ChangeNotifier {
  _AuthChangeNotifier(Ref ref) {
    ref.listen(authStateProvider, (_, __) => notifyListeners());
  }
}

// ─── 라우트 경로 상수 ───
class AppRoutes {
  AppRoutes._();

  static const String splash = '/';
  static const String onboarding = '/onboarding';
  static const String login = '/login';
  static const String emailLogin = '/auth/email/login';
  static const String emailSignup = '/auth/email/signup';
  static const String emailPasswordReset = '/auth/email/reset';
  static const String phoneVerification = '/phone-verification';
  static const String profileSetup = '/setup/profile';
  static const String fontSizeSetup = '/setup/font-size';
  static const String sportProfileSetup = '/setup/sport-profile';
  static const String locationSetup = '/setup/location';

  // 메인 탭
  static const String home = '/home';
  static const String quickMatch = '/home/quick-match';
  static const String matchList = '/matches';
  static const String createMatch = '/matches/create';
  static const String matchRequests = '/matches/requests';
  static const String matchDetail = '/matches/:matchId';
  static const String matchAccept = '/matches/:matchId/accept';
  static const String chatList = '/chats';
  static const String chatRoom = '/chats/:roomId';
  static const String map = '/map';
  static const String pinRanking = '/map/ranking/:pinId';
  static const String myRanking = '/map/my-ranking';
  static const String pinBoard = '/pins/:pinId/board';
  static const String postDetail = '/pins/:pinId/posts/:postId';
  static const String createPost = '/pins/:pinId/posts/create';
  static const String profile = '/profile';
  static const String editProfile = '/profile/edit';
  static const String sportsProfile = '/profile/sports';
  static const String notifications = '/profile/notifications';
  static const String settings = '/profile/settings';
  static const String notificationSettings = '/profile/settings/notifications';
  static const String autoMatchSettings =
      '/profile/settings/auto-match-settings';
  static const String blockedUsers = '/profile/settings/blocked-users';
  static const String inquiry = '/profile/inquiry';
  static const String secret = '/profile/secret';

  // 경기 결과
  static const String gameResultInput = '/games/:gameId/result';
  static const String scoreResult = '/games/:gameId/score-result';

  // 공지사항
  static const String notices = '/notices';
  static const String noticeDetail = '/notices/:id';

  // 리그 랭킹
  static const String leagueRanking = '/leagues/:slug';

  // 이의 제기
  static const String disputes = '/disputes';
  static const String createDispute = '/disputes/create';

  // 번개 (오픈 매칭)
  static const String openRooms = '/open-rooms';
  static const String createOpenRoom = '/open-rooms/create';
  static const String openRoomDetail = '/open-rooms/:id';
  static const String openRoomChat = '/open-rooms/:id/chat';
  static const String openRoomMannerRating = '/open-rooms/:id/manner-ratings';

  // 팀
  static const String teams = '/teams';
  static const String createTeam = '/teams/create';
  static const String nearbyTeams = '/teams/nearby';
  static const String teamDetail = '/teams/:id';
  static const String teamManage = '/teams/:id/manage';
  static const String teamMatchRequest =
      '/teams/:id/match/request'; // 실제 경로: /teams/:id/match/request
  static const String teamMatchList = '/teams/:id/matches';
  static const String teamMatchDetail = '/team-matches/:id';
  static const String teamChat = '/team-chats/:roomId';
  static const String teamBoard = '/teams/:id/board';
  static const String teamBoardWrite = '/teams/:id/board/write';
  static const String teamPostDetail = '/teams/:id/board/:postId';
}

final _rootNavigatorKey = AppToast.navigatorKey;

/// go_router 인스턴스 프로바이더
final routerProvider = Provider<GoRouter>((ref) {
  final notifier = _AuthChangeNotifier(ref);

  final router = GoRouter(
    navigatorKey: _rootNavigatorKey,
    initialLocation: AppRoutes.splash,
    debugLogDiagnostics: false,
    refreshListenable: notifier,
    redirect: (context, state) {
      final authState = ref.read(authStateProvider);
      final isAuthenticated = authState.valueOrNull?.isAuthenticated ?? false;
      final isNewUser = authState.valueOrNull?.isNewUser ?? false;
      final isLoading = authState.isLoading;
      final location = state.matchedLocation;

      // 로딩 중은 리다이렉트 없음
      if (isLoading) return null;

      // 인증 필요 없는 경로들 (로그인 없이 접근 가능)
      final publicRoutes = [
        AppRoutes.splash,
        AppRoutes.onboarding,
        AppRoutes.login,
        AppRoutes.emailLogin,
        AppRoutes.emailSignup,
        AppRoutes.emailPasswordReset,
        AppRoutes.phoneVerification,
        AppRoutes.profileSetup,
        AppRoutes.fontSizeSetup,
        AppRoutes.sportProfileSetup,
        AppRoutes.locationSetup,
      ];

      final isPublicRoute = publicRoutes.any((r) => location.startsWith(r));

      // 비인증 사용자가 보호된 경로 접근 시 → 로그인
      if (!isAuthenticated && !isPublicRoute) {
        return AppRoutes.login;
      }

      // 신규 유저(가입 온보딩 미완료) 가입 단계 처리.
      // 본인인증은 가입 단계와 분리 — 나중에 온디맨드로 진행한다.
      if (isAuthenticated && isNewUser) {
        // 글자크기 단계는 온보딩에서 제거됨(설정에서 변경). 글자크기 자리(인덱스 1)를
        // 종목으로 대체해, 신규 유저는 물론 기존 setupStep=1(글자크기 대기) 유저도 종목으로 보낸다.
        final setupRoutes = [
          AppRoutes.profileSetup,
          AppRoutes.sportProfileSetup,
          AppRoutes.sportProfileSetup,
          AppRoutes.locationSetup,
        ];
        final isOnSetupRoute = setupRoutes.any((r) => location.startsWith(r));

        if (!isOnSetupRoute && location != AppRoutes.login) {
          // 진행한 단계(setupStep)부터 이어간다 — 0:프로필 1:글자크기 2:스포츠 3:위치
          final step = authState.valueOrNull?.user?.setupStep ?? 0;
          return setupRoutes[step.clamp(0, 3)];
        }

        return null;
      }

      // 인증된 사용자가 로그인/스플래시/이메일 화면 접근 시 → 홈
      if (isAuthenticated &&
          (location == AppRoutes.login ||
              location == AppRoutes.splash ||
              location == AppRoutes.emailLogin ||
              location == AppRoutes.emailSignup)) {
        return AppRoutes.home;
      }

      return null;
    },
    routes: [
      // ─── 인증 플로우 ───
      GoRoute(
        path: AppRoutes.splash,
        builder: (context, state) => const SplashScreen(),
      ),
      GoRoute(
        path: AppRoutes.onboarding,
        builder: (context, state) => const OnboardingScreen(),
      ),
      GoRoute(
        path: AppRoutes.login,
        builder: (context, state) => const LoginScreen(),
      ),
      GoRoute(
        path: AppRoutes.emailLogin,
        builder: (context, state) => const EmailLoginScreen(),
      ),
      GoRoute(
        path: AppRoutes.emailSignup,
        builder: (context, state) => const EmailSignupScreen(),
      ),
      GoRoute(
        path: AppRoutes.emailPasswordReset,
        builder: (context, state) => const EmailPasswordResetScreen(),
      ),
      GoRoute(
        path: AppRoutes.phoneVerification,
        builder: (context, state) => const PhoneVerificationScreen(),
      ),
      GoRoute(
        path: AppRoutes.profileSetup,
        builder: (context, state) => const ProfileSetupScreen(),
      ),
      GoRoute(
        path: AppRoutes.fontSizeSetup,
        builder: (context, state) => const FontSizeSetupScreen(),
      ),
      GoRoute(
        path: AppRoutes.sportProfileSetup,
        builder: (context, state) => const SportProfileSetupScreen(),
      ),
      GoRoute(
        path: AppRoutes.locationSetup,
        builder: (context, state) => const LocationSetupScreen(),
      ),

      // ─── 메인 탭 쉘 라우트 (StatefulShellRoute로 각 탭 상태 보존) ───
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) =>
            MainTabScreen(navigationShell: navigationShell),
        branches: [
          // Branch 0: 홈 탭
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: AppRoutes.home,
                builder: (context, state) => const HomeScreen(),
                routes: [
                  GoRoute(
                    path: 'quick-match',
                    builder: (context, state) => const QuickMatchScreen(),
                  ),
                ],
              ),
            ],
          ),

          // Branch 1: 핀(지도) 탭
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: AppRoutes.map,
                builder: (context, state) => MapScreen(
                  focusPinId: state.uri.queryParameters['focusPinId'],
                ),
                routes: [
                  GoRoute(
                    path: 'ranking/:pinId',
                    builder: (context, state) => PinRankingScreen(
                      pinId: state.pathParameters['pinId']!,
                    ),
                  ),
                  GoRoute(
                    path: 'my-ranking',
                    builder: (context, state) => const MyRankingScreen(),
                  ),
                ],
              ),
            ],
          ),

          // Branch 2: 매칭 탭
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: AppRoutes.matchList,
                builder: (context, state) {
                  final extra = state.extra as Map<String, dynamic>?;
                  final initialTab = extra?['initialTab'] as int? ?? 0;
                  return MatchListScreen(initialTab: initialTab);
                },
                routes: [
                  GoRoute(
                    path: 'create',
                    parentNavigatorKey: _rootNavigatorKey,
                    builder: (context, state) => const CreateMatchScreen(),
                  ),
                  GoRoute(
                    path: 'requests',
                    builder: (context, state) => const MatchRequestListScreen(),
                  ),
                  GoRoute(
                    path: ':matchId',
                    builder: (context, state) => MatchDetailScreen(
                      matchId: state.pathParameters['matchId']!,
                    ),
                    routes: [
                      GoRoute(
                        path: 'accept',
                        parentNavigatorKey: _rootNavigatorKey,
                        builder: (context, state) => MatchAcceptScreen(
                          matchId: state.pathParameters['matchId']!,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),

          // [임시 비활성] 번개(오픈 매칭) Branch — 나중에 복구
          // (탭 entry는 main_tab_screen.dart 에서 같이 주석 처리됨)
          // 직접 라우트(`/open-rooms`, `/open-rooms/:id` 등)는 ShellRoute 밖 GoRoute 로 유지되므로 딥링크 진입 가능
          // StatefulShellBranch(
          //   routes: [
          //     GoRoute(
          //       path: AppRoutes.openRooms,
          //       builder: (context, state) => const OpenRoomTabScreen(),
          //     ),
          //   ],
          // ),

          // [임시 숨김] 팀 탭 Branch — 심사용, 나중에 복구 (main_tab_screen 3곳도 같이)
          // StatefulShellBranch(
          //   routes: [
          //     GoRoute(
          //       path: AppRoutes.teams,
          //       builder: (context, state) => const TeamHomeScreen(),
          //       routes: [
          //         GoRoute(
          //           path: 'create',
          //           builder: (context, state) => const CreateTeamScreen(),
          //         ),
          //         GoRoute(
          //           path: 'nearby',
          //           builder: (context, state) => const NearbyTeamsScreen(),
          //         ),
          //         GoRoute(
          //           path: 'invites',
          //           builder: (context, state) => const TeamInvitesScreen(),
          //         ),
          //         GoRoute(
          //           path: ':id',
          //           builder: (context, state) => TeamDetailScreen(
          //             teamId: state.pathParameters['id']!,
          //           ),
          //           routes: [
          //             GoRoute(
          //               path: 'manage',
          //               builder: (context, state) => TeamManageScreen(
          //                 teamId: state.pathParameters['id']!,
          //               ),
          //             ),
          //             GoRoute(
          //               path: 'match/request',
          //               builder: (context, state) => TeamMatchRequestScreen(
          //                 teamId: state.pathParameters['id']!,
          //               ),
          //             ),
          //             GoRoute(
          //               path: 'matches',
          //               builder: (context, state) => TeamMatchListScreen(
          //                 teamId: state.pathParameters['id']!,
          //               ),
          //             ),
          //             GoRoute(
          //               path: 'board',
          //               builder: (context, state) => TeamBoardScreen(
          //                 teamId: state.pathParameters['id']!,
          //               ),
          //               routes: [
          //                 GoRoute(
          //                   path: 'write',
          //                   builder: (context, state) => TeamCreatePostScreen(
          //                     teamId: state.pathParameters['id']!,
          //                   ),
          //                 ),
          //                 GoRoute(
          //                   path: ':postId',
          //                   builder: (context, state) => TeamPostDetailScreen(
          //                     teamId: state.pathParameters['id']!,
          //                     postId: state.pathParameters['postId']!,
          //                   ),
          //                 ),
          //               ],
          //             ),
          //           ],
          //         ),
          //       ],
          //     ),
          //   ],
          // ),

          // Branch 3: 마이 탭 (팀 탭 임시 숨김으로 인덱스 4 → 3)
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: AppRoutes.profile,
                builder: (context, state) => const ProfileScreen(),
                routes: [
                  GoRoute(
                    path: 'edit',
                    builder: (context, state) => const EditProfileScreen(),
                  ),
                  GoRoute(
                    path: 'sports',
                    builder: (context, state) => const SportsProfileScreen(),
                  ),
                  GoRoute(
                    path: 'notifications',
                    builder: (context, state) => const NotificationListScreen(),
                  ),
                  GoRoute(
                    path: 'secret',
                    builder: (context, state) => const SecretScreen(),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),

      // ─── 번개 (탭 외부 — 바텀 네비 없음, root navigator에 push) ───
      GoRoute(
        path: '/open-rooms/create',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const CreateOpenRoomScreen(),
      ),
      GoRoute(
        path: '/open-rooms/:id',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => OpenRoomDetailScreen(
          roomId: state.pathParameters['id']!,
        ),
      ),
      GoRoute(
        path: '/open-rooms/:id/chat',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => OpenRoomChatScreen(
          roomId: state.pathParameters['id']!,
        ),
      ),
      GoRoute(
        path: '/open-rooms/:id/manner-ratings',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => OpenRoomMannerRatingScreen(
          roomId: state.pathParameters['id']!,
        ),
      ),

      // ─── 채팅방 (탭 외부 — 바텀 네비 없음, root navigator에 push) ───
      GoRoute(
        path: '/chats/:roomId',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => ChatRoomScreen(
          roomId: state.pathParameters['roomId']!,
        ),
      ),

      // ─── 지난 전적 채팅 (읽기 전용 — 탭 외부) ───
      GoRoute(
        path: '/past-chat/:roomId',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => ReadOnlyChatScreen(
          roomId: state.pathParameters['roomId']!,
        ),
      ),

      // ─── 설정 (탭 외부 — 바텀 네비 없음) ───
      GoRoute(
        path: '/profile/settings',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const SettingsScreen(),
        routes: [
          GoRoute(
            path: 'notifications',
            builder: (context, state) => const NotificationSettingsScreen(),
          ),
          GoRoute(
            path: 'font-size',
            builder: (context, state) =>
                const FontSizeSetupScreen(isOnboarding: false),
          ),
          GoRoute(
            path: 'auto-match-settings',
            builder: (context, state) => const AutoMatchSettingsScreen(),
          ),
          GoRoute(
            path: 'blocked-users',
            builder: (context, state) => const BlockedUsersScreen(),
          ),
          GoRoute(
            path: 'ad-test',
            builder: (context, state) => const AdTestScreen(),
          ),
        ],
      ),

      // ─── 신고/문의 (탭 외부 — 바텀 네비 없음) ───
      GoRoute(
        path: '/profile/inquiry',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const InquiryScreen(),
      ),

      // ─── 리그 랭킹 (탭 외부 — 바텀 네비 없음) ───
      GoRoute(
        path: '/leagues/:slug',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => LeagueRankingScreen(
          slug: state.pathParameters['slug']!,
        ),
      ),

      // ─── 공지사항 (탭 외부 — 바텀 네비 없음) ───
      GoRoute(
        path: '/notices',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const NoticeListScreen(),
        routes: [
          GoRoute(
            path: ':id',
            builder: (context, state) => NoticeDetailScreen(
              noticeId: state.pathParameters['id']!,
            ),
          ),
        ],
      ),

      // ─── 팀 매칭 상세 (탭 외부) ───
      GoRoute(
        path: '/team-matches/:id',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => TeamMatchDetailScreen(
          matchId: state.pathParameters['id']!,
        ),
      ),

      // ─── 팀 채팅 (탭 외부) ───
      GoRoute(
        path: '/team-chats/:roomId',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => TeamChatScreen(
          roomId: state.pathParameters['roomId']!,
        ),
      ),

      // ─── 커뮤니티 (탭 외부 — 바텀 네비 없음) ───
      GoRoute(
        path: '/pins/:pinId/board',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => PinBoardScreen(
          pinId: state.pathParameters['pinId']!,
        ),
        routes: [
          // 정적 경로가 동적 경로보다 먼저 정의되어야 함
          GoRoute(
            path: 'posts/create',
            builder: (context, state) => CreatePostScreen(
              pinId: state.pathParameters['pinId']!,
              sportType: state.uri.queryParameters['sportType'] ?? 'GOLF',
            ),
          ),
          GoRoute(
            path: 'posts/:postId',
            builder: (context, state) => PostDetailScreen(
              pinId: state.pathParameters['pinId']!,
              postId: state.pathParameters['postId']!,
              sportType: state.uri.queryParameters['sportType'],
            ),
          ),
        ],
      ),

      // ─── 게시글 상세 (독립 경로) ───
      GoRoute(
        path: '/pins/:pinId/posts/:postId',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => PostDetailScreen(
          pinId: state.pathParameters['pinId']!,
          postId: state.pathParameters['postId']!,
          sportType: state.uri.queryParameters['sportType'],
        ),
      ),

      // ─── 이의 제기 (탭 외부) ───
      GoRoute(
        path: '/disputes',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => const DisputeListScreen(),
      ),
      GoRoute(
        path: '/disputes/create',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final matchId = state.uri.queryParameters['matchId'] ?? '';
          return CreateDisputeScreen(matchId: matchId);
        },
      ),

      // ─── 경기 결과 흐름 ───
      GoRoute(
        path: '/games/:gameId/result',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) => GameResultInputScreen(
          gameId: state.pathParameters['gameId']!,
        ),
      ),
      GoRoute(
        path: '/games/:gameId/score-result',
        parentNavigatorKey: _rootNavigatorKey,
        builder: (context, state) {
          final extra = state.extra as Map<String, dynamic>?;
          return ScoreResultScreen(
            gameId: state.pathParameters['gameId']!,
            previousScore: extra?['previousScore'] as int? ?? 0,
            newScore: extra?['newScore'] as int? ?? 0,
            scoreDelta: extra?['scoreDelta'] as int? ?? 0,
            isWin: extra?['isWin'] as bool? ?? false,
            previousRank: extra?['previousRank'] as int?,
            newRank: extra?['newRank'] as int?,
            isCasual: extra?['isCasual'] as bool? ?? false,
          );
        },
      ),
    ],
  );

  // 화면 이동 자동 로깅 — routerDelegate 변경 알림 시 현재 경로 전송
  router.routerDelegate.addListener(() {
    final location = router.routerDelegate.currentConfiguration.uri.path;
    ScreenAnalyticsService.instance.logRoute(location);
  });

  return router;
});
