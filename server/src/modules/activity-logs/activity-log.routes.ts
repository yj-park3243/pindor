import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { UserActivityLog } from '../../entities/index.js';
import { verifyAccessToken } from '../../shared/utils/jwt.js';

// 유저 funnel 이탈 분석용 활동 이벤트 수집.
// 익명(로그인 전) 디바이스도 device_id 로 추적 가능 — 인증 선택적.
// 7일만 보관 (activity-log-cleanup.worker.ts).

type PostActivityLogBody = {
  deviceId: string;
  eventType: string;
  metadata?: Record<string, unknown>;
};

export async function activityLogRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post(
    '/activity-logs',
    {
      schema: {
        tags: ['ActivityLogs'],
        summary: '유저 활동 이벤트 기록 (인증 선택적)',
        body: {
          type: 'object',
          required: ['deviceId', 'eventType'],
          properties: {
            deviceId: { type: 'string', minLength: 1, maxLength: 64 },
            eventType: { type: 'string', minLength: 1, maxLength: 50 },
            metadata: { type: 'object' },
          },
        },
      },
    },
    async (
      request: FastifyRequest<{ Body: PostActivityLogBody }>,
      reply: FastifyReply,
    ) => {
      try {
        const { deviceId, eventType, metadata } = request.body;

        // 인증 토큰이 있으면 userId 추출 (없어도 익명으로 기록)
        let userId: string | null = null;
        try {
          const authHeader = request.headers.authorization;
          if (authHeader?.startsWith('Bearer ')) {
            const token = authHeader.slice(7);
            const payload = await verifyAccessToken(token);
            userId = payload.userId ?? null;
          }
        } catch {
          // 인증 실패는 무시 — 익명 이벤트로 기록
        }

        const repo = AppDataSource.getRepository(UserActivityLog);
        const log = repo.create({
          deviceId,
          userId,
          eventType,
          metadata: metadata ?? null,
        });
        await repo.save(log);

        return reply.status(201).send({ success: true, data: { id: log.id } });
      } catch (err) {
        // 활동 로깅 실패가 앱에 영향 주면 안 됨 — 200 으로 무시
        fastify.log.error({ err }, '[ActivityLog] Failed to save activity log');
        return reply.status(200).send({ success: true, data: null });
      }
    },
  );
}
