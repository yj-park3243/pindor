import 'package:shared_preferences/shared_preferences.dart';

/// 마지막으로 사용한 로그인 수단을 SharedPreferences 에 저장/조회한다.
/// 로그인 화면에서 "최근 로그인" 배지를 어느 버튼에 붙일지 판단하는 데 쓴다.
class LastLoginStore {
  LastLoginStore._();

  static const apple = 'apple';
  static const google = 'google';
  static const kakao = 'kakao';
  static const naver = 'naver';
  static const email = 'email';

  static const _prefsKey = 'last_login_method';

  /// 로그인 성공 시 호출 — 사용한 수단을 저장한다.
  static Future<void> save(String method) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_prefsKey, method);
  }

  /// 마지막 로그인 수단을 반환한다. 기록이 없으면 null.
  static Future<String?> read() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_prefsKey);
  }
}
