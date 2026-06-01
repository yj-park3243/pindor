import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { redis } from '../../config/redis.js';
import { optionalAuth } from '../../shared/middleware/auth.middleware.js';
import { ScreenViewLog } from '../../entities/screen-view-log.entity.js';
import { getKSTDateString } from '../../shared/utils/timezone.js';

// 90일 후 Redis 카운터 자동 만료
const REDIS_TTL_SECONDS = 90 * 24 * 60 * 60;

interface ScreenViewBody {
  screen: string; // 정규화된 화면 이름 (예: 'home', 'match_request_create')
  route: string; // 실제 라우트 경로
  referrer?: string | null;
  sessionId?: string | null;
  platform?: string | null; // 'ios' | 'android'
  appVersion?: string | null;
}

export async function screenViewRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── POST /screen-views ─────────────────────────────
  // 앱에서 화면 진입 시 호출 (fire-and-forget). 인증 옵셔널 (게스트도 추적).
  fastify.post<{ Body: ScreenViewBody }>(
    '/screen-views',
    {
      onRequest: [optionalAuth],
      schema: {
        tags: ['Analytics'],
        summary: '앱 화면 진입 로그 수집',
        body: {
          type: 'object',
          required: ['screen', 'route'],
          properties: {
            screen: { type: 'string', maxLength: 64 },
            route: { type: 'string', maxLength: 255 },
            referrer: { type: 'string', maxLength: 64, nullable: true },
            sessionId: { type: 'string', maxLength: 64, nullable: true },
            platform: { type: 'string', maxLength: 16, nullable: true },
            appVersion: { type: 'string', maxLength: 32, nullable: true },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: ScreenViewBody }>, reply: FastifyReply) => {
      const { screen, route, referrer, sessionId, platform, appVersion } = request.body;
      const userId = request.user?.userId ?? null;

      // 1) Postgres raw 이벤트 INSERT — 실패해도 응답은 ok (fire-and-forget)
      const repo = AppDataSource.getRepository(ScreenViewLog);
      const row = repo.create({
        userId,
        screenName: screen,
        routePath: route,
        referrerScreen: referrer ?? null,
        sessionId: sessionId ?? null,
        platform: platform ?? null,
        appVersion: appVersion ?? null,
      });
      void repo.save(row).catch((err) => fastify.log.warn({ err }, 'screen_view INSERT failed'));

      // 2) Redis 일별 집계 (KST 기준)
      const today = getKSTDateString();
      const pvKey = `pv:${today}`; // HASH: screen → count
      const uuKey = `pv:uu:${today}:${screen}`; // SET: userId 집합 (인증된 경우만)
      const pipe = redis.multi();
      pipe.hincrby(pvKey, screen, 1);
      pipe.expire(pvKey, REDIS_TTL_SECONDS);
      if (userId) {
        pipe.sadd(uuKey, userId);
        pipe.expire(uuKey, REDIS_TTL_SECONDS);
      }
      void pipe.exec().catch((err) => fastify.log.warn({ err }, 'screen_view Redis failed'));

      return reply.send({ success: true });
    },
  );
}
