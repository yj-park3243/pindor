import 'dart:io';
import 'dart:math';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../../config/app_config.dart';
import '../storage/secure_storage.dart';

/// 유저 funnel 이탈 분석용 활동 로깅 싱글톤
/// - 서버 `/v1/activity-logs` 로 fire-and-forget 전송 (실패해도 앱 동작에 영향 없음)
/// - device_id 는 첫 호출 시 secure storage 에 저장, 앱 삭제 전까지 동일
/// - 7일 보관 (서버 cron 이 정리)
class ActivityLogger {
  ActivityLogger._();
  static final ActivityLogger _instance = ActivityLogger._();
  static ActivityLogger get instance => _instance;

  static const _deviceIdKey = 'activity_device_id';
  static const _storage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );

  late final Dio _dio;
  String? _deviceId;
  String? _appVersion;
  String? _buildNumber;
  bool _initialized = false;

  void initialize() {
    if (_initialized) return;
    try {
      _dio = Dio(BaseOptions(
        baseUrl: AppConfig.apiBaseUrl,
        connectTimeout: const Duration(seconds: 5),
        receiveTimeout: const Duration(seconds: 5),
        sendTimeout: const Duration(seconds: 5),
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
      ));
      _initialized = true;
      PackageInfo.fromPlatform().then((info) {
        _appVersion = info.version;
        _buildNumber = info.buildNumber;
      }).catchError((_) {});
    } catch (e) {
      debugPrint('[ActivityLogger] initialize failed: $e');
    }
  }

  Future<String> _getOrCreateDeviceId() async {
    if (_deviceId != null) return _deviceId!;
    try {
      final existing = await _storage.read(key: _deviceIdKey);
      if (existing != null && existing.isNotEmpty) {
        _deviceId = existing;
        return existing;
      }
      final newId = _generateDeviceId();
      await _storage.write(key: _deviceIdKey, value: newId);
      _deviceId = newId;
      return newId;
    } catch (e) {
      // secure storage 실패 시 메모리에만 보관 (앱 재시작 시 새로 생성됨)
      _deviceId ??= _generateDeviceId();
      return _deviceId!;
    }
  }

  String _generateDeviceId() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    return bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  }

  /// 활동 이벤트 기록 — fire-and-forget
  Future<void> log(String eventType, {Map<String, dynamic>? metadata}) async {
    if (!_initialized) return;
    try {
      final deviceId = await _getOrCreateDeviceId();
      final body = <String, dynamic>{
        'deviceId': deviceId,
        'eventType': eventType,
        'metadata': {
          'platform': Platform.isIOS ? 'ios' : 'android',
          if (_appVersion != null) 'appVersion': _appVersion,
          if (_buildNumber != null) 'buildNumber': _buildNumber,
          ...?metadata,
        },
      };

      // 토큰이 있으면 첨부 → 서버에서 user_id 도 함께 기록
      final token = await SecureStorage.instance.getAccessToken();
      final options = token != null
          ? Options(headers: {'Authorization': 'Bearer $token'})
          : null;

      await _dio.post('/activity-logs', data: body, options: options);
    } catch (e) {
      debugPrint('[ActivityLogger] log failed for $eventType: $e');
    }
  }
}

/// funnel 추적용 이벤트 상수 (서버와 합의된 키)
class ActivityEvents {
  static const String appOpen = 'app_open';
  static const String loginCompleted = 'login_completed';
  static const String verificationScreenView = 'verification_screen_view';
  static const String verificationCompleted = 'verification_completed';
}
