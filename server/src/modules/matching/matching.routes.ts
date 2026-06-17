import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { MatchingService } from './matching.service.js';
import { AutoMatchService } from './auto-match.service.js';
import {
  createMatchRequestSchema,
  instantMatchSchema,
  listMatchRequestsQuerySchema,
  listMatchesQuerySchema,
  confirmMatchSchema,
  cancelMatchSchema,
  type CreateMatchRequestDto,
  type InstantMatchDto,
  type ListMatchRequestsQuery,
  type ListMatchesQuery,
  type ConfirmMatchDto,
  type CancelMatchDto,
} from './matching.schema.js';
import { AppDataSource } from '../../config/database.js';
import { NotificationService } from '../notifications/notification.service.js';
import { requireVerified } from '../../shared/middleware/require-verified.middleware.js';

export async function matchingRoutes(fastify: FastifyInstance): Promise<void> {
  const notificationService: NotificationService | undefined =
    (global as any).__notificationService;
  const matchingService = new MatchingService(AppDataSource, notificationService);
  const autoMatchService = new AutoMatchService(AppDataSource, notificationService);

  // ─── POST /matches/requests ───
  fastify.post(
    '/matches/requests',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 요청 생성',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Body: CreateMatchRequestDto }>,
      reply: FastifyReply,
    ) => {
      const dto = createMatchRequestSchema.parse(request.body);
      const data = await matchingService.createMatchRequest(request.user.userId, dto);
      return reply.status(201).send({ success: true, data });
    },
  );

  // ─── POST /matches/instant ───
  fastify.post(
    '/matches/instant',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '즉시 매칭 (오늘 대결)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Body: InstantMatchDto }>,
      reply: FastifyReply,
    ) => {
      const dto = instantMatchSchema.parse(request.body);
      const data = await matchingService.createInstantMatch(request.user.userId, dto);
      return reply.status(201).send({ success: true, data });
    },
  );

  // ─── GET /matches/requests ───
  fastify.get(
    '/matches/requests',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '내 매칭 요청 목록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Querystring: ListMatchRequestsQuery }>,
      reply: FastifyReply,
    ) => {
      const query = listMatchRequestsQuerySchema.parse(request.query);
      const { items, nextCursor, hasMore } = await matchingService.listMatchRequests(
        request.user.userId,
        query,
      );
      return reply.send({
        success: true,
        data: items,
        meta: { cursor: nextCursor, hasMore },
      });
    },
  );

  // ─── DELETE /matches/requests/:id ───
  fastify.delete(
    '/matches/requests/:id',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 요청 취소',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string } }>,
      reply: FastifyReply,
    ) => {
      await matchingService.cancelMatchRequest(request.user.userId, request.params.id);
      return reply.send({ success: true, data: { message: '매칭 요청이 취소되었습니다.' } });
    },
  );

  // ─── GET /matches ───
  // 미인증 유저(신규 가입 직후)도 자기 매치 목록을 조회할 수 있어야 한다
  // — 홈 화면 빈 상태 가이드 노출을 위해 requireVerified 제거.
  // 어차피 미인증 유저는 매치를 만들 수 없으므로 빈 배열만 반환된다.
  fastify.get(
    '/matches',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Matching'],
        summary: '내 매칭 목록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Querystring: ListMatchesQuery }>,
      reply: FastifyReply,
    ) => {
      const query = listMatchesQuerySchema.parse(request.query);
      const { items, nextCursor, hasMore } = await matchingService.listMatches(
        request.user.userId,
        query,
      );
      return reply.send({
        success: true,
        data: items,
        meta: { cursor: nextCursor, hasMore },
      });
    },
  );

  // ─── GET /matches/active ───
  fastify.get(
    '/matches/active',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '활성 매칭 조회 (앱 시작 시 리다이렉트용)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.getActiveMatch(request.user.userId);
      return reply.send({ success: true, data });
    },
  );

  // ─── GET /matches/auto/pending-offer ───
  // 후보(B) 폴링 fallback — 소켓/푸시 미수신 시 OFFERED offer 의 matchId 를 반환
  fastify.get(
    '/matches/auto/pending-offer',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '자동매칭 후보 pending offer 조회 (폴링 fallback)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const matchId = await matchingService.getAutoPendingOffer(request.user.userId);
      return reply.send({ success: true, data: { matchId } });
    },
  );

  // ─── GET /matches/:id ───
  fastify.get(
    '/matches/:id',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 상세 조회',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string } }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.getMatch(request.user.userId, request.params.id);
      return reply.send({ success: true, data });
    },
  );

  // ─── PATCH /matches/:id/confirm ───
  fastify.patch(
    '/matches/:id/confirm',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '경기 확정',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: ConfirmMatchDto }>,
      reply: FastifyReply,
    ) => {
      const dto = confirmMatchSchema.parse(request.body ?? {});
      const data = await matchingService.confirmMatch(
        request.user.userId,
        request.params.id,
        dto,
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── PATCH /matches/:id/cancel ───
  fastify.patch(
    '/matches/:id/cancel',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '경기 취소',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: CancelMatchDto }>,
      reply: FastifyReply,
    ) => {
      const dto = cancelMatchSchema.parse(request.body ?? {});
      const data = await matchingService.cancelMatch(
        request.user.userId,
        request.params.id,
        dto,
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /matches/:matchId/accept ───
  fastify.post(
    '/matches/:matchId/accept',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 수락',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            matchId: { type: 'string', format: 'uuid' },
          },
          required: ['matchId'],
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { matchId: string } }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.acceptMatch(
        request.user.userId,
        request.params.matchId,
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /matches/:matchId/reject ───
  fastify.post(
    '/matches/:matchId/reject',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 거절',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            matchId: { type: 'string', format: 'uuid' },
          },
          required: ['matchId'],
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { matchId: string } }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.rejectMatch(
        request.user.userId,
        request.params.matchId,
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── GET /matches/:matchId/status ───
  fastify.get(
    '/matches/:matchId/status',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 수락 상태 조회 (양측 수락 여부)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            matchId: { type: 'string', format: 'uuid' },
          },
          required: ['matchId'],
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { matchId: string } }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.getMatchAcceptStatus(
        request.user.userId,
        request.params.matchId,
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /matches/:matchId/confirm-met ───
  fastify.post(
    '/matches/:matchId/confirm-met',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '우리 만났어요 confirm (양쪽 다 누르면 결과 입력 가능)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            matchId: { type: 'string', format: 'uuid' },
          },
          required: ['matchId'],
        },
        body: {
          type: 'object',
          properties: {
            latitude: { type: 'number', minimum: -90, maximum: 90 },
            longitude: { type: 'number', minimum: -180, maximum: 180 },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{
        Params: { matchId: string };
        Body: { latitude?: number; longitude?: number };
      }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.confirmMet(
        request.user.userId,
        request.params.matchId,
        {
          latitude: request.body?.latitude,
          longitude: request.body?.longitude,
        },
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /matches/:id/report-noshow ───
  fastify.post(
    '/matches/:id/report-noshow',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '노쇼 신고 (증거 사진 필수)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
          required: ['id'],
        },
        body: {
          type: 'object',
          properties: {
            imageUrls: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
          },
          required: ['imageUrls'],
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: { imageUrls: string[] } }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.reportNoshow(
        request.user.userId,
        request.params.id,
        request.body.imageUrls,
      );
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /matches/:id/forfeit ───
  fastify.post(
    '/matches/:id/forfeit',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['Matching'],
        summary: '매칭 포기 (패배 처리)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
          required: ['id'],
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string } }>,
      reply: FastifyReply,
    ) => {
      const data = await matchingService.forfeitMatch(request.user.userId, request.params.id);
      return reply.send({ success: true, data });
    },
  );

  // ─── GET /auto-match/targets ── (자동매칭 구독 조회)
  fastify.get(
    '/auto-match/targets',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Matching'],
        summary: '자동매칭 구독(핀×종목) 조회',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const data = await autoMatchService.getTargets(request.user.userId);
      return reply.send({ success: true, data });
    },
  );

  // ─── PUT /auto-match/targets ── (자동매칭 구독 저장: 핀 ≤3 × 종목 ≤3)
  fastify.put(
    '/auto-match/targets',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Matching'],
        summary: '자동매칭 구독 저장 (핀 ≤3 × 종목 ≤3)',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          properties: {
            pins: { type: 'array', items: { type: 'string', format: 'uuid' } },
            sports: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{ Body: { pins?: string[]; sports?: string[] } }>,
      reply: FastifyReply,
    ) => {
      const pins = Array.isArray(request.body?.pins) ? request.body.pins : [];
      const sports = Array.isArray(request.body?.sports) ? request.body.sports : [];
      const data = await autoMatchService.setTargets(request.user.userId, pins, sports);
      return reply.send({ success: true, data });
    },
  );
}
