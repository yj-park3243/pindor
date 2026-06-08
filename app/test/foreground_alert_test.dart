import 'package:flutter_test/flutter_test.dart';
import 'package:spots/core/push/push_notification_service.dart';

/// 포그라운드 알림 표시 판정 단위 테스트.
/// 이번 #1 버그 회귀 차단 — 소켓 연결 중에도 매칭 알림(MATCH_*)은 억제하지 않는다.
void main() {
  test('매칭 알림(MATCH_*)은 소켓 연결돼도 항상 표시', () {
    expect(shouldShowForegroundAlert('MATCH_ACCEPTED', socketConnected: true), true);
    expect(shouldShowForegroundAlert('MATCH_PENDING_ACCEPT', socketConnected: true), true);
    expect(shouldShowForegroundAlert('MATCH_CANCELLED', socketConnected: true), true);
  });

  test('채팅 등 비매칭 알림은 소켓 연결 시 억제(표시 안 함)', () {
    expect(shouldShowForegroundAlert('CHAT_MESSAGE', socketConnected: true), false);
    expect(shouldShowForegroundAlert('SCORE_UPDATED', socketConnected: true), false);
  });

  test('소켓이 끊겼으면 모든 알림 표시', () {
    expect(shouldShowForegroundAlert('CHAT_MESSAGE', socketConnected: false), true);
    expect(shouldShowForegroundAlert('SCORE_UPDATED', socketConnected: false), true);
    expect(shouldShowForegroundAlert(null, socketConnected: false), true);
  });

  test('type이 null이고 소켓 연결이면 표시 안 함', () {
    expect(shouldShowForegroundAlert(null, socketConnected: true), false);
  });
}
