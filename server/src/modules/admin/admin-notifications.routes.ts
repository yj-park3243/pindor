import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  AdminAccount,
  AdminRole,
  Notification,
  SportsProfile,
  SportType,
  Tier,
  User,
} from '../../entities/index.js';
import { requireAdmin } from './admin.middleware.js';
import { AppDataSource } from '../../config/database.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { parsePageParams, paginatedResponse } from '../../shared/pagination.js';
import type { NotificationService } from '../notifications/notification.service.js';

// 어드민이 보내는 세그먼트 타입 (admin/src/types/notification.ts 와 일치)
type TargetSegment =
  | 'ALL'
  | 'ACTIVE_USERS'
  | 'SPORT_GOLF'
  | 'SPORT_BILLIARDS'
  | 'SPORT_TENNIS'
  | 'SPORT_TABLE_TENNIS'
  | 'TIER_IRON'
  | 'TIER_BRONZE'
  | 'TIER_SILVER'
  | 'TIER_GOLD'
  | 'TIER_PLATINUM'
  | 'TIER_MASTER'
  | 'TIER_GRANDMASTER';

const SEGMENT_TO_SPORT: Partial<Record<TargetSegment, SportType[]>> = {
  SPORT_GOLF: [SportType.GOLF],
  SPORT_BILLIARDS: [
    SportType.BILLIARDS,
    SportType.BILLIARDS_4BALL,
    SportType.BILLIARDS_3CUSHION,
  ],
  SPORT_TENNIS: [SportType.TENNIS],
  SPORT_TABLE_TENNIS: [SportType.TABLE_TENNIS],
};

const SEGMENT_TO_TIER: Partial<Record<TargetSegment, Tier>> = {
  TIER_IRON: Tier.IRON,
  TIER_BRONZE: Tier.BRONZE,
  TIER_SILVER: Tier.SILVER,
  TIER_GOLD: Tier.GOLD,
  TIER_PLATINUM: Tier.PLATINUM,
  TIER_MASTER: Tier.MASTER,
  TIER_GRANDMASTER: Tier.GRANDMASTER,
};

async function resolveTargetUserIds(segment: TargetSegment): Promise<string[]> {
  const userRepo = AppDataSource.getRepository(User);
  const sportsProfileRepo = AppDataSource.getRepository(SportsProfile);

  if (segment === 'ALL') {
    const users = await userRepo
      .createQueryBuilder('user')
      .select('user.id')
      .where('user.status = :status', { status: 'ACTIVE' })
      .getMany();
    return users.map((u) => u.id);
  }

  if (segment === 'ACTIVE_USERS') {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const users = await userRepo
      .createQueryBuilder('user')
      .select('user.id')
      .where('user.status = :status', { status: 'ACTIVE' })
      .andWhere('user.last_login_at >= :since', { since })
      .getMany();
    return users.map((u) => u.id);
  }

  const sports = SEGMENT_TO_SPORT[segment];
  if (sports) {
    const rows = await sportsProfileRepo
      .createQueryBuilder('sp')
      .innerJoin('sp.user', 'user')
      .select('DISTINCT sp.user_id', 'userId')
      .where('sp.sport_type IN (:...sports)', { sports })
      .andWhere('user.status = :status', { status: 'ACTIVE' })
      .getRawMany<{ userId: string }>();
    return rows.map((r) => r.userId);
  }

  const tier = SEGMENT_TO_TIER[segment];
  if (tier) {
    const rows = await sportsProfileRepo
      .createQueryBuilder('sp')
      .innerJoin('sp.user', 'user')
      .select('DISTINCT sp.user_id', 'userId')
      .where('sp.tier = :tier', { tier })
      .andWhere('user.status = :status', { status: 'ACTIVE' })
      .getRawMany<{ userId: string }>();
    return rows.map((r) => r.userId);
  }

  return [];
}

export async function adminNotificationsRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── POST /admin/notifications/send ── 알림 발송
  fastify.post(
    '/admin/notifications/send',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: { tags: ['Admin'], summary: '어드민 알림 발송', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{
        Body: {
          title: string;
          body: string;
          targetSegment: TargetSegment;
          data?: Record<string, string>;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const { title, body, targetSegment, data: extraData } = request.body;

      if (!title || !body || !targetSegment) {
        throw AppError.badRequest(
          ErrorCode.BAD_REQUEST,
          'title, body, targetSegment 는 필수입니다.',
        );
      }

      // 발송자(어드민) 정보
      const adminId = (request.user as { userId: string }).userId;
      const adminAccount = await AppDataSource.getRepository(AdminAccount).findOne({
        where: { id: adminId },
      });
      const sentByNickname = adminAccount?.name ?? adminAccount?.username ?? 'admin';

      const targetUserIds = await resolveTargetUserIds(targetSegment);

      if (targetUserIds.length === 0) {
        return reply.send({ success: true, data: { sentCount: 0 } });
      }

      const campaignId = randomUUID();
      const notificationData: Record<string, string> = {
        adminSent: 'true',
        campaignId,
        segment: targetSegment,
        sentByNickname,
        ...(extraData ?? {}),
      };

      const notificationSvc = (global as any).__notificationService as
        | NotificationService
        | undefined;

      if (notificationSvc) {
        const batchSize = 10;
        for (let i = 0; i < targetUserIds.length; i += batchSize) {
          const batch = targetUserIds.slice(i, i + batchSize);
          await Promise.allSettled(
            batch.map((userId) =>
              notificationSvc.send({
                userId,
                type: 'ADMIN' as any,
                title,
                body,
                data: notificationData,
              }),
            ),
          );
        }
      } else {
        // fallback: NotificationService 미초기화 시 DB에만 저장
        const notificationRepo = AppDataSource.getRepository(Notification);
        const notifications = targetUserIds.map((userId) =>
          notificationRepo.create({
            userId,
            type: 'ADMIN',
            title,
            body,
            data: notificationData,
          }),
        );
        await notificationRepo.save(notifications, { chunk: 200 });
      }

      return reply.send({
        success: true,
        data: { sentCount: targetUserIds.length, campaignId },
      });
    },
  );

  // ─── GET /admin/notifications/logs ── 어드민 발송 알림 로그 (캠페인 단위 그룹)
  fastify.get(
    '/admin/notifications/logs',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: { tags: ['Admin'], summary: '어드민 알림 발송 로그', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{
        Querystring: { page?: number; pageSize?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const { page, pageSize, skip } = parsePageParams(request.query);

      // 캠페인 단위로 그룹화 — campaignId 가 없는 옛 알림은 id 자체를 키로 사용
      const groupKeyExpr = `COALESCE(notifications.data->>'campaignId', notifications.id::text)`;

      const totalRow = await AppDataSource.createQueryBuilder()
        .from(Notification, 'notifications')
        .select(`COUNT(DISTINCT ${groupKeyExpr})`, 'count')
        .where(`notifications.type = :type`, { type: 'ADMIN' })
        .getRawOne<{ count: string }>();
      const total = Number(totalRow?.count ?? 0);

      const rows = await AppDataSource.createQueryBuilder()
        .from(Notification, 'notifications')
        .select(groupKeyExpr, 'id')
        .addSelect('MAX(notifications.title)', 'title')
        .addSelect('MAX(notifications.body)', 'body')
        .addSelect(`MAX(notifications.data->>'segment')`, 'targetSegment')
        .addSelect(`MAX(notifications.data->>'sentByNickname')`, 'sentBy')
        .addSelect('COUNT(*)::int', 'sentCount')
        .addSelect('MIN(notifications.created_at)', 'sentAt')
        .where(`notifications.type = :type`, { type: 'ADMIN' })
        .groupBy(groupKeyExpr)
        .orderBy('"sentAt"', 'DESC')
        .offset(skip)
        .limit(pageSize)
        .getRawMany<{
          id: string;
          title: string;
          body: string;
          targetSegment: string | null;
          sentBy: string | null;
          sentCount: number;
          sentAt: Date;
        }>();

      const items = rows.map((r) => ({
        id: r.id,
        title: r.title,
        body: r.body,
        targetSegment: r.targetSegment ?? '-',
        sentBy: r.sentBy ?? '-',
        sentCount: Number(r.sentCount),
        sentAt: r.sentAt instanceof Date ? r.sentAt.toISOString() : String(r.sentAt),
      }));

      return reply.send({
        success: true,
        data: paginatedResponse(items, total, page, pageSize),
      });
    },
  );
}
