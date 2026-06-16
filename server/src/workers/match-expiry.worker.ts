import { Worker, Queue, Job } from 'bullmq';
import { AppDataSource } from '../config/database.js';
import { redis, bullmqRedis } from '../config/redis.js';
import type { MatchExpiryJobData } from '../shared/types/index.js';
import { MatchRequest } from '../entities/index.js';
import { MatchRequestStatus, AutoMatchState } from '../entities/index.js';
import { AutoMatchService } from '../modules/matching/auto-match.service.js';
import { NotificationService } from '../modules/notifications/notification.service.js';

// 진행중 자동매칭 좀비(타임아웃 잡 유실) 폴백 정리용 — lazy 싱글턴
let _autoMatchService: AutoMatchService | null = null;
function getAutoMatchService(): AutoMatchService {
  if (!_autoMatchService) _autoMatchService = new AutoMatchService(AppDataSource);
  return _autoMatchService;
}

// 만료 알림을 워커가 직접 영속 발송(DB+FCM)하기 위한 NotificationService — io 없음(워커).
// pub/sub 은 비영속이라 match-api 재시작 중 publish 시 유실되므로 직접 발송으로 대체.
let _expiryNotificationService: NotificationService | null = null;
function getExpiryNotificationService(): NotificationService {
  if (!_expiryNotificationService) {
    const pushQueue = new Queue('send-push', { connection: bullmqRedis });
    _expiryNotificationService = new NotificationService(null, redis, pushQueue);
  }
  return _expiryNotificationService;
}

// 진행중 자동요청을 정상 타임아웃 잡이 먼저 처리하도록 보장하는 유예 시간
const AUTO_INFLIGHT_GRACE_MS = parseInt(
  process.env.AUTO_INFLIGHT_GRACE_MS ?? `${5 * 60 * 1000}`,
  10,
);

// ─────────────────────────────────────
// 매칭 요청 만료 처리 Worker
// ─────────────────────────────────────

export const matchExpiryQueue = new Queue<MatchExpiryJobData>('match-expiry', {
  connection: bullmqRedis,
  // 타임아웃 잡 유실(좀비) 방어 — 핸들러 일시 오류 시 재시도. auto-match 큐와 동일 옵션.
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential' as const, delay: 30000 },
    removeOnComplete: 100,
    removeOnFail: 50,
  },
});

export const matchExpiryWorker = new Worker<MatchExpiryJobData>(
  'match-expiry',
  async (job: Job<MatchExpiryJobData>) => {
    const { matchRequestId } = job.data;
    const matchRequestRepo = AppDataSource.getRepository(MatchRequest);

    const request = await matchRequestRepo.findOne({ where: { id: matchRequestId } });

    if (!request) {
      console.info(`[MatchExpiryWorker] Request not found: ${matchRequestId}`);
      return;
    }

    if (request.status !== MatchRequestStatus.WAITING) {
      console.info(
        `[MatchExpiryWorker] Request already processed (${request.status}): ${matchRequestId}`,
      );
      return;
    }

    // 진행 중인 자동매칭 제안(OFFERING/REQUESTER_CONFIRM): grace 내면 offer/confirm 타임아웃
    // 잡이 처리하므로 가로채지 않는다(가로채면 onConfirmed 가드로 성사 차단). grace 초과면
    // 타임아웃 잡 유실 좀비로 보고 expireRequest 로 Match/offer/acceptance 동반 종결(폴백).
    // 동시 모드(isAuto=false)도 autoState=OFFERING 을 쓰므로 isAuto 가 아니라 autoState 로 판정한다.
    // (isAuto 기준이면 동시 모드 in-flight Match/offer 가 정리되지 않아 좀비→유령 성사 위험)
    if (
      request.autoState === AutoMatchState.OFFERING ||
      request.autoState === AutoMatchState.REQUESTER_CONFIRM
    ) {
      if (Date.now() < new Date(request.expiresAt).getTime() + AUTO_INFLIGHT_GRACE_MS) {
        console.info(
          `[MatchExpiryWorker] Skip in-progress auto request within grace (${request.autoState}): ${matchRequestId}`,
        );
        return;
      }
      console.info(
        `[MatchExpiryWorker] Grace-expired in-progress auto request → expireRequest: ${matchRequestId}`,
      );
      await getAutoMatchService().expireRequest(matchRequestId);
      return;
    }

    // WAITING 상태이고 만료 시간이 지났으면 EXPIRED로 변경
    if (new Date() >= request.expiresAt) {
      await matchRequestRepo.update(matchRequestId, { status: MatchRequestStatus.EXPIRED });

      console.info(`[MatchExpiryWorker] Expired: ${matchRequestId}`);

      // 알림 발송 — NotificationService 로 직접 영속(DB+FCM). pub/sub 은 비영속이라
      // match-api 재시작 중 publish 시 유실되므로 사용하지 않는다.
      await getExpiryNotificationService().send({
        userId: request.requesterId,
        type: 'MATCH_EXPIRED',
        title: '매칭 요청 만료',
        body: '매칭 상대를 찾지 못했습니다. 다시 시도해 보세요.',
        data: { deepLink: '/matches/requests' },
      });
    }
  },
  { connection: bullmqRedis, concurrency: 5 },
);

// ─────────────────────────────────────
// 만료된 매칭 요청 배치 처리 (주기적 실행)
// ─────────────────────────────────────

export async function processExpiredMatchRequests(): Promise<void> {
  const matchRequestRepo = AppDataSource.getRepository(MatchRequest);

  // DB 쿼리 레벨에서 만료 조건 필터링 + 정렬 적용
  const expiredRequests = await matchRequestRepo
    .createQueryBuilder('mr')
    .where('mr.status = :status', { status: MatchRequestStatus.WAITING })
    .andWhere('mr.expires_at <= NOW()')
    // 진행 중인 자동매칭 제안은 offer/confirm 타임아웃이 담당 — 일반 만료 배치에서 제외하되,
    // grace(5분) 초과한 좀비(타임아웃 잡 유실)는 폴백 정리하도록 포함시킨다.
    // 진행 중인 제안(순차·동시 공통: auto_state OFFERING/REQUESTER_CONFIRM)은 offer/confirm 타임아웃이
    // 담당하므로 일반 만료 배치에서 제외하되, grace(5분) 초과 좀비는 폴백 정리하도록 포함시킨다.
    // (is_auto 가 아니라 auto_state 기준 — 동시 모드(is_auto=false) in-flight 도 보호)
    .andWhere(
      "(mr.auto_state IS NULL OR mr.auto_state NOT IN ('OFFERING', 'REQUESTER_CONFIRM') OR mr.expires_at < NOW() - INTERVAL '5 minutes')",
    )
    .orderBy('mr.expires_at', 'ASC')
    .take(100)
    .getMany();

  if (expiredRequests.length === 0) return;

  console.info(`[MatchExpiryBatch] Processing ${expiredRequests.length} expired requests`);

  const jobs = expiredRequests.map((req) => ({
    name: 'expire-match',
    data: { matchRequestId: req.id },
  }));

  await matchExpiryQueue.addBulk(jobs);
}

matchExpiryWorker.on('completed', (job) => {
  console.info(`[MatchExpiryWorker] Job ${job.id} completed`);
});

matchExpiryWorker.on('failed', (job, err) => {
  console.error(`[MatchExpiryWorker] Job ${job?.id} failed:`, err.message);
});
