import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { createHash } from 'crypto';
import { AdminRole, UserStatus, SocialProvider } from '../../entities/index.js';
import { AdminService } from './admin.service.js';
import { requireAdmin } from './admin.middleware.js';
import { AppDataSource } from '../../config/database.js';
import { User, SocialAccount, AdminProfile, AdminAccount } from '../../entities/index.js';
import { issueTokenPair } from '../../shared/utils/jwt.js';

export async function adminRoutes(fastify: FastifyInstance): Promise<void> {
  const adminService = new AdminService();

  // ─── POST /admin/auth/login ── 어드민 로그인 (독립 admin_accounts 테이블)
  fastify.post(
    '/admin/auth/login',
    { schema: { tags: ['Admin'], summary: '어드민 로그인' } },
    async (request: FastifyRequest<{ Body: { username: string; password: string } }>, reply: FastifyReply) => {
      const { username, password } = request.body as { username: string; password: string };
      const passwordHash = createHash('sha256').update(password).digest('hex');

      const adminAccountRepo = AppDataSource.getRepository(AdminAccount);
      const account = await adminAccountRepo.findOne({ where: { username } });

      if (!account || account.passwordHash !== passwordHash) {
        return reply.status(401).send({
          success: false,
          error: { code: 'AUTH_INVALID', message: '아이디 또는 비밀번호가 올바르지 않습니다.' },
        });
      }

      if (!account.isActive) {
        return reply.status(403).send({
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: '비활성화된 계정입니다.' },
        });
      }

      // 마지막 로그인 시각 갱신
      await adminAccountRepo.update(account.id, { lastLoginAt: new Date() });

      const tokens = await issueTokenPair({ userId: account.id, email: account.username });

      return reply.send({
        success: true,
        data: {
          admin: {
            id: account.id,
            email: account.username,
            name: account.name,
            role: account.role,
            createdAt: account.createdAt.toISOString(),
          },
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
        },
      });
    },
  );

  // ─── GET /admin/auth/me ── 내 어드민 정보
  fastify.get(
    '/admin/auth/me',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: { tags: ['Admin'], summary: '내 어드민 정보', security: [{ bearerAuth: [] }] },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const adminAccountRepo = AppDataSource.getRepository(AdminAccount);
      const account = await adminAccountRepo.findOne({ where: { id: request.user.userId } });

      return reply.send({
        success: true,
        data: {
          id: account?.id,
          email: account?.username,
          name: account?.name,
          role: account?.role,
          createdAt: account?.createdAt?.toISOString(),
        },
      });
    },
  );

  // ─── GET /admin/dashboard ───
  fastify.get(
    '/admin/dashboard',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: { tags: ['Admin'], summary: '대시보드 지표', security: [{ bearerAuth: [] }] },
    },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const data = await adminService.getDashboard();
      return reply.send({ success: true, data });
    },
  );

  // ─── GET /admin/users ───
  fastify.get(
    '/admin/users',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: { tags: ['Admin'], summary: '사용자 목록', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{
        Querystring: {
          status?: string;
          search?: string;
          isVerified?: string;
          gender?: string;
          devicePlatform?: string;
          loginProvider?: string;
          favoritePinId?: string;
          dateFrom?: string;
          dateTo?: string;
          page?: number;
          pageSize?: number;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const q = request.query;
      const result = await adminService.listUsers({
        status: q.status as UserStatus | undefined,
        search: q.search,
        isVerified:
          q.isVerified === 'true' ? true : q.isVerified === 'false' ? false : undefined,
        gender: q.gender,
        devicePlatform: q.devicePlatform,
        loginProvider: q.loginProvider,
        favoritePinId: q.favoritePinId,
        dateFrom: q.dateFrom,
        dateTo: q.dateTo,
        page: q.page,
        pageSize: q.pageSize,
      });
      return reply.send({ success: true, data: result });
    },
  );

  // ─── PATCH /admin/users/:id/suspend ───
  fastify.patch(
    '/admin/users/:id/suspend',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 정지',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: { reason?: string } }>,
      reply: FastifyReply,
    ) => {
      await adminService.suspendUser(request.params.id, request.body?.reason ?? '');
      return reply.send({ success: true, data: { message: '사용자가 정지되었습니다.' } });
    },
  );

  // ─── PATCH /admin/users/:id/activate ───
  fastify.patch(
    '/admin/users/:id/activate',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 활성화',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await adminService.activateUser(request.params.id);
      return reply.send({ success: true, data: { message: '사용자가 활성화되었습니다.' } });
    },
  );

  // ─── GET /admin/reports ───
  fastify.get(
    '/admin/reports',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: { tags: ['Admin'], summary: '신고 목록', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{
        Querystring: { status?: string; targetType?: string; page?: number; pageSize?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const result = await adminService.listReports(request.query);
      return reply.send({ success: true, data: result });
    },
  );

  // ─── PATCH /admin/reports/:id/resolve ───
  fastify.patch(
    '/admin/reports/:id/resolve',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '신고 처리',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { action: 'RESOLVED' | 'DISMISSED' };
      }>,
      reply: FastifyReply,
    ) => {
      const action = request.body?.action ?? 'RESOLVED';
      await adminService.resolveReport(request.params.id, request.user.userId, action);
      return reply.send({ success: true, data: { message: '신고가 처리되었습니다.' } });
    },
  );

  // ─── GET /admin/games/disputed ───
  fastify.get(
    '/admin/games/disputed',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: { tags: ['Admin'], summary: '이의 신청 경기 목록', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
      reply: FastifyReply,
    ) => {
      const result = await adminService.listDisputedGames(request.query);
      return reply.send({ success: true, data: result });
    },
  );

  // ─── POST /admin/games/:id/resolve-dispute ───
  fastify.post(
    '/admin/games/:id/resolve-dispute',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '이의 신청 처리',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          action: 'KEEP_ORIGINAL' | 'MODIFY_RESULT' | 'VOID_GAME';
          requesterScore?: number;
          opponentScore?: number;
          winnerId?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      await adminService.resolveDispute(
        request.params.id,
        request.user.userId,
        request.body,
      );
      return reply.send({ success: true, data: { message: '이의 신청이 처리되었습니다.' } });
    },
  );

  // ─── GET /admin/pins ───
  fastify.get(
    '/admin/pins',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: { tags: ['Admin'], summary: '핀 목록', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{
        Querystring: {
          level?: string;
          active?: string;
          search?: string;
          page?: number;
          pageSize?: number;
          sortBy?: string;
          sortOrder?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const result = await adminService.listPins({
        level: request.query.level,
        active: request.query.active != null ? request.query.active === 'true' : undefined,
        search: request.query.search,
        page: request.query.page,
        pageSize: request.query.pageSize,
        sortBy: request.query.sortBy,
        sortOrder: request.query.sortOrder,
      });
      return reply.send({ success: true, data: result });
    },
  );

  // ─── PATCH /admin/pins/:id/activate ───
  // 비활성화는 /admin/pins/:id/deactivate (admin-pins-ext.routes.ts) 로 분리되어 있음.
  // 어드민 클라이언트는 body 없이 호출하므로 body 의존성 제거.
  fastify.patch(
    '/admin/pins/:id/activate',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '핀 활성화',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await adminService.activatePin(request.params.id, true);
      return reply.send({
        success: true,
        data: { message: '핀이 활성화되었습니다.' },
      });
    },
  );

  // ─── POST /admin/users/:id/grant-admin ───
  fastify.post(
    '/admin/users/:id/grant-admin',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '어드민 권한 부여 (SUPER_ADMIN 전용)',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { role: AdminRole };
      }>,
      reply: FastifyReply,
    ) => {
      await adminService.grantAdminRole(
        request.params.id,
        request.body.role,
        request.user.userId,
      );
      return reply.send({ success: true, data: { message: '어드민 권한이 부여되었습니다.' } });
    },
  );
}
