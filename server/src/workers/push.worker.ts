import { Worker, Job } from 'bullmq';
import * as admin from 'firebase-admin';
import { AppDataSource } from '../config/database.js';
import { DeviceToken } from '../entities/device-token.entity.js';
import { Notification } from '../entities/notification.entity.js';
import { NotificationSettings } from '../entities/notification-settings.entity.js';
import { PushLog } from '../entities/push-log.entity.js';
import { redis, bullmqRedis } from '../config/redis.js';
import { initFirebase, getMessaging, isFirebaseEnabled } from '../config/firebase.js';
import type { PushJobData, NotificationType } from '../shared/types/index.js';
import {
  isDndExempt,
  getAndroidChannel,
  getThreadId,
  isDoNotDisturbTime,
} from './push-helpers.js';

// ─────────────────────────────────────
// Firebase 초기화
// ─────────────────────────────────────

initFirebase();

// TypeORM 데이터베이스 초기화
if (!AppDataSource.isInitialized) {
  AppDataSource.initialize()
    .then(() => console.info('[PushWorker] Database connected'))
    .catch((err) => console.error('[PushWorker] Database connection failed:', err));
}

// ─────────────────────────────────────
// Push Worker (PRD 섹션 4.10.5)
// ─────────────────────────────────────

export const pushWorker = new Worker<PushJobData>(
  'send-push',
  async (job: Job<PushJobData>) => {
    const { userId, type, title, body, data } = job.data;

    try {
      // 0) Firebase 미설정 시 스킵
      if (!isFirebaseEnabled()) {
        console.info(`[PushWorker] Firebase disabled — skipping push for ${userId}`);
        await recordPushLog({ userId, type, title, body, data, skipReason: 'firebase_disabled' });
        return;
      }

      // 1) 방해금지 시간 확인 — 단, 시간 제한이 있는 매칭 수락 흐름 알림은 DND 예외(놓치면 매칭 실패)
      const settings = await getNotificationSettings(userId);
      if (!isDndExempt(type) && isDoNotDisturbTime(settings)) {
        console.info(`[PushWorker] Skipped (DND): ${userId}`);
        await recordPushLog({ userId, type, title, body, data, skipReason: 'dnd' });
        return;
      }

      // 2) 채팅 메시지: 사용자가 해당 채팅방에 접속 중이면 푸시 스킵
      if (type === 'CHAT_MESSAGE' || type === 'CHAT_IMAGE' || type === 'TEAM_CHAT_MESSAGE') {
        const activeRoom = await redis.get(`user_active_room:${userId}`);
        if (activeRoom && activeRoom === data?.roomId) {
          console.info(`[PushWorker] Skipped (active room): ${userId}`);
          await recordPushLog({ userId, type, title, body, data, skipReason: 'active_room' });
          return;
        }
      }

      // 3) 디바이스 토큰 조회
      const deviceTokenRepo = AppDataSource.getRepository(DeviceToken);
      const tokens = await deviceTokenRepo.find({
        where: { userId, isActive: true },
      });

      if (tokens.length === 0) {
        console.info(`[PushWorker] No active tokens: ${userId}`);
        await recordPushLog({ userId, type, title, body, data, skipReason: 'no_tokens' });
        return;
      }

      // 4) 미읽은 알림 수 (iOS badge)
      const notificationRepo = AppDataSource.getRepository(Notification);
      const unreadCount = await notificationRepo.count({
        where: { userId, isRead: false },
      });

      // 5) FCM 멀티캐스트 발송
      const message: admin.messaging.MulticastMessage = {
        tokens: tokens.map((t) => t.token),
        notification: { title, body },
        data: {
          type,
          deepLink: data?.deepLink ?? '',
          ...(data ?? {}),
        },
        android: {
          priority: 'high',
          notification: {
            channelId: getAndroidChannel(type, settings),
            sound: 'default',
            clickAction: 'FLUTTER_NOTIFICATION_CLICK',
          },
        },
        apns: {
          payload: {
            aps: {
              sound: 'default',
              badge: unreadCount,
              'mutable-content': 1,
              'thread-id': getThreadId(type, data),
            } as any,
          },
        },
      };

      const messaging = getMessaging();
      if (!messaging) {
        console.info(`[PushWorker] Messaging not available — skipping`);
        await recordPushLog({
          userId, type, title, body, data,
          targetCount: tokens.length,
          skipReason: 'messaging_unavailable',
        });
        return;
      }
      const response = await messaging.sendEachForMulticast(message);

      console.info(
        `[PushWorker] Sent to ${tokens.length} devices: ${response.successCount} success, ${response.failureCount} failed`,
      );

      await recordPushLog({
        userId, type, title, body, data,
        targetCount: tokens.length,
        successCount: response.successCount,
        failureCount: response.failureCount,
      });

      // 6) 실패 토큰 비활성화
      const failedTokenUpdates: Promise<any>[] = [];
      response.responses.forEach((resp, idx) => {
        if (
          !resp.success &&
          resp.error?.code === 'messaging/registration-token-not-registered'
        ) {
          failedTokenUpdates.push(
            deviceTokenRepo
              .update({ id: tokens[idx].id }, { isActive: false })
              .catch(console.error),
          );
        }
      });

      if (failedTokenUpdates.length > 0) {
        await Promise.allSettled(failedTokenUpdates);
        console.info(`[PushWorker] Deactivated ${failedTokenUpdates.length} expired tokens`);
      }
    } catch (err) {
      console.error('[PushWorker] Error:', err);
      await recordPushLog({
        userId, type, title, body, data,
        skipReason: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err; // BullMQ 재시도를 위해 에러 재던짐
    }
  },
  {
    connection: bullmqRedis,
    concurrency: 10,
  },
);

pushWorker.on('completed', (job) => {
  console.info(`[PushWorker] Job ${job.id} completed`);
});

pushWorker.on('failed', (job, err) => {
  console.error(`[PushWorker] Job ${job?.id} failed:`, err.message);
});

// ─────────────────────────────────────
// 헬퍼 함수
// ─────────────────────────────────────

async function getNotificationSettings(userId: string): Promise<NotificationSettings | null> {
  const settingsRepo = AppDataSource.getRepository(NotificationSettings);
  return settingsRepo.findOne({ where: { userId } });
}

/**
 * 푸시 발송 내역 1건 기록. 로깅 실패는 본 발송 흐름을 깨지 않도록 swallow.
 * 보관 주기는 push-log-cleanup.worker.ts가 7일로 관리.
 */
async function recordPushLog(entry: {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, string>;
  targetCount?: number;
  successCount?: number;
  failureCount?: number;
  skipReason?: string;
  errorMessage?: string;
}): Promise<void> {
  try {
    if (!AppDataSource.isInitialized) return;
    await AppDataSource.getRepository(PushLog).insert({
      userId: entry.userId,
      type: entry.type,
      title: entry.title,
      body: entry.body,
      data: entry.data ?? null,
      targetCount: entry.targetCount ?? 0,
      successCount: entry.successCount ?? 0,
      failureCount: entry.failureCount ?? 0,
      skipReason: entry.skipReason ?? null,
      errorMessage: entry.errorMessage ?? null,
    });
  } catch (err) {
    console.error('[PushWorker] Failed to write push_log:', err instanceof Error ? err.message : err);
  }
}

