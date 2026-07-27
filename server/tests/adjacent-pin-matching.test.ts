/**
 * 인접 핀 7km 매칭 + 핀 귀속 — 통합 테스트
 *
 * 구현된 기능:
 *   1. ST_DWithin(cp.center, rp.center, MATCH_RADIUS_M) 로 7km 이내 다른 핀끼리 매칭 가능
 *   2. Match 에 requester_pin_id / opponent_pin_id 각자 핀 귀속, 대표 pin_id 는 둘 중 랜덤 선택
 *
 * 접근 방식:
 *   - matching-service-integration.test.ts 케이스 11~14 패턴 동일
 *   - createMatchRequest 를 통해 tryAutoMatch 경로를 타게 한다.
 *     (두 번째 유저가 매칭 요청하면 첫 번째 WAITING 요청을 후보로 잡음)
 *   - 닉네임 prefix 'adjpin_' + 전용 핀 slug 로 격리.
 *
 * 핀 설정:
 *   핀A: POINT(127.000 37.50)
 *   핀B: POINT(127.055 37.50) — A 와 약 4.8km (7km 이내)
 *   핀C: POINT(127.100 37.50) — A 와 약 8.8km (7km 초과)
 *
 * 실행:
 *   npx tsx tests/adjacent-pin-matching.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { MatchingService } from '../src/modules/matching/matching.service.js';
import { User, SportsProfile } from '../src/entities/index.js';
import type { INotificationService, NotificationPayload } from '../src/shared/types/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'adjpin_';
const PIN_SLUG_A = 'adjpin-test-a';
const PIN_SLUG_B = 'adjpin-test-b';
const PIN_SLUG_C = 'adjpin-test-c';

// 핀 좌표 — POINT(lng lat)
const PIN_A_LNG = 127.000;
const PIN_A_LAT = 37.50;
const PIN_B_LNG = 127.055;   // A 에서 약 4.8km
const PIN_B_LAT = 37.50;
const PIN_C_LNG = 127.100;   // A 에서 약 8.8km
const PIN_C_LAT = 37.50;

const query = (sql: string, params?: any[]) => AppDataSource.query(sql, params);

// ─── Notification mock ───
class MockNotif implements INotificationService {
  sent: NotificationPayload[] = [];
  async send(p: NotificationPayload): Promise<void> { this.sent.push(p); }
  async sendBulk(ps: NotificationPayload[]): Promise<void> { this.sent.push(...ps); }
  reset(): void { this.sent = []; }
}

let svc: MatchingService;
let notif: MockNotif;
let idxCounter = 0;

// ─── 전용 핀 생성/조회 ───
async function ensureTestPin(slug: string, lng: number, lat: number): Promise<string> {
  const rows = await query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT $1, $2, ST_GeogFromText('POINT(' || $3::text || ' ' || $4::text || ')'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE
       SET center = ST_GeogFromText('POINT(' || $3::text || ' ' || $4::text || ')')
     RETURNING id`,
    [slug, slug, lng, lat],
  );
  if (!rows[0]) throw new Error('pins 테이블에 최소 1개 핀이 필요합니다(level 참조용).');
  return rows[0].id;
}

// ─── cleanup ───
async function cleanup(): Promise<void> {
  const users = await query(`SELECT id FROM users WHERE nickname LIKE $1`, [NICK_PREFIX + '%']);
  if (users.length === 0) return;
  const ids = users.map((u: any) => u.id);

  const profs = await query(`SELECT id FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  const pids = profs.map((p: any) => p.id);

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
  await query(`DELETE FROM auto_match_offers WHERE request_id IN (SELECT id FROM match_requests WHERE requester_id = ANY($1::uuid[]))`, [ids]);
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

// 핀 접근 제약 없는 매칭 요청 (score range: 0~9999)
async function reqMatch(w: Waiter, pinId: string, opts: { min?: number; max?: number } = {}): Promise<string> {
  const lo = opts.min ?? 0;
  const hi = opts.max ?? 9999;
  // createMatchRequest 를 통해 tryAutoMatch 까지 타는 실코드 경로 사용
  // 핀 접근제약(PinsService.checkPinEligibility) 때문에 전용 핀으로만 요청하면 통과함
  const r = await query(
    `INSERT INTO match_requests
       (requester_id, sports_profile_id, pin_id, sport_type, request_type,
        min_opponent_score, max_opponent_score, gender_preference, status, is_casual, expires_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'GOLF', 'SCHEDULED',
        $4, $5, 'ANY', 'WAITING', false, NOW() + INTERVAL '90 minutes')
     RETURNING id`,
    [w.userId, w.profileId, pinId, lo, hi],
  );
  return r[0].id;
}

// WAITING match_request 가 있는 상태에서 tryAutoMatch(private) 를 직접 호출
async function callTryAutoMatch(
  requestId: string,
  requester: Waiter,
  pinId: string,
  rating: number,
): Promise<number> {
  return (svc as any).tryAutoMatch(requestId, {
    sportType: 'GOLF',
    pinId,
    minOpponentScore: 0,
    maxOpponentScore: 9999,
    requesterScore: rating,
    requesterRd: 100,
    requesterIsPlacement: false,
    requesterUserId: requester.userId,
    requesterGender: null,
    requesterBirthDate: null,
    genderPreference: 'ANY',
    isCasual: false,
  });
}

async function matchesForPair(profileId1: string, profileId2: string) {
  return query(
    `SELECT id, requester_pin_id, opponent_pin_id, pin_id
     FROM matches
     WHERE (requester_profile_id = $1::uuid AND opponent_profile_id = $2::uuid)
        OR (requester_profile_id = $2::uuid AND opponent_profile_id = $1::uuid)`,
    [profileId1, profileId2],
  );
}

// ─── 러너 ───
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

async function main(): Promise<void> {
  await AppDataSource.initialize();
  notif = new MockNotif();
  svc = new MatchingService(AppDataSource, notif);

  let pinAId = '';
  let pinBId = '';
  let pinCId = '';

  try {
    pinAId = await ensureTestPin(PIN_SLUG_A, PIN_A_LNG, PIN_A_LAT);
    pinBId = await ensureTestPin(PIN_SLUG_B, PIN_B_LNG, PIN_B_LAT);
    pinCId = await ensureTestPin(PIN_SLUG_C, PIN_C_LNG, PIN_C_LAT);

    // ── 거리 검증 — B 는 7km 미만, C 는 7km 초과임을 DB 에서 직접 확인 ──
    const distAB = await query(
      `SELECT ST_Distance(a.center, b.center) AS dist
       FROM pins a, pins b WHERE a.slug = $1 AND b.slug = $2`,
      [PIN_SLUG_A, PIN_SLUG_B],
    );
    const distAC = await query(
      `SELECT ST_Distance(a.center, b.center) AS dist
       FROM pins a, pins b WHERE a.slug = $1 AND b.slug = $2`,
      [PIN_SLUG_A, PIN_SLUG_C],
    );
    const dAB = parseFloat(distAB[0].dist);
    const dAC = parseFloat(distAC[0].dist);
    console.log(c.yellow(`[핀 거리 사전검증] A↔B=${dAB.toFixed(0)}m (기대: <7000m), A↔C=${dAC.toFixed(0)}m (기대: >7000m)`));
    assert(dAB < 7000, `핀A↔핀B 거리(${dAB.toFixed(0)}m)가 7km 이내여야 합니다`);
    assert(dAC > 7000, `핀A↔핀C 거리(${dAC.toFixed(0)}m)가 7km 초과여야 합니다`);

    await cleanup();

    // ── Case 1: 7km 이내 다른 핀 — 매칭됨 ──
    await test('1. 7km 이내 다른 핀(A↔B) — tryAutoMatch 매칭됨', async () => {
      await cleanup();
      const u1 = await createWaiter(pinAId, 1000);
      const u2 = await createWaiter(pinBId, 1000);
      // u1 이 먼저 WAITING 등록
      await reqMatch(u1, pinAId);
      // u2 가 등록 → tryAutoMatch 직접 호출 (pinB 기준으로 pinA 를 찾아야 함)
      const reqId2 = await reqMatch(u2, pinBId);
      const candidateCount = await callTryAutoMatch(reqId2, u2, pinBId, 1000);
      assert(candidateCount > 0, `후보 수(${candidateCount})가 0 — 7km 이내 매칭 실패`);
      const rows = await matchesForPair(u1.profileId, u2.profileId);
      assert(rows.length === 1, `matches 행 수(${rows.length}) — 매칭 생성 안 됨`);
    });

    // ── Case 2: 7km 초과 다른 핀 — 매칭 안 됨 ──
    await test('2. 7km 초과 다른 핀(A↔C) — tryAutoMatch 후보 0, Match 없음', async () => {
      await cleanup();
      const u3 = await createWaiter(pinAId, 1000);
      const u4 = await createWaiter(pinCId, 1000);
      await reqMatch(u3, pinAId);
      const reqId4 = await reqMatch(u4, pinCId);
      const candidateCount = await callTryAutoMatch(reqId4, u4, pinCId, 1000);
      assert(candidateCount === 0, `후보 수(${candidateCount}) — 7km 초과임에도 후보 잡힘`);
      const rows = await matchesForPair(u3.profileId, u4.profileId);
      assert(rows.length === 0, `matches 행 수(${rows.length}) — 7km 초과인데 매칭 생성됨`);
    });

    // ── Case 3: 같은 핀 — 매칭됨 (회귀) ──
    await test('3. 같은 핀(A↔A) — 매칭됨 (회귀)', async () => {
      await cleanup();
      const u5 = await createWaiter(pinAId, 1000);
      const u6 = await createWaiter(pinAId, 1000);
      await reqMatch(u5, pinAId);
      const reqId6 = await reqMatch(u6, pinAId);
      const candidateCount = await callTryAutoMatch(reqId6, u6, pinAId, 1000);
      assert(candidateCount > 0, `후보 수(${candidateCount}) — 같은 핀 매칭 실패(회귀)`);
      const rows = await matchesForPair(u5.profileId, u6.profileId);
      assert(rows.length === 1, `matches 행 수(${rows.length}) — 같은 핀 매칭 미생성(회귀)`);
    });

    // ── Case 4: 핀 귀속 — requester_pin_id / opponent_pin_id 각자 핀, pin_id 는 둘 중 하나 ──
    await test('4. 핀 귀속 — requester_pin_id / opponent_pin_id 각자 핀, pin_id 는 둘 중 하나', async () => {
      await cleanup();
      const u7 = await createWaiter(pinAId, 1000);
      const u8 = await createWaiter(pinBId, 1000);
      await reqMatch(u7, pinAId);
      const reqId8 = await reqMatch(u8, pinBId);
      const cnt = await callTryAutoMatch(reqId8, u8, pinBId, 1000);
      assert(cnt > 0, `tryAutoMatch 후보 수(${cnt}) — 매칭 자체 실패`);
      const rows = await matchesForPair(u7.profileId, u8.profileId);
      assert(rows.length === 1, `matches 행 없음`);
      const m = rows[0];
      // 요청자(u8, pinB 로 올린 쪽)의 핀이 opponent_pin_id 또는 requester_pin_id 중 하나여야 함.
      // createMatch 는 opts.pinId(= reqId8 의 pinId = pinB) 를 requesterPinId 로, candidate.pinId(= pinA) 를 opponentPinId 로 저장.
      // 단, 어느쪽이 requester/opponent 인지는 createMatch 흐름에 따라 결정됨.
      const pinIds = new Set([m.requester_pin_id, m.opponent_pin_id]);
      assert(pinIds.has(pinAId), `requester_pin_id/opponent_pin_id 중 pinA(${pinAId}) 없음. 실제: ${JSON.stringify(m)}`);
      assert(pinIds.has(pinBId), `requester_pin_id/opponent_pin_id 중 pinB(${pinBId}) 없음. 실제: ${JSON.stringify(m)}`);
      // 대표 pin_id 는 requester_pin_id 또는 opponent_pin_id 중 하나여야 함
      assert(
        m.pin_id === pinAId || m.pin_id === pinBId,
        `pin_id(${m.pin_id})가 핀A(${pinAId}) 또는 핀B(${pinBId}) 중 하나여야 함`,
      );
    });

    // ── Case 5: 점수차 회귀 — 7km 이내라도 HARD_CAP(250) 초과면 매칭 안 됨 ──
    await test('5. 점수차 회귀 — 7km 이내(A↔B)라도 점수차 HARD_CAP(250) 초과면 매칭 안 됨', async () => {
      await cleanup();
      const u9 = await createWaiter(pinAId, 1000);
      const u10 = await createWaiter(pinBId, 1300); // diff=300, HARD_CAP=250 초과
      await reqMatch(u9, pinAId, { min: 0, max: 9999 });
      const reqId10 = await reqMatch(u10, pinBId, { min: 0, max: 9999 });
      // RD 안정(100) → effectiveRange = min(150 * rdMul, 250) → diff300 > effectiveRange → 0 반환
      const candidateCount = await callTryAutoMatch(reqId10, u10, pinBId, 1300);
      assert(candidateCount === 0, `후보 수(${candidateCount}) — 점수차 300인데 매칭됨(점수 게이트 우회)`);
      const rows = await matchesForPair(u9.profileId, u10.profileId);
      assert(rows.length === 0, `matches 행 수(${rows.length}) — 점수 초과인데 매칭 생성됨`);
    });

    console.log(c.bold(`\n총 ${pass + fail}개 케이스: ${pass} PASS / ${fail} FAIL`));
  } finally {
    await cleanup();
    // 전용 핀 삭제
    for (const slug of [PIN_SLUG_A, PIN_SLUG_B, PIN_SLUG_C]) {
      await query(`DELETE FROM pins WHERE slug = $1`, [slug]).catch(() => {});
    }
    await AppDataSource.destroy();
  }
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
