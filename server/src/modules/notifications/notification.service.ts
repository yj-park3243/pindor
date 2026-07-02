import { Server as SocketServer } from 'socket.io';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { AppDataSource } from '../../config/database.js';
import { Notification } from '../../entities/notification.entity.js';
import { NotificationSettings } from '../../entities/notification-settings.entity.js';
import { DeviceToken } from '../../entities/device-token.entity.js';
import { getMessaging } from '../../config/firebase.js';
import type { NotificationPayload, NotificationType } from '../../shared/types/index.js';
import type { ListNotificationsQuery } from './notification.schema.js';

// ─────────────────────────────────────
// 알림 설정 필드 매핑
// PRD 섹션 4.10.4
// ─────────────────────────────────────

// Partial — 매핑이 없는 타입(예: CAMPAIGN)은 send() 설정 게이트를 통과한다.
const TYPE_TO_SETTING: Partial<Record<NotificationType, string>> = {
  MATCH_FOUND: 'matchFound',
  MATCH_REQUEST_RECEIVED: 'matchRequest',
  PIN_MATCH_REQUEST: 'matchRequest',
  MATCH_PENDING_ACCEPT: 'matchFound',
  MATCH_ACCEPTED: 'matchFound',
  MATCH_BOTH_ACCEPTED: 'matchFound',
  MATCH_REJECTED: 'matchFound',
  MATCH_EXPIRED: 'matchFound',
  MATCH_ACCEPT_TIMEOUT: 'matchFound',
  MATCH_ACCEPT_REMINDER: 'matchFound',
  MATCH_WAITING_OPPONENT: 'matchFound',
  MATCH_CANCELLED: 'matchFound',
  MATCH_COMPLETED: 'matchFound',
  MATCH_NO_SHOW_PENALTY: 'matchFound',
  MATCH_NO_SHOW_COMPENSATION: 'matchFound',
  MATCH_FORFEIT: 'matchFound',
  MATCH_FORFEIT_WIN: 'matchFound',
  CHAT_MESSAGE: 'chatMessage',
  CHAT_IMAGE: 'chatMessage',
  CHAT_LOCATION: 'chatMessage',
  GAME_RESULT_SUBMITTED: 'gameResult',
  GAME_RESULT_CONFIRMED: 'gameResult',
  SCORE_UPDATED: 'scoreChange',
  TIER_CHANGED: 'scoreChange',
  RESULT_DEADLINE: 'gameResult',
  COMMUNITY_REPLY: 'communityReply',
  // CAMPAIGN 은 매핑하지 않는다 — 워커(notification-campaign.worker)가 이미
  // inactive_nudge/rank_drop_alert 를 체크한 뒤 호출하므로 여기서는 게이트를 통과시킨다.
  // (notification_settings 에 'campaign' 컬럼이 없어 게이트에 항상 걸려 전량 silent drop 되던 버그 수정)
  // ADMIN 도 매핑하지 않는다 — 운영자 공지는 유저 토글과 무관하게 항상 발송.
  // (matchFound 로 매핑돼 있어 matchFound OFF 유저가 공지를 못 받던 문제 수정)
  // 노쇼 신고 관련 — 사용자에게 매우 중요한 정보, matchFound 채널 사용
  NOSHOW_REPORT_RECEIVED: 'matchFound',
  NOSHOW_REPORT_APPROVED: 'matchFound',
  NOSHOW_REPORT_REJECTED: 'matchFound',
  NOSHOW_REPORT_INSUFFICIENT: 'matchFound',
  NOSHOW_BAN_PERMANENT: 'matchFound',
  // 번개(오픈 매칭) 알림 — openRoom 카테고리
  OPEN_ROOM_CREATED: 'openRoom',
  OPEN_ROOM_MEMBER_JOINED: 'openRoom',
  OPEN_ROOM_CLOSED: 'openRoom',
  OPEN_ROOM_ENDED: 'openRoom',
  OPEN_ROOM_KICKED: 'openRoom',
  OPEN_ROOM_UPDATED: 'openRoom',
  OPEN_ROOM_REMIND: 'openRoom',
  AUTO_MATCH_OFFER: 'matchFound',
  AUTO_MATCH_NO_RESULT: 'matchFound',
};

/**
 * 매칭 성사 핵심 알림 — 유저의 matchFound 토글이 OFF 여도 항상 발송한다.
 * (매칭이 잡혔다는 사실은 못 끄게: 놓치면 수락 타임아웃으로 매칭 자체가 깨짐)
 */
const ALWAYS_SEND_TYPES = new Set<NotificationType>([
  'AUTO_MATCH_OFFER',
  'MATCH_PENDING_ACCEPT',
  'MATCH_ACCEPTED',
  'MATCH_BOTH_ACCEPTED',
  // 수락 리마인더도 강제 발송 — 놓치면 동일하게 타임아웃으로 매칭이 깨짐
  'MATCH_ACCEPT_REMINDER',
]);

export class NotificationService {
  private notificationRepo = AppDataSource.getRepository(Notification);
  private notificationSettingsRepo = AppDataSource.getRepository(NotificationSettings);

  constructor(
    private io: SocketServer | null,
    private redis: Redis,
    private pushQueue: Queue,
  ) {}

  // ─────────────────────────────────────
  // 단건 알림 발송 (PRD 4.10.4)
  // ─────────────────────────────────────

  async send(payload: NotificationPayload): Promise<void> {
    // 1) 사용자 알림 설정 확인
    const settingKey = TYPE_TO_SETTING[payload.type];
    const settings = await this.getUserSettings(payload.userId);

    if (
      settings &&
      settingKey &&
      !ALWAYS_SEND_TYPES.has(payload.type) &&
      !(settings as any)[settingKey]
    ) {
      console.info(
        `[Notif] silent return — type=${payload.type} user=${payload.userId} settingKey=${settingKey} value=${(settings as any)[settingKey]}`,
      );
      return; // 사용자가 해당 알림 OFF
    }

    // 2) DB 저장 (옵션)
    if (payload.saveToDb !== false) {
      try {
        const notification = this.notificationRepo.create({
          userId: payload.userId,
          type: payload.type,
          title: payload.title,
          body: payload.body,
          data: (payload.data ?? {}) as any,
        });
        const saved = await this.notificationRepo.save(notification);
        console.info(
          `[Notif] saved id=${saved.id} type=${payload.type} user=${payload.userId}`,
        );
      } catch (err) {
        console.error(
          `[Notif] save failed type=${payload.type} user=${payload.userId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    // 3) Socket.io 실시간 전송 (앱 포그라운드) — 워커 프로세스는 io 가 없을 수 있음(io=null).
    // 그 경우 소켓은 건너뛰고 FCM/DB 알림만 발송한다(앱은 폴링으로 fallback).
    if (this.io) {
      this.io.to(`user:${payload.userId}`).emit('notification', {
        type: payload.type,
        title: payload.title,
        body: payload.body,
        data: payload.data,
        createdAt: new Date().toISOString(),
      });
    }

    // 4) FCM 푸시 (BullMQ 비동기 처리)
    await this.pushQueue.add(
      'send-push',
      {
        userId: payload.userId,
        type: payload.type,
        title: payload.title,
        body: payload.body,
        data: payload.data,
      },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 50,
      },
    );
  }

  // ─────────────────────────────────────
  // 복수 알림 일괄 발송
  // ─────────────────────────────────────

  async sendBulk(payloads: NotificationPayload[]): Promise<void> {
    await Promise.allSettled(payloads.map((p) => this.send(p)));
  }

  // ─────────────────────────────────────
  // 알림 목록 조회
  // ─────────────────────────────────────

  async getNotifications(userId: string, query: ListNotificationsQuery) {
    const { isRead, cursor, limit } = query;

    const qb = this.notificationRepo
      .createQueryBuilder('notification')
      .where('notification.user_id = :userId', { userId })
      .orderBy('notification.created_at', 'DESC')
      .take(limit + 1);

    if (isRead !== undefined) {
      qb.andWhere('notification.is_read = :isRead', { isRead });
    }

    if (cursor) {
      qb.andWhere('notification.created_at < :cursor', { cursor: new Date(cursor) });
    }

    const notifications = await qb.getMany();

    const hasMore = notifications.length > limit;
    const items = hasMore ? notifications.slice(0, limit) : notifications;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    // 읽지 않은 알림 수
    const unreadCount = await this.notificationRepo.count({
      where: { userId, isRead: false },
    });

    return { items, nextCursor, hasMore, unreadCount };
  }

  // ─────────────────────────────────────
  // 전체 읽음 처리
  // ─────────────────────────────────────

  async markAllRead(userId: string): Promise<void> {
    await this.notificationRepo.update(
      { userId, isRead: false },
      { isRead: true },
    );
    void this.syncDeviceBadge(userId);
  }

  // ─────────────────────────────────────
  // 단건 읽음 처리
  // ─────────────────────────────────────

  async markOneRead(userId: string, notificationId: string): Promise<void> {
    const notification = await this.notificationRepo.findOne({
      where: { id: notificationId, userId },
    });

    if (!notification) return;

    await this.notificationRepo.update(notificationId, { isRead: true });
    void this.syncDeviceBadge(userId);
  }

  // ─────────────────────────────────────
  // 디바이스 배지 동기화 — silent push로 현재 unread 수 반영
  // (백그라운드에서도 즉시 배지 갱신되도록)
  // ─────────────────────────────────────

  private async syncDeviceBadge(userId: string): Promise<void> {
    try {
      const messaging = getMessaging();
      if (!messaging) return;

      const tokens = await AppDataSource.getRepository(DeviceToken).find({
        where: { userId, isActive: true },
      });
      if (tokens.length === 0) return;

      const unreadCount = await this.notificationRepo.count({
        where: { userId, isRead: false },
      });

      await messaging.sendEachForMulticast({
        tokens: tokens.map((t) => t.token),
        apns: {
          payload: {
            aps: {
              'content-available': 1,
              badge: unreadCount,
            } as any,
          },
          headers: {
            'apns-priority': '5',
            'apns-push-type': 'background',
          },
        },
        data: { type: 'BADGE_SYNC' },
      });
    } catch (err) {
      console.info('[NotificationService] syncDeviceBadge failed:', (err as Error).message);
    }
  }

  // ─────────────────────────────────────
  // 알림 설정 업데이트
  // ─────────────────────────────────────

  async updateSettings(userId: string, settings: Record<string, unknown>): Promise<void> {
    const updateData: Partial<NotificationSettings> = {};

    if (settings.chatMessage !== undefined) updateData.chatMessage = settings.chatMessage as boolean;
    if (settings.matchFound !== undefined) updateData.matchFound = settings.matchFound as boolean;
    if (settings.matchRequest !== undefined) updateData.matchRequest = settings.matchRequest as boolean;
    if (settings.gameResult !== undefined) updateData.gameResult = settings.gameResult as boolean;
    if (settings.scoreChange !== undefined) updateData.scoreChange = settings.scoreChange as boolean;
    if (settings.communityReply !== undefined) updateData.communityReply = settings.communityReply as boolean;

    // doNotDisturbStart/End는 time 타입 (HH:MM 문자열) 그대로 저장
    if (settings.doNotDisturbStart !== undefined) {
      updateData.doNotDisturbStart = (settings.doNotDisturbStart as string | null);
    }
    if (settings.doNotDisturbEnd !== undefined) {
      updateData.doNotDisturbEnd = (settings.doNotDisturbEnd as string | null);
    }

    // 자동 추천 매칭 설정
    if (settings.autoMatchEnabled !== undefined) {
      updateData.autoMatchEnabled = settings.autoMatchEnabled as boolean;
    }
    if (settings.autoMatchSchedule !== undefined) {
      updateData.autoMatchSchedule = settings.autoMatchSchedule as any;
    }

    // upsert: 기존 설정이 있으면 update, 없으면 insert
    const existing = await this.notificationSettingsRepo.findOne({ where: { userId } });

    if (existing) {
      await this.notificationSettingsRepo.update({ userId }, updateData as any);
    } else {
      const newSettings = this.notificationSettingsRepo.create({ userId, ...updateData });
      await this.notificationSettingsRepo.save(newSettings);
    }

    // 캐시 무효화
    await this.redis.del(`notif_settings:${userId}`);
  }

  // ─────────────────────────────────────
  // 알림 설정 캐시 조회 (Redis 5분 TTL)
  // ─────────────────────────────────────

  private async getUserSettings(userId: string) {
    const cacheKey = `notif_settings:${userId}`;
    const cached = await this.redis.get(cacheKey);

    if (cached) {
      return JSON.parse(cached);
    }

    const settings = await this.notificationSettingsRepo.findOne({
      where: { userId },
    });

    if (settings) {
      await this.redis.setex(cacheKey, 300, JSON.stringify(settings));
    }

    return settings;
  }
}
