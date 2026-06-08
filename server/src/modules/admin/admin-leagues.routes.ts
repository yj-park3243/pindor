import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AdminRole, League } from '../../entities/index.js';
import { SportType } from '../../entities/enums.js';
import { requireAdmin } from './admin.middleware.js';
import { AppDataSource } from '../../config/database.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { parsePageParams, paginatedResponse } from '../../shared/pagination.js';
import { activateLeague, endLeague } from '../../workers/league-lifecycle.service.js';

const VALID_SPORTS = new Set<string>(Object.values(SportType));

/** 이름에서 슬러그 생성 (admin-pins-ext 와 동일 패턴) */
function generateSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9가-힣ㄱ-ㅎㅏ-ㅣ-]/g, '')
    .slice(0, 80);
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base}-${suffix}`;
}

export async function adminLeaguesRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── GET /admin/leagues ── 리그 목록 (상태 필터, 페이지네이션) ───
  fastify.get(
    '/admin/leagues',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: { tags: ['Admin'], summary: '리그 목록', security: [{ bearerAuth: [] }] },
    },
    async (request: FastifyRequest<{ Querystring: { status?: string } }>, reply: FastifyReply) => {
      const { status } = request.query;
      const { page, pageSize, skip } = parsePageParams(request.query);

      const qb = AppDataSource.getRepository(League)
        .createQueryBuilder('l')
        .leftJoinAndSelect('l.pin', 'pin')
        .orderBy('l.createdAt', 'DESC');
      if (status) qb.andWhere('l.status = :status', { status });

      const [items, total] = await qb.skip(skip).take(pageSize).getManyAndCount();

      // 참가자 수 일괄 조회
      const ids = items.map((l) => l.id);
      const counts: Record<string, number> = {};
      if (ids.length > 0) {
        const rows = await AppDataSource.query<Array<{ leagueId: string; count: string }>>(
          `SELECT league_id AS "leagueId", COUNT(*)::int AS count
             FROM league_entries WHERE league_id = ANY($1::uuid[]) GROUP BY league_id`,
          [ids],
        );
        for (const r of rows) counts[r.leagueId] = Number(r.count);
      }

      const data = items.map((l) => ({
        id: l.id,
        slug: l.slug,
        name: l.name,
        pinId: l.pinId,
        pinName: (l as any).pin?.name ?? null,
        sportType: l.sportType,
        status: l.status,
        startsAt: l.startsAt,
        endsAt: l.endsAt,
        prizeDescription: l.prizeDescription,
        winnerUserId: l.winnerUserId,
        participantCount: counts[l.id] ?? 0,
        createdAt: l.createdAt,
      }));

      return reply.send({ success: true, data: paginatedResponse(data, total, page, pageSize) });
    },
  );

  // ─── GET /admin/leagues/:id ── 상세 + 참가자 순위 ───
  fastify.get(
    '/admin/leagues/:id',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '리그 상세 + 순위',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const league = await AppDataSource.getRepository(League)
        .createQueryBuilder('l')
        .leftJoinAndSelect('l.pin', 'pin')
        .where('l.id = :id', { id })
        .getOne();
      if (!league) throw AppError.notFound(ErrorCode.NOT_FOUND, '리그를 찾을 수 없습니다.');

      const rankings = await AppDataSource.query(
        `SELECT e.id, e.user_id AS "userId", e.score, e.rank,
                e.games_played AS "gamesPlayed", e.wins, e.losses, e.draws,
                u.nickname, u.profile_image_url AS "profileImageUrl"
           FROM league_entries e
           JOIN users u ON u.id = e.user_id
          WHERE e.league_id = $1::uuid
          ORDER BY e.score DESC`,
        [id],
      );

      return reply.send({
        success: true,
        data: {
          id: league.id,
          slug: league.slug,
          name: league.name,
          pinId: league.pinId,
          pinName: (league as any).pin?.name ?? null,
          sportType: league.sportType,
          status: league.status,
          startsAt: league.startsAt,
          endsAt: league.endsAt,
          startingScore: league.startingScore,
          minGamesForRank: league.minGamesForRank,
          description: league.description,
          prizeDescription: league.prizeDescription,
          bannerImageUrl: league.bannerImageUrl,
          winnerUserId: league.winnerUserId,
          createdAt: league.createdAt,
          rankings,
        },
      });
    },
  );

  // ─── POST /admin/leagues ── 리그 생성 (DRAFT) ───
  fastify.post(
    '/admin/leagues',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: { tags: ['Admin'], summary: '리그 생성 (SUPER_ADMIN)', security: [{ bearerAuth: [] }] },
    },
    async (
      request: FastifyRequest<{
        Body: {
          name: string;
          pinId: string;
          sportType: string;
          startsAt: string;
          endsAt: string;
          startingScore?: number;
          minGamesForRank?: number;
          description?: string;
          prizeDescription?: string;
          bannerImageUrl?: string;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const b = request.body ?? ({} as any);
      if (!b.name || !b.pinId || !b.sportType || !b.startsAt || !b.endsAt) {
        return reply.status(400).send({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'name, pinId, sportType, startsAt, endsAt는 필수입니다.' },
        });
      }
      if (!VALID_SPORTS.has(b.sportType)) {
        return reply.status(400).send({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `유효하지 않은 종목입니다: ${b.sportType}` },
        });
      }
      const startsAt = new Date(b.startsAt);
      const endsAt = new Date(b.endsAt);
      if (isNaN(startsAt.getTime()) || isNaN(endsAt.getTime()) || startsAt >= endsAt) {
        return reply.status(400).send({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: '기간이 올바르지 않습니다 (startsAt < endsAt).' },
        });
      }

      // 같은 (pin, sport)에 진행/예정 리그가 있으면 중복 금지 (동시 1개)
      const repo = AppDataSource.getRepository(League);
      const dup = await repo
        .createQueryBuilder('l')
        .where('l.pinId = :pinId AND l.sportType = :sportType AND l.status IN (:...statuses)', {
          pinId: b.pinId,
          sportType: b.sportType,
          statuses: ['SCHEDULED', 'ACTIVE'],
        })
        .getCount();
      if (dup > 0) {
        throw AppError.conflict(ErrorCode.CONFLICT, '이 핀+종목에 이미 진행/예정 중인 리그가 있습니다.');
      }

      const league = repo.create({
        slug: generateSlug(b.name),
        name: b.name,
        pinId: b.pinId,
        sportType: b.sportType as any,
        startsAt,
        endsAt,
        startingScore: b.startingScore ?? 1000,
        minGamesForRank: b.minGamesForRank ?? 3,
        description: b.description ?? null,
        prizeDescription: b.prizeDescription ?? null,
        bannerImageUrl: b.bannerImageUrl ?? null,
      });
      await repo.save(league);

      return reply.status(201).send({ success: true, data: league });
    },
  );

  // ─── PATCH /admin/leagues/:id ── 수정 (시작 전: DRAFT/SCHEDULED 만) ───
  fastify.patch(
    '/admin/leagues/:id',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '리그 수정 (시작 전)',
        security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: {
          name?: string;
          startsAt?: string;
          endsAt?: string;
          startingScore?: number;
          minGamesForRank?: number;
          description?: string | null;
          prizeDescription?: string | null;
          bannerImageUrl?: string | null;
        };
      }>,
      reply: FastifyReply,
    ) => {
      const { id } = request.params;
      const b = request.body ?? {};
      const repo = AppDataSource.getRepository(League);
      const league = await repo.findOne({ where: { id } });
      if (!league) throw AppError.notFound(ErrorCode.NOT_FOUND, '리그를 찾을 수 없습니다.');
      if (league.status !== 'DRAFT' && league.status !== 'SCHEDULED') {
        throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, '시작 전(DRAFT/SCHEDULED) 리그만 수정할 수 있습니다.');
      }

      const updates: Record<string, unknown> = {};
      if (b.name !== undefined) updates.name = b.name;
      if (b.startingScore !== undefined) updates.startingScore = b.startingScore;
      if (b.minGamesForRank !== undefined) updates.minGamesForRank = b.minGamesForRank;
      if (b.description !== undefined) updates.description = b.description;
      if (b.prizeDescription !== undefined) updates.prizeDescription = b.prizeDescription;
      if (b.bannerImageUrl !== undefined) updates.bannerImageUrl = b.bannerImageUrl;
      if (b.startsAt !== undefined) updates.startsAt = new Date(b.startsAt);
      if (b.endsAt !== undefined) updates.endsAt = new Date(b.endsAt);

      if (Object.keys(updates).length > 0) await repo.update(id, updates);
      const updated = await repo.findOne({ where: { id } });
      return reply.send({ success: true, data: updated });
    },
  );

  // ─── 상태 전이: publish / start / end ───
  // publish: DRAFT → SCHEDULED
  fastify.post(
    '/admin/leagues/:id/publish',
    { onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: { tags: ['Admin'], summary: '리그 공개(DRAFT→SCHEDULED)', security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const repo = AppDataSource.getRepository(League);
      const league = await repo.findOne({ where: { id } });
      if (!league) throw AppError.notFound(ErrorCode.NOT_FOUND, '리그를 찾을 수 없습니다.');
      if (league.status !== 'DRAFT') {
        throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, 'DRAFT 상태에서만 공개할 수 있습니다.');
      }
      await repo.update(id, { status: 'SCHEDULED' as any });
      return reply.send({ success: true, data: { id, status: 'SCHEDULED' } });
    },
  );

  // start: → ACTIVE (즉시 시작)
  fastify.post(
    '/admin/leagues/:id/start',
    { onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: { tags: ['Admin'], summary: '리그 즉시 시작(→ACTIVE)', security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const repo = AppDataSource.getRepository(League);
      const league = await repo.findOne({ where: { id } });
      if (!league) throw AppError.notFound(ErrorCode.NOT_FOUND, '리그를 찾을 수 없습니다.');
      if (league.status !== 'DRAFT' && league.status !== 'SCHEDULED') {
        throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, 'DRAFT/SCHEDULED 리그만 시작할 수 있습니다.');
      }
      await activateLeague(id);
      return reply.send({ success: true, data: { id, status: 'ACTIVE' } });
    },
  );

  // end: ACTIVE → ENDED (순위/winner 확정)
  fastify.post(
    '/admin/leagues/:id/end',
    { onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: { tags: ['Admin'], summary: '리그 즉시 종료(→ENDED)', security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const repo = AppDataSource.getRepository(League);
      const league = await repo.findOne({ where: { id } });
      if (!league) throw AppError.notFound(ErrorCode.NOT_FOUND, '리그를 찾을 수 없습니다.');
      if (league.status !== 'ACTIVE') {
        throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, 'ACTIVE 리그만 종료할 수 있습니다.');
      }
      const winnerUserId = await endLeague(id);
      return reply.send({ success: true, data: { id, status: 'ENDED', winnerUserId } });
    },
  );

  // ─── DELETE /admin/leagues/:id ── DRAFT만 삭제 ───
  fastify.delete(
    '/admin/leagues/:id',
    { onRequest: [fastify.authenticate, requireAdmin(AdminRole.SUPER_ADMIN)],
      schema: { tags: ['Admin'], summary: '리그 삭제(DRAFT만)', security: [{ bearerAuth: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { id } = request.params;
      const repo = AppDataSource.getRepository(League);
      const league = await repo.findOne({ where: { id } });
      if (!league) throw AppError.notFound(ErrorCode.NOT_FOUND, '리그를 찾을 수 없습니다.');
      if (league.status !== 'DRAFT') {
        throw AppError.badRequest(ErrorCode.VALIDATION_ERROR, 'DRAFT 리그만 삭제할 수 있습니다.');
      }
      await repo.delete(id);
      return reply.send({ success: true, data: { message: '삭제되었습니다.', id } });
    },
  );
}
