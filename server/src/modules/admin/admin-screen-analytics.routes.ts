import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AdminRole } from '../../entities/index.js';
import { requireAdmin } from './admin.middleware.js';
import { AppDataSource } from '../../config/database.js';

const ALLOWED_DAYS = new Set([7, 30, 90]);

// 매칭 요청 화면으로 간주할 screen_name 목록 (앱의 ScreenAnalyticsService 매핑과 일치해야 함)
const MATCH_REQUEST_SCREENS = ['quick_match', 'match_request_create', 'team_match_request_create'];

function kstStartDate(days: number): string {
  const ms = Date.now() - (days - 1) * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function kstStartTimestamp(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export async function adminScreenAnalyticsRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── GET /admin/analytics/screen-views?days=7|30|90 ─────────────────────────
  // 페이지별 PV/UV 순위 + 상위 페이지 일별 추이
  fastify.get<{ Querystring: { days?: string } }>(
    '/admin/analytics/screen-views',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '화면별 PV/UV 분석',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: { days: { type: 'string', enum: ['7', '30', '90'] } },
        },
      },
    },
    async (request: FastifyRequest<{ Querystring: { days?: string } }>, reply: FastifyReply) => {
      const daysParam = Number(request.query.days ?? 30);
      const days = ALLOWED_DAYS.has(daysParam) ? daysParam : 30;
      const startDate = kstStartDate(days);

      // 1) 페이지별 PV/UV 순위 (기간 합계)
      const rankRows = await AppDataSource.query<
        { screen_name: string; pv: string; uv: string }[]
      >(
        `SELECT
           screen_name,
           COUNT(*) AS pv,
           COUNT(DISTINCT user_id) AS uv
         FROM screen_view_logs
         WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date
         GROUP BY screen_name
         ORDER BY pv DESC`,
        [startDate],
      );

      const ranking = rankRows.map((r) => ({
        screen: r.screen_name,
        pv: parseInt(r.pv, 10),
        uv: parseInt(r.uv, 10),
      }));

      // 2) 상위 5개 페이지 일별 추이
      const topScreens = ranking.slice(0, 5).map((r) => r.screen);
      let dailyRows: { d: string; screen_name: string; pv: string }[] = [];
      if (topScreens.length > 0) {
        dailyRows = await AppDataSource.query<{ d: string; screen_name: string; pv: string }[]>(
          `SELECT
             TO_CHAR((created_at AT TIME ZONE 'Asia/Seoul')::date, 'MM/DD') AS d,
             screen_name,
             COUNT(*) AS pv
           FROM screen_view_logs
           WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date
             AND screen_name = ANY($2)
           GROUP BY (created_at AT TIME ZONE 'Asia/Seoul')::date, screen_name
           ORDER BY (created_at AT TIME ZONE 'Asia/Seoul')::date ASC`,
          [startDate, topScreens],
        );
      }

      // 날짜 라벨 N일치 (빈 날짜 0으로 채움), screen 별 pivot
      const dateLabels: string[] = [];
      for (let i = days - 1; i >= 0; i--) {
        const ms = Date.now() - i * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000;
        const d = new Date(ms);
        dateLabels.push(
          `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`,
        );
      }
      const dailyByScreen = new Map<string, Map<string, number>>();
      for (const row of dailyRows) {
        const m = dailyByScreen.get(row.screen_name) ?? new Map<string, number>();
        m.set(row.d, parseInt(row.pv, 10));
        dailyByScreen.set(row.screen_name, m);
      }
      const dailyTrend = dateLabels.map((date) => {
        const point: Record<string, string | number> = { date };
        for (const s of topScreens) {
          point[s] = dailyByScreen.get(s)?.get(date) ?? 0;
        }
        return point;
      });

      return reply.send({
        success: true,
        data: {
          periodDays: days,
          ranking,
          topScreens,
          dailyTrend,
        },
      });
    },
  );

  // ─── GET /admin/analytics/funnel?days=7|30|90 ──────────────────────────────
  // 핵심 퍼널: 앱 사용 유저 → 매칭 요청 화면 도달 → 실제 매칭 요청 생성
  fastify.get<{ Querystring: { days?: string } }>(
    '/admin/analytics/funnel',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '매칭 요청 퍼널 분석',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: { days: { type: 'string', enum: ['7', '30', '90'] } },
        },
      },
    },
    async (request: FastifyRequest<{ Querystring: { days?: string } }>, reply: FastifyReply) => {
      const daysParam = Number(request.query.days ?? 30);
      const days = ALLOWED_DAYS.has(daysParam) ? daysParam : 30;
      const startDate = kstStartDate(days);
      const startTs = kstStartTimestamp(days);

      // step1: 앱 활성 사용자 — screen_view_logs에 user_id 있는 distinct user
      // step2: 매칭 요청 화면 도달 — 위 사용자 중 매칭 요청 관련 화면 도달
      // step3: 실제 매칭 요청 생성 — match_requests OR team_match_requests INSERT
      const [step1Row, step2Row, step3MatchRow, step3TeamRow] = await Promise.all([
        AppDataSource.query<{ uu: string }[]>(
          `SELECT COUNT(DISTINCT user_id) AS uu
           FROM screen_view_logs
           WHERE user_id IS NOT NULL
             AND (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date`,
          [startDate],
        ),
        AppDataSource.query<{ uu: string }[]>(
          `SELECT COUNT(DISTINCT user_id) AS uu
           FROM screen_view_logs
           WHERE user_id IS NOT NULL
             AND screen_name = ANY($2)
             AND (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date`,
          [startDate, MATCH_REQUEST_SCREENS],
        ),
        AppDataSource.query<{ uu: string }[]>(
          `SELECT COUNT(DISTINCT requester_id) AS uu
           FROM match_requests
           WHERE created_at >= $1`,
          [startTs],
        ),
        // team_match_requests는 존재하지 않을 수 있어 안전 호출
        AppDataSource.query<{ uu: string }[]>(
          `SELECT COUNT(DISTINCT requester_id) AS uu
           FROM team_match_requests
           WHERE created_at >= $1`,
          [startTs],
        ).catch(() => [{ uu: '0' }]),
      ]);

      const step1 = parseInt(step1Row[0]?.uu ?? '0', 10);
      const step2 = parseInt(step2Row[0]?.uu ?? '0', 10);
      const step3Match = parseInt(step3MatchRow[0]?.uu ?? '0', 10);
      const step3Team = parseInt(step3TeamRow[0]?.uu ?? '0', 10);
      // 두 종류 합산 (중복은 무시 — 둘 다 했을 가능성은 낮고 정확도보다 단순성 우선)
      const step3 = step3Match + step3Team;

      const steps = [
        { key: 'app_users', label: '앱 사용 유저', uu: step1 },
        {
          key: 'match_request_screen',
          label: '매칭 요청 화면 도달',
          uu: step2,
          conversionRate: step1 > 0 ? Math.round((step2 / step1) * 1000) / 1000 : 0,
        },
        {
          key: 'match_request_created',
          label: '매칭 요청 생성',
          uu: step3,
          conversionRate: step2 > 0 ? Math.round((step3 / step2) * 1000) / 1000 : 0,
        },
      ];

      return reply.send({
        success: true,
        data: {
          periodDays: days,
          matchRequestScreens: MATCH_REQUEST_SCREENS,
          steps,
        },
      });
    },
  );

  // ─── GET /admin/analytics/homeground-funnel?days=7|30|90 ─────────────────────
  // 홈그라운드(favorite_pin) 설정 화면: 진입(setup_location) → 완료(setup_location_done) /
  // 이탈(setup_location_abandoned) 깔때기 + 현재 미설정(favorite_pin IS NULL) 유저 비율.
  // "왜 홈그라운드 미설정자가 많은가" 를 진입 후 이탈률로 진단.
  fastify.get<{ Querystring: { days?: string } }>(
    '/admin/analytics/homeground-funnel',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '홈그라운드 설정 진입/완료/이탈 깔때기',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: { days: { type: 'string', enum: ['7', '30', '90'] } },
        },
      },
    },
    async (request: FastifyRequest<{ Querystring: { days?: string } }>, reply: FastifyReply) => {
      const daysParam = Number(request.query.days ?? 30);
      const days = ALLOWED_DAYS.has(daysParam) ? daysParam : 30;
      const startDate = kstStartDate(days);

      const rows = await AppDataSource.query<{ screen_name: string; pv: string; uv: string }[]>(
        `SELECT screen_name, COUNT(*) AS pv, COUNT(DISTINCT user_id) AS uv
         FROM screen_view_logs
         WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date
           AND screen_name IN ('setup_location', 'setup_location_done', 'setup_location_abandoned')
         GROUP BY screen_name`,
        [startDate],
      );
      const get = (n: string) => {
        const r = rows.find((x) => x.screen_name === n);
        return { pv: r ? parseInt(r.pv, 10) : 0, uv: r ? parseInt(r.uv, 10) : 0 };
      };
      const enter = get('setup_location');
      const done = get('setup_location_done');
      const abandoned = get('setup_location_abandoned');

      // 현재 홈그라운드 미설정 유저 (ACTIVE 기준)
      const userRows = await AppDataSource.query<{ total: string; no_pin: string }[]>(
        `SELECT COUNT(*) AS total,
                COUNT(*) FILTER (WHERE favorite_pin_id IS NULL) AS no_pin
         FROM users WHERE status = 'ACTIVE'`,
      );
      const total = parseInt(userRows[0]?.total ?? '0', 10);
      const noPin = parseInt(userRows[0]?.no_pin ?? '0', 10);
      const rate = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : 0);

      return reply.send({
        success: true,
        data: {
          periodDays: days,
          funnel: { enter, done, abandoned },
          completionRate: rate(done.uv, enter.uv), // 진입 대비 설정 완료율
          abandonRate: rate(abandoned.uv, enter.uv), // 진입 대비 이탈률
          currentNoPinUsers: { total, noPin, ratio: rate(noPin, total) }, // 현재 미설정 유저 비율
        },
      });
    },
  );
}
