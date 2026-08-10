/**
 * 백그라운드 자동 페어링 — "실코드" 통합 테스트
 *
 * AutoMatchService.runPairing() 을 실제로 호출해 제안받기(auto_match_enabled) 대기자끼리
 * 페어가 만들어지고, 순차 제안(먼저 제안→최종확인) 상태머신과 1회성 종료/일일한도/7일 쿨다운이
 * 동작하는지 검증한다. acceptMatch/rejectMatch 의 전체 트랜잭션 대신 AutoMatchService 의
 * 상태 전이 훅(onCandidateAccepted/onConfirmed/onOfferDeclined)을 직접 호출해 시뮬레이션한다.
 *
 * 격리: 닉네임 prefix 'apair_' 유저 + slug 'apair-test-pin' 전용 핀. 모두 같은 favorite_pin 으로
 *       묶이고, runPairing 은 핀·종목 그룹 단위로 페어를 만들므로 이 핀 그룹엔 테스트 유저만 존재한다.
 *
 * 실행(로컬 개발 DB + Redis):
 *   npx tsx tests/auto-match-pairing.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { AutoMatchService } from '../src/modules/matching/auto-match.service.js';
import { AutoMatchOfferStatus } from '../src/entities/index.js';
import { User, SportsProfile } from '../src/entities/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  blue: (s: string) => `\x1b[36m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'apair_';
const PIN_SLUG = 'apair-test-pin';

let svc: AutoMatchService;

async function ensureTestPin(): Promise<string> {
  const rows = await AppDataSource.query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT 'apair-test', $1, ST_GeogFromText('POINT(127.0 37.5)'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [PIN_SLUG],
  );
  if (!rows[0]) throw new Error('pins 테이블에 최소 1개 핀이 필요합니다(level 참조용).');
  return rows[0].id;
}

async function cleanup(): Promise<void> {
  const users = await AppDataSource.query(
    `SELECT id FROM users WHERE nickname LIKE $1`,
    [NICK_PREFIX + '%'],
  );
  if (users.length === 0) return;
  const ids = users.map((u: any) => u.id);

  const profs = await AppDataSource.query(
    `SELECT id FROM sports_profiles WHERE user_id = ANY($1::uuid[])`,
    [ids],
  );
  const pids = profs.map((p: any) => p.id);

  // auto_match_offers 먼저 (request/profile FK 참조)
  await AppDataSource.query(
    `DELETE FROM auto_match_offers WHERE candidate_profile_id = ANY($1::uuid[])
       OR request_id IN (SELECT id FROM match_requests WHERE requester_id = ANY($2::uuid[]))`,
    [pids.length ? pids : ['00000000-0000-0000-0000-000000000000'], ids],
  );

  if (pids.length) {
    const matches = await AppDataSource.query(
      `SELECT id, chat_room_id FROM matches
       WHERE requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[])`,
      [pids],
    );
    const mids = matches.map((m: any) => m.id);
    const crids = matches.map((m: any) => m.chat_room_id).filter(Boolean);
    if (mids.length) {
      await AppDataSource.query(`DELETE FROM match_acceptances WHERE match_id = ANY($1::uuid[])`, [mids]);
      await AppDataSource.query(`DELETE FROM matches WHERE id = ANY($1::uuid[])`, [mids]);
    }
    if (crids.length) {
      await AppDataSource.query(`DELETE FROM messages WHERE chat_room_id = ANY($1::uuid[])`, [crids]);
      await AppDataSource.query(`DELETE FROM chat_rooms WHERE id = ANY($1::uuid[])`, [crids]);
    }
  }
  await AppDataSource.query(`DELETE FROM match_requests WHERE requester_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM auto_match_targets WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM device_tokens WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM notification_settings WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM user_blocks WHERE blocker_id = ANY($1::uuid[]) OR blocked_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
}

interface Waiter {
  userId: string;
  profileId: string;
  rating: number;
  label: string;
}

// B(먼저 제안받는 쪽) = 더 최근 접속자 규칙 검증용 — 접속시각을 명시 제어
async function setLastLogin(userId: string, hoursAgo: number): Promise<void> {
  await AppDataSource.query(
    `UPDATE users SET last_login_at = NOW() - make_interval(hours => $2) WHERE id = $1::uuid`,
    [userId, hoursAgo],
  );
}

async function createWaiter(
  rating: number,
  idx: number,
  pinId: string,
  opts: { enabled?: boolean; dailyLimit?: number } = {},
): Promise<Waiter> {
  const userRepo = AppDataSource.getRepository(User);
  const profRepo = AppDataSource.getRepository(SportsProfile);
  const nickname = `${NICK_PREFIX}${idx}_${rating}`;
  const enabled = opts.enabled ?? true;
  const dailyLimit = opts.dailyLimit ?? 3;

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
  const prof = await profRepo.findOne({
    where: { userId: (user as any).id, sportType: 'GOLF' as any },
  });
  // 대기자/후보 쿼리는 활성 device_token 보유자만 본다(푸시 가능자) — 운영 유저는 토큰을 갖는다.
  await AppDataSource.query(
    `INSERT INTO device_tokens (user_id, token, platform, is_active)
     VALUES ($1::uuid, $2, 'IOS', true) ON CONFLICT (token) DO NOTHING`,
    [(user as any).id, 'apair_tkn_' + (user as any).id],
  );
  await AppDataSource.query(
    `INSERT INTO notification_settings (user_id, auto_match_enabled, auto_match_daily_limit)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET auto_match_enabled = $2, auto_match_daily_limit = $3`,
    [(user as any).id, enabled, dailyLimit],
  );
  // 복수구독: 자동매칭 ON 이면 (핀,GOLF) 구독을 등록 — runPairing/pickCandidate 가 auto_match_targets 를 본다.
  if (enabled) {
    await AppDataSource.query(
      `INSERT INTO auto_match_targets (user_id, pin_id, sport_type)
       VALUES ($1::uuid, $2::uuid, 'GOLF') ON CONFLICT (user_id, pin_id, sport_type) DO NOTHING`,
      [(user as any).id, pinId],
    );
  }
  return { userId: (user as any).id, profileId: (prof as any).id, rating, label: `r${rating}` };
}

// 종결된 더미 요청 + auto_match_offer 시드 (일일한도 카운트 / 쿨다운 경계 검증용).
// offeredAtSql 은 신뢰된 내부 SQL 표현식(테스트 전용 — KST 자정·N일 전 등을 표현).
async function seedOffer(
  candidateProfileId: string,
  reqUserId: string,
  reqProfileId: string,
  offeredAtSql: string,
  status: AutoMatchOfferStatus = AutoMatchOfferStatus.B_TIMEOUT,
): Promise<void> {
  const req = await AppDataSource.query(
    `INSERT INTO match_requests
       (requester_id, sports_profile_id, pin_id, sport_type,
        min_opponent_score, max_opponent_score, gender_preference,
        status, is_casual, is_auto, auto_state, expires_at)
     SELECT $1::uuid, $2::uuid, u.favorite_pin_id, 'GOLF',
        0, 99999, 'ANY', 'EXPIRED', false, true, 'EXPIRED', NOW() - INTERVAL '1 hour'
     FROM users u WHERE u.id = $1::uuid
     RETURNING id`,
    [reqUserId, reqProfileId],
  );
  await AppDataSource.query(
    `INSERT INTO auto_match_offers (request_id, candidate_profile_id, status, offered_at)
     VALUES ($1::uuid, $2::uuid, $3, ${offeredAtSql})`,
    [req[0].id, candidateProfileId, status],
  );
}

// 일반 매칭 요청(is_auto=false WAITING) 시드 — 능동 자동매칭(일반요청→제안대기 후보 오퍼) 검증용.
async function seedRegularRequest(w: Waiter): Promise<string> {
  // 실코드(createMatchRequest)와 동일하게 ±600 범위 — (min+max)/2 가 정수가 되도록.
  const lo = Math.max(100, w.rating - 600);
  const hi = w.rating + 600;
  const r = await AppDataSource.query(
    `INSERT INTO match_requests
       (requester_id, sports_profile_id, pin_id, sport_type, request_type,
        min_opponent_score, max_opponent_score, gender_preference, status, is_casual, is_auto, expires_at)
     SELECT $1::uuid, $2::uuid, favorite_pin_id, 'GOLF', 'SCHEDULED',
        $3, $4, 'ANY', 'WAITING', false, false, NOW() + INTERVAL '90 minutes'
     FROM users WHERE id = $1::uuid RETURNING id`,
    [w.userId, w.profileId, lo, hi],
  );
  return r[0].id;
}

// 현재 PENDING_ACCEPT(autoMatched) 매치들의 페어 [opponent(먼저제안), requester(확인)] 반환
async function activeOffers(profileIds: string[]): Promise<
  Array<{ matchId: string; firstProfileId: string; secondProfileId: string }>
> {
  const rows = await AppDataSource.query(
    `SELECT id AS "matchId",
            opponent_profile_id AS "firstProfileId",
            requester_profile_id AS "secondProfileId"
     FROM matches
     WHERE status = 'PENDING_ACCEPT' AND auto_matched = true
       AND (requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[]))`,
    [profileIds],
  );
  return rows;
}

async function offerStatus(matchId: string): Promise<string | null> {
  const rows = await AppDataSource.query(
    `SELECT status FROM auto_match_offers WHERE match_id = $1::uuid`,
    [matchId],
  );
  return rows[0]?.status ?? null;
}

async function requestStateByMatch(matchId: string): Promise<{ status: string; autoState: string } | null> {
  const rows = await AppDataSource.query(
    `SELECT mr.status, mr.auto_state AS "autoState"
     FROM match_requests mr
     JOIN auto_match_offers o ON o.request_id = mr.id
     WHERE o.match_id = $1::uuid`,
    [matchId],
  );
  return rows[0] ?? null;
}

async function userIdOfProfile(profileId: string): Promise<string> {
  const rows = await AppDataSource.query(
    `SELECT user_id FROM sports_profiles WHERE id = $1::uuid`,
    [profileId],
  );
  return rows[0].user_id;
}

// X(먼저 제안받은 opponent) 수락 시뮬
async function simulateFirstAccept(matchId: string, firstProfileId: string): Promise<void> {
  const uid = await userIdOfProfile(firstProfileId);
  await AppDataSource.query(
    `UPDATE match_acceptances SET accepted = true, responded_at = NOW() WHERE match_id = $1::uuid AND user_id = $2::uuid`,
    [matchId, uid],
  );
  await svc.onCandidateAccepted(matchId);
}

// Y(최종확인 requester) 수락 시뮬 → 성사
async function simulateSecondConfirm(matchId: string, secondProfileId: string): Promise<void> {
  const uid = await userIdOfProfile(secondProfileId);
  await AppDataSource.query(
    `UPDATE match_acceptances SET accepted = true, responded_at = NOW() WHERE match_id = $1::uuid AND user_id = $2::uuid`,
    [matchId, uid],
  );
  await AppDataSource.query(`UPDATE matches SET status = 'CHAT' WHERE id = $1::uuid`, [matchId]);
  await svc.onConfirmed(matchId);
}

// 거절 시뮬 (rejectMatch 와 동일하게 Match CANCELLED + onOfferDeclined)
async function simulateReject(matchId: string, byRequester: boolean): Promise<void> {
  await AppDataSource.query(`UPDATE matches SET status = 'CANCELLED' WHERE id = $1::uuid`, [matchId]);
  await svc.onOfferDeclined(
    matchId,
    byRequester ? AutoMatchOfferStatus.A_REJECTED : AutoMatchOfferStatus.B_REJECTED,
  );
}

interface CaseResult { name: string; pass: boolean; detail: string; }
const results: CaseResult[] = [];
function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
  console.log(`${pass ? c.green('✅ PASS') : c.red('❌ FAIL')}  ${name}`);
  console.log(`   ${detail}\n`);
}

// 매칭 상태머신 전역 불변식 검증 — 위반 목록 반환(빈 배열=정합)
async function assertInvariants(pids: string[]): Promise<string[]> {
  const v: string[] = [];
  // (1) Match=CHAT(자동) ⟹ offer=A_CONFIRMED
  const i1 = await AppDataSource.query(
    `SELECT m.id FROM matches m JOIN auto_match_offers o ON o.match_id = m.id
     WHERE m.status='CHAT' AND m.auto_matched=true AND o.status<>'A_CONFIRMED'
       AND (m.requester_profile_id=ANY($1::uuid[]) OR m.opponent_profile_id=ANY($1::uuid[]))`,
    [pids],
  );
  if (i1.length) v.push(`CHAT_but_offer<>A_CONFIRMED:${i1.length}`);
  // (2) match당 offer 1개 이하
  const i2 = await AppDataSource.query(
    `SELECT match_id FROM auto_match_offers
     WHERE match_id IN (SELECT id FROM matches WHERE requester_profile_id=ANY($1::uuid[]) OR opponent_profile_id=ANY($1::uuid[]))
     GROUP BY match_id HAVING COUNT(*)>1`,
    [pids],
  );
  if (i2.length) v.push(`multiple_offers_per_match:${i2.length}`);
  // (3) 활성 offer(OFFERED/B_ACCEPTED) ⟹ Match=PENDING_ACCEPT
  const i3 = await AppDataSource.query(
    `SELECT o.id FROM auto_match_offers o JOIN matches m ON m.id=o.match_id
     WHERE o.status IN ('OFFERED','B_ACCEPTED') AND m.status<>'PENDING_ACCEPT'
       AND (m.requester_profile_id=ANY($1::uuid[]) OR m.opponent_profile_id=ANY($1::uuid[]))`,
    [pids],
  );
  if (i3.length) v.push(`active_offer_but_match<>PENDING:${i3.length}`);
  return v;
}

async function main() {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  svc = new AutoMatchService(AppDataSource);
  console.log(c.bold(c.blue('\n===== 백그라운드 자동 페어링 통합 테스트 =====\n')));

  let pinId = '';
  try {
    pinId = await ensureTestPin();

    // ── Case 1: 4명 → 2페어, 점수 낮은 쪽이 먼저 제안(opponent) ──
    await cleanup();
    {
      const w = [
        await createWaiter(1000, 0, pinId),
        await createWaiter(1100, 1, pinId),
        await createWaiter(1200, 2, pinId),
        await createWaiter(1300, 3, pinId),
      ];
      // B(먼저 제안) = 더 최근 접속자: r1100·r1300 을 최근(1h), r1000·r1200 을 3일 전으로
      await setLastLogin(w[0].userId, 72);
      await setLastLogin(w[1].userId, 1);
      await setLastLogin(w[2].userId, 72);
      await setLastLogin(w[3].userId, 1);
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const offers = await activeOffers(pids);
      const labelOf = new Map(w.map((x) => [x.profileId, x.label]));
      const pairs = offers
        .map((o) => `${labelOf.get(o.firstProfileId)}→${labelOf.get(o.secondProfileId)}`)
        .sort();
      // 기대: 점수 가까운 순 (1000,1100) (1200,1300). 먼저제안=최근접속쪽(r1100·r1300).
      const pass =
        offers.length === 2 &&
        pairs.includes('r1100→r1000') &&
        pairs.includes('r1300→r1200');
      record('1. 4명 → 2페어 생성 + 최근 접속 쪽이 먼저 제안받음', pass, `페어(먼저→확인): [${pairs.join(', ')}]`);
    }

    // ── Case 2: 거절 시 1회성 종료 (다음 후보 안 찾음) ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const [offer] = await activeOffers(pids);
      await simulateReject(offer.matchId, false); // 먼저 제안받은 X 거절
      const os = await offerStatus(offer.matchId);
      const rs = await requestStateByMatch(offer.matchId);
      const remaining = await activeOffers(pids); // 새 제안 생기면 안 됨
      const pass =
        os === AutoMatchOfferStatus.B_REJECTED &&
        rs?.status === 'EXPIRED' &&
        rs?.autoState === 'EXPIRED' &&
        remaining.length === 0;
      record(
        '2. 거절 → offer B_REJECTED + 요청 EXPIRED + 다음 후보 안 찾음',
        pass,
        `offer=${os}, request=${rs?.status}/${rs?.autoState}, 남은제안=${remaining.length}`,
      );
    }

    // ── Case 3: 성사 (X 수락 → Y 확인 → MATCHED) ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const [offer] = await activeOffers(pids);
      await simulateFirstAccept(offer.matchId, offer.firstProfileId);
      const midOffer = await offerStatus(offer.matchId);
      const midReq = await requestStateByMatch(offer.matchId);
      await simulateSecondConfirm(offer.matchId, offer.secondProfileId);
      const finalOffer = await offerStatus(offer.matchId);
      const finalReq = await requestStateByMatch(offer.matchId);
      const pass =
        midOffer === AutoMatchOfferStatus.B_ACCEPTED &&
        midReq?.autoState === 'REQUESTER_CONFIRM' &&
        finalOffer === AutoMatchOfferStatus.A_CONFIRMED &&
        finalReq?.status === 'MATCHED';
      record(
        '3. X 수락→Y 확인 순차 성사 (B_ACCEPTED→A_CONFIRMED, 요청 MATCHED)',
        pass,
        `1차: offer=${midOffer}/req=${midReq?.autoState} · 최종: offer=${finalOffer}/req=${finalReq?.status}`,
      );
    }

    // ── Case 4: 7일 쿨다운 — 거절한 쌍은 재페어 회피 ──
    await cleanup();
    {
      const w = [
        await createWaiter(1000, 0, pinId),
        await createWaiter(1100, 1, pinId),
        await createWaiter(1200, 2, pinId),
        await createWaiter(1300, 3, pinId),
      ];
      const pids = w.map((x) => x.profileId);
      const labelOf = new Map(w.map((x) => [x.profileId, x.label]));
      await svc.runPairing();
      const round1 = await activeOffers(pids);
      const r1pairs = round1
        .map((o) => [labelOf.get(o.firstProfileId), labelOf.get(o.secondProfileId)].sort().join('+'))
        .sort();
      // 1라운드 전부 거절 → EXPIRED, 매치 CANCELLED
      for (const o of round1) await simulateReject(o.matchId, false);
      // 2라운드: 같은 쌍은 쿨다운으로 회피 → 다른 조합
      await svc.runPairing();
      const round2 = await activeOffers(pids);
      const r2pairs = round2
        .map((o) => [labelOf.get(o.firstProfileId), labelOf.get(o.secondProfileId)].sort().join('+'))
        .sort();
      const overlap = r2pairs.filter((p) => r1pairs.includes(p));
      // RANGE_STEPS [150,250](d5874f4 ∞ 단계 제거) 기준: 2R 은 step150 에서 (1100,1200)만
      // 성립하고, 남은 (1000,1300)은 점수차 300 > 250 이라 페어되지 않는다.
      const pass = round2.length === 1 && overlap.length === 0 && r2pairs[0] === 'r1100+r1200';
      record(
        '4. 7일 쿨다운 — 1라운드 쌍 회피, 2라운드는 r1100+r1200 만',
        pass,
        `1R=[${r1pairs.join(', ')}] → 2R=[${r2pairs.join(', ')}] (중복 ${overlap.length})`,
      );
    }

    // ── Case 5: 일일 한도 — 한도 도달자는 풀에서 제외 ──
    await cleanup();
    {
      // 3명, daily_limit=1. 1라운드: 최근 접속자 r1000 이 먼저 제안받음(candidate).
      const w = [
        await createWaiter(1000, 0, pinId, { dailyLimit: 1 }),
        await createWaiter(1100, 1, pinId, { dailyLimit: 1 }),
        await createWaiter(1200, 2, pinId, { dailyLimit: 1 }),
      ];
      // B=최근접속 규칙에서 r1000 이 first 가 되도록 접속시각 고정
      await setLastLogin(w[0].userId, 1);
      await setLastLogin(w[1].userId, 48);
      await setLastLogin(w[2].userId, 48);
      const pids = w.map((x) => x.profileId);
      const labelOf = new Map(w.map((x) => [x.profileId, x.label]));
      await svc.runPairing();
      const round1 = await activeOffers(pids);
      // round1: (1000,1100) — candidate(=받은쪽)=1000
      const firstLabels1 = round1.map((o) => labelOf.get(o.firstProfileId));
      for (const o of round1) await simulateReject(o.matchId, false);
      // 2라운드: r1000 은 후보(first)로 1회 받음 → 한도 도달 → 제외.
      // r1100 도 second(최종확인측)로 1회 참여 → pair_generated 카운트로 한도 도달 → 제외.
      // (second 측도 상한에 포함 — 2026-07-02 일일상한 카운팅 비대칭 수리)
      // 남은 r1200 혼자는 페어 불가 → 2R 은 빈 결과가 정상.
      await svc.runPairing();
      const round2 = await activeOffers(pids);
      const r2 = round2.map((o) =>
        [labelOf.get(o.firstProfileId), labelOf.get(o.secondProfileId)].sort().join('+'),
      );
      const pass = firstLabels1.includes('r1000') && round2.length === 0;
      record(
        '5. 일일 한도(=1) — first(r1000)·second(r1100) 모두 제외, 2R 빈 결과',
        pass,
        `1R 받은쪽=[${firstLabels1.join(', ')}] → 2R=[${r2.join(', ')}]`,
      );
    }

    // ── Case 6: 30명 대량 페어링 — 충돌 없이 15쌍, 점수 가까운 순 ──
    await cleanup();
    {
      const N = 30;
      const w: Waiter[] = [];
      for (let i = 0; i < N; i++) w.push(await createWaiter(1000 + i * 50, i, pinId));
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const offers = await activeOffers(pids);
      const scoreOf = new Map(w.map((x) => [x.profileId, x.rating]));
      const involved = new Set<string>();
      let dup = false;
      for (const o of offers) {
        if (involved.has(o.firstProfileId) || involved.has(o.secondProfileId)) dup = true;
        involved.add(o.firstProfileId);
        involved.add(o.secondProfileId);
      }
      const diffs = offers.map((o) =>
        Math.abs((scoreOf.get(o.firstProfileId) ?? 0) - (scoreOf.get(o.secondProfileId) ?? 0)),
      );
      const maxDiff = diffs.length ? Math.max(...diffs) : -1;
      const pass = offers.length === N / 2 && !dup && maxDiff >= 0 && maxDiff <= 100;
      record(
        `6. 30명 대량 → ${offers.length}쌍 페어링(목표 15), 충돌 ${dup ? '있음' : '없음'}, 최대 점수차 ${maxDiff}`,
        pass,
        `${offers.length}쌍, 30명 중 ${involved.size}명 매칭, 점수차 ${diffs.length ? Math.min(...diffs) : '-'}~${maxDiff} (인접끼리 묶임)`,
      );
    }

    // ── Case 7: 31명(홀수) → 15쌍 + 1명 미페어 ──
    await cleanup();
    {
      const N = 31;
      const w: Waiter[] = [];
      for (let i = 0; i < N; i++) w.push(await createWaiter(1000 + i * 40, i, pinId));
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const offers = await activeOffers(pids);
      const involved = new Set<string>();
      offers.forEach((o) => {
        involved.add(o.firstProfileId);
        involved.add(o.secondProfileId);
      });
      const unpaired = N - involved.size;
      const pass = offers.length === 15 && involved.size === 30 && unpaired === 1;
      record(
        `7. 31명(홀수) → ${offers.length}쌍 + ${unpaired}명 미페어`,
        pass,
        `${offers.length}쌍 매칭, ${unpaired}명 대기 (다음 사이클로)`,
      );
    }

    // ── Case 8: isWithinSchedule — 서버 TZ 무관 KST 판정 + 빈맵/null 항상활성 (HIGH 회귀) ──
    {
      const s = svc as any;
      const now = new Date();
      const nowKst = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
      const WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const today = WK[nowKst.getDay()];
      const otherDay = WK[(nowKst.getDay() + 1) % 7];
      const emptyOk = s.isWithinSchedule({}, now) === true; // 빈맵 → 항상활성
      const nullOk = s.isWithinSchedule(null, now) === true; // null → 항상활성
      const kstInOk = s.isWithinSchedule({ [today]: [['00:00', '23:59']] }, now) === true; // 서버 UTC여도 KST 오늘이면 true
      const kstOutOk = s.isWithinSchedule({ [otherDay]: [['00:00', '23:59']] }, now) === false; // 오늘 미설정 → false
      const pass = emptyOk && nullOk && kstInOk && kstOutOk;
      record(
        '8. isWithinSchedule — 빈맵/null 항상활성 + KST 기준 요일 판정(서버 TZ 무관)',
        pass,
        `빈맵=${emptyOk}, null=${nullOk}, KST오늘범위=${kstInOk}, 타요일만=${kstOutOk}`,
      );
    }

    // ── Case 9: 빈 스케줄({}) 유저도 페어링됨 (앱 빈맵 저장 → 영구제외 버그 수정) ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await AppDataSource.query(
        `UPDATE notification_settings SET auto_match_schedule = '{}'::jsonb WHERE user_id = ANY($1::uuid[])`,
        [w.map((x) => x.userId)],
      );
      await svc.runPairing();
      const offers = await activeOffers(w.map((x) => x.profileId));
      const pass = offers.length === 1;
      record('9. 빈 스케줄({}) 대기자도 페어링됨', pass, `${offers.length}쌍 (빈맵=항상활성 처리)`);
    }

    // ── Case 10: match-expiry 배치 — grace 내 OFFERING 제외 / grace 초과 좀비 포함(폴백) ──
    // (match-expiry.worker.ts processExpiredMatchRequests 배치 WHERE 와 동기화된 미러 — grace 절 포함)
    {
      const mirrorBatch = (userIds: string[]) =>
        AppDataSource.query(
          `SELECT id FROM match_requests
           WHERE status = 'WAITING' AND expires_at <= NOW()
             AND (COALESCE(is_auto, false) = false OR auto_state IS NULL
                  OR auto_state NOT IN ('OFFERING', 'REQUESTER_CONFIRM')
                  OR expires_at < NOW() - INTERVAL '5 minutes')
             AND requester_id = ANY($1::uuid[])`,
          [userIds],
        );
      // (a) grace 내(NOW()-2분) OFFERING → 제외 (정상 offer/confirm 타임아웃이 처리 → 성사 차단 방지)
      await cleanup();
      const wa = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      await AppDataSource.query(
        `UPDATE match_requests SET expires_at = NOW() - INTERVAL '2 minutes' WHERE requester_id = ANY($1::uuid[]) AND is_auto = true`,
        [wa.map((x) => x.userId)],
      );
      const pickedIn = await mirrorBatch(wa.map((x) => x.userId));
      // (b) grace 초과(NOW()-1h) OFFERING → 포함 (타임아웃 잡 유실 좀비 폴백 대상)
      await cleanup();
      const wb = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      await AppDataSource.query(
        `UPDATE match_requests SET expires_at = NOW() - INTERVAL '1 hour' WHERE requester_id = ANY($1::uuid[]) AND is_auto = true`,
        [wb.map((x) => x.userId)],
      );
      const pickedOut = await mirrorBatch(wb.map((x) => x.userId));
      const pass = pickedIn.length === 0 && pickedOut.length >= 1;
      record(
        '10. match-expiry — grace 내 OFFERING 제외 / grace 초과 좀비 포함(폴백)',
        pass,
        `grace내 만료대상 ${pickedIn.length}건(0이어야), grace초과 ${pickedOut.length}건(≥1이어야)`,
      );
    }

    // ── Case 11: cleanup(accepted IS NULL) — 후보가 수락한 매치를 무단 취소하지 않음 ──
    // (matching.service.ts cleanupExpiredPendingMatches 수정 SQL과 동기화된 미러)
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      const [offer] = await activeOffers(w.map((x) => x.profileId));
      await simulateFirstAccept(offer.matchId, offer.firstProfileId); // 후보(candidate) 수락 → accepted=true
      // 후보 acceptance(accepted=true, bExpiresAt 2분)만 만료 시뮬. 요청자(accepted=null)는 미래 유지.
      await AppDataSource.query(
        `UPDATE match_acceptances SET expires_at = NOW() - INTERVAL '1 minute' WHERE match_id = $1::uuid AND accepted = true`,
        [offer.matchId],
      );
      await AppDataSource.query(
        `UPDATE matches SET status = 'CANCELLED' WHERE status = 'PENDING_ACCEPT'
           AND id IN (SELECT match_id FROM match_acceptances WHERE expires_at < NOW() AND accepted IS NULL)`,
      );
      const st = await AppDataSource.query(`SELECT status FROM matches WHERE id = $1::uuid`, [offer.matchId]);
      const pass = st[0]?.status === 'PENDING_ACCEPT';
      record('11. cleanup(accepted IS NULL) — 후보 수락한 매치 무단취소 안 함', pass, `Match status=${st[0]?.status} (PENDING_ACCEPT 유지되어야)`);
    }

    // ── Case 12: 점수차 큰 2명만 — HARD_CAP 250 초과는 페어하지 않음 ──
    // (d5874f4 ∞ 단계 제거: 1000 vs 3000 같은 극단 점수차 매칭 차단이 의도)
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1800, 1, pinId)];
      await svc.runPairing();
      const offers = await activeOffers(w.map((x) => x.profileId));
      const pass = offers.length === 0;
      record('12. 점수차 800(2명) → HARD_CAP 250 초과라 페어 안 됨', pass, `${offers.length}쌍`);
    }

    // ── Case 13: 가까운 쌍 우선 — 두 군집(1000대/1700대)이 각각 묶임 ──
    await cleanup();
    {
      const w = [
        await createWaiter(1000, 0, pinId),
        await createWaiter(1050, 1, pinId),
        await createWaiter(1700, 2, pinId),
        await createWaiter(1750, 3, pinId),
      ];
      const labelOf = new Map(w.map((x) => [x.profileId, x.label]));
      await svc.runPairing();
      const offers = await activeOffers(w.map((x) => x.profileId));
      const pairs = offers
        .map((o) => [labelOf.get(o.firstProfileId), labelOf.get(o.secondProfileId)].sort().join('+'))
        .sort();
      const pass =
        offers.length === 2 && pairs.includes('r1000+r1050') && pairs.includes('r1700+r1750');
      record('13. 가까운 쌍 우선 — 1000대/1700대 군집 각각 페어', pass, `[${pairs.join(', ')}]`);
    }

    // ── Case 14: 만료/취소 시 진행중 Match·offer 동반 종결 → 후보 지각수락 부활 방지 ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      const [offer] = await activeOffers(w.map((x) => x.profileId));
      const reqRow = await AppDataSource.query(
        `SELECT request_id FROM auto_match_offers WHERE match_id = $1::uuid`,
        [offer.matchId],
      );
      await svc.expireRequest(reqRow[0].request_id);
      const mAfterExpire = (
        await AppDataSource.query(`SELECT status FROM matches WHERE id = $1::uuid`, [offer.matchId])
      )[0]?.status;
      const offerAfter = await offerStatus(offer.matchId);
      // 후보(B) 지각 수락 훅 → offer 종결이라 onCandidateAccepted no-op, Match 부활 안 됨
      await simulateFirstAccept(offer.matchId, offer.firstProfileId).catch(() => {});
      const mFinal = (
        await AppDataSource.query(`SELECT status FROM matches WHERE id = $1::uuid`, [offer.matchId])
      )[0]?.status;
      const pass = mAfterExpire === 'CANCELLED' && mFinal === 'CANCELLED';
      record(
        '14. 만료 시 진행중 Match/offer 종결 + 후보 지각수락 부활 안 됨',
        pass,
        `만료후 Match=${mAfterExpire}/offer=${offerAfter}, 지각수락후 Match=${mFinal}`,
      );
    }

    // ── Case 15: isWithinSchedule 오염 jsonb 방어 (throw 없이) + parseHM 범위검증 ──
    {
      const s = svc as any;
      const now = new Date();
      const WK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const today = WK[new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' })).getDay()];
      let threw = false;
      let rNonArr = null;
      let rNullEntry = null;
      let rMixed = null;
      try {
        rNonArr = s.isWithinSchedule({ mon: 5 } as any, now); // 비배열 ranges
        rNullEntry = s.isWithinSchedule({ mon: [null] } as any, now); // 비배열 엔트리
        // 정상+오염 혼재: 범위초과(25:00/99:99) range는 무시되고 둘째 정상 range로 true
        rMixed = s.isWithinSchedule(
          { [today]: [['25:00', '99:99'], ['00:00', '23:59']] } as any,
          now,
        );
      } catch (_e) {
        threw = true;
      }
      const pass = !threw && rNonArr === false && rNullEntry === false && rMixed === true;
      record(
        '15. isWithinSchedule 오염 jsonb 방어(throw 없이) + parseHM 범위검증',
        pass,
        `throw=${threw}, 비배열=${rNonArr}, null엔트리=${rNullEntry}, 혼재정상=${rMixed}`,
      );
    }

    const mStatus = async (mid: string) =>
      (await AppDataSource.query(`SELECT status FROM matches WHERE id = $1::uuid`, [mid]))[0]?.status;
    const rStatus = async (reqId: string) =>
      (await AppDataSource.query(`SELECT status FROM match_requests WHERE id = $1::uuid`, [reqId]))[0]?.status;
    const offerReqId = async (mid: string) =>
      (await AppDataSource.query(`SELECT request_id FROM auto_match_offers WHERE match_id = $1::uuid`, [mid]))[0]?.request_id;

    // ── Case 16: handleOfferTimeout 실코드 — OFFERED 취소 / B_ACCEPTED·CHAT 보호 ──
    await cleanup();
    {
      // (a) OFFERED → 타임아웃 → B_TIMEOUT, Match CANCELLED, request EXPIRED
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      const [o] = await activeOffers(w.map((x) => x.profileId));
      await svc.handleOfferTimeout(o.matchId);
      const aOk = (await offerStatus(o.matchId)) === 'B_TIMEOUT' && (await mStatus(o.matchId)) === 'CANCELLED';
      // (b) 후보 수락(B_ACCEPTED) 후 타임아웃 → no-op (offer.status !== OFFERED)
      await cleanup();
      const w2 = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      const [o2] = await activeOffers(w2.map((x) => x.profileId));
      await simulateFirstAccept(o2.matchId, o2.firstProfileId);
      await svc.handleOfferTimeout(o2.matchId);
      const bOk = (await offerStatus(o2.matchId)) === 'B_ACCEPTED' && (await mStatus(o2.matchId)) === 'PENDING_ACCEPT';
      record('16. handleOfferTimeout 실코드 — OFFERED 취소 / B_ACCEPTED no-op', aOk && bOk, `(a)=${aOk}, (b)no-op=${bOk}`);
    }

    // ── Case 17: voidInFlightMatch 실코드 — B_ACCEPTED 진행중 취소(expireRequest) 동반 종결 ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1100, 1, pinId)];
      await svc.runPairing();
      const [o] = await activeOffers(w.map((x) => x.profileId));
      await simulateFirstAccept(o.matchId, o.firstProfileId); // offer B_ACCEPTED, request REQUESTER_CONFIRM
      const reqId = await offerReqId(o.matchId);
      await svc.expireRequest(reqId); // voidInFlightMatch → Match CANCELLED, offer A_REJECTED, request EXPIRED
      const ms = await mStatus(o.matchId);
      const os = await offerStatus(o.matchId);
      const rs = await rStatus(reqId);
      // expireRequest 는 요청을 CANCELLED(autoState EXPIRED)로 종결한다(둘 다 종결 상태 = 풀에서 제외)
      const pass = ms === 'CANCELLED' && os === 'A_REJECTED' && (rs === 'CANCELLED' || rs === 'EXPIRED');
      record('17. voidInFlightMatch — B_ACCEPTED 진행중 expireRequest 동반 종결', pass, `Match=${ms}, offer=${os}, request=${rs}`);
    }

    // ── Case 18: 매칭 전역 불변식 — 성사·거절·만료 혼재 후 위반 0건 ──
    await cleanup();
    {
      const w: Waiter[] = [];
      for (let i = 0; i < 6; i++) w.push(await createWaiter(1000 + i * 30, i, pinId));
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const offers = await activeOffers(pids);
      if (offers[0]) {
        await simulateFirstAccept(offers[0].matchId, offers[0].firstProfileId);
        await simulateSecondConfirm(offers[0].matchId, offers[0].secondProfileId); // 성사 CHAT
      }
      if (offers[1]) await simulateReject(offers[1].matchId, false); // 거절
      if (offers[2]) {
        const rid = await offerReqId(offers[2].matchId);
        await svc.expireRequest(rid); // 만료 종결
      }
      const v = await assertInvariants(pids);
      record('18. 전역 불변식 — 성사·거절·만료 혼재 후 위반', v.length === 0, v.length ? v.join(', ') : '위반 0건');
    }

    // ── Case 19: 점수차 경계 — diff 250 포함 페어 / 3명 가까운쌍 우선 ──
    await cleanup();
    {
      const wa = [await createWaiter(1000, 0, pinId), await createWaiter(1250, 1, pinId)];
      await svc.runPairing();
      const a1 = (await activeOffers(wa.map((x) => x.profileId))).length === 1; // diff 250 == cap, 포함
      await cleanup();
      const wb = [
        await createWaiter(1000, 0, pinId),
        await createWaiter(1100, 1, pinId),
        await createWaiter(1251, 2, pinId),
      ];
      await svc.runPairing();
      const b1 = (await activeOffers(wb.map((x) => x.profileId))).length === 1; // (1000,1100) 우선, 1251 미페어
      record('19. 점수차 경계 — diff250 페어 / 3명 가까운쌍 우선', a1 && b1, `(a)diff250=${a1}, (b)1쌍=${b1}`);
    }

    // ── Case 20: 동시 runPairing(TOCTOU) — 같은 유저가 2개 매치에 중복 페어링되지 않음 ──
    await cleanup();
    {
      const w = [
        await createWaiter(1000, 0, pinId),
        await createWaiter(1050, 1, pinId),
        await createWaiter(1100, 2, pinId),
        await createWaiter(1150, 3, pinId),
      ];
      const pids = w.map((x) => x.profileId);
      // 동시 2회 호출 — 직렬화 락이 없으면 둘 다 같은 대기자를 '활성 없음'으로 읽어 중복 페어 가능
      await Promise.all([svc.runPairing(), svc.runPairing()]);
      // 각 프로필이 활성 PENDING_ACCEPT(auto) 매치에 최대 1번만 등장해야 함
      const rows = await AppDataSource.query(
        `SELECT p, COUNT(*)::int AS n FROM (
           SELECT requester_profile_id AS p FROM matches
             WHERE status = 'PENDING_ACCEPT' AND auto_matched = true AND requester_profile_id = ANY($1::uuid[])
           UNION ALL
           SELECT opponent_profile_id AS p FROM matches
             WHERE status = 'PENDING_ACCEPT' AND auto_matched = true AND opponent_profile_id = ANY($1::uuid[])
         ) t GROUP BY p`,
        [pids],
      );
      const dup = rows.filter((r: any) => r.n > 1);
      const inv = await assertInvariants(pids);
      record('20. 동시 runPairing — 유저 중복매칭 없음 + 불변식 유지', dup.length === 0 && inv.length === 0,
        `중복프로필=${dup.length}건, 불변식위반=${inv.length}건`);
    }

    // KST 자정 경계 SQL 표현식 (테스트 전용)
    const KST_YESTERDAY = `(date_trunc('day', (NOW() AT TIME ZONE 'Asia/Seoul')) - INTERVAL '1 second') AT TIME ZONE 'Asia/Seoul'`;
    const KST_TODAY = `(date_trunc('day', (NOW() AT TIME ZONE 'Asia/Seoul')) + INTERVAL '1 second') AT TIME ZONE 'Asia/Seoul'`;

    // ── Case 21: 일일한도 0 = 무제한 — 오늘 이미 5회 받은 후보도 페어됨 ──
    await cleanup();
    {
      const dummy = await createWaiter(900, 90, pinId, { enabled: false });
      const x = await createWaiter(1000, 0, pinId, { dailyLimit: 0 });
      const y = await createWaiter(1050, 1, pinId, { dailyLimit: 3 });
      for (let i = 0; i < 5; i++) await seedOffer(x.profileId, dummy.userId, dummy.profileId, 'NOW()');
      await svc.runPairing();
      const n = (await activeOffers([x.profileId, y.profileId])).length;
      record('21. 일일한도 0=무제한 — 오늘 5회 받은 후보도 페어', n === 1, `페어=${n}`);
    }

    // ── Case 22: 일일한도 경계 — (limit-1)회=포함 / (limit)회=제외 ──
    await cleanup();
    {
      const dummy = await createWaiter(900, 90, pinId, { enabled: false });
      const xa = await createWaiter(1000, 0, pinId, { dailyLimit: 2 });
      const ya = await createWaiter(1050, 1, pinId, { dailyLimit: 3 });
      await seedOffer(xa.profileId, dummy.userId, dummy.profileId, 'NOW()'); // 1 < 2 → 포함
      await svc.runPairing();
      const a1 = (await activeOffers([xa.profileId, ya.profileId])).length === 1;
      await cleanup();
      const dummy2 = await createWaiter(900, 90, pinId, { enabled: false });
      const xb = await createWaiter(1000, 0, pinId, { dailyLimit: 2 });
      const yb = await createWaiter(1050, 1, pinId, { dailyLimit: 3 });
      await seedOffer(xb.profileId, dummy2.userId, dummy2.profileId, 'NOW()');
      await seedOffer(xb.profileId, dummy2.userId, dummy2.profileId, 'NOW()'); // 2 >= 2 → 제외
      await svc.runPairing();
      const b1 = (await activeOffers([xb.profileId, yb.profileId])).length === 0;
      record('22. 일일한도 경계 — (limit-1)회=포함 / limit회=제외', a1 && b1, `(a)포함=${a1}, (b)제외=${b1}`);
    }

    // ── Case 23: KST 자정 경계 — 어제 받은 건 한도 미카운트 / 오늘 자정 직후 건 카운트 ──
    await cleanup();
    {
      const dummy = await createWaiter(900, 90, pinId, { enabled: false });
      const xa = await createWaiter(1000, 0, pinId, { dailyLimit: 1 });
      const ya = await createWaiter(1050, 1, pinId, { dailyLimit: 3 });
      await seedOffer(xa.profileId, dummy.userId, dummy.profileId, KST_YESTERDAY); // 어제 → 카운트 0
      await svc.runPairing();
      const a1 = (await activeOffers([xa.profileId, ya.profileId])).length === 1;
      await cleanup();
      const dummy2 = await createWaiter(900, 90, pinId, { enabled: false });
      const xb = await createWaiter(1000, 0, pinId, { dailyLimit: 1 });
      const yb = await createWaiter(1050, 1, pinId, { dailyLimit: 3 });
      await seedOffer(xb.profileId, dummy2.userId, dummy2.profileId, KST_TODAY); // 오늘 → 카운트 1 → 제외
      await svc.runPairing();
      const b1 = (await activeOffers([xb.profileId, yb.profileId])).length === 0;
      record('23. KST 자정 경계 — 어제 미카운트 / 오늘 카운트', a1 && b1, `(a)어제비카운트=${a1}, (b)오늘카운트=${b1}`);
    }

    // ── Case 24: 쿨다운 7일 경계 — 8일 전 페어=재페어 / 6일 전 페어=제외 ──
    await cleanup();
    {
      const aa = await createWaiter(1000, 0, pinId);
      const ba = await createWaiter(1050, 1, pinId);
      await seedOffer(ba.profileId, aa.userId, aa.profileId, `NOW() - INTERVAL '8 days'`); // 7일 밖 → 풀림
      await svc.runPairing();
      const a1 = (await activeOffers([aa.profileId, ba.profileId])).length === 1;
      await cleanup();
      const ab = await createWaiter(1000, 0, pinId);
      const bb = await createWaiter(1050, 1, pinId);
      await seedOffer(bb.profileId, ab.userId, ab.profileId, `NOW() - INTERVAL '6 days'`); // 7일 내 → 제외
      await svc.runPairing();
      const b1 = (await activeOffers([ab.profileId, bb.profileId])).length === 0;
      record('24. 쿨다운 7일 경계 — 8일 전=재페어 / 6일 전=제외', a1 && b1, `(a)재페어=${a1}, (b)제외=${b1}`);
    }

    // ── Case 25: onCandidateAccepted → 요청자 acceptance 만료가 CONFIRM 기준으로 재설정 ──
    //    (오퍼 생성 시 OFFER+CONFIRM 합으로 박힌 값을, 후보 수락 시 "지금부터 CONFIRM" 으로 교정)
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1050, 1, pinId)];
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const [offer] = await activeOffers(pids);
      const reqUid = await userIdOfProfile(offer.secondProfileId); // 요청자(최종확인)
      const secsLeft = async () =>
        (await AppDataSource.query(
          `SELECT EXTRACT(EPOCH FROM (expires_at - NOW()))::int AS s
           FROM match_acceptances WHERE match_id = $1::uuid AND user_id = $2::uuid`,
          [offer.matchId, reqUid],
        ))[0].s as number;
      const before = await secsLeft();               // 오퍼생성: OFFER+CONFIRM 합
      await simulateFirstAccept(offer.matchId, offer.firstProfileId); // 후보 수락 → onCandidateAccepted
      const after = await secsLeft();                // 재설정: 지금부터 CONFIRM
      const CONFIRM_S = parseInt(process.env.AUTO_CONFIRM_TIMEOUT_MS ?? '1800000', 10) / 1000; // 코드 기본값 30분과 동기
      const pass = before > after && Math.abs(after - CONFIRM_S) <= 30;
      record('25. onCandidateAccepted — 요청자 만료 CONFIRM 기준 재설정(합산값 결함 수리)',
        pass, `before=${before}s after=${after}s (기대 after≈${CONFIRM_S}s)`);
    }

    // ── Case 26: handleConfirmTimeout 실코드 — B_ACCEPTED→타임아웃→Match CANCELLED+offer A_REJECTED+요청 EXPIRED ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1050, 1, pinId)];
      const pids = w.map((x) => x.profileId);
      await svc.runPairing();
      const [offer] = await activeOffers(pids);
      await simulateFirstAccept(offer.matchId, offer.firstProfileId); // 후보 수락 → B_ACCEPTED
      const os1 = await offerStatus(offer.matchId);
      await svc.handleConfirmTimeout(offer.matchId); // 요청자 미확인 타임아웃
      const os2 = await offerStatus(offer.matchId);
      const mst = (await AppDataSource.query(`SELECT status FROM matches WHERE id=$1::uuid`, [offer.matchId]))[0]?.status;
      const rs = await requestStateByMatch(offer.matchId);
      const pass = os1 === 'B_ACCEPTED' && os2 === 'A_REJECTED' && mst === 'CANCELLED' && rs?.status === 'EXPIRED';
      record('26. handleConfirmTimeout — B_ACCEPTED→타임아웃 Match CANCELLED+offer A_REJECTED+요청 EXPIRED',
        pass, `os ${os1}→${os2}, match=${mst}, req=${rs?.status}`);
    }

    // ── Case 27: loadExcludedPairs 차단 — user_blocks 양방향 차단쌍은 페어링 제외 ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1050, 1, pinId)];
      const pids = w.map((x) => x.profileId);
      await AppDataSource.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1::uuid, $2::uuid)`,
        [w[0].userId, w[1].userId]);
      await svc.runPairing();
      const n = (await activeOffers(pids)).length;
      record('27. loadExcludedPairs 차단 — 차단쌍 페어링 제외', n === 0, `페어=${n} (기대 0)`);
    }

    // ── Case 28: loadExcludedPairs 24h 대전 이력 — 24h 내 COMPLETED 대전쌍은 재페어 제외 ──
    await cleanup();
    {
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1050, 1, pinId)];
      const pids = w.map((x) => x.profileId);
      // 24h 내 COMPLETED(활성 아님이라 풀엔 포함되지만, 24h 대전 이력으로 페어 제외돼야 함)
      await AppDataSource.query(
        `INSERT INTO matches (requester_profile_id, opponent_profile_id, sport_type, status, created_at)
         VALUES ($1::uuid, $2::uuid, 'GOLF', 'COMPLETED', NOW() - INTERVAL '1 hour')`,
        [w[0].profileId, w[1].profileId]);
      await svc.runPairing();
      const n = (await activeOffers(pids)).length;
      record('28. loadExcludedPairs 24h 대전 — 24h내 대전쌍 재페어 제외', n === 0, `페어=${n} (기대 0)`);
    }

    // ── Case 29: 대기자 풀 제외 — 활성 PENDING_ACCEPT 매치 보유 프로필은 페어 풀에서 빠짐 ──
    await cleanup();
    {
      const dummy = await createWaiter(900, 90, pinId, { enabled: false });
      const w = [await createWaiter(1000, 0, pinId), await createWaiter(1050, 1, pinId), await createWaiter(1100, 2, pinId)];
      // w[0] 에게 활성 PENDING_ACCEPT 매치(더미와) → w[0] 은 풀 제외 → w[1]+w[2] 페어
      await AppDataSource.query(
        `INSERT INTO matches (requester_profile_id, opponent_profile_id, sport_type, status)
         VALUES ($1::uuid, $2::uuid, 'GOLF', 'PENDING_ACCEPT')`,
        [w[0].profileId, dummy.profileId]);
      await svc.runPairing();
      const w0n = (await activeOffers([w[0].profileId])).length;
      const pairN = (await activeOffers([w[1].profileId, w[2].profileId])).length;
      record('29. 대기자 풀 제외 — 활성 매치 보유자 제외 / 나머지 페어',
        w0n === 0 && pairN === 1, `w0새페어=${w0n}, w1·w2페어=${pairN}`);
    }

    // ── Case 30: offerWaitingRequestToCandidate — 일반 매칭 요청을 제안대기 후보에게 1회 오퍼(능동 실경로) ──
    await cleanup();
    {
      const r = await createWaiter(1000, 0, pinId, { enabled: false }); // 일반 요청자
      const c = await createWaiter(1050, 1, pinId, { enabled: true });  // 제안대기 ON 후보
      const reqId = await seedRegularRequest(r);
      await svc.offerWaitingRequestToCandidate(reqId);
      const offers = await activeOffers([r.profileId, c.profileId]);
      const pass = offers.length === 1
        && offers[0].firstProfileId === c.profileId   // 후보(먼저 제안)
        && offers[0].secondProfileId === r.profileId; // 요청자(확인)
      record('30. offerWaitingRequestToCandidate — 일반요청→제안대기 후보 오퍼(후보 먼저)',
        pass, `페어=${offers.length}`);
    }

    // ── Case 31: onCandidateBecameAvailable — 후보가 제안대기 켜면 대기 중 일반요청 재타진 ──
    await cleanup();
    {
      const r = await createWaiter(1000, 0, pinId, { enabled: false }); // 일반 요청자
      const c = await createWaiter(1050, 1, pinId, { enabled: false }); // 후보 처음엔 OFF
      const reqId = await seedRegularRequest(r);
      await svc.offerWaitingRequestToCandidate(reqId);          // 후보 OFF → 오퍼 안 됨
      const before = (await activeOffers([r.profileId, c.profileId])).length;
      await AppDataSource.query(`UPDATE notification_settings SET auto_match_enabled = true WHERE user_id = $1::uuid`, [c.userId]);
      await AppDataSource.query(
        `INSERT INTO auto_match_targets (user_id, pin_id, sport_type)
         VALUES ($1::uuid, $2::uuid, 'GOLF') ON CONFLICT (user_id, pin_id, sport_type) DO NOTHING`,
        [c.userId, pinId],
      );
      await svc.onCandidateBecameAvailable(c.userId);           // 제안대기 ON → r 재타진
      const after = (await activeOffers([r.profileId, c.profileId])).length;
      record('31. onCandidateBecameAvailable — 후보 제안대기 ON 시 대기 일반요청 재타진',
        before === 0 && after === 1, `before=${before} after=${after}`);
    }
  } finally {
    await cleanup();
    if (pinId) await AppDataSource.query(`DELETE FROM pins WHERE slug = $1`, [PIN_SLUG]);
    await AppDataSource.destroy();
  }

  const passCount = results.filter((r) => r.pass).length;
  console.log(c.bold(`총 ${results.length}개 케이스: ${passCount} PASS / ${results.length - passCount} FAIL`));
  process.exit(passCount === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(c.red('[ERROR] 페어링 테스트 실패:'), err);
  process.exit(1);
});
