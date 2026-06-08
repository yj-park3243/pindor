import 'package:flutter_test/flutter_test.dart';
import 'package:spots/core/push/local_notification_service.dart';

/// 알림 타입 → Android 채널 매핑 단위 테스트.
/// 서버 push-helpers.getAndroidChannel 과 동일 규칙이어야 한다 (#3 채널 불일치 버그 회귀 차단).
void main() {
  test('매칭 수락/리마인더 → match_urgent', () {
    expect(channelIdForType('MATCH_PENDING_ACCEPT'), 'match_urgent');
    expect(channelIdForType('MATCH_ACCEPT_REMINDER'), 'match_urgent');
  });

  test('채팅 → chat_messages', () {
    expect(channelIdForType('CHAT_MESSAGE'), 'chat_messages');
    expect(channelIdForType('CHAT_IMAGE'), 'chat_messages');
    expect(channelIdForType('CHAT_LOCATION'), 'chat_messages');
  });

  test('기타 매칭/핀매칭 → match_alerts', () {
    expect(channelIdForType('MATCH_ACCEPTED'), 'match_alerts');
    expect(channelIdForType('MATCH_CANCELLED'), 'match_alerts');
    expect(channelIdForType('MATCH_ACCEPT_TIMEOUT'), 'match_alerts');
    expect(channelIdForType('PIN_MATCH_REQUEST'), 'match_alerts');
  });

  test('그 외 → general', () {
    expect(channelIdForType('SCORE_UPDATED'), 'general');
    expect(channelIdForType('COMMUNITY_REPLY'), 'general');
    expect(channelIdForType('TIER_CHANGED'), 'general');
    expect(channelIdForType(null), 'general');
  });
}
