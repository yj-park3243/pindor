import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/network/api_client.dart';

/// GET /v1/auto-match/targets 응답 모델
class AutoMatchTargets {
  final bool enabled;
  final List<String> pins;
  final List<String> sports;

  const AutoMatchTargets({
    required this.enabled,
    required this.pins,
    required this.sports,
  });

  factory AutoMatchTargets.fromJson(Map<String, dynamic> json) {
    return AutoMatchTargets(
      enabled: json['enabled'] as bool? ?? false,
      pins: (json['pins'] as List<dynamic>?)?.whereType<String>().toList() ?? [],
      sports: (json['sports'] as List<dynamic>?)?.whereType<String>().toList() ?? [],
    );
  }
}

/// 자동매칭 핀×종목 구독 상태 + 저장 기능을 담는 Notifier
class AutoMatchTargetsNotifier
    extends AsyncNotifier<AutoMatchTargets> {
  @override
  Future<AutoMatchTargets> build() async {
    return _fetch();
  }

  Future<AutoMatchTargets> _fetch() async {
    final response = await ApiClient.instance.get('/auto-match/targets');
    final data = response['data'] as Map<String, dynamic>;
    return AutoMatchTargets.fromJson(data);
  }

  /// PUT /v1/auto-match/targets — 핀·종목 구독 저장 후 상태 갱신
  Future<void> saveTargets(List<String> pins, List<String> sports) async {
    await ApiClient.instance.put(
      '/auto-match/targets',
      body: {'pins': pins, 'sports': sports},
    );
    // 서버 응답으로 재동기화
    state = const AsyncLoading();
    state = await AsyncValue.guard(_fetch);
  }
}

final autoMatchTargetsProvider =
    AsyncNotifierProvider<AutoMatchTargetsNotifier, AutoMatchTargets>(
  AutoMatchTargetsNotifier.new,
);
