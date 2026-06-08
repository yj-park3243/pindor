/**
 * 리그 라이프사이클 워커 staging 검증 (일회성).
 * runLeagueLifecycle() 1회 실행으로 SCHEDULED(startsAt 과거)→ACTIVE,
 * ACTIVE(endsAt 과거)→ENDED 자동 전이가 일어나는지 확인.
 * 실행: npx tsx tests/league-lifecycle-staging.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { runLeagueLifecycle } from '../src/workers/league-lifecycle.worker.js';

const query = (sql: string, p?: any[]) => AppDataSource.query(sql, p);

async function makePin(slug: string, lng: number): Promise<string> {
  const r = await query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT $1, $1, ST_GeogFromText('POINT(${lng} 37.5)'), level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
    [slug],
  );
  return r[0].id;
}

async function cleanup(): Promise<void> {
  await query(`DELETE FROM league_entries WHERE league_id IN (SELECT id FROM leagues WHERE name LIKE 'lgcycle%')`);
  await query(`DELETE FROM leagues WHERE name LIKE 'lgcycle%'`);
}

async function main(): Promise<void> {
  await AppDataSource.initialize();
  try {
    await cleanup();
    const pinA = await makePin('lgcycle-pinA', 127.0);
    const pinB = await makePin('lgcycle-pinB', 127.1);

    // SCHEDULED (startsAt 과거) → ACTIVE 기대
    const schedId = (await query(
      `INSERT INTO leagues (slug,name,pin_id,sport_type,status,starts_at,ends_at,starting_score,min_games_for_rank)
       VALUES ('lgcycle-sched-'||floor(random()*1000000),'lgcycle-sched',$1::uuid,'GOLF'::"SportType",'SCHEDULED'::"LeagueStatus",
               NOW()-INTERVAL '1 minute', NOW()+INTERVAL '1 hour',1000,1) RETURNING id`,
      [pinA],
    ))[0].id;

    // ACTIVE (endsAt 과거) → ENDED 기대
    const activeId = (await query(
      `INSERT INTO leagues (slug,name,pin_id,sport_type,status,starts_at,ends_at,starting_score,min_games_for_rank)
       VALUES ('lgcycle-active-'||floor(random()*1000000),'lgcycle-active',$1::uuid,'GOLF'::"SportType",'ACTIVE'::"LeagueStatus",
               NOW()-INTERVAL '1 hour', NOW()-INTERVAL '1 minute',1000,1) RETURNING id`,
      [pinB],
    ))[0].id;

    console.log('워커 실행 전: SCHEDULED 1, ACTIVE(만료) 1 생성');
    await runLeagueLifecycle();

    const sched = (await query(`SELECT status FROM leagues WHERE id=$1::uuid`, [schedId]))[0];
    const active = (await query(`SELECT status, winner_user_id FROM leagues WHERE id=$1::uuid`, [activeId]))[0];

    const ok1 = sched.status === 'ACTIVE';
    const ok2 = active.status === 'ENDED';
    console.log(`${ok1 ? '✅' : '❌'} SCHEDULED(startsAt 과거) → ${sched.status} (기대 ACTIVE)`);
    console.log(`${ok2 ? '✅' : '❌'} ACTIVE(endsAt 과거) → ${active.status} (기대 ENDED, winner=${active.winner_user_id})`);
    console.log(`\n결과: ${(ok1 && ok2) ? 'PASS' : 'FAIL'}`);

    await cleanup();
    await query(`DELETE FROM pins WHERE slug IN ('lgcycle-pinA','lgcycle-pinB')`);
    process.exitCode = ok1 && ok2 ? 0 : 1;
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
