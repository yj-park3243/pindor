/// 광고 네트워크 원격 설정 (서버 `/app-version` 응답의 `adConfig`).
///
/// 플랫폼·버전별 `app_versions.ad_config` (jsonb) 에서 내려오며,
/// 앱은 [order] 순서대로 광고를 시도하고 실패하면 다음 네트워크로 폴백한다.
class AdConfig {
  /// 노출 우선순위. 예: `['cauly', 'admob']` — 앞에서부터 시도.
  final List<String> order;

  /// Cauly 앱 코드 (플랫폼별로 서버에서 내려줌).
  final String? caulyCode;

  /// AdMob 네이티브 광고 단위 ID.
  final String? admobNativeId;

  const AdConfig({
    this.order = const [],
    this.caulyCode,
    this.admobNativeId,
  });

  factory AdConfig.fromJson(Map<String, dynamic> json) {
    final cauly = json['cauly'] as Map<String, dynamic>?;
    final admob = json['admob'] as Map<String, dynamic>?;
    return AdConfig(
      order: (json['order'] as List?)?.map((e) => e.toString()).toList() ??
          const [],
      caulyCode: cauly?['code'] as String?,
      admobNativeId: admob?['nativeId'] as String?,
    );
  }
}
