import 'dart:async';
import 'dart:io' show Platform;
import 'package:flutter/foundation.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../network/api_client.dart';

/// 화면 진입 로그를 서버로 전송하는 fire-and-forget 서비스.
/// - GoRouter routerDelegate 리스너에서 호출
/// - 라우트 경로를 정규화된 screen_name으로 매핑하여 전송
/// - 실패해도 사용자 흐름에 영향 없음
class ScreenAnalyticsService {
  ScreenAnalyticsService._();
  static final ScreenAnalyticsService instance = ScreenAnalyticsService._();

  String? _lastScreen;
  String? _appVersion;
  String? _sessionId;

  Future<void> _ensureMeta() async {
    if (_appVersion == null) {
      try {
        final info = await PackageInfo.fromPlatform();
        _appVersion = info.version;
      } catch (_) {
        _appVersion = null;
      }
    }
    _sessionId ??= DateTime.now().millisecondsSinceEpoch.toString();
  }

  String get _platform {
    if (kIsWeb) return 'web';
    if (Platform.isIOS) return 'ios';
    if (Platform.isAndroid) return 'android';
    return 'unknown';
  }

  /// 라우트 경로(예: '/teams/abc-123/match/request') → 정규화된 screen_name.
  /// 매핑되지 않은 경로는 null 반환 (로깅 skip).
  static String? normalize(String path) {
    // 쿼리 스트링 제거
    final cleaned = path.split('?').first;

    // 정확 매치
    const exact = <String, String>{
      '/': 'splash',
      '/onboarding': 'onboarding',
      '/login': 'login',
      '/auth/email/login': 'email_login',
      '/auth/email/signup': 'email_signup',
      '/auth/email/reset': 'email_password_reset',
      '/phone-verification': 'phone_verification',
      '/setup/profile': 'setup_profile',
      '/setup/font-size': 'setup_font_size',
      '/setup/sport-profile': 'setup_sport_profile',
      '/setup/location': 'setup_location',
      '/home': 'home',
      '/home/quick-match': 'quick_match',
      '/matches': 'match_list',
      '/matches/create': 'match_request_create',
      '/matches/requests': 'match_request_list',
      '/chats': 'chat_list',
      '/map': 'map',
      '/map/my-ranking': 'my_ranking',
      '/profile': 'profile',
      '/profile/edit': 'profile_edit',
      '/profile/sports': 'sports_profile',
      '/profile/notifications': 'notification_list',
      '/profile/settings': 'settings',
      '/profile/settings/notifications': 'notification_settings',
      '/profile/settings/auto-match-schedule': 'auto_match_schedule',
      '/profile/settings/blocked-users': 'blocked_users',
      '/profile/inquiry': 'inquiry',
      '/profile/secret': 'secret',
      '/teams': 'team_list',
      '/teams/create': 'team_create',
      '/teams/nearby': 'nearby_teams',
      '/notices': 'notices',
      '/disputes': 'disputes',
      '/disputes/create': 'dispute_create',
      '/open-rooms': 'open_rooms',
      '/open-rooms/create': 'open_room_create',
    };
    if (exact.containsKey(cleaned)) return exact[cleaned];

    // 패턴 매치 — 동적 파라미터 포함 라우트
    final patterns = <RegExp, String>{
      RegExp(r'^/matches/[^/]+/accept$'): 'match_accept',
      RegExp(r'^/matches/[^/]+$'): 'match_detail',
      RegExp(r'^/chats/[^/]+$'): 'chat_room',
      RegExp(r'^/map/ranking/[^/]+$'): 'pin_ranking',
      RegExp(r'^/pins/[^/]+/board$'): 'pin_board',
      RegExp(r'^/pins/[^/]+/posts/create$'): 'post_create',
      RegExp(r'^/pins/[^/]+/posts/[^/]+$'): 'post_detail',
      RegExp(r'^/teams/[^/]+/match/request$'): 'team_match_request_create',
      RegExp(r'^/teams/[^/]+/matches$'): 'team_match_list',
      RegExp(r'^/teams/[^/]+/manage$'): 'team_manage',
      RegExp(r'^/teams/[^/]+/board/write$'): 'team_post_create',
      RegExp(r'^/teams/[^/]+/board/[^/]+$'): 'team_post_detail',
      RegExp(r'^/teams/[^/]+/board$'): 'team_board',
      RegExp(r'^/teams/[^/]+$'): 'team_detail',
      RegExp(r'^/team-matches/[^/]+$'): 'team_match_detail',
      RegExp(r'^/team-chats/[^/]+$'): 'team_chat_room',
      RegExp(r'^/games/[^/]+/result$'): 'game_result_input',
      RegExp(r'^/games/[^/]+/score-result$'): 'score_result',
      RegExp(r'^/notices/[^/]+$'): 'notice_detail',
      RegExp(r'^/open-rooms/[^/]+/chat$'): 'open_room_chat',
      RegExp(r'^/open-rooms/[^/]+/manner-ratings$'): 'open_room_manner',
      RegExp(r'^/open-rooms/[^/]+$'): 'open_room_detail',
    };
    for (final entry in patterns.entries) {
      if (entry.key.hasMatch(cleaned)) return entry.value;
    }
    return null;
  }

  /// 라우트 변경 시 호출. 중복 호출은 무시.
  Future<void> logRoute(String routePath) async {
    final screen = normalize(routePath);
    if (screen == null) return;
    if (screen == _lastScreen) return;
    final referrer = _lastScreen;
    _lastScreen = screen;

    await _ensureMeta();

    try {
      await ApiClient.instance.post(
        '/screen-views',
        body: {
          'screen': screen,
          'route': routePath,
          if (referrer != null) 'referrer': referrer,
          'sessionId': _sessionId,
          'platform': _platform,
          if (_appVersion != null) 'appVersion': _appVersion,
        },
      );
    } catch (_) {
      // fire-and-forget — 실패 무시
    }
  }

  /// 라우트 전이가 아닌 명시적 화면 이벤트(완료/이탈 등)를 기록한다. fire-and-forget.
  /// 예) 홈그라운드 설정 완료 'setup_location_done' / 미설정 이탈 'setup_location_abandoned'.
  /// screen_view_logs 에 별도 screen_name 으로 적재되어 진입(setup_location) 대비 깔때기 분석에 쓰인다.
  Future<void> logEvent(String screenName, {String route = ''}) async {
    await _ensureMeta();
    try {
      await ApiClient.instance.post(
        '/screen-views',
        body: {
          'screen': screenName,
          'route': route.isEmpty ? screenName : route,
          'sessionId': _sessionId,
          'platform': _platform,
          if (_appVersion != null) 'appVersion': _appVersion,
        },
      );
    } catch (_) {
      // fire-and-forget — 실패 무시
    }
  }
}
