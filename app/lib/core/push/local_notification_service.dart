import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter/foundation.dart';

/// 로컬 알림 서비스 (PRD 4.10.10 Android 채널 설정 기반)
/// - Android 8.0+ 알림 채널 설정
/// - 포그라운드 알림 표시
/// - 인앱 배너 알림 연동
class LocalNotificationService {
  LocalNotificationService._();

  static final LocalNotificationService _instance =
      LocalNotificationService._();
  static LocalNotificationService get instance => _instance;

  final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();

  // 알림 탭 콜백
  void Function(String? payload)? onNotificationTap;

  // ─── Android 알림 채널 정의 (PRD 4.10.10) ───
  static const AndroidNotificationChannel matchAlertsChannel =
      AndroidNotificationChannel(
    'match_alerts',
    '매칭 알림',
    description: '매칭 성사, 요청, 수락/거절 알림',
    importance: Importance.high,
  );

  static const AndroidNotificationChannel chatMessagesChannel =
      AndroidNotificationChannel(
    'chat_messages',
    '채팅 메시지',
    description: '새 채팅 메시지 알림',
    importance: Importance.high,
  );

  static const AndroidNotificationChannel generalChannel =
      AndroidNotificationChannel(
    'general',
    '일반 알림',
    description: '점수 변동, 결과 인증, 커뮤니티 알림',
    importance: Importance.defaultImportance,
  );

  /// 매칭 수락 요청 긴급 알람 채널 — 강한 진동 패턴 + 알람음.
  /// const 불가 (vibrationPattern/sound가 런타임 객체)
  static final AndroidNotificationChannel matchUrgentChannel =
      AndroidNotificationChannel(
    'match_urgent',
    '매칭 수락 요청 (긴급)',
    description: '매칭 상대를 찾았을 때 긴급 알람으로 알려줍니다',
    importance: Importance.max,
    enableVibration: true,
    vibrationPattern: Int64List.fromList([0, 400, 200, 400, 200, 600]),
    playSound: true,
    sound: const UriAndroidNotificationSound(
      'content://settings/system/alarm_alert',
    ),
  );

  /// 초기화
  Future<void> initialize() async {
    // Android 채널 생성
    final androidPlugin = _plugin
        .resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin>();

    await androidPlugin?.createNotificationChannel(matchAlertsChannel);
    await androidPlugin?.createNotificationChannel(chatMessagesChannel);
    await androidPlugin?.createNotificationChannel(generalChannel);
    await androidPlugin?.createNotificationChannel(matchUrgentChannel);

    // 초기화 설정
    const initSettings = InitializationSettings(
      android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      iOS: DarwinInitializationSettings(
        requestAlertPermission: false,
        requestBadgePermission: false,
        requestSoundPermission: false,
      ),
    );

    await _plugin.initialize(
      initSettings,
      onDidReceiveNotificationResponse: (details) {
        onNotificationTap?.call(details.payload);
      },
    );

    debugPrint('[LocalNotification] 초기화 완료');
  }

  /// FCM 원격 메시지로부터 로컬 알림 표시
  Future<void> showFromRemoteMessage(RemoteMessage message) async {
    final notification = message.notification;
    // data-only 푸시 대비 — notification 페이로드가 없으면 data 의 title/body 로 대체
    final title = notification?.title ?? message.data['title'] as String?;
    final body = notification?.body ?? message.data['body'] as String?;
    if (title == null && body == null) return;

    final channel = _resolveChannel(message);

    await _plugin.show(
      notification?.hashCode ??
          DateTime.now().millisecondsSinceEpoch.remainder(100000),
      title,
      body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          channel.id,
          channel.name,
          channelDescription: channel.description,
          importance: channel.importance,
          priority: channel.importance == Importance.high
              ? Priority.high
              : Priority.defaultPriority,
          icon: '@mipmap/ic_launcher',
        ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentBadge: true,
          presentSound: true,
        ),
      ),
      payload: message.data['deepLink'] as String?,
    );
  }

  /// 인앱 알림 (일반 텍스트)
  Future<void> showLocalNotification({
    required String title,
    required String body,
    String? payload,
    String channelId = 'general',
  }) async {
    final channelName = channelId == 'match_alerts'
        ? '매칭 알림'
        : channelId == 'chat_messages'
            ? '채팅 메시지'
            : '일반 알림';

    await _plugin.show(
      DateTime.now().millisecondsSinceEpoch.remainder(100000),
      title,
      body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          channelId,
          channelName,
          importance: Importance.high,
          priority: Priority.high,
          icon: '@mipmap/ic_launcher',
        ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentBadge: true,
          presentSound: true,
        ),
      ),
      payload: payload,
    );
  }

  /// 알림에 적용할 채널 결정 — 서버가 지정한 channelId 우선
  /// (긴급 알람 채널 적용 여부는 서버가 사용자 설정을 보고 결정한다)
  AndroidNotificationChannel _resolveChannel(RemoteMessage message) {
    switch (message.notification?.android?.channelId) {
      case 'match_urgent':
        return matchUrgentChannel;
      case 'match_alerts':
        return matchAlertsChannel;
      case 'chat_messages':
        return chatMessagesChannel;
      case 'general':
        return generalChannel;
    }
    return _getChannelForType(message.data['type'] as String?);
  }

  /// 알림 유형에 맞는 채널 반환
  AndroidNotificationChannel _getChannelForType(String? type) {
    switch (channelIdForType(type)) {
      case 'match_urgent':
        return matchUrgentChannel;
      case 'chat_messages':
        return chatMessagesChannel;
      case 'match_alerts':
        return matchAlertsChannel;
      default:
        return generalChannel;
    }
  }

  /// 모든 알림 제거
  Future<void> cancelAll() async {
    await _plugin.cancelAll();
  }
}

/// 알림 타입 → Android 채널 id. 서버 `push-helpers.getAndroidChannel` 과 동기화한다.
/// (긴급 토글은 서버가 channelId 를 직접 내려주므로 클라이언트는 type 기준만 매핑)
String channelIdForType(String? type) {
  if (type == null) return 'general';
  if (type == 'MATCH_PENDING_ACCEPT' || type == 'MATCH_ACCEPT_REMINDER') {
    return 'match_urgent';
  }
  if (type.startsWith('CHAT_')) return 'chat_messages';
  if (type.startsWith('MATCH_') || type == 'PIN_MATCH_REQUEST') {
    return 'match_alerts';
  }
  return 'general';
}
