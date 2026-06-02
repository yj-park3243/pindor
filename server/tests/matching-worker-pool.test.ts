/**
 * 매칭 큐 워커 — 풀 크기·점수 범위 "실코드" 통합 테스트
 *
 * matching-algorithm.test.ts 는 워커 로직의 복제본(미러)을 검증한다. 이 테스트는
 * 실제 processMatchingQueue() 를 호출해 워커 본체(getEffectiveRange / findOptimalPairs /
 * 그룹핑)를 그대로 실행한다 → 미러와 실코드가 어긋나는 드리프트를 잡는 것이 목적.
 *
 * 단위 시나리오 13/14/15 와 동일 입력(rd=100, waitRatio≈0)을 실제 워커에 먹여
 * 같은 결과가 나오는지 확인한다:
 *   - case13: 6명 큰 점수차(200)  → 소규모 풀(≤6)이라 동적범위 비활성 → 3쌍 매칭
 *   - case14: 7명               → 소규모 비활성 → 동적범위(114)로 차200 차단, 차50만 매칭
 *   - case15: 7명 70점차         → BASE_RANGE 100이라 범위 114 > 70 → 3쌍 매칭
 *             (BASE_RANGE 가 50이면 범위 57 < 70 으로 0쌍 — 변경 변별 지점)
 *
 * 격리: 닉네임 prefix 'wpool_' 유저 + slug 'wpool-test-pin' 전용 핀만 생성/삭제.
 *       워커는 전체 WAITING 을 스캔하지만 전용 핀 그룹엔 이 테스트 요청만 존재한다.
 *
 * 실행(로컬 개발 DB):
 *   npx tsx tests/matching-worker-pool.test.ts
 * staging DB 대상(주의: RDS 직접 접근 가능할 때만. 막혀있으면 EC2에서 실행):
 *   DATABASE_URL=<staging> npx tsx tests/matching-worker-pool.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { processMatchingQueue } from '../src/workers/matching-queue.worker.js';
import { User, SportsProfile, MatchRequest } from '../src/entities/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  blue: (s: string) => `\x1b[36m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'wpool_';
const PIN_SLUG = 'wpool-test-pin';

// ── 전용 테스트 핀 확보 (level/좌표는 기존 핀에서 차용) ──
async function ensureTestPin(): Promise<string> {
  const rows = await AppDataSource.query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT 'wpool-test', $1, ST_GeogFromText('POINT(127.0 37.5)'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [PIN_SLUG],
  );
  if (!rows[0]) {
    throw new Error('pins 테이블에 최소 1개 핀이 필요합니다(level 참조용).');
  }
  return rows[0].id;
}

// ── wpool_ 유저 + 워커가 생성한 매칭/채팅까지 전부 삭제 ──
async function cleanupPool(): Promise<void> {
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
  await AppDataSource.query(`DELETE FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [ids]);
  await AppDataSource.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]);
}

interface PoolUser {
  userId: string;
  profileId: string;
  label: string;
}

// ── 점수 제어된 테스트 유저 1명 생성 (rd=100, isPlacement=false, 매너/연패 0) ──
async function createPoolUser(rating: number, idx: number): Promise<PoolUser> {
  const userRepo = AppDataSource.getRepository(User);
  const profRepo = AppDataSource.getRepository(SportsProfile);
  const nickname = `${NICK_PREFIX}${idx}_${rating}`;

  const user = await userRepo.save(
    userRepo.create({ nickname, status: 'ACTIVE' as any }) as any,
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
      glickoVolatility: 0.06,
      glickoLastUpdatedAt: null,
      isPlacement: false,
      lossStreak: 0,
      winStreak: 0,
      recentOpponentIds: [],
      mannerTotal: 0,
      mannerCount: 0,
      tier: 'BRONZE' as any,
    } as any) as any,
  );
  const prof = await profRepo.findOne({
    where: { userId: (user as any).id, sportType: 'GOLF' as any },
  });
  return { userId: (user as any).id, profileId: (prof as any).id, label: `r${rating}` };
}

// ── 같은 핀/종목/날짜의 WAITING 일반 요청 1건 생성 ──
async function createWaitingReq(u: PoolUser, pinId: string): Promise<void> {
  const reqRepo = AppDataSource.getRepository(MatchRequest);
  await reqRepo.save(
    reqRepo.create({
      requesterId: u.userId,
      sportsProfileId: u.profileId,
      pinId,
      sportType: 'GOLF' as any,
      requestType: 'SCHEDULED' as any,
      // 단위 시나리오 13/14/15 와 동일하게 날짜/슬롯 미지정 — 풀크기·점수범위만 변별.
      // (날짜 지정 시 워커의 desired_date 비교가 Date 인스턴스 단위라 별도 경로)
      desiredDate: null,
      desiredTimeSlot: null,
      minOpponentScore: 100,
      maxOpponentScore: 3000,
      genderPreference: 'ANY',
      status: 'WAITING' as any,
      isCasual: false,
      isAuto: false,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    } as any) as any,
  );
}

// ── 워커가 만든 PENDING_ACCEPT 매칭의 페어(정렬된 profileId 키) 집합 ──
async function matchedPairs(profileIds: string[]): Promise<Set<string>> {
  const rows = await AppDataSource.query(
    `SELECT requester_profile_id AS a, opponent_profile_id AS b FROM matches
     WHERE status = 'PENDING_ACCEPT'
       AND (requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[]))`,
    [profileIds],
  );
  const set = new Set<string>();
  for (const r of rows) set.add([r.a, r.b].sort().join('::'));
  return set;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

interface CaseResult {
  name: string;
  pass: boolean;
  detail: string;
}
const results: CaseResult[] = [];

async function runCase(
  name: string,
  ratings: number[],
  expectedPairs: [string, string][],
  expectedUnmatched: string[],
  pinId: string,
): Promise<void> {
  await cleanupPool();

  const users: PoolUser[] = [];
  for (let i = 0; i < ratings.length; i++) {
    users.push(await createPoolUser(ratings[i], i));
  }
  for (const u of users) await createWaitingReq(u, pinId);

  // 실제 워커 실행
  await processMatchingQueue();

  const pidToLabel = new Map(users.map((u) => [u.profileId, u.label]));
  const rawPairs = await matchedPairs(users.map((u) => u.profileId));

  const gotPairs = new Set(
    [...rawPairs].map((p) =>
      p
        .split('::')
        .map((id) => pidToLabel.get(id) ?? '?')
        .sort()
        .join('::'),
    ),
  );
  const expPairs = new Set(
    expectedPairs.map(([a, b]) => [a, b].sort().join('::')),
  );

  const matchedLabels = new Set<string>();
  for (const p of rawPairs) {
    for (const id of p.split('::')) matchedLabels.add(pidToLabel.get(id) ?? '?');
  }
  const unmatched = users.map((u) => u.label).filter((l) => !matchedLabels.has(l));

  let pass = sameSet(gotPairs, expPairs);
  for (const u of expectedUnmatched) if (!unmatched.includes(u)) pass = false;

  const detail =
    `매칭 ${gotPairs.size}쌍 [${[...gotPairs].join(', ')}]` +
    (unmatched.length ? ` · 미매칭 [${unmatched.join(', ')}]` : '');
  results.push({ name, pass, detail });

  const status = pass ? c.green('✅ PASS') : c.red('❌ FAIL');
  console.log(`${status}  ${name}`);
  console.log(`   ${detail}`);
  if (!pass) {
    console.log(c.yellow(`   기대 페어: [${[...expPairs].join(', ')}] / 기대 미매칭: [${expectedUnmatched.join(', ')}]`));
  }
  console.log();

  await cleanupPool();
}

async function main() {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  console.log(c.bold(c.blue('\n===== 매칭 큐 워커 실코드 통합 테스트 =====\n')));

  let pinId = '';
  try {
    pinId = await ensureTestPin();

    await runCase(
      '13. 6명 큰 점수차(200) → 소규모 풀(≤6) 동적범위 비활성으로 매칭',
      [1000, 1200, 1500, 1700, 2000, 2200],
      [['r1000', 'r1200'], ['r1500', 'r1700'], ['r2000', 'r2200']],
      [],
      pinId,
    );

    await runCase(
      '14. 7명 → 동적범위(114)로 차200 차단, 차50만 매칭',
      [1000, 1050, 1300, 1500, 1700, 2000, 2050],
      [['r1000', 'r1050'], ['r2000', 'r2050']],
      ['r1300', 'r1500', 'r1700'],
      pinId,
    );

    await runCase(
      '15. 7명 70점차 → BASE_RANGE 100(범위 114>70)으로 3쌍 매칭',
      [1000, 1070, 1300, 1370, 1600, 1670, 2000],
      [['r1000', 'r1070'], ['r1300', 'r1370'], ['r1600', 'r1670']],
      ['r2000'],
      pinId,
    );
  } finally {
    await cleanupPool();
    if (pinId) {
      await AppDataSource.query(`DELETE FROM pins WHERE slug = $1`, [PIN_SLUG]);
    }
    await AppDataSource.destroy();
  }

  const passCount = results.filter((r) => r.pass).length;
  console.log(c.bold(`총 ${results.length}개 케이스: ${passCount} PASS / ${results.length - passCount} FAIL`));
  if (passCount !== results.length) process.exit(1);
}

main().catch((err) => {
  console.error(c.red('[ERROR] 워커 풀 테스트 실패:'), err);
  process.exit(1);
});
