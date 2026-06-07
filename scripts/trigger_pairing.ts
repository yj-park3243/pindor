import 'reflect-metadata';
import 'dotenv/config';
import { Queue } from 'bullmq';
import { AppDataSource } from './src/config/database.js';
import { bullmqRedis, getRedis } from './src/config/redis.js';
import { AutoMatchService } from './src/modules/matching/auto-match.service.js';
import { NotificationService } from './src/modules/notifications/notification.service.js';

// 자동매칭 페어링 1회 강제 트리거 (E2E 검증용).
// AUTO_PAIRING_IGNORE_SCHEDULE=true 로 실행하면 시간(09~22)/확률(7·11·19) 가드를 우회한다.
// spots-server/ 루트에 복사해서 실행: AUTO_PAIRING_IGNORE_SCHEDULE=true npx tsx trigger_pairing.ts
(async () => {
  await AppDataSource.initialize();
  const pushQueue = new Queue('send-push', { connection: bullmqRedis });
  const ns = new NotificationService(null, getRedis(), pushQueue);
  const svc = new AutoMatchService(AppDataSource, ns);
  console.log('[trigger] runPairing 시작 (IGNORE_SCHEDULE=' + process.env.AUTO_PAIRING_IGNORE_SCHEDULE + ')');
  await svc.runPairing();
  console.log('[trigger] runPairing 완료');
  process.exit(0);
})().catch((e) => {
  console.error('[trigger] 실패:', e);
  process.exit(1);
});
