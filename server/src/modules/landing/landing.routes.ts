import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { LandingVisit, AdminRole } from '../../entities/index.js';
import { requireAdmin } from '../admin/admin.middleware.js';

const ALLOWED_PAGES = new Set(['index', 'download']);

const BOT_UA_RE = /bot|crawler|spider|crawling|slurp|bingpreview|facebookexternalhit|whatsapp|telegrambot|discordbot|skypeuripreview|googlebot|bytespider|petalbot|ahrefsbot|semrushbot|yandex|baiduspider|duckduckbot|applebot|preview|lighthouse|headless|wget|curl/i;

function parsePlatform(ua: string | null): string {
  if (!ua) return 'unknown';
  const s = ua.toLowerCase();
  if (BOT_UA_RE.test(s)) return 'bot';
  if (/iphone|ipad|ipod|ios/.test(s)) return 'ios';
  if (/android/.test(s)) return 'android';
  if (/macintosh|mac os x/.test(s)) return 'desktop-mac';
  if (/windows/.test(s)) return 'desktop-win';
  if (/linux/.test(s)) return 'desktop-linux';
  return 'unknown';
}

function clientIp(req: FastifyRequest): string | null {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.ip || null;
}

type VisitBody = {
  page?: string;
  sid?: string | null;
  ref?: string | null;
  lang?: string | null;
  screen?: string | null;
};

export async function landingRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── POST /landing/visits ── 방문 기록 (공개, 봇 제외) ─────────────────
  fastify.post(
    '/landing/visits',
    {
      schema: {
        tags: ['Landing'],
        summary: '랜딩 페이지 방문 기록 (공개)',
        body: {
          type: 'object',
          properties: {
            page: { type: 'string' },
            sid: { type: ['string', 'null'], maxLength: 64 },
            ref: { type: ['string', 'null'] },
            lang: { type: ['string', 'null'], maxLength: 16 },
            screen: { type: ['string', 'null'], maxLength: 24 },
          },
        },
      },
    },
    async (req: FastifyRequest<{ Body: VisitBody }>, reply: FastifyReply) => {
      const body = req.body ?? {};
      const page = (body.page ?? '').toLowerCase();

      if (!ALLOWED_PAGES.has(page)) {
        return reply.status(204).send();
      }

      const ua = (req.headers['user-agent'] as string | undefined) ?? null;
      const platform = parsePlatform(ua);

      if (platform === 'bot') {
        return reply.status(204).send();
      }

      const ip = clientIp(req);

      // 같은 IP + 같은 페이지가 오늘(KST) 이미 기록돼 있으면 스킵
      if (ip) {
        const dup = await AppDataSource.query(
          `SELECT 1
             FROM landing_visits
            WHERE ip = $1
              AND page = $2
              AND (created_at AT TIME ZONE 'Asia/Seoul')::date
                  = (NOW() AT TIME ZONE 'Asia/Seoul')::date
            LIMIT 1`,
          [ip, page],
        );
        if (dup.length > 0) {
          return reply.status(204).send();
        }
      }

      const repo = AppDataSource.getRepository(LandingVisit);
      await repo.insert({
        page,
        ip,
        userAgent: ua,
        platform,
        referrer: body.ref ?? null,
        sessionId: body.sid ?? null,
        lang: body.lang ?? null,
        screen: body.screen ?? null,
      });

      return reply.status(204).send();
    },
  );

  // ─── GET /admin/landing/stats ── 어드민 통계 ────────────────────────────
  fastify.get(
    '/admin/landing/stats',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '랜딩 방문 통계',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            days: { type: 'integer', minimum: 1, maximum: 365, default: 30 },
          },
        },
      },
    },
    async (
      req: FastifyRequest<{ Querystring: { days?: number } }>,
      reply: FastifyReply,
    ) => {
      const days = req.query.days ?? 30;

      const daily = await AppDataSource.query(
        `SELECT
           date_trunc('day', created_at AT TIME ZONE 'Asia/Seoul')::date AS day,
           page,
           COUNT(*)::int AS pv,
           COUNT(DISTINCT session_id)::int AS uv
         FROM landing_visits
         WHERE created_at >= NOW() - ($1::int || ' days')::interval
         GROUP BY day, page
         ORDER BY day ASC, page ASC`,
        [days],
      );

      const totals = await AppDataSource.query(
        `SELECT
           page,
           COUNT(*)::int AS pv,
           COUNT(DISTINCT session_id)::int AS uv,
           COUNT(DISTINCT ip)::int AS unique_ip
         FROM landing_visits
         WHERE created_at >= NOW() - ($1::int || ' days')::interval
         GROUP BY page
         ORDER BY pv DESC`,
        [days],
      );

      const byPlatform = await AppDataSource.query(
        `SELECT
           COALESCE(platform, 'unknown') AS platform,
           COUNT(*)::int AS pv
         FROM landing_visits
         WHERE created_at >= NOW() - ($1::int || ' days')::interval
         GROUP BY platform
         ORDER BY pv DESC`,
        [days],
      );

      const topReferrers = await AppDataSource.query(
        `SELECT
           COALESCE(NULLIF(referrer, ''), '(direct)') AS referrer,
           COUNT(*)::int AS pv
         FROM landing_visits
         WHERE created_at >= NOW() - ($1::int || ' days')::interval
         GROUP BY referrer
         ORDER BY pv DESC
         LIMIT 20`,
        [days],
      );

      return reply.send({
        success: true,
        data: { days, daily, totals, byPlatform, topReferrers },
      });
    },
  );

  // ─── GET /admin/landing/visits ── 최근 방문 목록 ───────────────────────
  fastify.get(
    '/admin/landing/visits',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '랜딩 방문 최근 목록',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
            page: { type: 'string' },
          },
        },
      },
    },
    async (
      req: FastifyRequest<{ Querystring: { limit?: number; page?: string } }>,
      reply: FastifyReply,
    ) => {
      const limit = req.query.limit ?? 50;
      const pageFilter = req.query.page;

      const repo = AppDataSource.getRepository(LandingVisit);
      const qb = repo
        .createQueryBuilder('v')
        .orderBy('v.created_at', 'DESC')
        .take(limit);

      if (pageFilter && ALLOWED_PAGES.has(pageFilter)) {
        qb.where('v.page = :page', { page: pageFilter });
      }

      const items = await qb.getMany();

      return reply.send({ success: true, data: items });
    },
  );
}
