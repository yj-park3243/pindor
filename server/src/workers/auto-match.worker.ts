import 'reflect-metadata';
import 'dotenv/config';
import { Worker, Queue } from 'bullmq';
import { AppDataSource } from '../config/database.js';
import { bullmqRedis, getRedis } from '../config/redis.js';
import { AutoMatchService } from '../modules/matching/auto-match.service.js';
import { NotificationService } from '../modules/notifications/notification.service.js';

// ─────────────────────────────────────
// 자동 추천 매칭 워커
//  - auto-match-offer-next     : 다음 후보 타진
//  - auto-match-offer-timeout  : 후보(B) 응답 타임아웃 → 다음 후보
//  - auto-match-confirm-timeout: 요청자(A) 최종확인 타임아웃 → 취소·후보 해제
// ─────────────────────────────────────

let service: AutoMatchService | null = null;

// 백그라운드 페어링 주기 — 기본 10분 (staging E2E 에서 env로 단축 가능)
const PAIRING_INTERVAL_MS = parseInt(
  process.env.AUTO_PAIRING_INTERVAL_MS ?? `${10 * 60 * 1000}`,
  10,
);

async function getService(): Promise<AutoMatchService> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
    console.info('[AutoMatchWorker] AppDataSource initialized');
  }
  if (!service) {
    // 워커 프로세스엔 io(소켓 서버)가 없어 io=null 로 주입 — FCM 푸시 + DB 알림은 정상 발송된다.
    // (소켓 즉시 알림은 io 가 없어 생략되고, 앱은 main_tab 폴링으로 fallback)
    const pushQueue = new Queue('send-push', { connection: bullmqRedis });
    const notificationService = new NotificationService(null, getRedis(), pushQueue);
    service = new AutoMatchService(AppDataSource, notificationService);
  }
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
      if (job.name === 'offer-reminder') {
        await svc.handleOfferReminder(
          job.data.matchId as string,
          (job.data as any).candidateUserId as string,
        );
        return;
      }
      await svc.handleOfferTimeout(job.data.matchId as string);
    },
    { connection: bullmqRedis, concurrency: 4 },
  );

  const confirmTimeoutWorker = new Worker(
    'auto-match-confirm-timeout',
    async (job) => {
      const svc = await getService();
      if (job.name === 'confirm-reminder') {
        await svc.handleConfirmReminder(
          job.data.matchId as string,
          (job.data as any).reminderLabel as string,
        );
        return;
      }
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

  // 백그라운드 페어링 스케줄러 — setTimeout 재귀로 중첩 실행 방지
  const runPairingLoop = async () => {
    try {
      const svc = await getService();
      await svc.runPairing();
    } catch (e) {
      console.error('[AutoMatchWorker] runPairing failed:', e instanceof Error ? e.message : e);
    }
    setTimeout(runPairingLoop, PAIRING_INTERVAL_MS);
  };
  setTimeout(runPairingLoop, PAIRING_INTERVAL_MS);

  console.info(
    `[AutoMatchWorker] started (offer-next, offer-timeout, confirm-timeout, pairing@${PAIRING_INTERVAL_MS}ms)`,
  );
  return { offerNextWorker, offerTimeoutWorker, confirmTimeoutWorker };
}

// PM2 standalone 워커 프로세스로 직접 실행 시
if (process.env.STANDALONE_WORKER === 'true') {
  startAutoMatchWorkers();
}
