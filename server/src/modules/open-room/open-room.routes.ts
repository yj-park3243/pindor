import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AppDataSource } from '../../config/database.js';
import { NotificationService } from '../notifications/notification.service.js';
import { OpenRoomService } from './open-room.service.js';
import { KickReason } from '../../entities/enums.js';
import { requireVerified } from '../../shared/middleware/require-verified.middleware.js';

// ─── Zod 스키마 ───

const createOpenRoomSchema = z.object({
  sportType: z.string().min(1),
  title: z.string().max(50).optional(),
  description: z.string().max(200).optional(),
  venueName: z.string().min(1).max(255),
  venueLatitude: z.number().min(-90).max(90),
  venueLongitude: z.number().min(-180).max(180),
  scheduledAt: z.string().datetime({ offset: true }),
  maxMembers: z.number().int().min(2).max(40),
  isBetting: z.boolean().optional().default(false),
  genderConstraint: z.enum(['ANY', 'MALE_ONLY', 'FEMALE_ONLY']).optional().default('ANY'),
});

const updateOpenRoomSchema = z.object({
  title: z.string().max(50).optional(),
  description: z.string().max(200).optional(),
  venueName: z.string().min(1).max(255).optional(),
  venueLatitude: z.number().min(-90).max(90).optional(),
  venueLongitude: z.number().min(-180).max(180).optional(),
  scheduledAt: z.string().datetime({ offset: true }).optional(),
  maxMembers: z.number().int().min(2).max(40).optional(),
  isBetting: z.boolean().optional(),
  genderConstraint: z.enum(['ANY', 'MALE_ONLY', 'FEMALE_ONLY']).optional(),
});

const listOpenRoomsQuerySchema = z.object({
  sportType: z.string().optional(),
  lat: z.coerce.number().optional(),
  lng: z.coerce.number().optional(),
  radiusKm: z.coerce.number().optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const mannerRatingsSchema = z.object({
  ratings: z.array(
    z.object({
      ratedUserId: z.string().uuid(),
      score: z.number().int().min(1).max(5),
    }),
  ).min(1),
});

const kickSchema = z.object({
  reason: z.nativeEnum(KickReason).optional(),
});

const messagesQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

// 메시지 전송(HTTP 폴백) — 타입별 세부 검증은 서비스가 소켓 핸들러와 동일하게 수행.
const sendMessageSchema = z.object({
  content: z.string().optional(),
  messageType: z.string().optional(),
  extraData: z.record(z.unknown()).optional(),
});

// ─── 라우트 등록 ───

export async function openRoomRoutes(fastify: FastifyInstance): Promise<void> {
  const notificationService: NotificationService | undefined =
    (global as any).__notificationService;
  const io = (global as any).__io;

  const service = new OpenRoomService(AppDataSource, notificationService, io);

  // ─── POST /open-rooms ───
  fastify.post(
    '/open-rooms',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 생성',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const dto = createOpenRoomSchema.parse(request.body);
      const data = await service.createRoom(request.user.userId, dto);
      return reply.status(201).send({ success: true, data });
    },
  );

  // ─── GET /open-rooms ───
  fastify.get(
    '/open-rooms',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 목록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const query = listOpenRoomsQuerySchema.parse(request.query);
      const data = await service.listRooms(request.user.userId, query);
      return reply.send({ success: true, data });
    },
  );

  // ─── GET /open-rooms/:id ───
  fastify.get(
    '/open-rooms/:id',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 상세',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const data = await service.getRoom(request.user.userId, request.params.id);
      return reply.send({ success: true, data });
    },
  );

  // ─── PATCH /open-rooms/:id ───
  fastify.patch(
    '/open-rooms/:id',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 수정 (방장 전용)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const dto = updateOpenRoomSchema.parse(request.body);
      const data = await service.updateRoom(request.user.userId, request.params.id, dto);
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /open-rooms/:id/join ───
  fastify.post(
    '/open-rooms/:id/join',
    {
      onRequest: [fastify.authenticate, requireVerified],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 참여',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const data = await service.joinRoom(request.user.userId, request.params.id);
      return reply.send({ success: true, data });
    },
  );

  // ─── POST /open-rooms/:id/leave ───
  fastify.post(
    '/open-rooms/:id/leave',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 퇴장',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await service.leaveRoom(request.user.userId, request.params.id);
      return reply.send({ success: true });
    },
  );

  // ─── POST /open-rooms/:id/end ───
  fastify.post(
    '/open-rooms/:id/end',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 종료 (방장 전용)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await service.endRoom(request.user.userId, request.params.id);
      return reply.send({ success: true });
    },
  );

  // ─── DELETE /open-rooms/:id ───
  fastify.delete(
    '/open-rooms/:id',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '번개 삭제 (soft delete → CANCELLED)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await service.cancelRoom(request.user.userId, request.params.id);
      return reply.send({ success: true });
    },
  );

  // ─── GET /open-rooms/:id/members ───
  fastify.get(
    '/open-rooms/:id/members',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '참여자 목록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const data = await service.listMembers(request.params.id);
      return reply.send({ success: true, data });
    },
  );

  // ─── DELETE /open-rooms/:id/members/:userId (강퇴) ───
  fastify.delete(
    '/open-rooms/:id/members/:userId',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '강퇴 (방장 전용)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string; userId: string } }>,
      reply: FastifyReply,
    ) => {
      const { reason } = kickSchema.parse(request.body ?? {});
      await service.kickMember(
        request.user.userId,
        request.params.id,
        request.params.userId,
        reason,
      );
      return reply.send({ success: true });
    },
  );

  // ─── POST /open-rooms/:id/read ───
  fastify.post(
    '/open-rooms/:id/read',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '읽음 처리 (last_read_at 갱신)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const lastReadAt = await service.markRead(request.user.userId, request.params.id);
      return reply.send({ success: true, lastReadAt });
    },
  );

  // ─── GET /open-rooms/:id/messages ───
  fastify.get(
    '/open-rooms/:id/messages',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '채팅 메시지 목록',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const { cursor, limit } = messagesQuerySchema.parse(request.query);
      const result = await service.listMessages(request.user.userId, request.params.id, cursor, limit);
      return reply.send({ success: true, data: result.data, meta: result.meta });
    },
  );

  // ─── POST /open-rooms/:id/messages (HTTP fallback) ───
  fastify.post(
    '/open-rooms/:id/messages',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '채팅 메시지 전송 (HTTP fallback)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const dto = sendMessageSchema.parse(request.body);
      const data = await service.sendMessage(request.user.userId, request.params.id, dto);
      return reply.status(201).send({ success: true, data });
    },
  );

  // ─── POST /open-rooms/:id/manner-ratings ───
  fastify.post(
    '/open-rooms/:id/manner-ratings',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '매너 평가 제출',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const dto = mannerRatingsSchema.parse(request.body);
      await service.submitMannerRatings(request.user.userId, request.params.id, dto);
      return reply.status(201).send({ success: true });
    },
  );

  // ─── POST /open-rooms/:id/mute (음소거) ───
  fastify.post(
    '/open-rooms/:id/mute',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '알림 음소거',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await service.muteRoom(request.user.userId, request.params.id);
      return reply.send({ success: true });
    },
  );

  // ─── DELETE /open-rooms/:id/mute (음소거 해제) ───
  fastify.delete(
    '/open-rooms/:id/mute',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['OpenRoom'],
        summary: '알림 음소거 해제',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      await service.unmuteRoom(request.user.userId, request.params.id);
      return reply.send({ success: true });
    },
  );
}
