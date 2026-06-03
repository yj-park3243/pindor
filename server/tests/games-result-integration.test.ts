/**
 * 매칭 이후 점수 변동 — GamesService 결과 처리 "실코드" 통합 테스트
 *
 * 매칭 성사(Match CHAT) → 양쪽 만남확인 → 양측 경기결과 제출(submitResult)이 일치하면
 * resolveClaimedResults → applyEloChanges 로 양측 점수(displayScore/currentScore)·티어·
 * 전적(wins/losses)·score_histories 가 실제 DB 에 반영되는지 검증한다. 점수 변동 공식 자체는
 * elo.test.ts(순수 단위)가 담당하고, 여기서는 "경기 결과가 점수·티어에 반영되는 전체 흐름"을 본다.
 *
 * 격리: 닉네임 prefix 'gres_' 유저 + slug 'gres-test-pin'. 알림은 MockNotif 로 가로챈다.
 * 실행: npx tsx tests/games-result-integration.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { GamesService } from '../src/modules/games/games.service.js';
import { User, SportsProfile } from '../src/entities/index.js';
import type { INotificationService, NotificationPayload } from '../src/shared/types/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'gres_';
const PIN_SLUG = 'gres-test-pin';
const query = (sql: string, params?: any[]) => AppDataSource.query(sql, params);

class MockNotif implements INotificationService {
  sent: NotificationPayload[] = [];
  async send(p: NotificationPayload): Promise<void> { this.sent.push(p); }
  async sendBulk(ps: NotificationPayload[]): Promise<void> { this.sent.push(...ps); }
}

let svc: GamesService;
let idxCounter = 0;

async function ensureTestPin(): Promise<string> {
  const rows = await query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT 'gres-test', $1, ST_GeogFromText('POINT(127.0 37.5)'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [PIN_SLUG],
  );
  if (!rows[0]) throw new Error('pins 테이블에 최소 1개 핀이 필요합니다.');
  return rows[0].id;
}

async function cleanup(): Promise<void> {
  const users = await query(`SELECT id FROM users WHERE nickname LIKE $1`, [NICK_PREFIX + '%']);
  if (users.length === 0) return;
  const ids = users.map((u: any) => u.id);
  const profs = await query(`SELECT id FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  const pids = profs.map((p: any) => p.id);

  if (pids.length) {
    const matches = await query(
      `SELECT id, chat_room_id FROM matches WHERE requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[])`,
      [pids],
    );
    const mids = matches.map((m: any) => m.id);
    const crids = matches.map((m: any) => m.chat_room_id).filter(Boolean);
    if (mids.length) {
      const games = await query(`SELECT id FROM games WHERE match_id = ANY($1::uuid[])`, [mids]);
      const gids = games.map((g: any) => g.id);
      if (gids.length) {
        await query(`DELETE FROM result_confirmations WHERE game_id = ANY($1::uuid[])`, [gids]);
        await query(`DELETE FROM score_histories WHERE game_id = ANY($1::uuid[])`, [gids]);
        await query(`DELETE FROM games WHERE id = ANY($1::uuid[])`, [gids]);
      }
      await query(`DELETE FROM match_acceptances WHERE match_id = ANY($1::uuid[])`, [mids]);
    }
    if (crids.length) await query(`DELETE FROM messages WHERE chat_room_id = ANY($1::uuid[])`, [crids]);
    if (mids.length) await query(`DELETE FROM matches WHERE id = ANY($1::uuid[])`, [mids]);
    if (crids.length) await query(`DELETE FROM chat_rooms WHERE id = ANY($1::uuid[])`, [crids]);
    await query(`DELETE FROM score_histories WHERE sports_profile_id = ANY($1::uuid[])`, [pids]);
    await query(`DELETE FROM ranking_entries WHERE sports_profile_id = ANY($1::uuid[])`, [pids]);
  }
  await query(`DELETE FROM match_requests WHERE requester_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM pin_activities WHERE user_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM notification_settings WHERE user_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
}

interface Player { userId: string; profileId: string; }

async function createPlayer(pinId: string, score = 1000, gamesPlayed = 10): Promise<Player> {
  const userRepo = AppDataSource.getRepository(User);
  const profRepo = AppDataSource.getRepository(SportsProfile);
  const nickname = `${NICK_PREFIX}${idxCounter++}`;
  const user = await userRepo.save(
    userRepo.create({ nickname, status: 'ACTIVE' as any, isVerified: true, favoritePinId: pinId }) as any,
  );
  await profRepo.save(
    profRepo.create({
      userId: (user as any).id, sportType: 'GOLF' as any, displayName: nickname,
      initialScore: score, currentScore: score, displayScore: score,
      glickoRating: score, glickoRd: 80, glickoVolatility: 0.06,
      gamesPlayed, isPlacement: false, tier: 'BRONZE' as any, gHandicap: 0,
    } as any) as any,
  );
  const prof = await profRepo.findOne({ where: { userId: (user as any).id, sportType: 'GOLF' as any } });
  return { userId: (user as any).id, profileId: (prof as any).id };
}

// 매칭 성사(CHAT) + 양쪽 만남확인 + 결과입력 대기(PENDING) 게임 시드
async function seedConfirmedGame(req: Player, opp: Player, pinId: string): Promise<string> {
  const m = await query(
    `INSERT INTO matches
       (requester_profile_id, opponent_profile_id, sport_type, status, pin_id,
        requester_met_confirmed_at, opponent_met_confirmed_at, auto_matched)
     VALUES ($1::uuid, $2::uuid, 'GOLF', 'CHAT', $3::uuid, NOW(), NOW(), false)
     RETURNING id`,
    [req.profileId, opp.profileId, pinId],
  );
  const matchId = m[0].id;
  const g = await query(
    `INSERT INTO games (match_id, sport_type, result_status, result_input_deadline)
     VALUES ($1::uuid, 'GOLF', 'PENDING', NOW() + INTERVAL '72 hours') RETURNING id`,
    [matchId],
  );
  return g[0].id;
}

async function profileRow(profileId: string): Promise<any> {
  const r = await query(
    `SELECT current_score, display_score, tier, wins, losses, draws, games_played FROM sports_profiles WHERE id = $1::uuid`,
    [profileId],
  );
  return r[0];
}
async function gameRow(gameId: string): Promise<any> {
  const r = await query(`SELECT result_status, winner_profile_id FROM games WHERE id = $1::uuid`, [gameId]);
  return r[0];
}

let pass = 0, fail = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); console.log(c.green('✅ PASS'), ' ' + name); pass++; }
  catch (e: any) { console.log(c.red('❌ FAIL'), ' ' + name + '\n    →', e?.message ?? e); fail++; }
}
function assert(cond: any, msg: string): void { if (!cond) throw new Error(msg); }

async function main(): Promise<void> {
  await AppDataSource.initialize();
  svc = new GamesService(AppDataSource, new MockNotif());
  const pinId = await ensureTestPin();

  try {
    await cleanup();

    // ── 1. 승패 일치 → 승자 점수↑ / 패자 점수↓ + score_history 2건 + VERIFIED + COMPLETED ──
    await test('1. 승패 결과 → 승자 점수 상승 / 패자 하락 + score_history 2건 + 게임 VERIFIED', async () => {
      const req = await createPlayer(pinId, 1000), opp = await createPlayer(pinId, 1000);
      const gameId = await seedConfirmedGame(req, opp, pinId);
      // 양측 제출(요청자 WIN / 상대 LOSS) → claimed 일치 → resolveClaimedResults → applyEloChanges
      await svc.submitResult(req.userId, gameId, { myScore: 3, opponentScore: 7, claimedResult: 'WIN' } as any);
      await svc.submitResult(opp.userId, gameId, { myScore: 7, opponentScore: 3, claimedResult: 'LOSS' } as any);

      const g = await gameRow(gameId);
      assert(g.result_status === 'VERIFIED', `game=${g.result_status}`);
      assert(g.winner_profile_id === req.profileId, `winner=${g.winner_profile_id}`);

      const r = await profileRow(req.profileId), o = await profileRow(opp.profileId);
      assert(r.current_score > 1000, `승자 점수 미상승: ${r.current_score}`);
      assert(o.current_score < 1000, `패자 점수 미하락: ${o.current_score}`);
      assert(r.wins === 1 && o.losses === 1, `전적 오류 req.wins=${r.wins} opp.losses=${o.losses}`);
      assert(r.games_played === 11 && o.games_played === 11, `gamesPlayed 미증가`);

      const sh = await query(`SELECT change_type, score_change FROM score_histories WHERE game_id = $1::uuid`, [gameId]);
      assert(sh.length === 2, `score_history ${sh.length}건`);
      assert(sh.some((x: any) => x.change_type === 'GAME_WIN' && x.score_change > 0), '승자 GAME_WIN(+) 없음');
      assert(sh.some((x: any) => x.change_type === 'GAME_LOSS' && x.score_change < 0), '패자 GAME_LOSS(-) 없음');

      const mc = await query(`SELECT status FROM matches WHERE id = (SELECT match_id FROM games WHERE id = $1::uuid)`, [gameId]);
      assert(mc[0].status === 'COMPLETED', `match=${mc[0].status}`);
    });

    // ── 2. 무승부 → 양측 draws+1, winStreak 리셋, 변동 소폭 ──
    await test('2. 무승부 결과 → 양측 draws+1, 점수 변동 동점수 기준 소폭', async () => {
      const req = await createPlayer(pinId, 1000), opp = await createPlayer(pinId, 1000);
      const gameId = await seedConfirmedGame(req, opp, pinId);
      await svc.submitResult(req.userId, gameId, { myScore: 5, opponentScore: 5, claimedResult: 'DRAW' } as any);
      await svc.submitResult(opp.userId, gameId, { myScore: 5, opponentScore: 5, claimedResult: 'DRAW' } as any);

      const g = await gameRow(gameId);
      assert(g.result_status === 'VERIFIED', `game=${g.result_status}`);
      const r = await profileRow(req.profileId), o = await profileRow(opp.profileId);
      assert(r.draws === 1 && o.draws === 1, `draws req=${r.draws} opp=${o.draws}`);
      // 동점수 무승부 → ELO 변동 0, glicko 소폭. 점수 급변 없음(±20 이내)
      assert(Math.abs(r.current_score - 1000) <= 20 && Math.abs(o.current_score - 1000) <= 20,
        `무승부 변동 과다 req=${r.current_score} opp=${o.current_score}`);
    });

    // ── 3. 결과 불일치(양측 WIN 주장) → DRAW_AUTO 자동 무승부(PRD §2.4, ELO 즉시 반영) ──
    await test('3. 결과 불일치(양측 WIN 주장) → DRAW_AUTO 자동무승부 + winner null + 양측 draws', async () => {
      const req = await createPlayer(pinId, 1000), opp = await createPlayer(pinId, 1000);
      const gameId = await seedConfirmedGame(req, opp, pinId);
      await svc.submitResult(req.userId, gameId, { myScore: 3, opponentScore: 7, claimedResult: 'WIN' } as any);
      await svc.submitResult(opp.userId, gameId, { myScore: 3, opponentScore: 7, claimedResult: 'WIN' } as any);

      const g = await gameRow(gameId);
      assert(g.result_status === 'DRAW_AUTO', `game=${g.result_status}`);
      assert(g.winner_profile_id === null, `불일치인데 승자 지정됨: ${g.winner_profile_id}`);
      const r = await profileRow(req.profileId), o = await profileRow(opp.profileId);
      assert(r.draws === 1 && o.draws === 1, `draws req=${r.draws} opp=${o.draws}`);
      // 동점수 무승부 → ELO 변동 0, 점수 급변 없음
      assert(Math.abs(r.current_score - 1000) <= 20 && Math.abs(o.current_score - 1000) <= 20,
        `변동 과다 req=${r.current_score} opp=${o.current_score}`);
    });

    // ── 4. 언더독 승리 → 승자 큰 폭 상승(점수차 반영) ──
    await test('4. 언더독(900) 승리 → 강자(1300)보다 큰 폭 상승', async () => {
      const under = await createPlayer(pinId, 900), strong = await createPlayer(pinId, 1300);
      const gameId = await seedConfirmedGame(under, strong, pinId);
      await svc.submitResult(under.userId, gameId, { myScore: 3, opponentScore: 7, claimedResult: 'WIN' } as any);
      await svc.submitResult(strong.userId, gameId, { myScore: 7, opponentScore: 3, claimedResult: 'LOSS' } as any);

      const u = await profileRow(under.profileId), s = await profileRow(strong.profileId);
      const underGain = u.current_score - 900;
      assert(underGain > 0, `언더독 미상승: ${u.current_score}`);
      assert(s.current_score < 1300, `강자 미하락: ${s.current_score}`);
      // 언더독 상승폭이 동점수 무승부(≈0)보다 의미있게 큼
      assert(underGain >= 10, `언더독 상승폭 과소: +${underGain}`);
    });

    console.log(c.bold(`\n총 ${pass + fail}개 케이스: ${pass} PASS / ${fail} FAIL`));
  } finally {
    await cleanup();
    if (pinId) await query(`DELETE FROM pins WHERE slug = $1`, [PIN_SLUG]);
    await AppDataSource.destroy();
  }
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
