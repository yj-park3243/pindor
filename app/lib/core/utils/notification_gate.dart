import 'package:flutter/widgets.dart';
import '../network/api_client.dart';
import '../push/push_notification_service.dart';
import 'permission_helper.dart';
import '../../widgets/common/app_toast.dart';

/// 매칭 신청·자동매칭 켜기가 서버에서 `MATCH_NO_DEVICE_TOKEN`(MATCH_012)으로
/// 막혔을 때, 알림 권한 다이얼로그를 띄우고 허용 시 FCM 토큰을 재등록해
/// 사용자가 다시 시도할 수 있게 유도한다.
class NotificationGate {
  static const String _noTokenCode = 'MATCH_012';

  /// 에러가 토큰 없음(MATCH_012)이면 권한 요청 → 허용 시 토큰 재등록까지 처리하고 true 반환.
  /// 그 외 에러면 false (호출부가 기존 에러 토스트를 띄우면 됨).
  static Future<bool> handleNoDeviceToken(
      BuildContext context, Object error) async {
    if (error is! ApiException || error.code != _noTokenCode) return false;

    // 권한 요청 (이미 거부 상태면 설정 이동 다이얼로그까지 내부에서 처리)
    final granted = await PermissionHelper.requestNotification(context);
    if (granted) {
      // 권한 허용 → FCM 토큰 재등록 후 재시도 안내
      await PushNotificationService.instance.reregisterToken();
      if (context.mounted) {
        AppToast.success('알림을 켰어요. 다시 시도해 주세요.');
      }
    }
    return true;
  }
}
