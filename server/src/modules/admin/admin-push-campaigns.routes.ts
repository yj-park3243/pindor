import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { AdminRole } from '../../entities/index.js';
import {
  PushCampaign,
  type CampaignMessage,
  type CampaignRotation,
} from '../../entities/push-campaign.entity.js';
import { requireAdmin } from './admin.middleware.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';

type PatchBody = {
  enabled?: boolean;
  name?: string;
  messages?: CampaignMessage[];
  deepLink?: string | null;
  cronExpr?: string | null;
  rotation?: CampaignRotation;
  description?: string | null;
};

export async function adminPushCampaignsRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── GET /admin/push-campaigns ── 캠페인 목록 (ADMIN) ──────────────────────
  fastify.get(
    '/admin/push-campaigns',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: { tags: ['Admin'], summary: '푸시 캠페인 목록', security: [{ bearerAuth: [] }] },
    },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const rows = await AppDataSource.getRepository(PushCampaign).find({
        order: { key: 'ASC' },
      });
      return reply.send({ success: true, data: rows });
    },
  );

  // ─── PATCH /admin/push-campaigns/:id ── 캠페인 수정 (ADMIN) ────────────────
  fastify.patch(
    '/admin/push-campaigns/:id',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.ADMIN)],
      schema: {
        tags: ['Admin'],
        summary: '푸시 캠페인 수정',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
      },
    },
    async (
      request: FastifyRequest<{ Params: { id: string }; Body: PatchBody }>,
      reply: FastifyReply,
    ) => {
      const { id } = request.params;
      const body = request.body as PatchBody;

      const repo = AppDataSource.getRepository(PushCampaign);
      const campaign = await repo.findOne({ where: { id } });
      if (!campaign) {
        throw AppError.notFound(ErrorCode.NOT_FOUND, '캠페인을 찾을 수 없습니다.');
      }

      const updates: Partial<PushCampaign> = {};
      if (body.enabled !== undefined) updates.enabled = body.enabled;
      if (body.name !== undefined) updates.name = body.name;
      if (body.deepLink !== undefined) updates.deepLink = body.deepLink;
      if (body.cronExpr !== undefined) updates.cronExpr = body.cronExpr;
      if (body.rotation !== undefined) updates.rotation = body.rotation;
      if (body.description !== undefined) updates.description = body.description;

      if (body.messages !== undefined) {
        if (
          !Array.isArray(body.messages) ||
          body.messages.some(
            (m) => typeof m?.title !== 'string' || typeof m?.body !== 'string',
          )
        ) {
          return reply.status(400).send({
            success: false,
            error: {
              code: ErrorCode.VALIDATION_ERROR,
              message: 'messages는 {title, body} 객체 배열이어야 합니다.',
            },
          });
        }
        // 빈 문구 제거 + title/body만 추림
        updates.messages = body.messages
          .map((m) => ({ title: m.title.trim(), body: m.body.trim() }))
          .filter((m) => m.title !== '' || m.body !== '');
      }

      if (Object.keys(updates).length === 0) {
        return reply.status(400).send({
          success: false,
          error: { code: ErrorCode.VALIDATION_ERROR, message: '수정할 필드가 없습니다.' },
        });
      }

      await repo.update(id, updates);
      const updated = await repo.findOne({ where: { id } });
      return reply.send({ success: true, data: updated });
    },
  );
}
