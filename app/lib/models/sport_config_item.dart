/// 종목별 원격 설정 항목 (서버 `/app-version` 응답의 `sportConfig` 배열 원소).
///
/// 플랫폼·버전별 `app_versions.sport_config` (jsonb) 에서 내려오며,
/// 앱은 [visible]=true 항목만, [SportConfigItem.value] 순서대로 표시한다.
class SportConfigItem {
  /// 종목 식별값 — 변경 불가 (예: "GOLF", "BOWLING")
  final String value;

  /// 앱에 표시할 종목명 (어드민에서 커스텀 가능)
  final String label;

  /// 노출 여부 — false면 앱 종목 목록에서 숨김
  final bool visible;

  const SportConfigItem({
    required this.value,
    required this.label,
    required this.visible,
  });

  factory SportConfigItem.fromJson(Map<String, dynamic> json) {
    return SportConfigItem(
      value: json['value'] as String,
      label: json['label'] as String,
      visible: json['visible'] as bool? ?? true,
    );
  }
}
