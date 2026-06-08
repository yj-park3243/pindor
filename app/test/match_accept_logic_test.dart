import 'package:flutter_test/flutter_test.dart';
import 'package:spots/screens/matching/match_accept_screen.dart';

/// 매칭 수락 화면 이탈 판정 로직 단위 테스트.
/// 이번 "수락화면 갇힘" 버그 회귀 차단 — 어떤 에러에 머물고/이탈하는지.
void main() {
  group('isAlreadyRespondedError (수락 실패 — 어느 쪽이든 목록 이동, 메시지만 다름)', () {
    test('이미 응답/취소 에러는 true (조용히 이탈)', () {
      expect(isAlreadyRespondedError('MATCH_011: already responded'), true);
      expect(isAlreadyRespondedError('이미 응답한 매칭입니다.'), true);
    });
    test('서버 에러 등은 false (사유 안내 후 이탈)', () {
      expect(isAlreadyRespondedError('서버 오류가 발생했습니다 (500)'), false);
      expect(isAlreadyRespondedError(''), false);
    });
  });

  group('isRejectCooldownError (거절 실패 — 쿨다운만 화면 유지)', () {
    test('쿨다운 에러는 true (화면 유지, 재시도 가능)', () {
      expect(isRejectCooldownError('MATCH_009'), true);
      expect(isRejectCooldownError('거절 쿨다운 중입니다. 3분 후에 다시 시도해 주세요.'), true);
    });
    test('그 외 에러는 false (갇히지 않게 목록 이동)', () {
      expect(isRejectCooldownError('서버 오류'), false);
      expect(isRejectCooldownError('MATCH_002 찾을 수 없음'), false);
      expect(isRejectCooldownError(''), false);
    });
  });
}
