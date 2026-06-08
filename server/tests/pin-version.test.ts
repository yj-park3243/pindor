/**
 * PinsService.getPinVersion — 핀 활성/비활성/삭제 감지 (클라이언트 캐시 무효화)
 *
 * 회귀 차단: v3 산식(`WHERE is_active=TRUE`)은 핀을 비활성화하면 count·MAX(updated_at)가
 * 생성 전 값으로 되돌아가 버전이 동일해져, 비활성화한 핀이 앱 캐시에 남는 버그가 있었다.
 * v4 산식(전체 DONG count + 활성 count)으로 비활성화/삭제/재활성화를 모두 감지하는지 검증.
 *
 * 격리: slug prefix 'pinver-' 전용 핀. 케이스마다 만들고 마지막에 일괄 정리.
 * 실행(로컬 개발 DB): npx tsx tests/pin-version.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { PinsService } from '../src/modules/pins/pins.service.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const query = (sql: string, params?: any[]) => AppDataSource.query(sql, params);

let pass = 0;
let fail = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    pass++;
    console.log(c.green(`  ✓ ${name}`));
  } catch (e) {
    fail++;
    console.log(c.red(`  ✗ ${name}\n      ${(e as Error).message}`));
  }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function cleanup(): Promise<void> {
  await query(`DELETE FROM pins WHERE slug LIKE 'pinver-%'`);
}

/** DONG 핀 생성 → id 반환 */
async function createPin(slug: string): Promise<string> {
  const r = await query(
    `INSERT INTO pins (name, slug, center, level, is_active)
     VALUES ('핀버전테스트', $1, ST_SetSRID(ST_MakePoint(127.0, 37.0), 4326)::geography, 'DONG', true)
     RETURNING id`,
    [slug],
  );
  return r[0].id;
}

async function main(): Promise<void> {
  await AppDataSource.initialize();
  const svc = new PinsService();

  try {
    await cleanup();

    await test('생성 → 비활성화 → 재활성화 마다 버전이 매번 바뀐다 (비활성화 미감지 버그 회귀)', async () => {
      const v0 = await svc.getPinVersion();

      const pinId = await createPin('pinver-test-1');
      const v1 = await svc.getPinVersion();
      assert(v1 !== v0, `핀 생성 후 버전이 안 바뀜: ${v0} == ${v1}`);

      // ★ 핵심: 비활성화 시 버전이 바뀌어야 함 (v3 산식이면 v0로 되돌아가 v1==... 안 바뀜)
      await query(`UPDATE pins SET is_active = false WHERE id = $1::uuid`, [pinId]);
      const v2 = await svc.getPinVersion();
      assert(v2 !== v1, `★비활성화 후 버전이 안 바뀜 (앱 캐시 미갱신 버그): ${v1} == ${v2}`);

      await query(`UPDATE pins SET is_active = true WHERE id = $1::uuid`, [pinId]);
      const v3 = await svc.getPinVersion();
      assert(v3 !== v2, `재활성화 후 버전이 안 바뀜: ${v2} == ${v3}`);
    });

    await test('삭제 시 버전이 바뀐다', async () => {
      const v0 = await svc.getPinVersion();
      const pinId = await createPin('pinver-test-2');
      const v1 = await svc.getPinVersion();
      assert(v1 !== v0, `핀 생성 후 버전이 안 바뀜: ${v0} == ${v1}`);

      await query(`DELETE FROM pins WHERE id = $1::uuid`, [pinId]);
      const v2 = await svc.getPinVersion();
      assert(v2 !== v1, `삭제 후 버전이 안 바뀜: ${v1} == ${v2}`);
    });

    await test('변경이 없으면 버전이 동일하다 (불필요한 재조회 방지)', async () => {
      const a = await svc.getPinVersion();
      const b = await svc.getPinVersion();
      assert(a === b, `변경 없는데 버전이 다름: ${a} != ${b}`);
    });

    await test('버전 형식은 "{updated}-{count}-{activeCount}-{schema}" 4파트', async () => {
      const v = await svc.getPinVersion();
      const parts = v.split('-');
      assert(parts.length === 4, `버전 파트 수 ${parts.length} (기대 4): ${v}`);
      assert(parts[3] === 'v4', `스키마 버전 ${parts[3]} (기대 v4)`);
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
