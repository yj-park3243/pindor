import 'package:awesome_dialog/awesome_dialog.dart';
import 'package:flutter/material.dart';

export 'package:awesome_dialog/awesome_dialog.dart' show DialogType, AnimType;

/// 앱 공통 다이얼로그 헬퍼.
///
/// awesome_dialog 를 wrap 해 일관된 UI/UX 를 제공한다.
/// 모든 확인성/알림성 다이얼로그는 가능하면 이 헬퍼를 통과시킨다.
class AppDialog {
  AppDialog._();

  /// 확인/취소 두 버튼 다이얼로그. 사용자가 확인을 누르면 `true`, 그 외(취소·뒤로·바깥 탭) `false`.
  ///
  /// 단순 텍스트가 필요하면 `title` + `desc` 만 채우고,
  /// 정보 카드 등 복잡한 콘텐츠가 필요하면 `body` 위젯을 전달한다(이 경우 title/desc 는 무시됨).
  static Future<bool> confirm(
    BuildContext context, {
    String? title,
    String? desc,
    Widget? body,
    String okLabel = '확인',
    String cancelLabel = '취소',
    DialogType type = DialogType.question,
    bool dismissOnTouchOutside = true,
    Color? okColor,
    Key? okKey,
    Key? cancelKey,
  }) async {
    var result = false;
    // okKey/cancelKey 가 주어지면 Key 를 부여한 커스텀 AnimatedButton 을 직접 주입한다.
    // (AwesomeDialog 기본 버튼은 Key 를 받지 못해 위젯/E2E 테스트에서 탭 대상을 잡지 못함)
    late final AwesomeDialog dialog;
    dialog = AwesomeDialog(
      context: context,
      dialogType: type,
      animType: AnimType.scale,
      title: title,
      desc: desc,
      body: body,
      btnOk: okKey == null
          ? null
          : AnimatedButton(
              key: okKey,
              isFixedHeight: false,
              text: okLabel,
              color: okColor ?? const Color(0xFF00CA71),
              pressEvent: () {
                result = true;
                dialog.dismiss();
              },
            ),
      btnCancel: cancelKey == null
          ? null
          : AnimatedButton(
              key: cancelKey,
              isFixedHeight: false,
              text: cancelLabel,
              color: Colors.red,
              pressEvent: () {
                result = false;
                dialog.dismiss();
              },
            ),
      btnOkText: okLabel,
      btnCancelText: cancelLabel,
      btnOkColor: okColor,
      btnOkOnPress: okKey == null ? () => result = true : null,
      btnCancelOnPress: cancelKey == null ? () => result = false : null,
      dismissOnTouchOutside: dismissOnTouchOutside,
      dismissOnBackKeyPress: true,
    );
    await dialog.show();
    return result;
  }

  /// 단일 OK 버튼 알림. 사용자가 닫으면 항상 `true` 반환 (호환용).
  static Future<bool> alert(
    BuildContext context, {
    required String title,
    required String desc,
    String okLabel = '확인',
    DialogType type = DialogType.info,
    bool dismissOnTouchOutside = true,
  }) async {
    await AwesomeDialog(
      context: context,
      dialogType: type,
      animType: AnimType.scale,
      title: title,
      desc: desc,
      btnOkText: okLabel,
      btnOkOnPress: () {},
      dismissOnTouchOutside: dismissOnTouchOutside,
      dismissOnBackKeyPress: true,
    ).show();
    return true;
  }

  /// 경고성 confirm — 빨강 강조.
  static Future<bool> warning(
    BuildContext context, {
    required String title,
    required String desc,
    String okLabel = '확인',
    String cancelLabel = '취소',
  }) {
    return confirm(
      context,
      title: title,
      desc: desc,
      okLabel: okLabel,
      cancelLabel: cancelLabel,
      type: DialogType.warning,
    );
  }

  /// 에러 알림.
  static Future<bool> error(
    BuildContext context, {
    required String title,
    required String desc,
    String okLabel = '확인',
  }) {
    return alert(
      context,
      title: title,
      desc: desc,
      okLabel: okLabel,
      type: DialogType.error,
    );
  }

  /// 성공 알림.
  static Future<bool> success(
    BuildContext context, {
    required String title,
    required String desc,
    String okLabel = '확인',
  }) {
    return alert(
      context,
      title: title,
      desc: desc,
      okLabel: okLabel,
      type: DialogType.success,
    );
  }

  /// 커스텀 body 다이얼로그 — 입력 폼 등 복잡한 UI 가 필요할 때.
  /// `result` 는 호출 측이 `Navigator.pop(ctx, value)` 로 반환할 값.
  static Future<T?> custom<T>(
    BuildContext context, {
    required Widget body,
    DialogType type = DialogType.noHeader,
    bool dismissOnTouchOutside = true,
  }) async {
    final completer = AwesomeDialog(
      context: context,
      dialogType: type,
      animType: AnimType.scale,
      body: body,
      dismissOnTouchOutside: dismissOnTouchOutside,
      dismissOnBackKeyPress: true,
    );
    final result = await completer.show();
    return result as T?;
  }
}
