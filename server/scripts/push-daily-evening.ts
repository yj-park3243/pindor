/**
 * 수동/테스트용 전체발송 스크립트 (DAILY_EVENING).
 *
 * 정기 발송은 이제 BullMQ가 담당한다 — server 시작 시 push_campaigns(DAILY_EVENING)의
 * cronExpr 로 broadcast job 이 repeat 등록됨. (crontab 의 이 스크립트 라인은 제거됨)
 * 문구/on-off/딥링크/시각은 모두 DB push_campaigns 에서 관리.
 *
 * 즉시 발송:        npx tsx scripts/push-daily-evening.ts
 * 환경점검(발송X):  PUSH_DRY_RUN=1 npx tsx scripts/push-daily-evening.ts
 */

import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { initFirebase } from '../src/config/firebase.js';
import { broadcastCampaign } from '../src/shared/services/push-broadcast.service.js';

const CAMPAIGN_KEY = 'DAILY_EVENING';

async function main(): Promise<void> {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  initFirebase();

  const dryRun = process.env.PUSH_DRY_RUN === '1';
  const r = await broadcastCampaign(CAMPAIGN_KEY, { dryRun });
  console.info(`[DailyEvening] ${JSON.stringify(r)}`);

  await AppDataSource.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error('[DailyEvening] failed:', err);
  process.exit(1);
});
