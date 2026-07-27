/**
 * 복수구독(auto_match_targets) + 동시성(D5/D6/D7) 통합 테스트
 * docs/sport-hotspot-automatch-plan.md §5.3·5.4·6
 *
 * - D5: 핀×종목 곱집합 구독(setTargets/getTargets), 핀≤3·종목≤3 상한, 알 수 없는 종목 필터
 * - D7: 진행 중 매치가 1건이라도 있으면 그 유저의 "다른 종목" 구독도 페어링/후보에서 제외(user 단위)
 * - D6: 한 유저가 두 종목 offer 를 동시에 받은 상태에서 하나가 성사되면 나머지 offer 가 VOID
 *
 * 실행(로컬 DB + Redis):
 *   AUTO_PAIRING_IGNORE_SCHEDULE=true npx tsx tests/auto-match-multi-target.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { AutoMatchService } from '../src/modules/matching/auto-match.service.js';
import { User, SportsProfile } from '../src/entities/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  blue: (s: string) => `\x1b[36m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK = 'amt_';
const PIN1 = 'amt-pin-1';
const PIN2 = 'amt-pin-2';
let svc: AutoMatchService;

const results: Array<{ name: string; pass: boolean; detail: string }> = [];
function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
  console.log(`${pass ? c.green('✅ PASS') : c.red('❌ FAIL')}  ${name}`);
  console.log(`   ${detail}\n`);
}

async function ensurePin(slug: string, lng: number, lat: number): Promise<string> {
  const r = await AppDataSource.query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT $1, $1, ST_GeogFromText($2), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [slug, `POINT(${lng} ${lat})`],
  );
  return r[0].id;
}

async function cleanup(): Promise<void> {
  const users = await AppDataSource.query(`SELECT id FROM users WHERE nickname LIKE $1`, [NICK + '%']);
  if (!users.length) return;
  const ids = users.map((u: any) => u.id);
  const profs = await AppDataSource.query(
    `SELECT id FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  const pids = profs.map((p: any) => p.id);
  await AppDataSource.query(
    `DELETE FROM auto_match_offers WHERE candidate_profile_id = ANY($1::uuid[])
       OR request_id IN (SELECT id FROM match_requests WHERE requester_id = ANY($2::uuid[]))`,
    [pids.length ? pids : ['00000000-0000-0000-0000-000000000000'], ids]);
  if (pids.length) {
    const matches = await AppDataSource.query(
      `SELECT id FROM matches WHERE requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[])`, [pids]);
    const mids = matches.map((m: any) => m.id);
    if (mids.length) {
      await AppDataSource.query(`DELETE FROM match_acceptances WHERE match_id = ANY($1::uuid[])`, [mids]);
      await AppDataSource.query(`DELETE FROM matches WHERE id = ANY($1::uuid[])`, [mids]);
    }
  }
  await AppDataSource.query(`DELETE FROM match_requests WHERE requester_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM auto_match_targets WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM device_tokens WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM notification_settings WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
}

/** 유저 + 여러 종목 프로필 + device_token + ns + (enabled 면) targets(각 종목, pinId) 생성 */
async function createMultiUser(
  idx: number,
  sports: string[],
  pinId: string,
  opts: { enabled?: boolean; rating?: number } = {},
): Promise<{ userId: string; profileIds: Record<string, string> }> {
  const userRepo = AppDataSource.getRepository(User);
  const profRepo = AppDataSource.getRepository(SportsProfile);
  const enabled = opts.enabled ?? true;
  const rating = opts.rating ?? 1000;
  const user = (await userRepo.save(
    userRepo.create({
      nickname: `${NICK}${idx}`,
      status: 'ACTIVE' as any,
      isVerified: true,
      lastLoginAt: new Date(), // 7일+ 미접속 자동매칭 제외 필터 통과용
      favoritePinId: pinId,
      preferredSportType: sports[0],
    }) as any,
  )) as any;
  const uid = user.id;
  const profileIds: Record<string, string> = {};
  for (const sport of sports) {
    await profRepo.save(
      profRepo.create({
        userId: uid,
        sportType: sport as any,
        displayName: `${NICK}${idx}`,
        initialScore: rating,
        currentScore: rating,
        displayScore: rating,
        glickoRating: rating,
        glickoRd: 100,
        isPlacement: false,
        tier: 'BRONZE' as any,
      } as any) as any,
    );
    const p = await profRepo.findOne({ where: { userId: uid, sportType: sport as any } });
    profileIds[sport] = (p as any).id;
  }
  await AppDataSource.query(
    `INSERT INTO device_tokens (user_id, token, platform, is_active)
     VALUES ($1::uuid, $2, 'IOS', true) ON CONFLICT (token) DO NOTHING`,
    [uid, 'amt_t_' + uid]);
  await AppDataSource.query(
    `INSERT INTO notification_settings (user_id, auto_match_enabled, auto_match_daily_limit)
     VALUES ($1, $2, 0) ON CONFLICT (user_id) DO UPDATE SET auto_match_enabled = $2, auto_match_daily_limit = 0`,
    [uid, enabled]);
  if (enabled) {
    for (const sport of sports) {
      await AppDataSource.query(
        `INSERT INTO auto_match_targets (user_id, pin_id, sport_type)
         VALUES ($1::uuid, $2::uuid, $3::"SportType") ON CONFLICT (user_id, pin_id, sport_type) DO NOTHING`,
        [uid, pinId, sport]);
    }
  }
  return { userId: uid, profileIds };
}

/** PENDING_ACCEPT(auto) 매치 + OFFERED offer + WAITING(OFFERING) auto 요청을 직접 생성 */
async function seedInFlight(
  reqProfileId: string,
  reqUserId: string,
  candProfileId: string,
  sport: string,
  pinId: string,
): Promise<{ reqId: string; matchId: string }> {
  const req = await AppDataSource.query(
    `INSERT INTO match_requests
       (requester_id, sports_profile_id, pin_id, sport_type, min_opponent_score, max_opponent_score,
        gender_preference, status, is_casual, is_auto, auto_state, expires_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::"SportType", 0, 99999,
        'ANY', 'WAITING', false, true, 'OFFERING', NOW() + INTERVAL '20 minutes') RETURNING id`,
    [reqUserId, reqProfileId, pinId, sport]);
  const reqId = req[0].id;
  const match = await AppDataSource.query(
    `INSERT INTO matches
       (requester_profile_id, opponent_profile_id, sport_type, status, auto_matched, simultaneous, pin_id)
     VALUES ($1::uuid, $2::uuid, $3::"SportType", 'PENDING_ACCEPT', true, false, $4::uuid) RETURNING id`,
    [reqProfileId, candProfileId, sport, pinId]);
  const matchId = match[0].id;
  const candUser = (await AppDataSource.query(
    `SELECT user_id FROM sports_profiles WHERE id = $1::uuid`, [candProfileId]))[0].user_id;
  await AppDataSource.query(
    `INSERT INTO match_acceptances (match_id, user_id, accepted, expires_at)
     VALUES ($1::uuid, $2::uuid, NULL, NOW() + INTERVAL '20 minutes'),
            ($1::uuid, $3::uuid, NULL, NOW() + INTERVAL '20 minutes')`,
    [matchId, reqUserId, candUser]);
  await AppDataSource.query(
    `INSERT INTO auto_match_offers (request_id, candidate_profile_id, match_id, status, offered_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'OFFERED', NOW())`,
    [reqId, candProfileId, matchId]);
  return { reqId, matchId };
}

async function activeAutoMatchCount(profileIds: string[]): Promise<number> {
  const r = await AppDataSource.query(
    `SELECT COUNT(*)::int AS c FROM matches
     WHERE status = 'PENDING_ACCEPT' AND auto_matched = true
       AND (requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[]))`,
    [profileIds]);
  return r[0].c;
}

async function main() {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  svc = new AutoMatchService(AppDataSource);
  console.log(c.bold(c.blue('\n===== 복수구독 + 동시성(D5/D6/D7) 테스트 =====\n')));

  let pin1 = '';
  let pin2 = '';
  try {
    pin1 = await ensurePin(PIN1, 127.0, 37.5);
    pin2 = await ensurePin(PIN2, 127.0, 37.5); // 같은 좌표(인접) — 거리 게이트 통과

    // ── Case 1: setTargets/getTargets — 곱집합 전개 + 종목≤3 상한 + 알수없는 종목 필터 ──
    await cleanup();
    {
      const u = await createMultiUser(0, ['GOLF'], pin1, { enabled: false });
      await svc.setTargets(u.userId, [pin1, pin2], ['GOLF', 'BOWLING', 'TENNIS', 'BADMINTON', 'NOPE']);
      const t = await svc.getTargets(u.userId);
      const total = (await AppDataSource.query(
        `SELECT COUNT(*)::int AS c FROM auto_match_targets WHERE user_id = $1::uuid`, [u.userId]))[0].c;
      // 종목 5개 중 NOPE 필터 + ≤3 → 3종목. 핀 2개. 곱집합 = 6.
      const pass =
        t.sports.length === 3 &&
        !t.sports.includes('NOPE') &&
        t.pins.length === 2 &&
        total === 6;
      record('1. setTargets 곱집합(핀2×종목3=6) + 종목≤3 상한 + 알수없는 종목 필터',
        pass, `pins=${t.pins.length}, sports=[${t.sports.join(',')}], targets=${total}`);
    }

    // ── Case 2: D7 — 진행 중 매치 있으면 다른 종목 구독도 페어링 제외(user 단위) ──
    await cleanup();
    {
      // userU: GOLF+BOWLING 구독 / userW: BOWLING 구독 / userG: GOLF 상대(구독 무관)
      const U = await createMultiUser(0, ['GOLF', 'BOWLING'], pin1);
      const W = await createMultiUser(1, ['BOWLING'], pin1);
      const G = await createMultiUser(2, ['GOLF'], pin1, { enabled: false });
      // userU 의 GOLF 가 진행 중(PENDING_ACCEPT) — user 단위면 BOWLING 도 제외돼야
      await seedInFlight(U.profileIds.GOLF, U.userId, G.profileIds.GOLF, 'GOLF', pin1);
      await svc.runPairing();
      // userU 의 BOWLING 이 새 페어에 들어가면 안 됨 → U.BOWLING+W.BOWLING 활성 auto 매치(진행중 GOLF 제외) = 1뿐
      const bowlingPairs = await AppDataSource.query(
        `SELECT COUNT(*)::int AS c FROM matches
         WHERE status='PENDING_ACCEPT' AND auto_matched=true AND sport_type='BOWLING'
           AND (requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[]))`,
        [[U.profileIds.BOWLING, W.profileIds.BOWLING]]);
      const blocked = bowlingPairs[0].c === 0;

      // 대조군: 진행 중 매치가 없으면 U.BOWLING + W.BOWLING 페어됨
      await cleanup();
      const U2 = await createMultiUser(0, ['GOLF', 'BOWLING'], pin1);
      const W2 = await createMultiUser(1, ['BOWLING'], pin1);
      await svc.runPairing();
      const ctrlPairs = (await AppDataSource.query(
        `SELECT COUNT(*)::int AS c FROM matches
         WHERE status='PENDING_ACCEPT' AND auto_matched=true AND sport_type='BOWLING'
           AND (requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[]))`,
        [[U2.profileIds.BOWLING, W2.profileIds.BOWLING]]))[0].c;
      const ctrl = ctrlPairs === 1;
      record('2. D7 user단위 진행가드 — GOLF 진행중이면 BOWLING도 제외 / 진행없으면 페어',
        blocked && ctrl, `진행중일때 BOWLING페어=${bowlingPairs[0].c}(0기대), 대조군=${ctrlPairs}(1기대)`);
    }

    // ── Case 3: D6 — 두 종목 offer 동시 진행 중 하나 성사 시 나머지 VOID ──
    await cleanup();
    {
      const U = await createMultiUser(0, ['GOLF', 'BOWLING'], pin1);
      const G = await createMultiUser(1, ['GOLF'], pin1);
      const B = await createMultiUser(2, ['BOWLING'], pin1);
      // M1: U(GOLF) 요청 ↔ G 후보, M2: U(BOWLING) 요청 ↔ B 후보 — 둘 다 OFFERED 진행 중
      const m1 = await seedInFlight(U.profileIds.GOLF, U.userId, G.profileIds.GOLF, 'GOLF', pin1);
      const m2 = await seedInFlight(U.profileIds.BOWLING, U.userId, B.profileIds.BOWLING, 'BOWLING', pin1);
      // M1 성사 확정 → voidOtherInFlightOffers(U) 가 M2 를 철회해야
      await svc.onConfirmed(m1.matchId);
      const m1Offer = (await AppDataSource.query(`SELECT status FROM auto_match_offers WHERE match_id=$1::uuid`, [m1.matchId]))[0].status;
      const m2Offer = (await AppDataSource.query(`SELECT status FROM auto_match_offers WHERE match_id=$1::uuid`, [m2.matchId]))[0].status;
      const m2Match = (await AppDataSource.query(`SELECT status FROM matches WHERE id=$1::uuid`, [m2.matchId]))[0].status;
      const m1Req = (await AppDataSource.query(`SELECT status FROM match_requests WHERE id=$1::uuid`, [m1.reqId]))[0].status;
      const pass =
        m1Offer === 'A_CONFIRMED' && m1Req === 'MATCHED' &&
        m2Offer === 'VOIDED' && m2Match === 'CANCELLED';
      record('3. D6 — GOLF 성사 시 BOWLING offer VOID + 매치 CANCELLED',
        pass, `M1 offer=${m1Offer}/req=${m1Req}, M2 offer=${m2Offer}/match=${m2Match}`);
    }

    // ── Case 4: 복수 종목 구독자도 페어링됨(같은 사이클 유저당 1페어) ──
    await cleanup();
    {
      // U: GOLF+BOWLING, P: GOLF, Q: BOWLING — U 는 한 사이클에 1개만 페어(usedUsers)
      const U = await createMultiUser(0, ['GOLF', 'BOWLING'], pin1);
      const P = await createMultiUser(1, ['GOLF'], pin1);
      const Q = await createMultiUser(2, ['BOWLING'], pin1);
      await svc.runPairing();
      const uActive = await activeAutoMatchCount([U.profileIds.GOLF, U.profileIds.BOWLING]);
      // U 는 GOLF 또는 BOWLING 중 정확히 1건만 페어돼야(유저당 사이클 1페어)
      const pass = uActive === 1;
      record('4. 복수종목 구독자 — 한 사이클에 유저당 1페어만(중복매칭 없음)',
        pass, `U 활성 auto매치=${uActive} (1 기대)`);
    }
  } finally {
    await cleanup();
    if (pin1) await AppDataSource.query(`DELETE FROM pins WHERE slug = $1`, [PIN1]);
    if (pin2) await AppDataSource.query(`DELETE FROM pins WHERE slug = $1`, [PIN2]);
    await AppDataSource.destroy();
  }

  const passCount = results.filter((r) => r.pass).length;
  console.log(c.bold(`총 ${results.length}개 케이스: ${passCount} PASS / ${results.length - passCount} FAIL`));
  process.exit(passCount === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(c.red('[ERROR] 복수구독 테스트 실패:'), err);
  process.exit(1);
});
