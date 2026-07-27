/**
 * MatchingService.acceptMatch / rejectMatch — "실코드" 통합 + 동시성 테스트
 *
 * 페어링 테스트(auto-match-pairing.test.ts)가 AutoMatchService 상태 훅을 직접 호출해
 * 시뮬레이션하는 것과 달리, 여기서는 MatchingService 인스턴스를 만들어 실제
 * acceptMatch/rejectMatch 트랜잭션 본체(pessimistic_write 락 · 상태 가드 · CHAT 승격 ·
 * 패널티)를 그대로 실행한다. 내가 3라운드에 걸쳐 추가한 락/가드(MATCH_ALREADY_RESPONDED,
 * 지각수락 차단, staleReject)가 실제 DB 트랜잭션에서 동작하는지, 그리고 동시 요청
 * (accept↔accept / 더블탭 / accept↔reject)에서 모순 상태가 생기지 않는지 검증한다.
 *
 * 격리: 닉네임 prefix 'msvc_' 유저 + slug 'msvc-test-pin' 전용 핀. 케이스마다 새 유저 쌍을
 *       만들고 마지막에 일괄 정리. 알림은 MockNotif 로 가로채 호출 내역만 단언한다.
 *
 * 실행(로컬 개발 DB + Redis):
 *   npx tsx tests/matching-service-integration.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { MatchingService } from '../src/modules/matching/matching.service.js';
import { User, SportsProfile } from '../src/entities/index.js';
import { ErrorCode } from '../src/shared/errors/app-error.js';
import type { INotificationService, NotificationPayload } from '../src/shared/types/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'msvc_';
const PIN_SLUG = 'msvc-test-pin';

const query = (sql: string, params?: any[]) => AppDataSource.query(sql, params);

// 알림 호출을 가로채 내역만 기록 (실제 푸시 발송 없음)
class MockNotif implements INotificationService {
  sent: NotificationPayload[] = [];
  async send(p: NotificationPayload): Promise<void> { this.sent.push(p); }
  async sendBulk(ps: NotificationPayload[]): Promise<void> { this.sent.push(...ps); }
  reset(): void { this.sent = []; }
  types(): string[] { return this.sent.map((s) => s.type); }
}

let svc: MatchingService;
let notif: MockNotif;
let idxCounter = 0;

async function ensureTestPin(): Promise<string> {
  const rows = await query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT 'msvc-test', $1, ST_GeogFromText('POINT(127.0 37.5)'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [PIN_SLUG],
  );
  if (!rows[0]) throw new Error('pins 테이블에 최소 1개 핀이 필요합니다(level 참조용).');
  return rows[0].id;
}

async function cleanup(): Promise<void> {
  const users = await query(`SELECT id FROM users WHERE nickname LIKE $1`, [NICK_PREFIX + '%']);
  if (users.length === 0) return;
  const ids = users.map((u: any) => u.id);

  const profs = await query(`SELECT id FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  const pids = profs.map((p: any) => p.id);
  const ZERO = '00000000-0000-0000-0000-000000000000';

  if (pids.length) {
    const matches = await query(
      `SELECT id, chat_room_id FROM matches
       WHERE requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[])`,
      [pids],
    );
    const mids = matches.map((m: any) => m.id);
    const crids = matches.map((m: any) => m.chat_room_id).filter(Boolean);
    if (mids.length) {
      await query(`DELETE FROM games WHERE match_id = ANY($1::uuid[])`, [mids]);
      await query(`DELETE FROM match_acceptances WHERE match_id = ANY($1::uuid[])`, [mids]);
    }
    if (crids.length) {
      await query(`DELETE FROM messages WHERE chat_room_id = ANY($1::uuid[])`, [crids]);
    }
    if (mids.length) await query(`DELETE FROM matches WHERE id = ANY($1::uuid[])`, [mids]);
    if (crids.length) await query(`DELETE FROM chat_rooms WHERE id = ANY($1::uuid[])`, [crids]);
    await query(`DELETE FROM score_histories WHERE sports_profile_id = ANY($1::uuid[])`, [pids]);
  }
  await query(`DELETE FROM match_requests WHERE requester_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM pin_activities WHERE user_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM notification_settings WHERE user_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
}

interface Waiter { userId: string; profileId: string; }

async function createWaiter(pinId: string, rating = 1000): Promise<Waiter> {
  const userRepo = AppDataSource.getRepository(User);
  const profRepo = AppDataSource.getRepository(SportsProfile);
  const nickname = `${NICK_PREFIX}${idxCounter++}`;

  const user = await userRepo.save(
    userRepo.create({
      nickname,
      status: 'ACTIVE' as any,
      isVerified: true,
      lastLoginAt: new Date(), // 7일+ 미접속 자동매칭 제외 필터 통과용
      favoritePinId: pinId,
      preferredSportType: 'GOLF',
    }) as any,
  );
  await profRepo.save(
    profRepo.create({
      userId: (user as any).id,
      sportType: 'GOLF' as any,
      displayName: nickname,
      initialScore: rating,
      currentScore: rating,
      displayScore: rating,
      glickoRating: rating,
      glickoRd: 100,
      isPlacement: false,
      tier: 'BRONZE' as any,
    } as any) as any,
  );
  const prof = await profRepo.findOne({ where: { userId: (user as any).id, sportType: 'GOLF' as any } });
  return { userId: (user as any).id, profileId: (prof as any).id };
}

// PENDING_ACCEPT Match + 양측 acceptance(accepted=null) 시드. acceptMins<0 이면 만료된 매치.
async function seedPendingMatch(
  a: Waiter,
  b: Waiter,
  opts: { auto?: boolean; acceptMins?: number } = {},
): Promise<string> {
  const auto = opts.auto ?? false;
  const expires = new Date(Date.now() + (opts.acceptMins ?? 30) * 60 * 1000);
  const m = await query(
    `INSERT INTO matches (requester_profile_id, opponent_profile_id, sport_type, status, auto_matched)
     VALUES ($1::uuid, $2::uuid, 'GOLF', 'PENDING_ACCEPT', $3) RETURNING id`,
    [a.profileId, b.profileId, auto],
  );
  const matchId = m[0].id;
  await query(
    `INSERT INTO match_acceptances (match_id, user_id, accepted, expires_at)
     VALUES ($1::uuid, $2::uuid, NULL, $3), ($1::uuid, $4::uuid, NULL, $3)`,
    [matchId, a.userId, expires, b.userId],
  );
  return matchId;
}

async function matchRow(matchId: string): Promise<{ status: string; chat_room_id: string | null }> {
  const rows = await query(`SELECT status, chat_room_id FROM matches WHERE id = $1::uuid`, [matchId]);
  return rows[0];
}
async function accOf(matchId: string, userId: string): Promise<{ accepted: boolean | null }[]> {
  return query(`SELECT accepted FROM match_acceptances WHERE match_id = $1::uuid AND user_id = $2::uuid`, [matchId, userId]);
}

// ───────────────────────── 러너 ─────────────────────────
let pass = 0, fail = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  notif.reset();
  try {
    await fn();
    console.log(c.green('✅ PASS'), ' ' + name);
    pass++;
  } catch (e: any) {
    console.log(c.red('❌ FAIL'), ' ' + name + '\n    →', e?.message ?? e);
    fail++;
  }
}
function assert(cond: any, msg: string): void {
  if (!cond) throw new Error(msg);
}
async function expectThrow(fn: () => Promise<any>, expectedCode: ErrorCode): Promise<void> {
  try {
    await fn();
  } catch (e: any) {
    assert(e?.code === expectedCode, `예상 에러(${expectedCode}) 아님: code=${e?.code} msg=${e?.message ?? e}`);
    return;
  }
  throw new Error(`throw 기대했으나 정상 반환: ${expectedCode}`);
}

async function main(): Promise<void> {
  await AppDataSource.initialize();
  notif = new MockNotif();
  svc = new MatchingService(AppDataSource, notif);
  const pinId = await ensureTestPin();

  try {
    await cleanup();

    // ── 1. 한쪽 수락 → WAITING_OPPONENT, Match 유지, 상대 미수락 ──
    await test('1. acceptMatch 한쪽 → WAITING_OPPONENT (acceptance true, Match PENDING 유지)', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      const r = await svc.acceptMatch(a.userId, m);
      assert(r.status === 'WAITING_OPPONENT', `status=${r.status}`);
      const mr = await matchRow(m);
      assert(mr.status === 'PENDING_ACCEPT' && !mr.chat_room_id, `match=${mr.status}/${mr.chat_room_id}`);
      assert((await accOf(m, a.userId))[0].accepted === true, 'a accepted=true');
      assert((await accOf(m, b.userId))[0].accepted === null, 'b accepted=null');
      assert(notif.types().includes('MATCH_WAITING_OPPONENT'), `대기 알림 누락: ${notif.types()}`);
    });

    // ── 2. 양쪽 수락 → MATCHED + CHAT + chat_room + game + 시스템 메시지 + 양측 알림 ──
    await test('2. acceptMatch 양쪽 → MATCHED + CHAT 승격 + chat_room/game/시스템메시지 생성', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      await svc.acceptMatch(a.userId, m);
      const r = await svc.acceptMatch(b.userId, m);
      assert(r.status === 'MATCHED', `status=${r.status}`);
      const mr = await matchRow(m);
      assert(mr.status === 'CHAT' && !!mr.chat_room_id, `match=${mr.status}/${mr.chat_room_id}`);
      const accs = await query(`SELECT accepted FROM match_acceptances WHERE match_id=$1::uuid`, [m]);
      assert(accs.every((x: any) => x.accepted === true), '양측 accepted=true');
      const games = await query(`SELECT id FROM games WHERE match_id=$1::uuid`, [m]);
      assert(games.length === 1, `game ${games.length}개`);
      const msgs = await query(`SELECT message_type FROM messages WHERE chat_room_id=$1::uuid`, [mr.chat_room_id]);
      assert(msgs.some((x: any) => x.message_type === 'SYSTEM'), '시스템 메시지 없음');
      assert(notif.types().filter((t) => t === 'MATCH_BOTH_ACCEPTED').length === 2, `확정 알림 2건 아님: ${notif.types()}`);
    });

    // ── 3. 이미 응답한 acceptance(거절됨) 재수락 → MATCH_ALREADY_RESPONDED ──
    await test('3. acceptMatch 이미 응답 → MATCH_ALREADY_RESPONDED', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      await query(`UPDATE match_acceptances SET accepted=false, responded_at=NOW() WHERE match_id=$1::uuid AND user_id=$2::uuid`, [m, a.userId]);
      await expectThrow(() => svc.acceptMatch(a.userId, m), ErrorCode.MATCH_ALREADY_RESPONDED);
    });

    // ── 4. 수락 시한 만료 → MATCH_ACCEPT_EXPIRED ──
    await test('4. acceptMatch 만료(expires_at 과거) → MATCH_ACCEPT_EXPIRED', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b, { acceptMins: -5 });
      await expectThrow(() => svc.acceptMatch(a.userId, m), ErrorCode.MATCH_ACCEPT_EXPIRED);
    });

    // ── 5. Match가 CANCELLED(취소/cleanup/만료 종결) → 지각수락 차단 ──
    await test('5. acceptMatch Match CANCELLED → 지각수락 차단(MATCH_ALREADY_RESPONDED)', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      await query(`UPDATE matches SET status='CANCELLED' WHERE id=$1::uuid`, [m]);
      await expectThrow(() => svc.acceptMatch(a.userId, m), ErrorCode.MATCH_ALREADY_RESPONDED);
      // acceptance 는 부활(true) 되지 않아야 함
      assert((await accOf(m, a.userId))[0].accepted === null, 'a accepted 부활 안 됨');
    });

    // ── 6. 일반 매칭 거절 → Match CANCELLED + acceptance false + rejectionCount+1 + 패널티 ──
    await test('6. rejectMatch 일반 → CANCELLED + acceptance false + 패널티 ScoreHistory', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      await svc.acceptMatch(b.userId, m); // 상대(b)는 먼저 수락
      notif.reset();
      const r = await svc.rejectMatch(a.userId, m);
      assert(r.status === 'CANCELLED', `status=${r.status}`);
      const mr = await matchRow(m);
      assert(mr.status === 'CANCELLED', `match=${mr.status}`);
      assert((await accOf(m, a.userId))[0].accepted === false, 'a accepted=false');
      const ured = await query(`SELECT rejection_count FROM users WHERE id=$1::uuid`, [a.userId]);
      assert(ured[0].rejection_count >= 1, `rejectionCount=${ured[0].rejection_count}`);
      const sh = await query(`SELECT id FROM score_histories WHERE sports_profile_id=$1::uuid`, [a.profileId]);
      assert(sh.length >= 1, '거절자 패널티 ScoreHistory 없음');
      assert(notif.types().includes('MATCH_REJECTED'), `거절 알림 누락: ${notif.types()}`);
    });

    // ── 7. [동시성] 양쪽이 동시에 accept → 정확히 1회만 CHAT 승격, chat_room 1개 ──
    await test('7. [동시성] accept↔accept 동시 → MATCHED 정확히 1, chat_room 정확히 1', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      const results = await Promise.allSettled([svc.acceptMatch(a.userId, m), svc.acceptMatch(b.userId, m)]);
      const statuses = results.map((r) => (r.status === 'fulfilled' ? (r.value as any).status : 'THROW'));
      assert(statuses.filter((s) => s === 'MATCHED').length === 1, `MATCHED 1개 아님: ${statuses}`);
      const mr = await matchRow(m);
      assert(mr.status === 'CHAT' && !!mr.chat_room_id, `match=${mr.status}/${mr.chat_room_id}`);
      const accs = await query(`SELECT accepted FROM match_acceptances WHERE match_id=$1::uuid`, [m]);
      assert(accs.every((x: any) => x.accepted === true), '양측 true');
      const games = await query(`SELECT id FROM games WHERE match_id=$1::uuid`, [m]);
      assert(games.length === 1, `game ${games.length}개 (중복 성사)`);
      const crCount = await query(`SELECT COUNT(*)::int AS n FROM chat_rooms WHERE match_id=$1::uuid`, [m]);
      assert(crCount[0].n === 1, `chat_room ${crCount[0].n}개`);
    });

    // ── 8. [동시성] 같은 유저 더블탭 accept → lost-update 없음, acceptance 정확히 1 true ──
    await test('8. [동시성] 같은 유저 더블탭 accept → acceptance true 1개, Match 모순 없음', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      await Promise.allSettled([svc.acceptMatch(a.userId, m), svc.acceptMatch(a.userId, m)]);
      const accs = await accOf(m, a.userId);
      assert(accs.length === 1 && accs[0].accepted === true, `a acceptance=${JSON.stringify(accs)}`);
      const mr = await matchRow(m); // 상대 b 미수락 → 성사 안 됨
      assert(mr.status === 'PENDING_ACCEPT' && !mr.chat_room_id, `match=${mr.status}/${mr.chat_room_id}`);
      const games = await query(`SELECT id FROM games WHERE match_id=$1::uuid`, [m]);
      assert(games.length === 0, `game ${games.length}개 (잘못 성사)`);
    });

    // ── 9. [동시성] accept↔reject 동시 → 절대 CHAT 안 됨, CANCELLED 로 수렴 ──
    await test('9. [동시성] accept↔reject 동시 → CHAT 불가, CANCELLED 수렴(거절자 false)', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      await Promise.allSettled([svc.acceptMatch(a.userId, m), svc.rejectMatch(b.userId, m)]);
      const mr = await matchRow(m);
      assert(mr.status === 'CANCELLED', `match=${mr.status} (CHAT 으로 잘못 성사)`);
      assert(!mr.chat_room_id, `chat_room 생성됨: ${mr.chat_room_id}`);
      assert((await accOf(m, b.userId))[0].accepted === false, 'b(거절자) accepted=false');
      const games = await query(`SELECT id FROM games WHERE match_id=$1::uuid`, [m]);
      assert(games.length === 0, `game ${games.length}개 (거절인데 성사)`);
    });

    // ── 10. [동시성] 양쪽 동시 reject → 양측 false, CANCELLED, 패널티 중복 없음 ──
    await test('10. [동시성] reject↔reject 동시 → CANCELLED, 더블 처리 없음', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b);
      const results = await Promise.allSettled([svc.rejectMatch(a.userId, m), svc.rejectMatch(b.userId, m)]);
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      const mr = await matchRow(m);
      assert(mr.status === 'CANCELLED', `match=${mr.status}`);
      // 한쪽이 먼저 CANCELLED 로 종결하면 다른쪽은 staleReject 가드로 throw → 최소 1건 성공
      assert(ok >= 1, `성공 0건: ${results.map((r) => r.status)}`);
      assert(!mr.chat_room_id, 'chat_room 없음');
    });

    // ── pickCandidate(즉시매칭) 범위 정책 — createMatchRequest 통합으로 tryAutoMatch 검증 ──
    // 후보 C 를 먼저 등록(풀 비어 WAITING) → 요청자 R 등록 시 tryAutoMatch 가 C 를 후보로 보고
    // effectiveRange(BASE150×RD승수 / HARD_CAP250 / 배치 PLACEMENT_CAP100) 컷을 적용한다.
    const reqMatch = (w: Waiter, over: { min?: number; max?: number } = {}) =>
      svc.createMatchRequest(w.userId, {
        sportType: 'GOLF',
        requestType: 'SCHEDULED',
        pinId,
        genderPreference: 'ANY',
        isCasual: false,
        minOpponentScore: over.min ?? 800,
        maxOpponentScore: over.max ?? 1200,
      } as any);
    const setRd = (profileId: string, rd: number, isPlacement = false) =>
      query(`UPDATE sports_profiles SET glicko_rd = $2, is_placement = $3 WHERE id = $1::uuid`, [profileId, rd, isPlacement]);
    const isMatched = async (profileId: string): Promise<boolean> => {
      const rows = await query(
        `SELECT id FROM matches WHERE requester_profile_id = $1::uuid OR opponent_profile_id = $1::uuid`,
        [profileId],
      );
      return rows.length > 0;
    };

    // ── 11. RD 안정(rd50) BASE_RANGE 150 — diff150 매칭 / diff160 미매칭 ──
    await test('11. [pickCandidate] RD안정 BASE 150 — diff150 매칭 / diff160 미매칭', async () => {
      await cleanup();
      const c1 = await createWaiter(pinId, 1150), r1 = await createWaiter(pinId, 1000);
      await setRd(r1.profileId, 50);
      await reqMatch(c1); await reqMatch(r1);
      const a = await isMatched(r1.profileId);
      await cleanup();
      const c2 = await createWaiter(pinId, 1160), r2 = await createWaiter(pinId, 1000);
      await setRd(r2.profileId, 50);
      await reqMatch(c2); await reqMatch(r2);
      const b = await isMatched(r2.profileId);
      assert(a && !b, `diff150매칭=${a}, diff160미매칭=${!b}`);
    });

    // ── 12. RD 높음(rd350) HARD_CAP 250 — diff250 매칭 / diff260 미매칭 ──
    await test('12. [pickCandidate] RD높음 HARD_CAP 250 — diff250 매칭 / diff260 미매칭', async () => {
      await cleanup();
      const c1 = await createWaiter(pinId, 1250), r1 = await createWaiter(pinId, 1000);
      await setRd(r1.profileId, 350);
      await reqMatch(c1, { min: 100, max: 3000 }); await reqMatch(r1, { min: 100, max: 3000 });
      const a = await isMatched(r1.profileId);
      await cleanup();
      const c2 = await createWaiter(pinId, 1260), r2 = await createWaiter(pinId, 1000);
      await setRd(r2.profileId, 350);
      await reqMatch(c2, { min: 100, max: 3000 }); await reqMatch(r2, { min: 100, max: 3000 });
      const b = await isMatched(r2.profileId);
      assert(a && !b, `diff250매칭=${a}, diff260미매칭=${!b}`);
    });

    // ── 13. 배치단계 PLACEMENT_CAP 100 — diff100 매칭 / diff120 미매칭(RD 높아도 캡) ──
    await test('13. [pickCandidate] 배치단계 PLACEMENT_CAP 100 — diff100 매칭 / diff120 미매칭', async () => {
      await cleanup();
      const c1 = await createWaiter(pinId, 1100), r1 = await createWaiter(pinId, 1000);
      await setRd(r1.profileId, 350, true);
      await reqMatch(c1, { min: 100, max: 3000 }); await reqMatch(r1, { min: 100, max: 3000 });
      const a = await isMatched(r1.profileId);
      await cleanup();
      const c2 = await createWaiter(pinId, 1120), r2 = await createWaiter(pinId, 1000);
      await setRd(r2.profileId, 350, true);
      await reqMatch(c2, { min: 100, max: 3000 }); await reqMatch(r2, { min: 100, max: 3000 });
      const b = await isMatched(r2.profileId);
      assert(a && !b, `diff100매칭=${a}, diff120미매칭=${!b}`);
    });

    // ── 14. DTO 점수범위 밖 후보 제외 — 범위 내=매칭 / 범위 밖=미매칭 ──
    await test('14. [pickCandidate] DTO 점수범위 — 범위 내 후보 매칭 / 범위 밖 후보 제외', async () => {
      await cleanup();
      const c1 = await createWaiter(pinId, 1005), r1 = await createWaiter(pinId, 1000);
      await setRd(r1.profileId, 50);
      await reqMatch(c1, { min: 990, max: 1010 }); await reqMatch(r1, { min: 990, max: 1010 });
      const a = await isMatched(r1.profileId);
      await cleanup();
      const c2 = await createWaiter(pinId, 1150), r2 = await createWaiter(pinId, 1000);
      await setRd(r2.profileId, 50);
      await reqMatch(c2, { min: 990, max: 1010 }); await reqMatch(r2, { min: 990, max: 1010 });
      const b = await isMatched(r2.profileId);
      assert(a && !b, `범위내매칭=${a}, 범위밖미매칭=${!b}`);
    });

    // ── 15. rejectMatch 자동매칭(autoMatched) 분기 — 무패널티 CANCELLED (일반매칭 -5점과 대비) ──
    await test('15. rejectMatch 자동매칭 분기 → CANCELLED + 무패널티(ScoreHistory 0·rejectionCount 0)', async () => {
      const a = await createWaiter(pinId), b = await createWaiter(pinId);
      const m = await seedPendingMatch(a, b, { auto: true }); // autoMatched=true
      await svc.acceptMatch(b.userId, m); // 후보 b 수락
      notif.reset();
      const r = await svc.rejectMatch(a.userId, m); // 요청자 a 거절
      assert(r.status === 'CANCELLED', `status=${r.status}`);
      assert((await matchRow(m)).status === 'CANCELLED', 'match CANCELLED');
      assert((await accOf(m, a.userId))[0].accepted === false, 'a accepted=false');
      // 자동매칭 거절은 점수 패널티/쿨다운 카운트 없음
      const sh = await query(`SELECT id FROM score_histories WHERE sports_profile_id = $1::uuid`, [a.profileId]);
      assert(sh.length === 0, `자동매칭 거절 무패널티인데 ScoreHistory ${sh.length}건`);
      const u = await query(`SELECT rejection_count FROM users WHERE id = $1::uuid`, [a.userId]);
      assert((u[0].rejection_count ?? 0) === 0, `rejectionCount=${u[0].rejection_count} (자동매칭은 0이어야)`);
    });

    console.log(c.bold(`\n총 ${pass + fail}개 케이스: ${pass} PASS / ${fail} FAIL`));
  } finally {
    await cleanup();
    await AppDataSource.destroy();
  }
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
