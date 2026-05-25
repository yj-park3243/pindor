import { Worker, Job } from 'bullmq';
import { bullmqRedis } from '../config/redis.js';
import { AppDataSource } from '../config/database.js';
import { OpenRoom } from '../entities/open-room.entity.js';
import { OpenRoomMember } from '../entities/open-room-member.entity.js';
import { OpenRoomMute } from '../entities/open-room-mute.entity.js';
import { OpenRoomStatus, ClosedReason } from '../entities/enums.js';
import type { OpenRoomJobData, OpenRoomJobName } from '../queues/open-room-queue.js';

// ─────────────────────────────────────
// 소켓 + 알림 헬퍼 (전역 참조)
// ─────────────────────────────────────

function getIO() {
  return (global as any).__io;
}

function getNotificationService() {
  return (global as any).__notificationService;
}

function emitToRoom(openRoomId: string, event: string, data: object): void {
  const io = getIO();
  if (io) {
    io.to(`openroom:${openRoomId}`).emit(event, data);
  }
}

async function isMuted(userId: string, openRoomId: string): Promise<boolean> {
  if (!AppDataSource.isInitialized) return false;
  const count = await AppDataSource.getRepository(OpenRoomMute).count({
    where: { userId, openRoomId },
  });
  return count > 0;
}

async function getActiveMembers(openRoomId: string): Promise<OpenRoomMember[]> {
  return AppDataSource.getRepository(OpenRoomMember).find({
    where: { openRoomId },
  });
}

async function notifyMembers(
  openRoomId: string,
  excludeUserId: string | null,
  payload: { type: string; title: string; body: string; deepLink: string },
  options: { ignoreMute?: boolean } = {},
): Promise<void> {
  const notifService = getNotificationService();
  if (!notifService) return;

  const members = await getActiveMembers(openRoomId);
  const activeMembers = members.filter((m) => !m.leftAt && !m.kickedAt);

  for (const member of activeMembers) {
    if (excludeUserId && member.userId === excludeUserId) continue;
    if (!options.ignoreMute) {
      const muted = await isMuted(member.userId, openRoomId);
      if (muted) continue;
    }
    await notifService.send({
      userId: member.userId,
      type: payload.type,
      title: payload.title,
      body: payload.body,
      data: { deepLink: payload.deepLink, openRoomId },
    });
  }
}

// ─────────────────────────────────────
// 작업 처리 함수들
// ─────────────────────────────────────

async function handleClose(data: OpenRoomJobData): Promise<void> {
  const { openRoomId, title } = data;

  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const openRoomRepo = AppDataSource.getRepository(OpenRoom);
  const room = await openRoomRepo.findOne({ where: { id: openRoomId } });

  if (!room || room.status !== OpenRoomStatus.OPEN) {
    console.info(`[OpenRoomWorker] CLOSE skip: id=${openRoomId} status=${room?.status}`);
    return;
  }

  await openRoomRepo.update(openRoomId, {
    status: OpenRoomStatus.CLOSED,
    closedReason: ClosedReason.SCHEDULED,
  });

  // 소켓 이벤트
  emitToRoom(openRoomId, 'OPEN_ROOM_CLOSED', { openRoomId, closedReason: ClosedReason.SCHEDULED });

  // 참여자 전원 푸시 (음소거 적용)
  await notifyMembers(openRoomId, null, {
    type: 'OPEN_ROOM_CLOSED',
    title: '모집이 마감되었습니다',
    body: `${title} 모집이 마감됩니다`,
    deepLink: `/open-rooms/${openRoomId}`,
  });

  console.info(`[OpenRoomWorker] CLOSED: id=${openRoomId}`);
}

async function handleEnd(data: OpenRoomJobData): Promise<void> {
  const { openRoomId, title } = data;

  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const openRoomRepo = AppDataSource.getRepository(OpenRoom);
  const room = await openRoomRepo.findOne({ where: { id: openRoomId } });

  if (!room) {
    console.info(`[OpenRoomWorker] END skip: id=${openRoomId} not found`);
    return;
  }

  // 이미 ENDED 또는 CANCELLED 상태이면 처리 불필요
  if (room.status === OpenRoomStatus.ENDED || room.status === OpenRoomStatus.CANCELLED) {
    console.info(`[OpenRoomWorker] END skip: id=${openRoomId} status=${room.status}`);
    return;
  }

  const endedAt = new Date();
  await openRoomRepo.update(openRoomId, {
    status: OpenRoomStatus.ENDED,
    endedAt,
  });

  // 소켓 이벤트
  emitToRoom(openRoomId, 'OPEN_ROOM_ENDED', { openRoomId, endedAt: endedAt.toISOString() });

  // skip_manner_rating이 false인 경우에만 매너 평가 푸시 발송
  if (!room.skipMannerRating) {
    await notifyMembers(openRoomId, null, {
      type: 'OPEN_ROOM_ENDED',
      title: '경기가 종료되었습니다',
      body: `${title}을 함께한 분들을 평가해 주세요`,
      deepLink: `/open-rooms/${openRoomId}/manner-ratings`,
    });
  }

  console.info(`[OpenRoomWorker] ENDED: id=${openRoomId}`);
}

async function handleRemind(data: OpenRoomJobData): Promise<void> {
  const { openRoomId, title, hostUserId } = data;

  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const openRoomRepo = AppDataSource.getRepository(OpenRoom);
  const room = await openRoomRepo.findOne({ where: { id: openRoomId } });

  if (!room || room.status === OpenRoomStatus.CANCELLED || room.status === OpenRoomStatus.ENDED) {
    console.info(`[OpenRoomWorker] REMIND skip: id=${openRoomId} status=${room?.status}`);
    return;
  }

  // 방장에게 모집 마감 임박 알림
  const notifService = getNotificationService();
  if (notifService && hostUserId) {
    const muted = await isMuted(hostUserId, openRoomId);
    if (!muted) {
      await notifService.send({
        userId: hostUserId,
        type: 'OPEN_ROOM_REMIND',
        title: '모집 마감 30분 전',
        body: `${title} 경기 30분 후 모집이 마감됩니다`,
        data: { deepLink: `/open-rooms/${openRoomId}`, openRoomId },
      });
    }
  }

  console.info(`[OpenRoomWorker] REMINDED: id=${openRoomId}`);
}

// ─────────────────────────────────────
// BullMQ Worker 등록
// ─────────────────────────────────────

export function registerOpenRoomWorker(): Worker<OpenRoomJobData> {
  const worker = new Worker<OpenRoomJobData>(
    'open-room',
    async (job: Job<OpenRoomJobData>) => {
      const jobName = job.name as OpenRoomJobName;
      console.info(`[OpenRoomWorker] Processing job=${jobName} id=${job.data.openRoomId}`);

      switch (jobName) {
        case 'OPEN_ROOM_CLOSE':
          await handleClose(job.data);
          break;
        case 'OPEN_ROOM_END':
          await handleEnd(job.data);
          break;
        case 'OPEN_ROOM_REMIND':
          await handleRemind(job.data);
          break;
        default:
          console.warn(`[OpenRoomWorker] Unknown job: ${jobName}`);
      }
    },
    {
      connection: bullmqRedis,
      concurrency: 3,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(`[OpenRoomWorker] Job ${job?.id} (${job?.name}) failed:`, err.message);
  });

  worker.on('completed', (job) => {
    console.info(`[OpenRoomWorker] Job ${job.id} (${job.name}) completed`);
  });

  return worker;
}
