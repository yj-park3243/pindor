import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import {
  User,
  SportsProfile,
  Match,
  Game,
  Pin,
  AdminRole,
  UserStatus,
} from '../../entities/index.js';
import { requireAdmin } from './admin.middleware.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { parsePageParams, paginatedResponse } from '../../shared/pagination.js';

export async function adminUsersExtRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── GET /admin/users/:id ── 사용자 상세 조회
  fastify.get(
    '/admin/users/:id',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 상세 조회',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({
        where: { id: request.params.id },
        relations: { sportsProfiles: true, socialAccounts: true, notificationSettings: true },
      });

      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      // 로그인 방식 추정 — 소셜 우선, 없고 firebase_uid 있으면 이메일 가입
      const loginProvider =
        user.socialAccounts?.[0]?.provider ??
        (user.firebaseUid ? 'EMAIL' : null);

      // 홈그라운드(즐겨찾기 핀) 이름 조회
      let homeGround: string | null = null;
      if (user.favoritePinId) {
        const pin = await AppDataSource.getRepository(Pin).findOne({
          where: { id: user.favoritePinId },
          select: { id: true, name: true },
        });
        homeGround = pin?.name ?? null;
      }

      return reply.send({
        success: true,
        data: {
          ...user,
          loginProvider,
          autoMatchEnabled: user.notificationSettings?.autoMatchEnabled ?? false,
          homeGround,
        },
      });
    },
  );

  // ─── PATCH /admin/users/:id/verify ── 휴대폰 인증 처리/해제 (ADMIN 이상)
  fastify.patch(
    '/admin/users/:id/verify',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '휴대폰 인증 수동 처리/해제',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
        },
        body: {
          type: 'object',
          properties: {
            isVerified: { type: 'boolean' },
          },
          required: ['isVerified'],
        },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { isVerified: boolean };
      }>,
      reply: FastifyReply,
    ) => {
      const { isVerified } = request.body;
      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id: request.params.id } });
      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      // GET /users/me 는 is_verified 와 di 를 함께 본다 (di 가 비어 있으면 미인증 처리).
      // 수동 인증 시 di 가 없으면 더미값으로 채워야 앱이 인증 완료로 인식한다.
      const DUMMY_DI_PREFIX = 'DEV_BYPASS_';
      const patch = {
        isVerified,
        verifiedAt: isVerified ? new Date() : null,
        di: user.di,
      };
      if (isVerified) {
        // di 가 없을 때만 더미 채움 — 실제 KCP 인증 정보(di)는 덮어쓰지 않는다
        if (!user.di) patch.di = `${DUMMY_DI_PREFIX}${user.id}`;
      } else if (user.di?.startsWith(DUMMY_DI_PREFIX)) {
        // 인증 해제 — 더미로 채웠던 di 만 제거 (실제 di 는 보존)
        patch.di = null;
      }
      await userRepo.update(request.params.id, patch);
      const updated = await userRepo.findOne({
        where: { id: request.params.id },
      });
      return reply.send({ success: true, data: updated });
    },
  );

  // ─── PATCH /admin/users/:id/unsuspend ── 사용자 정지 해제
  fastify.patch(
    '/admin/users/:id/unsuspend',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 정지 해제',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id: request.params.id } });

      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      await userRepo.update(request.params.id, { status: UserStatus.ACTIVE });

      const updated = await userRepo.findOne({ where: { id: request.params.id } });
      return reply.send({ success: true, data: updated });
    },
  );

  // ─── PATCH /admin/users/:id/status ── 사용자 상태 변경 (ADMIN 이상)
  fastify.patch(
    '/admin/users/:id/status',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 상태 변경',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { status: UserStatus; reason?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const { status } = request.body as { status: UserStatus; reason?: string };

      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id: request.params.id } });

      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      await userRepo.update(request.params.id, { status });

      const updated = await userRepo.findOne({ where: { id: request.params.id } });
      return reply.send({ success: true, data: updated });
    },
  );

  // ─── DELETE /admin/users/:id ── 사용자 삭제 (소프트 삭제, SUPER_ADMIN 전용)
  fastify.delete(
    '/admin/users/:id',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 삭제 (소프트)',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { reason: string };
      }>,
      reply: FastifyReply,
    ) => {
      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id: request.params.id } });

      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      await userRepo.update(request.params.id, { status: UserStatus.WITHDRAWN });

      return reply.send({ success: true, data: { message: '사용자가 탈퇴 처리되었습니다.' } });
    },
  );

  // ─── DELETE /admin/users/:id/hard ── 사용자 완전 삭제 (hard delete, SUPER_ADMIN 전용)
  // 활동 이력(매칭·경기·게시물·댓글·팀 게시물·팀 멤버십)이 남아 있으면 차단한다.
  // 통과 시 트랜잭션으로 부수 데이터(좋아요·핀·신고·로그 등)를 정리하고 계정을 DB 에서 영구 삭제한다.
  // CASCADE 로 자동 삭제되는 자식(프로필·소셜·알림·기기토큰·위치 등)은 users 삭제 시 함께 제거된다.
  fastify.delete(
    '/admin/users/:id/hard',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 완전 삭제 (hard)',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const ds = AppDataSource;

      const user = await ds.getRepository(User).findOne({ where: { id } });
      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      // 1) 활동 이력 차단 검사 — 의미있는 활동이 남아 있으면 완전삭제를 거부한다.
      const profileRows: Array<{ id: string }> = await ds.query(
        'SELECT id FROM sports_profiles WHERE user_id = $1',
        [id],
      );
      const profileIds = profileRows.map((r) => r.id);

      const countOne = async (sql: string, params: unknown[]): Promise<number> => {
        const rows = await ds.query(sql, params);
        return Number(rows[0]?.count ?? 0);
      };

      const activity: Record<string, number> = {
        매칭: profileIds.length
          ? await countOne(
              'SELECT count(*) FROM matches WHERE requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[])',
              [profileIds],
            )
          : 0,
        매칭요청: await countOne('SELECT count(*) FROM match_requests WHERE requester_id = $1', [id]),
        게시물: await countOne('SELECT count(*) FROM posts WHERE author_id = $1', [id]),
        댓글: await countOne('SELECT count(*) FROM comments WHERE author_id = $1', [id]),
        팀게시물: await countOne('SELECT count(*) FROM team_posts WHERE author_id = $1', [id]),
        팀멤버십: await countOne('SELECT count(*) FROM team_members WHERE user_id = $1', [id]),
      };

      const remaining = Object.entries(activity).filter(([, n]) => n > 0);
      if (remaining.length > 0) {
        const summary = remaining.map(([k, n]) => `${k} ${n}건`).join(', ');
        throw AppError.conflict(
          ErrorCode.CONFLICT,
          `활동 이력이 남아 있어 완전삭제할 수 없습니다 (${summary}). 먼저 관련 데이터를 정리하거나 탈퇴 처리(소프트 삭제)를 사용하세요.`,
        );
      }

      // 2) 트랜잭션으로 부수 데이터 정리 후 계정을 영구 삭제한다.
      //    빠뜨린 FK 가 있으면 트랜잭션이 롤백되어 데이터가 조용히 깨지지 않는다.
      const qr = ds.createQueryRunner();
      await qr.connect();
      await qr.startTransaction();
      try {
        if (profileIds.length) {
          await qr.query('DELETE FROM auto_match_offers WHERE candidate_profile_id = ANY($1::uuid[])', [profileIds]);
          await qr.query('DELETE FROM ranking_entries WHERE sports_profile_id = ANY($1::uuid[])', [profileIds]);
        }
        await qr.query('DELETE FROM result_confirmations WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM match_acceptances WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM messages WHERE sender_id = $1', [id]);
        await qr.query('DELETE FROM post_likes WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM team_chat_messages WHERE sender_id = $1', [id]);
        await qr.query('DELETE FROM team_chat_room_members WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM team_post_comments WHERE author_id = $1', [id]);
        await qr.query('DELETE FROM team_match_requests WHERE requested_by = $1', [id]);
        await qr.query('DELETE FROM pin_activities WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM user_pins WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1', [id]);
        await qr.query('DELETE FROM reports WHERE reporter_id = $1', [id]);
        await qr.query('DELETE FROM disputes WHERE reporter_id = $1', [id]);
        await qr.query('DELETE FROM inquiries WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM app_error_logs WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM app_version_check_logs WHERE user_id = $1', [id]);
        await qr.query('DELETE FROM users WHERE id = $1', [id]);
        await qr.commitTransaction();
      } catch (e) {
        await qr.rollbackTransaction();
        throw e;
      } finally {
        await qr.release();
      }

      return reply.send({ success: true, data: { message: '사용자가 완전히 삭제되었습니다.' } });
    },
  );

  // ─── GET /admin/users/:id/games ── 사용자의 경기 목록
  fastify.get(
    '/admin/users/:id/games',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 경기 목록',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: { page?: number; pageSize?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const { id } = request.params;
      const { page, pageSize, skip } = parsePageParams(request.query);

      // 유저 존재 확인
      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id } });
      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      // 해당 유저의 스포츠 프로필 ID 목록 조회
      const profileRepo = AppDataSource.getRepository(SportsProfile);
      const profiles = await profileRepo.find({ where: { userId: id } });
      const profileIds = profiles.map((p) => p.id);

      if (profileIds.length === 0) {
        return reply.send({ success: true, data: paginatedResponse([], 0, page, pageSize) });
      }

      const gameRepo = AppDataSource.getRepository(Game);
      const qb = gameRepo
        .createQueryBuilder('game')
        .leftJoinAndSelect('game.match', 'match')
        .leftJoinAndSelect('match.requesterProfile', 'requesterProfile')
        .leftJoinAndSelect('match.opponentProfile', 'opponentProfile')
        .where(
          '(match.requesterProfileId IN (:...profileIds) OR match.opponentProfileId IN (:...profileIds))',
          { profileIds },
        );

      const [items, total] = await qb
        .orderBy('game.createdAt', 'DESC')
        .skip(skip)
        .take(pageSize)
        .getManyAndCount();

      return reply.send({ success: true, data: paginatedResponse(items, total, page, pageSize) });
    },
  );

  // ─── GET /admin/users/:id/matches ── 사용자의 매칭 목록
  fastify.get(
    '/admin/users/:id/matches',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '사용자 매칭 목록',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Querystring: { page?: number; pageSize?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const { id } = request.params;
      const { page, pageSize, skip } = parsePageParams(request.query);

      // 유저 존재 확인
      const userRepo = AppDataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id } });
      if (!user) {
        throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
      }

      // 해당 유저의 스포츠 프로필 ID 목록 조회
      const profileRepo = AppDataSource.getRepository(SportsProfile);
      const profiles = await profileRepo.find({ where: { userId: id } });
      const profileIds = profiles.map((p) => p.id);

      if (profileIds.length === 0) {
        return reply.send({ success: true, data: paginatedResponse([], 0, page, pageSize) });
      }

      const matchRepo = AppDataSource.getRepository(Match);
      const qb = matchRepo
        .createQueryBuilder('match')
        .leftJoinAndSelect('match.requesterProfile', 'requesterProfile')
        .leftJoinAndSelect('requesterProfile.user', 'requesterUser')
        .leftJoinAndSelect('match.opponentProfile', 'opponentProfile')
        .leftJoinAndSelect('opponentProfile.user', 'opponentUser')
        .where(
          '(match.requesterProfileId IN (:...profileIds) OR match.opponentProfileId IN (:...profileIds))',
          { profileIds },
        );

      const [items, total] = await qb
        .orderBy('match.createdAt', 'DESC')
        .skip(skip)
        .take(pageSize)
        .getManyAndCount();

      return reply.send({ success: true, data: paginatedResponse(items, total, page, pageSize) });
    },
  );
}
