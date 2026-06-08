/**
 * 리그 + 핀 접근제어 "실코드" 통합 테스트
 *
 * 1) 핀 접근제어: PinsService.checkPinEligibility — 종목/연령/미인증 차단 + 통과
 * 2) 리그 점수 동결: 리그 ACTIVE 핀+종목 경기를 GamesService.submitResult 로 처리했을 때
 *    league_entries 에만 점수가 쌓이고 sports_profiles.current_score / ranking_entries 는
 *    "전혀 안 변하는"(동결) 것을 검증. score_histories 는 league_id 가 채워진다.
 * 3) 리그 마감 복귀: endLeague() 후에도 평소 랭킹이 시작 전 그대로(애초에 안 건드렸으니) 유지되고
 *    순위/winner 가 확정되는지.
 *
 * 격리: 닉네임 prefix 'lgpin_' 유저 + slug 'lgpin-cons-pin'(제약용)·'lgpin-league-pin'(리그용).
 * 실행(로컬 개발 DB + Redis): npx tsx tests/league-pin-integration.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { GamesService } from '../src/modules/games/games.service.js';
import { PinsService } from '../src/modules/pins/pins.service.js';
import { endLeague } from '../src/workers/league-lifecycle.service.js';
import { User, SportsProfile } from '../src/entities/index.js';
import type { INotificationService, NotificationPayload } from '../src/shared/types/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'lgpin_';
const CONS_PIN_SLUG = 'lgpin-cons-pin';
const LEAGUE_PIN_SLUG = 'lgpin-league-pin';
const query = (sql: string, params?: any[]) => AppDataSource.query(sql, params);

class MockNotif implements INotificationService {
  sent: NotificationPayload[] = [];
  async send(p: NotificationPayload): Promise<void> { this.sent.push(p); }
  async sendBulk(ps: NotificationPayload[]): Promise<void> { this.sent.push(...ps); }
}

let gsvc: GamesService;
let psvc: PinsService;
let idxCounter = 0;

async function ensureTestPin(slug: string): Promise<string> {
  const rows = await query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT $2, $1, ST_GeogFromText('POINT(127.0 37.5)'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [slug, slug],
  );
  if (!rows[0]) throw new Error('pins 테이블에 최소 1개 핀이 필요합니다(level 참조용).');
  return rows[0].id;
}

interface Player { userId: string; profileId: string; }

async function createPlayer(
  pinId: string,
  opts: { score?: number; gamesPlayed?: number; ageYears?: number; verified?: boolean; birthNull?: boolean } = {},
): Promise<Player> {
  const { score = 1000, gamesPlayed = 10, ageYears = 30, verified = true, birthNull = false } = opts;
  const userRepo = AppDataSource.getRepository(User);
  const profRepo = AppDataSource.getRepository(SportsProfile);
  const nickname = `${NICK_PREFIX}${idxCounter++}`;
  const birthDate = birthNull ? null : new Date(Date.now() - Math.round(ageYears * 365.25 * 86400000));

  const user = await userRepo.save(
    userRepo.create({
      nickname, status: 'ACTIVE' as any, isVerified: verified, favoritePinId: pinId, birthDate,
    } as any) as any,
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

/** 매칭 성사(CHAT) + 양쪽 만남확인 + 결과입력 대기(PENDING) 게임 시드 (pin_id 포함) */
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

/** 리그 생성 (기본 ACTIVE, 현재 기간) */
async function createLeague(
  pinId: string,
  opts: { status?: string; startMinAgo?: number; endMinAhead?: number; minGames?: number } = {},
): Promise<string> {
  const { status = 'ACTIVE', startMinAgo = 60, endMinAhead = 60, minGames = 1 } = opts;
  // 같은 핀의 기존 테스트 리그 정리 (운영은 어드민이 동시 1개를 강제하므로 ACTIVE 중복 없음)
  await query(`DELETE FROM league_entries WHERE league_id IN (SELECT id FROM leagues WHERE pin_id=$1::uuid AND name='lgpin-test')`, [pinId]);
  await query(`DELETE FROM leagues WHERE pin_id=$1::uuid AND name='lgpin-test'`, [pinId]);
  const startsAt = new Date(Date.now() - startMinAgo * 60 * 1000);
  const endsAt = new Date(Date.now() + endMinAhead * 60 * 1000);
  const slug = `lgpin-league-${idxCounter++}`;
  const r = await query(
    `INSERT INTO leagues (slug, name, pin_id, sport_type, status, starts_at, ends_at, starting_score, min_games_for_rank)
     VALUES ($1, 'lgpin-test', $2::uuid, 'GOLF'::"SportType", $3::"LeagueStatus", $4, $5, 1000, $6)
     RETURNING id`,
    [slug, pinId, status, startsAt, endsAt, minGames],
  );
  return r[0].id;
}

async function profileRow(profileId: string): Promise<any> {
  const r = await query(
    `SELECT current_score, display_score, tier, wins, losses, draws, games_played FROM sports_profiles WHERE id = $1::uuid`,
    [profileId],
  );
  return r[0];
}

async function cleanup(): Promise<void> {
  // 리그 entries → leagues 순서 (FK: league_entries.league_id → leagues.id)
  await query(`DELETE FROM league_entries WHERE league_id IN (SELECT id FROM leagues WHERE name = 'lgpin-test')`);
  await query(`DELETE FROM leagues WHERE name = 'lgpin-test'`);
  const users = await query(`SELECT id FROM users WHERE nickname LIKE $1`, [NICK_PREFIX + '%']);
  if (users.length === 0) return;
  const ids = users.map((u: any) => u.id);
  await query(`DELETE FROM league_entries WHERE user_id = ANY($1::uuid[])`, [ids]);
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

let pass = 0, fail = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); console.log(c.green('✅ PASS'), ' ' + name); pass++; }
  catch (e: any) { console.log(c.red('❌ FAIL'), ' ' + name + '\n    →', e?.message ?? e); fail++; }
}
function assert(cond: any, msg: string): void { if (!cond) throw new Error(msg); }

async function main(): Promise<void> {
  await AppDataSource.initialize();
  gsvc = new GamesService(AppDataSource, new MockNotif());
  psvc = new PinsService();
  const consPinId = await ensureTestPin(CONS_PIN_SLUG);
  const leaguePinId = await ensureTestPin(LEAGUE_PIN_SLUG);

  try {
    await cleanup();

    // ───────── 핀 접근제어 (checkPinEligibility) ─────────

    await test('P1. 종목 제약: allowed_sports=[TENNIS] 핀에서 GOLF → SPORT_NOT_ALLOWED', async () => {
      await query(`UPDATE pins SET allowed_sports = ARRAY['TENNIS'], min_age=NULL, max_age=NULL WHERE id=$1`, [consPinId]);
      const p = await createPlayer(consPinId);
      const e = await psvc.checkPinEligibility(p.userId, consPinId, 'GOLF');
      assert(!e.ok && e.reason === 'SPORT_NOT_ALLOWED', `reason=${e.reason} ok=${e.ok}`);
    });

    await test('P2. 종목 제약: allowed_sports=[GOLF] 핀에서 GOLF → 통과', async () => {
      await query(`UPDATE pins SET allowed_sports = ARRAY['GOLF'], min_age=NULL, max_age=NULL WHERE id=$1`, [consPinId]);
      const p = await createPlayer(consPinId);
      const e = await psvc.checkPinEligibility(p.userId, consPinId, 'GOLF');
      assert(e.ok, `통과 실패 reason=${e.reason}`);
    });

    await test('P3. 연령 제약: min_age=20 핀에 15세 → AGE_NOT_ALLOWED', async () => {
      await query(`UPDATE pins SET allowed_sports=NULL, min_age=20, max_age=NULL WHERE id=$1`, [consPinId]);
      const young = await createPlayer(consPinId, { ageYears: 15 });
      const e = await psvc.checkPinEligibility(young.userId, consPinId);
      assert(!e.ok && e.reason === 'AGE_NOT_ALLOWED', `reason=${e.reason} ok=${e.ok}`);
    });

    await test('P4. 연령 제약: min_age=20 핀에 25세 → 통과', async () => {
      await query(`UPDATE pins SET allowed_sports=NULL, min_age=20, max_age=NULL WHERE id=$1`, [consPinId]);
      const adult = await createPlayer(consPinId, { ageYears: 25 });
      const e = await psvc.checkPinEligibility(adult.userId, consPinId);
      assert(e.ok, `통과 실패 reason=${e.reason}`);
    });

    await test('P5. 연령 제약 + 미인증(birthDate null) → VERIFY_REQUIRED', async () => {
      await query(`UPDATE pins SET allowed_sports=NULL, min_age=20, max_age=NULL WHERE id=$1`, [consPinId]);
      const noBirth = await createPlayer(consPinId, { birthNull: true });
      const e = await psvc.checkPinEligibility(noBirth.userId, consPinId);
      assert(!e.ok && e.reason === 'VERIFY_REQUIRED', `reason=${e.reason} ok=${e.ok}`);
    });

    await test('P6. 제약 없는 핀 → 항상 통과', async () => {
      await query(`UPDATE pins SET allowed_sports=NULL, min_age=NULL, max_age=NULL WHERE id=$1`, [consPinId]);
      const p = await createPlayer(consPinId, { birthNull: true });
      const e = await psvc.checkPinEligibility(p.userId, consPinId, 'GOLF');
      assert(e.ok, `제약 없는데 차단됨 reason=${e.reason}`);
    });

    // ───────── 리그 점수 동결 ─────────

    await test('L1. 리그 ACTIVE 핀 경기 → league_entries 변동 + 평소 점수/랭킹 동결', async () => {
      // 제약 없는 리그 핀 보장
      await query(`UPDATE pins SET allowed_sports=NULL, min_age=NULL, max_age=NULL WHERE id=$1`, [leaguePinId]);
      const leagueId = await createLeague(leaguePinId);
      const req = await createPlayer(leaguePinId, { score: 1000 });
      const opp = await createPlayer(leaguePinId, { score: 1000 });
      const gameId = await seedConfirmedGame(req, opp, leaguePinId);

      // 요청자 WIN
      await gsvc.submitResult(req.userId, gameId, { myScore: 7, opponentScore: 3, claimedResult: 'WIN' } as any);
      await gsvc.submitResult(opp.userId, gameId, { myScore: 3, opponentScore: 7, claimedResult: 'LOSS' } as any);

      // league_entries: 양측 점수 변동
      const le = await query(
        `SELECT user_id, score, games_played, wins, losses FROM league_entries WHERE league_id=$1::uuid ORDER BY score DESC`,
        [leagueId],
      );
      assert(le.length === 2, `league_entries ${le.length}건 (기대 2)`);
      assert(le[0].score > 1000 && le[1].score < 1000, `리그 점수 미변동 ${le[0].score}/${le[1].score}`);
      assert(le[0].games_played === 1 && le[1].games_played === 1, '리그 games_played 미증가');

      // 평소 점수 동결: sports_profiles.current_score 1000 그대로
      const r = await profileRow(req.profileId), o = await profileRow(opp.profileId);
      assert(r.current_score === 1000 && o.current_score === 1000,
        `평소 점수 동결 실패 req=${r.current_score} opp=${o.current_score}`);
      assert(r.games_played === 10 && o.games_played === 10, `평소 games_played 변함 req=${r.games_played} opp=${o.games_played}`);
      assert(r.wins === 0 && o.losses === 0, `평소 전적 변함 req.wins=${r.wins} opp.losses=${o.losses}`);

      // ranking_entries: 동결 (해당 프로필에 생성 안 됨)
      const re = await query(
        `SELECT count(*)::int AS n FROM ranking_entries WHERE sports_profile_id IN ($1::uuid, $2::uuid)`,
        [req.profileId, opp.profileId],
      );
      assert(re[0].n === 0, `ranking_entries 동결 실패: ${re[0].n}건 생성됨`);

      // score_histories: league_id 채워진 2건
      const sh = await query(`SELECT league_id, change_type FROM score_histories WHERE game_id=$1::uuid`, [gameId]);
      assert(sh.length === 2, `score_histories ${sh.length}건`);
      assert(sh.every((x: any) => x.league_id === leagueId), 'score_histories.league_id 미기록');

      // 게임/매치 마무리
      const g = await query(`SELECT result_status FROM games WHERE id=$1::uuid`, [gameId]);
      assert(g[0].result_status === 'VERIFIED', `game=${g[0].result_status}`);
    });

    await test('L2. 리그 마감(endLeague) → winner 확정 + 평소 랭킹 여전히 동결', async () => {
      await query(`UPDATE pins SET allowed_sports=NULL, min_age=NULL, max_age=NULL WHERE id=$1`, [leaguePinId]);
      const leagueId = await createLeague(leaguePinId, { minGames: 1 });
      const winner = await createPlayer(leaguePinId, { score: 1000 });
      const loser = await createPlayer(leaguePinId, { score: 1000 });
      const gameId = await seedConfirmedGame(winner, loser, leaguePinId);
      await gsvc.submitResult(winner.userId, gameId, { myScore: 7, opponentScore: 3, claimedResult: 'WIN' } as any);
      await gsvc.submitResult(loser.userId, gameId, { myScore: 3, opponentScore: 7, claimedResult: 'LOSS' } as any);

      const winnerUserId = await endLeague(leagueId);
      assert(winnerUserId === winner.userId, `winner 불일치 got=${winnerUserId} exp=${winner.userId}`);

      const lg = await query(`SELECT status, winner_user_id FROM leagues WHERE id=$1::uuid`, [leagueId]);
      assert(lg[0].status === 'ENDED', `리그 status=${lg[0].status}`);
      assert(lg[0].winner_user_id === winner.userId, `winner_user_id=${lg[0].winner_user_id}`);

      // rank 확정
      const le = await query(`SELECT user_id, rank FROM league_entries WHERE league_id=$1::uuid ORDER BY rank`, [leagueId]);
      assert(le[0].rank === 1 && le[0].user_id === winner.userId, `1위 확정 실패 rank=${le[0]?.rank}`);

      // 마감 후에도 평소 점수 동결 (애초에 안 건드렸으니 그대로 = "원래대로 복귀")
      const w = await profileRow(winner.profileId), l = await profileRow(loser.profileId);
      assert(w.current_score === 1000 && l.current_score === 1000,
        `마감 후 평소 점수 변함 w=${w.current_score} l=${l.current_score}`);
    });

    console.log(c.bold(`\n총 ${pass + fail}개 케이스: ${pass} PASS / ${fail} FAIL`));
  } finally {
    await cleanup();
    await query(`DELETE FROM pins WHERE slug IN ($1, $2)`, [CONS_PIN_SLUG, LEAGUE_PIN_SLUG]);
    await AppDataSource.destroy();
  }
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
