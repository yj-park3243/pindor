// 기존 단일 자동매칭 구독(auto_match_enabled + favorite_pin_id + preferred_sport_type)을
// auto_match_targets(복수구독)로 백필한다. docs/sport-hotspot-automatch-plan.md §9.
// 멱등 — ON CONFLICT DO NOTHING. 운영/로컬 모두 1회 실행.
import { AppDataSource } from '../src/config/database.js';

async function main() {
  await AppDataSource.initialize(); // synchronize:true → auto_match_targets 테이블 자동 생성

  const before = await AppDataSource.query<Array<{ count: number }>>(
    `SELECT COUNT(*)::int AS count FROM auto_match_targets`,
  );

  await AppDataSource.query(
    `INSERT INTO auto_match_targets (user_id, pin_id, sport_type)
     SELECT u.id, u.favorite_pin_id, u.preferred_sport_type::"SportType"
     FROM users u
     JOIN notification_settings ns ON ns.user_id = u.id AND ns.auto_match_enabled = true
     WHERE u.favorite_pin_id IS NOT NULL
       AND u.preferred_sport_type IS NOT NULL
       AND u.status = 'ACTIVE'
       AND EXISTS (
         SELECT 1 FROM sports_profiles sp
         WHERE sp.user_id = u.id
           AND sp.sport_type::text = u.preferred_sport_type
           AND sp.is_active = true
       )
     ON CONFLICT (user_id, pin_id, sport_type) DO NOTHING`,
  );

  const after = await AppDataSource.query<Array<{ count: number }>>(
    `SELECT COUNT(*)::int AS count FROM auto_match_targets`,
  );
  console.log(`backfill done. auto_match_targets: ${before[0].count} → ${after[0].count}`);

  await AppDataSource.destroy();
}

main().catch((e) => {
  console.error('backfill failed:', e?.message ?? e);
  process.exit(1);
});
