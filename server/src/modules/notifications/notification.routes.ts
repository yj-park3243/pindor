import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { Notification } from '../../entities/notification.entity.js';
import { NotificationSettings } from '../../entities/notification-settings.entity.js';
import { DeviceToken } from '../../entities/device-token.entity.js';
import { DevicePlatform } from '../../entities/enums.js';
import {
  listNotificationsQuerySchema,
  registerPushTokenSchema,
  deletePushTokenSchema,
  updateNotificationSettingsSchema,
  type ListNotificationsQuery,
  type RegisterPushTokenDto,
  type DeletePushTokenDto,
  type UpdateNotificationSettingsDto,
} from './notification.schema.js';
import { redis } from '../../config/redis.js';
import { AutoMatchService } from '../matching/auto-match.service.js';
import { User } from '../../entities/user.entity.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { sendAdminAlert, escapeHtml } from '../../shared/services/telegram.service.js';

export async function notificationRoutes(fastify: FastifyInstance): Promise<void> {
  const notificationRepo = AppDataSource.getRepository(Notification);
  const autoMatchService = new AutoMatchService(AppDataSource);
  const notificationSettingsRepo = AppDataSource.getRepository(NotificationSettings);
  const deviceTokenRepo = AppDataSource.getRepository(DeviceToken);

  // ─── GET /notifications ───
  fastify.get(
    '/notifications',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Notifications'],
        summary: '알림 목록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Querystring: ListNotificationsQuery }>,
      reply: FastifyReply,
    ) => {
      const query = listNotificationsQuerySchema.parse(request.query);
      const userId = request.user.userId;

      const qb = notificationRepo
        .createQueryBuilder('notification')
        .addSelect(
          '(SELECT COUNT(*) FROM notifications n2 WHERE n2.user_id = :userId AND n2.is_read = false)',
          'unreadCount',
        )
        .setParameter('userId', userId)
        .where('notification.user_id = :userId', { userId })
        .orderBy('notification.created_at', 'DESC')
        .take(query.limit + 1);

      if (query.isRead !== undefined) {
        qb.andWhere('notification.is_read = :isRead', { isRead: query.isRead });
      }

      if (query.cursor) {
        qb.andWhere('notification.created_at < :cursor', { cursor: new Date(query.cursor) });
      }

      const rawAndEntities = await qb.getRawAndEntities();
      const notifications = rawAndEntities.entities;
      const rawRows = rawAndEntities.raw;

      const hasMore = notifications.length > query.limit;
      const items = hasMore ? notifications.slice(0, query.limit) : notifications;
      const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

      // unreadCount는 서브쿼리로 첫 번째 row에서 추출 (전체 미읽음 수)
      const unreadCount = parseInt(rawRows[0]?.unreadCount ?? '0', 10);

      return reply.send({
        success: true,
        data: items,
        meta: { cursor: nextCursor, hasMore, unreadCount },
      });
    },
  );

  // ─── PATCH /notifications/read-all ───
  fastify.patch(
    '/notifications/read-all',
    {
      onRequest: [fastify.authenticate],
      schema: { tags: ['Notifications'], summary: '전체 읽음 처리', security: [{ bearerAuth: [] }] },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await notificationRepo.update(
        { userId: request.user.userId, isRead: false },
        { isRead: true },
      );
      return reply.send({ success: true, data: { message: '모든 알림이 읽음 처리되었습니다.' } });
    },
  );

  // ─── PATCH /notifications/:id/read ───
  fastify.patch(
    '/notifications/:id/read',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Notifications'],
        summary: '단건 읽음 처리',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await notificationRepo.update(
        { id: request.params.id, userId: request.user.userId },
        { isRead: true },
      );
      return reply.send({ success: true, data: { message: '알림이 읽음 처리되었습니다.' } });
    },
  );

  // ─── POST /devices/push-token ───
  fastify.post(
    '/devices/push-token',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Notifications'],
        summary: '푸시 토큰 등록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Body: RegisterPushTokenDto }>, reply: FastifyReply) => {
      const dto = registerPushTokenSchema.parse(request.body);
      const userId = request.user.userId;

      // 원자적 upsert — findOne + save 사이 race로 unique 위반 500 발생하던 문제 해결
      await deviceTokenRepo.upsert(
        {
          userId,
          token: dto.token,
          platform: dto.platform as DevicePlatform,
          isActive: true,
        },
        {
          conflictPaths: ['token'],
          skipUpdateIfNoValuesChanged: false,
        },
      );

      return reply.status(201).send({ success: true, data: { message: '푸시 토큰이 등록되었습니다.' } });
    },
  );

  // ─── DELETE /devices/push-token ───
  fastify.delete(
    '/devices/push-token',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Notifications'],
        summary: '푸시 토큰 해제',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Body: DeletePushTokenDto }>, reply: FastifyReply) => {
      const dto = deletePushTokenSchema.parse(request.body);

      await deviceTokenRepo.update(
        { userId: request.user.userId, token: dto.token },
        { isActive: false },
      );

      return reply.send({ success: true, data: { message: '푸시 토큰이 해제되었습니다.' } });
    },
  );

  // ─── GET /notifications/settings ───
  fastify.get(
    '/notifications/settings',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Notifications'],
        summary: '알림 설정 조회',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const userId = request.user.userId;
      const settings = await notificationSettingsRepo.findOne({ where: { userId } });
      return reply.send({
        success: true,
        data: settings ?? {
          chatMessage: true,
          matchFound: true,
          matchRequest: true,
          gameResult: true,
          scoreChange: true,
          communityReply: true,
          doNotDisturbStart: null,
          doNotDisturbEnd: null,
          inactiveNudge: true,
          rankDropAlert: true,
          urgentMatchAlert: true,
          autoMatchEnabled: false,
          autoMatchSchedule: null,
          autoMatchDailyLimit: 3,
        },
      });
    },
  );

  // ─── PATCH /notifications/settings ───
  fastify.patch(
    '/notifications/settings',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Notifications'],
        summary: '알림 설정 변경',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Body: UpdateNotificationSettingsDto }>,
      reply: FastifyReply,
    ) => {
      const dto = updateNotificationSettingsSchema.parse(request.body);
      const userId = request.user.userId;

      // 자동매칭 제안 대기는 본인인증 필요 (앱 게이트 우회 방어)
      let candidateUser: User | null = null;
      if ((dto as any).autoMatchEnabled === true) {
        candidateUser = await AppDataSource.getRepository(User).findOne({ where: { id: userId } });
        if (!candidateUser?.isVerified) {
          throw AppError.forbidden(ErrorCode.VERIFICATION_REQUIRED, '본인인증이 필요합니다.');
        }
        // 활성 디바이스 토큰 없으면 자동매칭 켜기 차단 — 제안 푸시를 못 받으면 후보로서 무의미
        const activeTokenCount = await AppDataSource.getRepository(DeviceToken).count({
          where: { userId, isActive: true },
        });
        if (activeTokenCount === 0) {
          throw AppError.badRequest(
            ErrorCode.MATCH_NO_DEVICE_TOKEN,
            '푸시 알림이 켜져 있어야 자동매칭을 켤 수 있어요. 기기 알림을 허용해 주세요.',
          );
        }
      }

      const updateData: Partial<NotificationSettings> = {};
      if (dto.chatMessage !== undefined) updateData.chatMessage = dto.chatMessage;
      if (dto.matchFound !== undefined) updateData.matchFound = dto.matchFound;
      if (dto.matchRequest !== undefined) updateData.matchRequest = dto.matchRequest;
      if (dto.gameResult !== undefined) updateData.gameResult = dto.gameResult;
      if (dto.scoreChange !== undefined) updateData.scoreChange = dto.scoreChange;
      if (dto.communityReply !== undefined) updateData.communityReply = dto.communityReply;
      if (dto.inactiveNudge !== undefined) (updateData as any).inactiveNudge = dto.inactiveNudge;
      if (dto.rankDropAlert !== undefined) (updateData as any).rankDropAlert = dto.rankDropAlert;
      if (dto.urgentMatchAlert !== undefined) (updateData as any).urgentMatchAlert = dto.urgentMatchAlert;
      if ((dto as any).autoMatchEnabled !== undefined) (updateData as any).autoMatchEnabled = (dto as any).autoMatchEnabled;
      if ((dto as any).autoMatchSchedule !== undefined) (updateData as any).autoMatchSchedule = (dto as any).autoMatchSchedule;
      if ((dto as any).autoMatchDailyLimit !== undefined) (updateData as any).autoMatchDailyLimit = (dto as any).autoMatchDailyLimit;

      // doNotDisturbStart/End는 time 타입 (HH:MM 문자열) 그대로 저장
      if (dto.doNotDisturbStart !== undefined) {
        updateData.doNotDisturbStart = dto.doNotDisturbStart ?? null;
      }
      if (dto.doNotDisturbEnd !== undefined) {
        updateData.doNotDisturbEnd = dto.doNotDisturbEnd ?? null;
      }

      // upsert: 기존 설정이 있으면 update, 없으면 insert
      const existing = await notificationSettingsRepo.findOne({ where: { userId } });

      if (existing) {
        await notificationSettingsRepo.update({ userId }, updateData as any);
      } else {
        const newSettings = notificationSettingsRepo.create({ userId, ...updateData });
        await notificationSettingsRepo.save(newSettings);
      }

      // 캐시 무효화
      await redis.del(`notif_settings:${userId}`);

      // 제안 대기를 새로 켰으면(false→true) 대기 중인 자동매칭 요청을 재타진
      const wasAutoEnabled = (existing as any)?.autoMatchEnabled ?? false;
      if ((dto as any).autoMatchEnabled === true && !wasAutoEnabled) {
        // 구독이 0건이면 홈그라운드+선호종목으로 기본 구독 1건 생성(하위호환) — 그 후 재타진
        await autoMatchService.ensureDefaultTarget(userId).catch(() => {});
        autoMatchService.onCandidateBecameAvailable(userId).catch(() => {});
        // 관리자 알림: 자동매칭을 새로 켠 사용자 (fail-silent)
        void sendAdminAlert(
          `🔔 <b>자동매칭 ON</b>\n` +
            `닉네임: ${escapeHtml(candidateUser?.nickname ?? '(알 수 없음)')}\n` +
            `userId: <code>${escapeHtml(userId)}</code>`,
        );
      }

      return reply.send({ success: true, data: { message: '알림 설정이 저장되었습니다.' } });
    },
  );
}
