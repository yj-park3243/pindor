import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// 호스트가 순서를 제어하는 범용 remote-control 플로우.
///
/// 디바이스(역할 A/B/C/D)는 코디네이션 서버(127.0.0.1:9998)를 폴링하여
/// 다음 명령을 받고, 해당 UI 동작을 실제로 수행한 뒤 완료를 보고한다.
/// 이 단일 플로우로 8개 매칭 시나리오 전부를 커버한다 (시나리오 로직은 호스트 bash).
///
/// 지원 명령:
///   REQUEST       quick-match 진입 → 매칭 요청 버튼 tap
///   ACCEPT        매칭 수락 화면 등장 대기 → 수락 tap
///   REJECT        매칭 수락 화면 등장 대기 → 거절 tap → "거절하기" 확인
///   MET           "우리 만났어요" tap → 다이얼로그 확인
///   RESULT_WIN    결과 입력 → WIN 선택 → 제출
///   RESULT_LOSS   결과 입력 → LOSS 선택 → 제출
///   HOME          홈으로 복귀 (시나리오 사이 리셋)
///   NAV|<path>    임의 GoRouter 경로로 이동 (설정/상세/채팅 등 정밀 캡처용)
///   SHOT          (label 스크린샷만)
///   WAIT          무동작
///   DONE          루프 종료
Future<void> runRemoteControlFlow(
  WidgetTester tester,
  IntegrationTestWidgetsFlutterBinding binding, {
  required String role,
  required String coordUrl,
  String targetSportLabel = '',
  String targetPinName = '',
}) async {
  final dio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 3),
    receiveTimeout: const Duration(seconds: 4),
    responseType: ResponseType.json,
  ));

  final tag = '[RC-$role]';
  debugPrint('$tag ===== 시작 (coord=$coordUrl) targetSport=$targetSportLabel targetPin=$targetPinName =====');

  // ── 저수준 헬퍼 ──────────────────────────────────────────────────────
  // pumpAndSettle 은 홈 화면의 주기적 폴링/애니메이션 때문에 settle 되지 않아
  // 최대 timeout(기본 10분)까지 매달릴 수 있다. real-time delay + pump 로 바운드.
  Future<void> settle({Duration d = const Duration(seconds: 1)}) async {
    await tester.runAsync(() => Future.delayed(d));
    await tester.pump();
  }

  Future<void> idle(Duration d) async {
    await tester.runAsync(() => Future.delayed(d));
    await tester.pump();
  }

  Future<Map<String, dynamic>> getJson(String path,
      Map<String, dynamic> query) async {
    Map<String, dynamic> out = {};
    await tester.runAsync(() async {
      try {
        final resp = await dio.get('$coordUrl$path', queryParameters: query);
        final data = resp.data;
        if (data is Map) out = Map<String, dynamic>.from(data);
      } catch (_) {/* 서버 일시 불가 → 빈 맵 */}
    });
    await tester.pump();
    return out;
  }

  Future<void> postCmd(String path, Map<String, dynamic> query) async {
    await tester.runAsync(() async {
      try {
        await dio.post('$coordUrl$path', queryParameters: query);
      } catch (_) {}
    });
    await tester.pump();
  }

  Future<void> shot(String name) async {
    if (name.isEmpty) return;
    await getJson('/shot', {'role': role, 'name': name});
    await idle(const Duration(milliseconds: 400));
    debugPrint('$tag 📸 $name');
  }

  Future<bool> waitForKey(String keyName,
      {Duration timeout = const Duration(seconds: 60)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      if (find.byKey(Key(keyName)).evaluate().isNotEmpty) return true;
    }
    return false;
  }

  Future<bool> waitForText(String text,
      {Duration timeout = const Duration(seconds: 30)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 400)));
      await tester.pump();
      if (find.text(text).evaluate().isNotEmpty) return true;
      for (final el in find.byType(Text).evaluate()) {
        final data = (el.widget as Text).data ?? '';
        if (data.contains(text)) return true;
      }
    }
    return false;
  }

  /// GoRouter로 이동 — 현재 화면과 무관하게 동작하도록 Scaffold/Navigator 컨텍스트 탐색
  Future<void> navigate(String path, {bool replace = false}) async {
    await idle(const Duration(milliseconds: 300));
    BuildContext? ctx;
    // 화면 전환 중에는 Scaffold/Navigator 가 잠시 트리에서 빠질 수 있어 재시도.
    for (var attempt = 0; attempt < 12 && ctx == null; attempt++) {
      for (final finder in [find.byType(Scaffold), find.byType(Navigator)]) {
        final els = finder.evaluate();
        if (els.isNotEmpty) {
          ctx = els.first;
          break;
        }
      }
      if (ctx == null) await idle(const Duration(milliseconds: 400));
    }
    if (ctx == null) {
      debugPrint('$tag ⨯ navigate($path): 컨텍스트 없음');
      return;
    }
    if (replace) {
      // ignore: use_build_context_synchronously
      GoRouter.of(ctx).go(path);
    } else {
      // ignore: use_build_context_synchronously, unawaited_futures
      GoRouter.of(ctx).push(path);
    }
    await settle(d: const Duration(seconds: 2));
  }

  // ── 명령 핸들러 ──────────────────────────────────────────────────────
  Future<void> doRequest() async {
    // 어디에 있든 홈으로 리셋 후 quick-match 진입
    await navigate('/home', replace: true);
    await navigate('/home/quick-match');
    final ok = await waitForKey('quick_match_create_btn',
        timeout: const Duration(seconds: 15));
    if (!ok) throw StateError('quick_match_create_btn 미등장');
    // 결정성: 디바이스별 잔존 선호 대신 목표 종목/핀을 명시 선택 (없으면 기본값 유지).
    // 핀 이름은 상단 헤더(_selectedPin.name)에도 렌더되므로 칩(GestureDetector) 만 정확히 탭.
    if (targetSportLabel.isNotEmpty) {
      // 공용 종목 선택기는 아코디언 — 헤더를 눌러 펼친 뒤 그리드에서 목표 종목 탭
      final header = find.byKey(const Key('sport_selector_header'));
      if (header.evaluate().isNotEmpty) {
        await tester.tap(header.first, warnIfMissed: false);
        await settle(d: const Duration(milliseconds: 500));
      }
      // 헤더에도 선택종목 라벨이 있으므로 그리드 내부 항목만 정확히 탭
      final gridItem = find.descendant(
        of: find.byType(GridView),
        matching: find.widgetWithText(GestureDetector, targetSportLabel),
      );
      final sf = gridItem.evaluate().isNotEmpty
          ? gridItem
          : find.widgetWithText(GestureDetector, targetSportLabel);
      if (sf.evaluate().isNotEmpty) {
        try { await tester.ensureVisible(sf.first); } catch (_) {}
        await tester.tap(sf.first, warnIfMissed: false);
        await settle(d: const Duration(milliseconds: 600));
        debugPrint('$tag ✓ 종목 선택: $targetSportLabel');
      } else {
        debugPrint('$tag ⚠ 종목 미발견: $targetSportLabel');
      }
    }
    if (targetPinName.isNotEmpty) {
      final pf = find.widgetWithText(GestureDetector, targetPinName);
      if (pf.evaluate().isNotEmpty) {
        try { await tester.ensureVisible(pf.first); } catch (_) {}
        await tester.tap(pf.first, warnIfMissed: false);
        await settle(d: const Duration(milliseconds: 600));
        debugPrint('$tag ✓ 핀 선택: $targetPinName');
      } else {
        debugPrint('$tag ⚠ 핀칩 미발견: $targetPinName');
      }
    }
    await tester.tap(find.byKey(const Key('quick_match_create_btn')));
    await settle(d: const Duration(seconds: 2));
    debugPrint('$tag ✓ 매칭 요청 tap');
  }

  Future<void> doAccept(String matchId, {int dwellSec = 0}) async {
    // matchId 가 주어지면 자동 네비게이션에 의존하지 않고 직접 수락 화면 진입
    // (자동매칭 제안 AUTO_MATCH_OFFER 처럼 앱이 자동 이동하지 않는 경우 대비)
    if (matchId.isNotEmpty) await navigate('/matches/$matchId/accept');
    final ok = await waitForKey('match_accept_accept_btn',
        timeout: const Duration(seconds: 90));
    if (!ok) throw StateError('match_accept 화면 미등장 (수락 불가)');
    // 시연용: 수락 전 수락화면을 일정 시간 노출 — 자동매칭에서 '후보 먼저 → 그다음 요청자'
    // 순서가 시뮬레이터에서 눈으로 보이게 한다(서버 로직은 동일, 수락만 천천히).
    if (dwellSec > 0) {
      debugPrint('$tag ⏳ 수락화면 ${dwellSec}s 노출 후 수락');
      await settle(d: Duration(seconds: dwellSec));
    }
    await tester.tap(find.byKey(const Key('match_accept_accept_btn')));
    await settle(d: const Duration(seconds: 3));
    debugPrint('$tag ✓ 수락 tap');
  }

  Future<void> doReject(String matchId) async {
    if (matchId.isNotEmpty) await navigate('/matches/$matchId/accept');
    final ok = await waitForKey('match_accept_reject_btn',
        timeout: const Duration(seconds: 90));
    if (!ok) throw StateError('match_accept 화면 미등장 (거절 불가)');
    await tester.tap(find.byKey(const Key('match_accept_reject_btn')));
    await idle(const Duration(seconds: 1));
    // 거절 재확인 다이얼로그 "거절하기"
    final dlg = await waitForText('거절하기', timeout: const Duration(seconds: 5));
    if (!dlg) throw StateError('거절 확인 다이얼로그 미등장');
    await tester.tap(find.text('거절하기').last);
    await settle(d: const Duration(seconds: 2));
    debugPrint('$tag ✓ 거절 tap');
  }

  Future<void> doMet() async {
    final ok = await waitForKey('match_detail_confirm_met_btn',
        timeout: const Duration(seconds: 60));
    if (!ok) throw StateError('우리 만났어요 버튼 미등장');
    await tester.tap(find.byKey(const Key('match_detail_confirm_met_btn')));
    final dlg = await waitForKey('met_dialog_confirm_btn',
        timeout: const Duration(seconds: 5));
    if (!dlg) throw StateError('만났어요 확인 다이얼로그 미등장');
    await tester.tap(find.byKey(const Key('met_dialog_confirm_btn')));
    await settle(d: const Duration(seconds: 3));
    debugPrint('$tag ✓ 우리 만났어요 확인');
  }

  Future<void> doResult(String outcome) async {
    final ok = await waitForKey('match_detail_submit_result_btn',
        timeout: const Duration(seconds: 60));
    if (!ok) throw StateError('결과 입력 버튼 미등장');
    await tester.tap(find.byKey(const Key('match_detail_submit_result_btn')));
    await settle(d: const Duration(seconds: 2));
    final optKey = 'game_result_option_$outcome';
    final opt = await waitForKey(optKey, timeout: const Duration(seconds: 10));
    if (!opt) throw StateError('$optKey 미등장');
    await tester.tap(find.byKey(Key(optKey)));
    await settle();
    final sub = await waitForKey('game_result_submit_btn',
        timeout: const Duration(seconds: 5));
    if (!sub) throw StateError('결과 제출 버튼 미등장');
    await tester.tap(find.byKey(const Key('game_result_submit_btn')));
    await settle(d: const Duration(seconds: 3));
    debugPrint('$tag ✓ 결과 제출 ($outcome)');
  }

  // cmd#1 cold-start 지연 흡수 — REQUEST 와 동일 경로(navigate + waitForKey)를
  // 부작용 없이 예열한다. 시나리오 전에 1회 호출하면 실제 명령이 빨라진다.
  Future<void> doWarmup() async {
    await navigate('/home', replace: true);
    await navigate('/home/quick-match');
    await waitForKey('quick_match_create_btn', timeout: const Duration(seconds: 20));
    await navigate('/home', replace: true);
    debugPrint('$tag ✓ warmup');
  }

  // 상대가 거절한 뒤 수락 화면(match_accept)을 벗어났는지 검증.
  // 폴링 주기(~10s) + 이탈 애니메이션(1.5s)을 고려해 최대 ~25s 대기 후 판정.
  // accept/reject 버튼이 모두 사라지면 화면을 떠난 것으로 본다.
  Future<void> doCheckLeftAccept() async {
    for (var i = 0; i < 50; i++) {
      await idle(const Duration(milliseconds: 500));
      final onAccept = find.byKey(const Key('match_accept_accept_btn')).evaluate().isNotEmpty ||
          find.byKey(const Key('match_accept_reject_btn')).evaluate().isNotEmpty;
      if (!onAccept) {
        debugPrint('$tag ✓ 상대 거절 후 수락 화면 이탈 확인');
        return;
      }
    }
    throw StateError('상대 거절 후에도 수락 화면에 잔류 (버튼 미소멸)');
  }

  Future<void> execute(String rawCmd) async {
    // 'VERB' 또는 'VERB|<arg>' (예: ACCEPT|<matchId>)
    final parts = rawCmd.split('|');
    final cmd = parts.first;
    final arg = parts.length > 1 ? parts[1] : '';
    switch (cmd) {
      case 'WARMUP':
        await doWarmup();
        break;
      case 'REQUEST':
        await doRequest();
        break;
      case 'ACCEPT':
        // 'ACCEPT|<matchId>|<dwellSec>' — dwellSec 만큼 수락화면을 보여준 뒤 수락(시연용)
        await doAccept(arg,
            dwellSec: parts.length > 2 ? (int.tryParse(parts[2]) ?? 0) : 0);
        break;
      case 'REJECT':
        await doReject(arg);
        break;
      case 'MET':
        await doMet();
        break;
      case 'RESULT_WIN':
        await doResult('WIN');
        break;
      case 'RESULT_LOSS':
        await doResult('LOSS');
        break;
      case 'CHECK_LEFT_ACCEPT':
        await doCheckLeftAccept();
        break;
      case 'HOME':
        await navigate('/home', replace: true);
        break;
      case 'NAV':
        // 'NAV|<path>|<dwellSec>|<mode>' — 기본 go(replace): 스택을 안 쌓아 연속 이동에도
        // 컨텍스트가 안 깨진다. mode='push' 는 go 가 안 먹히는 ShellRoute 밖 라우트(설정/채팅)용.
        // dwellSec 만큼 더 기다린 뒤 캡처해 데이터 로딩 완료 화면을 찍는다.
        await navigate(arg, replace: !(parts.length > 3 && parts[3] == 'push'));
        if (parts.length > 2) {
          final d = int.tryParse(parts[2]) ?? 0;
          if (d > 0) await idle(Duration(seconds: d));
        }
        break;
      case 'SHOT':
      case 'WAIT':
      case 'DONE':
        break;
      default:
        debugPrint('$tag ⚠ 알 수 없는 명령: $cmd');
    }
  }

  // ── 1. 홈 도달 + 권한 팝업 닫기 ────────────────────────────────────────
  bool home = false;
  for (var i = 0; i < 40; i++) {
    await idle(const Duration(seconds: 1));
    for (final label in ['허용', '확인', '나중에', '닫기']) {
      final f = find.text(label);
      if (f.evaluate().isNotEmpty) {
        try {
          await tester.tap(f.first, warnIfMissed: false);
          await tester.pump(const Duration(milliseconds: 400));
        } catch (_) {}
      }
    }
    if (find.text('오늘 대결 나가고 싶다!').evaluate().isNotEmpty) {
      home = true;
      break;
    }
  }
  debugPrint('$tag 홈 도달: $home');
  await shot('00_home');

  // ── 2. 명령 루프 ──────────────────────────────────────────────────────
  var lastSeq = 0;
  var dones = 0;
  // 안전장치: 명령 없이 무한 폴링 방지 (최대 ~50분)
  final loopEnd = DateTime.now().add(const Duration(minutes: 50));
  while (DateTime.now().isBefore(loopEnd)) {
    final c = await getJson('/cmd', {'role': role});
    final seq = (c['seq'] as num?)?.toInt() ?? 0;
    final cmd = (c['cmd'] as String?) ?? 'WAIT';
    final label = (c['label'] as String?) ?? '';

    if (seq <= lastSeq) {
      await idle(const Duration(milliseconds: 800));
      continue;
    }

    debugPrint('$tag ▶ #$seq $cmd ${label.isNotEmpty ? "($label)" : ""}');
    var status = 'ok';
    try {
      await execute(cmd);
    } catch (e) {
      status = 'fail';
      debugPrint('$tag ⨯ #$seq $cmd 실패: $e');
    }
    if (label.isNotEmpty) await shot(label);
    await postCmd('/ack', {'role': role, 'seq': seq, 'status': status});
    lastSeq = seq;

    if (cmd == 'DONE') {
      dones++;
      break;
    }
  }

  debugPrint('$tag ===== 완료 (dones=$dones) =====');
}
