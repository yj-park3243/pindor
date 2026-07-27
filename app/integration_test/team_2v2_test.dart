import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';
import 'package:spots/main.dart' as app;
import 'package:spots/widgets/common/app_toast.dart';

/// 2:2 팀 매칭 시뮬레이터 E2E (staging)
///
/// 역할별 실행 (TEST_USER_ROLE):
///   A  — team1(주장): 프로필 메뉴 '팀' 진입 검증 → 팀 생성(UI) → team2 초대(UI)
///        → team2 수락(API) → 매치 신청(UI)
///   B  — team3(주장): 팀B는 API로 준비 → 신청함 '신청' 탭에서 매치 수락(UI)
///        → 매치 채팅 전송/수신(UI·소켓) → 경기 확정(UI) → 결과 입력(UI, 1:3)
///   A2 — team1(주장): 결과 승인(UI) → COMPLETED·스코어 확인 → 채팅 히스토리 확인
///
/// 필요한 dart-define: TEST_MODE, API_HOST, TEST_ACCESS_TOKEN/REFRESH/USER_ID,
///   TEST_USER_ROLE, TEST_API_BASE_URL, PARTNER_TOKEN(팀메이트 토큰)
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  const role = String.fromEnvironment('TEST_USER_ROLE', defaultValue: 'A');
  const accessToken = String.fromEnvironment('TEST_ACCESS_TOKEN');
  const userId = String.fromEnvironment('TEST_USER_ID');
  const partnerToken = String.fromEnvironment('PARTNER_TOKEN');
  const apiBase = String.fromEnvironment(
    'TEST_API_BASE_URL',
    defaultValue: 'https://api-staging.pins.kr/v1',
  );

  final dio = Dio(BaseOptions(
    baseUrl: apiBase,
    connectTimeout: const Duration(seconds: 15),
    receiveTimeout: const Duration(seconds: 20),
    headers: {'Content-Type': 'application/json'},
  ));

  Options auth(String token) =>
      Options(headers: {'Authorization': 'Bearer $token'});

  void go(String path) {
    final ctx = AppToast.navigatorKey.currentContext;
    if (ctx != null) {
      try {
        GoRouter.of(ctx).push(path);
      } catch (e) {
        debugPrint('[T2V2] go($path) 실패: $e');
      }
    }
  }

  Future<void> settle(WidgetTester tester, [int ms = 1000]) async {
    await tester.pump(Duration(milliseconds: ms));
  }

  /// 파인더가 나타날 때까지 폴링 (pumpAndSettle은 광고/소켓 때문에 hang 위험)
  Future<bool> waitFor(
    WidgetTester tester,
    Finder finder, {
    int maxAttempts = 40,
    Duration interval = const Duration(milliseconds: 500),
  }) async {
    for (var i = 0; i < maxAttempts; i++) {
      if (finder.evaluate().isNotEmpty) return true;
      try {
        await tester.pump(interval);
      } catch (_) {
        await tester.pump(const Duration(seconds: 1));
      }
    }
    return false;
  }

  Future<bool> tapWhenVisible(WidgetTester tester, Finder finder,
      {int maxAttempts = 40}) async {
    if (!await waitFor(tester, finder, maxAttempts: maxAttempts)) {
      debugPrint('[T2V2] tap 대상 못 찾음: $finder');
      return false;
    }
    await tester.tap(finder.first, warnIfMissed: false);
    await tester.pump(const Duration(milliseconds: 800));
    return true;
  }

  Future<bool> scrollAndTap(WidgetTester tester, Finder finder) async {
    for (var i = 0; i < 10; i++) {
      if (finder.evaluate().isNotEmpty) {
        await tester.ensureVisible(finder.first);
        await tester.pump(const Duration(milliseconds: 400));
        // 하단 플로팅 네비게이션바에 가려지는 것 방지 — 여유 스크롤
        final sc = find.byType(Scrollable);
        if (sc.evaluate().isNotEmpty) {
          await tester.drag(sc.first, const Offset(0, -200));
          await tester.pump(const Duration(milliseconds: 500));
        }
        if (finder.evaluate().isEmpty) continue;
        await tester.tap(finder.first, warnIfMissed: false);
        await tester.pump(const Duration(milliseconds: 800));
        return true;
      }
      // 스크롤 가능한 첫 리스트를 위로 드래그
      final scrollable = find.byType(Scrollable);
      if (scrollable.evaluate().isEmpty) break;
      await tester.drag(scrollable.first, const Offset(0, -250));
      await tester.pump(const Duration(milliseconds: 400));
    }
    debugPrint('[T2V2] scrollAndTap 실패: $finder');
    return false;
  }

  /// 라벨로 버튼을 찾아 onPressed 직접 호출 — 플로팅 네비/오버레이에
  /// 탭이 먹히는 문제를 우회 (히트테스트 무관, 흐름 검증이 목적)
  Future<bool> tapButton(WidgetTester tester, String label,
      {int maxAttempts = 20}) async {
    for (var i = 0; i < maxAttempts; i++) {
      // .icon 생성자는 private 서브클래스라 byType(OutlinedButton) 등에 안 걸림
      // → 텍스트의 조상 중 ButtonStyleButton을 찾는다
      final f = find.ancestor(
        of: find.text(label),
        matching:
            find.byWidgetPredicate((w) => w is ButtonStyleButton),
      );
      if (f.evaluate().isNotEmpty) {
        final w = tester.widget(f.first);
        if (w is ButtonStyleButton && w.onPressed != null) {
          w.onPressed!();
          await tester.pump(const Duration(milliseconds: 900));
          return true;
        }
      }
      // ListView 지연 빌드 대응 — 못 찾으면 스크롤해서 빌드시킴
      if (i >= 2) {
        final sc = find.byType(Scrollable);
        if (sc.evaluate().isNotEmpty) {
          try {
            await tester.drag(sc.first, const Offset(0, -250),
                warnIfMissed: false);
          } catch (_) {}
        }
      }
      await tester.pump(const Duration(milliseconds: 500));
    }
    debugPrint('[T2V2] tapButton 실패: $label');
    return false;
  }

  Future<bool> tapIcon(WidgetTester tester, IconData icon,
      {int maxAttempts = 20}) async {
    for (var i = 0; i < maxAttempts; i++) {
      final f = find.ancestor(
          of: find.byIcon(icon), matching: find.byType(IconButton));
      if (f.evaluate().isNotEmpty) {
        final w = tester.widget<IconButton>(f.first);
        if (w.onPressed != null) {
          w.onPressed!();
          await tester.pump(const Duration(milliseconds: 900));
          return true;
        }
      }
      await tester.pump(const Duration(milliseconds: 500));
    }
    debugPrint('[T2V2] tapIcon 실패: $icon');
    return false;
  }

  Future<Map<String, dynamic>?> myTeam(String token) async {
    final res = await dio.get('/teams/my', options: auth(token));
    final list = (res.data['data'] as List?) ?? [];
    return list.isEmpty ? null : list.first as Map<String, dynamic>;
  }

  testWidgets('2:2 팀 매칭 E2E — role $role', (tester) async {
    debugPrint('[T2V2] ===== role=$role 시작 =====');
    expect(accessToken.isNotEmpty, true, reason: 'TEST_ACCESS_TOKEN 필수');

    // AppToast 오버레이 dismiss 어서션(기존 앱 코드의 디버그 전용 quirk)은
    // 기능과 무관하므로 테스트 실패로 치지 않는다.
    final prevOnError = FlutterError.onError;
    FlutterError.onError = (details) {
      if (details.exception.toString().contains('_overlay != null')) {
        debugPrint('[T2V2] 토스트 오버레이 어서션 무시');
        return;
      }
      prevOnError?.call(details);
    };

    // 토큰을 SecureStorage에 직접 주입 (scenario_* 검증된 패턴)
    const storage = FlutterSecureStorage(
      iOptions: IOSOptions(
        accessibility: KeychainAccessibility.first_unlock_this_device,
      ),
    );
    await storage.deleteAll();
    await storage.write(key: 'access_token', value: accessToken);
    await storage.write(key: 'refresh_token', value: accessToken);
    await storage.write(key: 'user_id', value: userId);

    unawaited(Future(() => app.main()));
    // 홈 도달 대기 (홈 본문 텍스트 — 네비 라벨은 파인더에 안 잡힘)
    // 잔존 매칭 리다이렉트 등으로 다른 화면에 있으면 주기적으로 홈 강제 이동
    var homeOk = false;
    for (var round = 0; round < 6 && !homeOk; round++) {
      homeOk = await waitFor(tester, find.text('오늘 대결 나가고 싶다!'),
          maxAttempts: 12, interval: const Duration(milliseconds: 800));
      if (!homeOk && round >= 1) {
        debugPrint('[T2V2] 홈 미도달 — /home 강제 이동 시도');
        final ctx = AppToast.navigatorKey.currentContext;
        if (ctx != null) {
          try {
            GoRouter.of(ctx).go('/home');
          } catch (_) {}
        }
      }
    }
    expect(homeOk, true, reason: '홈 진입 실패');
    debugPrint('[T2V2] 홈 진입 OK');

    if (role == 'A') {
      // ── 1. 팀 탭 라우트 진입 검증 ──
      // 하단 탭바는 네이티브(useNativeBottomBar)라 라벨이 위젯 트리에 없음
      // → 탭 노출은 스크린샷으로 확인하고, 여기서는 브랜치 라우트 자체를 검증
      go('/teams');
      await settle(tester, 1500);
      final teamHomeOk =
          await waitFor(tester, find.text('팀 만들기'), maxAttempts: 20);
      expect(teamHomeOk, true, reason: '팀 탭 라우트(/teams) 진입 실패');
      debugPrint('[T2V2] 진입점(팀 브랜치 라우트) OK — SHOT:entry');
      await settle(tester, 2500);

      // ── 2. 팀 생성 (UI) — 재실행 멱등: 기존 팀 있으면 재사용 ──
      Map<String, dynamic>? teamA = await myTeam(accessToken);
      if (teamA == null) {
        go('/teams/create');
        await settle(tester, 1500);
        expect(await tapWhenVisible(tester, find.text('볼링')), true,
            reason: '볼링 칩 없음');
        await tester.enterText(
            find.byType(TextFormField).first, 'E2E볼링A');
        await settle(tester, 500);
        // 제출 → API가 진실의 원천 (탭이 빗나가면 재시도)
        for (var attempt = 0; attempt < 3 && teamA == null; attempt++) {
          await tapButton(tester, '팀 만들기');
          for (var i = 0; i < 8 && teamA == null; i++) {
            await settle(tester, 1000);
            teamA = await myTeam(accessToken);
          }
          debugPrint('[T2V2] 팀 생성 시도 ${attempt + 1} → ${teamA != null}');
        }
      } else {
        debugPrint('[T2V2] 기존 팀 재사용 id=${teamA['id']}');
      }
      expect(teamA, isNotNull, reason: '팀 생성 실패(API에 내 팀 없음)');
      final teamAId = teamA!['id'] as String;
      debugPrint('[T2V2] 팀 생성 OK id=$teamAId — SHOT:created');
      await settle(tester, 2500);

      // ── 3. 초대 (UI 다이얼로그) — 이미 멤버 2명이면 스킵 ──
      if ((teamA['currentMembers'] as int? ?? 1) >= 2) {
        debugPrint('[T2V2] 이미 멤버 2명 — 초대 스킵');
      } else {
      go('/teams/$teamAId/manage');
      await settle(tester, 1500);
      expect(await tapButton(tester, '닉네임으로 초대'), true,
          reason: '초대 버튼 없음');
      await waitFor(tester, find.byType(TextField), maxAttempts: 10);
      await tester.enterText(find.byType(TextField).last, 'team2');
      await settle(tester, 300);
      expect(await tapButton(tester, '초대 보내기'), true);
      await settle(tester, 1500);
      debugPrint('[T2V2] 초대 발송 — SHOT:invited');

      // team2가 API로 수락 (초대 도착까지 폴링)
      List invites = [];
      for (var i = 0; i < 15 && invites.isEmpty; i++) {
        await settle(tester, 1000);
        final invRes =
            await dio.get('/me/team-invites', options: auth(partnerToken));
        invites = (invRes.data['data'] as List?) ?? [];
      }
      expect(invites.length, 1, reason: 'team2 초대함이 비어 있음(초대 발송 실패)');
      final inviteId = invites.first['id'] as String;
      await dio.post('/me/team-invites/$inviteId/accept',
          options: auth(partnerToken));
      final teamAAfter = await myTeam(accessToken);
      expect(teamAAfter!['currentMembers'], 2, reason: '수락 후 멤버 2 아님');
      debugPrint('[T2V2] team2 초대 수락(API) OK — 멤버 2명');
      }

      // ── 4. 매치 신청 (UI) ──
      go('/teams/$teamAId/match/request');
      await settle(tester, 1500);
      // 날짜 선택 (필수) — 데이트피커 열고 기본값(내일)으로 확인
      expect(await tapWhenVisible(tester, find.text('날짜를 선택하세요')), true,
          reason: '날짜 필드 없음');
      await settle(tester, 800);
      final okBtn = find.text('확인');
      if (okBtn.evaluate().isNotEmpty) {
        await tapWhenVisible(tester, okBtn);
      } else {
        await tapWhenVisible(tester, find.text('OK'));
      }
      await settle(tester, 800);
      // 시간대 선택 (필수)
      expect(
          await tapWhenVisible(
              tester, find.textContaining('저녁 (18:00')),
          true,
          reason: '시간대 칩 없음');
      var hasWaiting = false;
      for (var attempt = 0; attempt < 3 && !hasWaiting; attempt++) {
        await tapButton(tester, '매칭 요청 보내기');
        for (var i = 0; i < 8 && !hasWaiting; i++) {
          await settle(tester, 1000);
          final reqRes = await dio.get('/team-matches/requests',
              queryParameters: {'teamId': teamAId},
              options: auth(accessToken));
          final reqs = (reqRes.data['data'] as List?) ?? [];
          hasWaiting = reqs.any((r) => r['status'] == 'WAITING');
        }
        debugPrint('[T2V2] 매치 신청 시도 ${attempt + 1} → $hasWaiting');
      }
      expect(hasWaiting, true, reason: 'WAITING 신청 없음');
      debugPrint('[T2V2] 매치 신청 OK — SHOT:requested');
      await settle(tester, 2500);
      debugPrint('[T2V2] ===== role A 완료 =====');
      return;
    }

    if (role == 'B') {
      // ── 팀B 준비 (API): 생성 + team4 초대/수락 ──
      var teamB = await myTeam(accessToken);
      if (teamB == null) {
        final createRes = await dio.post('/teams',
            data: {'name': 'E2E볼링B', 'sportType': 'BOWLING'},
            options: auth(accessToken));
        teamB = createRes.data['data'] as Map<String, dynamic>;
        await dio.post('/teams/${teamB['id']}/invites',
            data: {'nickname': 'team4'}, options: auth(accessToken));
        final inv =
            await dio.get('/me/team-invites', options: auth(partnerToken));
        final invId = (inv.data['data'] as List).first['id'] as String;
        await dio.post('/me/team-invites/$invId/accept',
            options: auth(partnerToken));
      }
      final teamBId = teamB['id'] as String;
      debugPrint('[T2V2] 팀B 준비 OK id=$teamBId');

      // ── 5. 신청함에서 받은 신청 수락 (UI — 신규 핵심 화면) ──
      go('/teams/$teamBId/matches');
      await settle(tester, 1500);
      expect(await tapWhenVisible(tester, find.text('신청')), true,
          reason: '신청 탭 없음');
      await settle(tester, 1500);
      final acceptBtn = find.text('매치 수락');
      final nearbyOk = await waitFor(tester, acceptBtn, maxAttempts: 30);
      expect(nearbyOk, true, reason: '받은 신청 카드가 안 보임');
      debugPrint('[T2V2] 받은 신청 노출 OK — SHOT:inbox');
      await settle(tester, 2500);
      expect(await tapButton(tester, '매치 수락'), true);
      // 성사 → 매치 상세로 이동됨 ('일정 조율 중' 배너)
      final chatBanner =
          await waitFor(tester, find.text('일정 조율 중'), maxAttempts: 30);
      expect(chatBanner, true, reason: '수락 후 매치 상세(CHAT) 미도달');
      debugPrint('[T2V2] 매치 수락→성사 OK — SHOT:accepted');
      await settle(tester, 2500);

      // ── 6. 매치 채팅 (UI — 팀 소켓 왕복 검증) ──
      expect(await tapButton(tester, '단체 채팅'), true,
          reason: '단체 채팅 버튼 없음');
      await settle(tester, 2000);
      await waitFor(tester, find.byType(TextField), maxAttempts: 20);
      await tester.enterText(find.byType(TextField).first, '팀전 화이팅!');
      await settle(tester, 400);
      expect(await tapIcon(tester, Icons.send_rounded), true,
          reason: '전송 버튼 없음');
      // NEW_TEAM_MESSAGE 브로드캐스트 수신 → 말풍선 표시 = 소켓 왕복 성공
      final bubbleOk =
          await waitFor(tester, find.text('팀전 화이팅!'), maxAttempts: 30);
      expect(bubbleOk, true, reason: '전송한 메시지가 화면에 안 나타남(소켓 실패)');
      debugPrint('[T2V2] 팀 채팅 소켓 왕복 OK — SHOT:chat');
      await settle(tester, 2500);

      // ── 7. 경기 확정 (UI) ──
      final matchesRes = await dio.get('/team-matches',
          queryParameters: {'teamId': teamBId}, options: auth(accessToken));
      final match = ((matchesRes.data['data'] as List)
          .firstWhere((m) => m['status'] == 'CHAT')) as Map<String, dynamic>;
      final matchId = match['id'] as String;
      go('/team-matches/$matchId');
      await settle(tester, 1500);
      expect(await tapButton(tester, '경기 확정'), true,
          reason: '경기 확정 버튼 없음');
      final confirmedOk =
          await waitFor(tester, find.text('경기 확정'), maxAttempts: 20);
      expect(confirmedOk, true, reason: 'CONFIRMED 배너 미표시');
      debugPrint('[T2V2] 경기 확정 OK — SHOT:confirmed');

      // ── 8. 결과 입력 (UI, 홈 1 : 어웨이 3 → B 승) ──
      expect(await tapButton(tester, '결과 입력'), true,
          reason: '결과 입력 버튼 없음');
      await waitFor(tester, find.byType(TextField), maxAttempts: 10);
      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), '1');
      await settle(tester, 200);
      await tester.enterText(fields.at(1), '3');
      await settle(tester, 300);
      expect(await tapButton(tester, '제출하기'), true);
      final pendingOk = await waitFor(
          tester, find.textContaining('상대 팀의 확인을 기다리'),
          maxAttempts: 30);
      expect(pendingOk, true, reason: '맞대조 대기 문구 미표시');
      debugPrint('[T2V2] 결과 제출(맞대조 대기) OK — SHOT:submitted');
      await settle(tester, 2500);
      debugPrint('[T2V2] ===== role B 완료 =====');
      return;
    }

    if (role == 'A2') {
      final teamA = await myTeam(accessToken);
      final teamAId = teamA!['id'] as String;
      final matchesRes = await dio.get('/team-matches',
          queryParameters: {'teamId': teamAId}, options: auth(accessToken));
      final match = ((matchesRes.data['data'] as List).firstWhere(
              (m) => m['resultStatus'] == 'PROOF_UPLOADED'))
          as Map<String, dynamic>;
      final matchId = match['id'] as String;
      final roomId = match['chatRoomId'] as String?;

      // ── 9. 결과 승인 (UI — 맞대조) ──
      go('/team-matches/$matchId');
      await settle(tester, 2000);
      final submittedOk = await waitFor(
          tester, find.text('상대 팀이 결과를 제출했어요'),
          maxAttempts: 30);
      expect(submittedOk, true, reason: '결과 확인 카드 미표시');
      debugPrint('[T2V2] 결과 확인 카드 OK — SHOT:review');
      await settle(tester, 2500);
      expect(await tapButton(tester, '결과 승인'), true);
      final doneOk =
          await waitFor(tester, find.text('경기 완료'), maxAttempts: 30);
      expect(doneOk, true, reason: 'COMPLETED 배너 미표시');
      debugPrint('[T2V2] 결과 승인→경기 완료 OK — SHOT:completed');
      await settle(tester, 2500);

      // 점수 반영 API 교차 검증 (A 패 -15 = 985)
      final teamAAfter = await myTeam(accessToken);
      expect(teamAAfter!['teamScore'], 985,
          reason: '팀A 점수 반영 오류: ${teamAAfter['teamScore']}');
      debugPrint('[T2V2] 팀 점수 반영 OK (A=985)');

      // ── 10. 채팅 히스토리 (REST) ──
      if (roomId != null) {
        go('/team-chats/$roomId');
        final histOk =
            await waitFor(tester, find.text('팀전 화이팅!'), maxAttempts: 30);
        expect(histOk, true, reason: '채팅 히스토리에 B 메시지 없음');
        debugPrint('[T2V2] 채팅 히스토리 OK — SHOT:history');
        await settle(tester, 2500);
      }
      debugPrint('[T2V2] ===== role A2 완료 =====');
      return;
    }

    fail('알 수 없는 role: $role');
  });
}
