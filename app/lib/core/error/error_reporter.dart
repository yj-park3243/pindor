import 'dart:io';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../../config/app_config.dart';
import '../storage/secure_storage.dart';

/// 앱 에러 리포터 싱글톤
/// - 에러를 서버로 즉시 전송
/// - 5분 내 동일 에러 중복 전송 방지
/// - 에러 리포팅 자체가 추가 에러를 내지 않도록 모든 곳에 try-catch
class ErrorReporter {
  ErrorReporter._();

  static final ErrorReporter _instance = ErrorReporter._();
  static ErrorReporter get instance => _instance;

  // 중복 전송 방지: errorKey → 마지막 전송 시각
  final Map<String, DateTime> _recentErrors = {};
  static const Duration _deduplicateWindow = Duration(minutes: 5);
  static const int _maxDeduplicateEntries = 200;

  // 정상 흐름이지만 uncaught error로 잡혀 노이즈가 되는 메시지들 — 서버 전송 제외
  static const List<String> _ignoredMessageSubstrings = [
    'no_refresh_token',
    'SignInWithAppleAuthorizationException',
    'sign_in_canceled',
    'PlatformException(sign_in_canceled',
    'kCLErrorDomain error 0', // 위치 권한 일시 실패 (iOS)
    // PlatformView 재생성: 지도/네이티브 뷰가 hot reload나 빠른 재진입에서 발생.
    // release 모드에선 자동 복구되며 사용자 영향 없음.
    'PlatformException(recreating_view',
    // Android Hybrid Composition: NaverMap/WebView 등이 한 프레임 0×0으로 layout될 때
    // VirtualDisplay.resize가 IllegalArgumentException 발생. 다음 frame에 자동 복구.
    'width, height, and densityDpi must be greater than 0',
    // SingleChildScrollView/Flex 내부의 일시적 layout assertion (release에선 swallow).
    // 화면에 영향 없는 노이즈가 다수 — 사용자 영향 발생 시 별도 신호로 잡힘.
    "Failed assertion: line 2251 pos 12: 'hasSize'",
    'Cannot hit test a render box with no size',
    "'!semantics.parentDataDirty'",
    "'!childSemantics.renderObject._needsLayout'",
    'Leading widget consumes the entire tile width',
    // 사용자에게 토스트로 이미 표시된 API 에러 (DioException은 ApiClient에서 별도 처리).
    'DioException [bad response]',
    // 비 http(s) deep link (kakao OAuth 콜백, Facebook al_applink_data 등)가
    // GoRouter 로 전파될 때 발생. Android 측에서 intent.data 를 비워 차단하지만,
    // 그 외 경로로 새는 경우를 대비한 안전망.
    'Origin is only applicable to schemes http and https',
    'Origin is only applicable schemes http and https',
  ];

  late final Dio _dio;
  String? _appVersion;
  String? _buildNumber;

  void initialize() {
    try {
      _dio = Dio(BaseOptions(
        baseUrl: AppConfig.apiBaseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 10),
        sendTimeout: const Duration(seconds: 10),
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
      ));
      // package_info는 비동기라 reportError마다 호출하면 비용 큼 — 한 번만 캐시
      PackageInfo.fromPlatform().then((info) {
        _appVersion = info.version;
        _buildNumber = info.buildNumber;
      }).catchError((_) {});
    } catch (e) {
      debugPrint('[ErrorReporter] initialize failed: $e');
    }
  }

  /// 에러를 서버로 전송
  /// [error] — 발생한 에러 객체
  /// [stackTrace] — 스택 트레이스 (nullable)
  /// [screenName] — 에러가 발생한 화면 이름 (nullable)
  Future<void> reportError(
    dynamic error,
    StackTrace? stackTrace, {
    String? screenName,
  }) async {
    try {
      final errorMessage = _extractMessage(error);
      final stackTraceStr = stackTrace?.toString();

      // 노이즈 필터링 — 정상 흐름에서 발생하는 에러는 서버에 전송하지 않음
      for (final pattern in _ignoredMessageSubstrings) {
        if (errorMessage.contains(pattern)) {
          debugPrint('[ErrorReporter] ignored noise: $pattern');
          return;
        }
      }

      // 중복 에러 체크 (5분 내 동일 에러 스킵)
      final dedupeKey = _makeDedupeKey(errorMessage, screenName);
      if (_isDuplicate(dedupeKey)) {
        return;
      }
      _recordSent(dedupeKey);

      final deviceInfo = _collectDeviceInfo();

      final body = <String, dynamic>{
        'errorMessage': errorMessage,
        if (stackTraceStr != null && stackTraceStr.isNotEmpty)
          'stackTrace': stackTraceStr.length > 20000
              ? stackTraceStr.substring(0, 20000)
              : stackTraceStr,
        'deviceInfo': deviceInfo,
        if (screenName != null && screenName.isNotEmpty) 'screenName': screenName,
      };

      // 토큰이 있으면 Authorization 헤더 첨부 (선택적 인증)
      final options = await _buildRequestOptions();

      await _dio.post('/error-logs', data: body, options: options);
    } catch (e) {
      // 에러 리포팅 실패는 조용히 무시 — 앱 동작에 영향 없음
      debugPrint('[ErrorReporter] Failed to report error: $e');
    }
  }

  // ─── 내부 헬퍼 ────────────────────────────────────────────────────────────

  String _extractMessage(dynamic error) {
    try {
      if (error == null) return 'Unknown error';
      final msg = error.toString();
      // 너무 길면 자름
      return msg.length > 5000 ? msg.substring(0, 5000) : msg;
    } catch (_) {
      return 'Unknown error';
    }
  }

  String _makeDedupeKey(String errorMessage, String? screenName) {
    // 첫 200자 + 화면명으로 키 생성
    final prefix = errorMessage.length > 200
        ? errorMessage.substring(0, 200)
        : errorMessage;
    return '${screenName ?? ''}::$prefix';
  }

  bool _isDuplicate(String key) {
    try {
      final lastSent = _recentErrors[key];
      if (lastSent == null) return false;
      return DateTime.now().difference(lastSent) < _deduplicateWindow;
    } catch (_) {
      return false;
    }
  }

  void _recordSent(String key) {
    try {
      // 항목 수 제한 (메모리 누수 방지)
      if (_recentErrors.length >= _maxDeduplicateEntries) {
        final oldest = _recentErrors.entries
            .reduce((a, b) => a.value.isBefore(b.value) ? a : b);
        _recentErrors.remove(oldest.key);
      }
      _recentErrors[key] = DateTime.now();
    } catch (_) {
      // 무시
    }
  }

  Map<String, dynamic> _collectDeviceInfo() {
    try {
      return {
        'os': Platform.operatingSystem,
        'osVersion': Platform.operatingSystemVersion,
        if (_appVersion != null) 'appVersion': _appVersion,
        if (_buildNumber != null) 'buildNumber': _buildNumber,
        'isDebug': kDebugMode,
      };
    } catch (_) {
      return {};
    }
  }

  Future<Options?> _buildRequestOptions() async {
    try {
      final token = await SecureStorage.instance.getAccessToken();
      if (token == null) return null;
      return Options(headers: {'Authorization': 'Bearer $token'});
    } catch (_) {
      return null;
    }
  }
}
