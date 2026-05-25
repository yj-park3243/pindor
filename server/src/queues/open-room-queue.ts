import { Queue } from 'bullmq';
import { bullmqRedis } from '../config/redis.js';

// ─────────────────────────────────────
// 번개(오픈 매칭) BullMQ 큐 (분리 파일)
//
// open-room.service.ts → 큐에 delayed job 추가
// open-room.worker.ts  → 큐에서 job 소비
// 순환 의존성 방지를 위해 큐 정의를 별도 파일로 분리
// ─────────────────────────────────────

export type OpenRoomJobName =
  | 'OPEN_ROOM_CLOSE'
  | 'OPEN_ROOM_END'
  | 'OPEN_ROOM_REMIND';

export interface OpenRoomJobData {
  openRoomId: string;
  title: string;
  hostUserId: string;
}

export const openRoomQueue = new Queue<OpenRoomJobData>('open-room', {
  connection: bullmqRedis,
  defaultJobOptions: {
    removeOnComplete: 100,
    removeOnFail: 50,
  },
});
