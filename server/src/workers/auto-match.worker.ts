import 'reflect-metadata';
import 'dotenv/config';
import { Worker } from 'bullmq';
import { AppDataSource } from '../config/database.js';
import { bullmqRedis } from '../config/redis.js';
import { AutoMatchService } from '../modules/matching/auto-match.service.js';

// ─────────────────────────────────────
// 자동 추천 매칭 워커
//  - auto-match-offer-next     : 다음 후보 타진
//  - auto-match-offer-timeout  : 후보(B) 응답 타임아웃 → 다음 후보
//  - auto-match-confirm-timeout: 요청자(A) 최종확인 타임아웃 → 취소·후보 해제
// ─────────────────────────────────────

let service: AutoMatchService | null = null;

async function getService(): Promise<AutoMatchService> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
    console.info('[AutoMatchWorker] AppDataSource initialized');
  }
  if (!service) service = new AutoMatchService(AppDataSource);
  return service;
}

export function startAutoMatchWorkers() {
  const offerNextWorker = new Worker(
    'auto-match-offer-next',
    async (job) => {
      const svc = await getService();
      await svc.offerNext(job.data.requestId as string);
    },
    { connection: bullmqRedis, concurrency: 4 },
  );

  const offerTimeoutWorker = new Worker(
    'auto-match-offer-timeout',
    async (job) => {
      const svc = await getService();
      await svc.handleOfferTimeout(job.data.matchId as string);
    },
    { connection: bullmqRedis, concurrency: 4 },
  );

  const confirmTimeoutWorker = new Worker(
    'auto-match-confirm-timeout',
    async (job) => {
      const svc = await getService();
      await svc.handleConfirmTimeout(job.data.matchId as string);
    },
    { connection: bullmqRedis, concurrency: 4 },
  );

  offerNextWorker.on('failed', (job, err) =>
    console.error('[AutoMatchWorker] offer-next failed:', job?.id, err?.message),
  );
  offerTimeoutWorker.on('failed', (job, err) =>
    console.error('[AutoMatchWorker] offer-timeout failed:', job?.id, err?.message),
  );
  confirmTimeoutWorker.on('failed', (job, err) =>
    console.error('[AutoMatchWorker] confirm-timeout failed:', job?.id, err?.message),
  );

  console.info('[AutoMatchWorker] started (offer-next, offer-timeout, confirm-timeout)');
  return { offerNextWorker, offerTimeoutWorker, confirmTimeoutWorker };
}

// PM2 standalone 워커 프로세스로 직접 실행 시
if (process.env.STANDALONE_WORKER === 'true') {
  startAutoMatchWorkers();
}
