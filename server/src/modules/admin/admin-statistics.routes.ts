import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AdminRole } from '../../entities/index.js';
import { requireAdmin } from './admin.middleware.js';
import { AppDataSource } from '../../config/database.js';
import { redis } from '../../config/redis.js';

const ALLOWED_DAYS = new Set([7, 30, 90]);

// KST 기준 YYYY-MM-DD 문자열 (offset 일수만큼 이전)
function kstDateString(offsetDays: number): string {
  const ms = Date.now() - offsetDays * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

// KST 기준 MM/DD 라벨
function kstMonthDay(offsetDays: number): string {
  const ms = Date.now() - offsetDays * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000;
  const d = new Date(ms);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
}

export async function adminStatisticsRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── GET /admin/statistics/overview?days=7|30|90 ─────────────────────────────
  // 통계/분석 페이지 전용. 기간별 일별 트렌드 + 점수 분포(tier 포함) + 지역 히트맵.
  fastify.get<{ Querystring: { days?: string } }>(
    '/admin/statistics/overview',
    {
      onRequest: [fastify.authenticate, requireAdmin(AdminRole.MODERATOR)],
      schema: {
        tags: ['Admin'],
        summary: '통계/분석 페이지 종합 데이터',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: { days: { type: 'string', enum: ['7', '30', '90'] } },
        },
      },
    },
    async (request: FastifyRequest<{ Querystring: { days?: string } }>, reply: FastifyReply) => {
      const days = Number(request.query.days ?? 30);
      const periodDays = ALLOWED_DAYS.has(days) ? days : 30;
      const startDate = kstDateString(periodDays - 1); // 포함시작일 (KST)
      const startDateUtc = new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000);

      // ── 1) DAU: Redis dau:{YYYY-MM-DD} SCARD 일별 조회 (KST 기준)
      const dauKeys = Array.from({ length: periodDays }, (_, i) =>
        `dau:${kstDateString(periodDays - 1 - i)}`,
      );
      const dauCountsPromise = Promise.all(dauKeys.map((k) => redis.scard(k)));

      // ── 2) 일별 신규 가입 / 매치 생성 (KST 기준 그룹핑, 빈 날짜 0으로 채움)
      const [dauCounts, newUserRows, matchesRows, scoreRows, heatmapRows, matchSuccessRow] =
        await Promise.all([
          dauCountsPromise,
          AppDataSource.query<{ d: string; cnt: string }[]>(
            `SELECT TO_CHAR((created_at AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS d,
                    COUNT(*) AS cnt
             FROM users
             WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date
             GROUP BY (created_at AT TIME ZONE 'Asia/Seoul')::date`,
            [startDate],
          ),
          AppDataSource.query<{ d: string; cnt: string }[]>(
            `SELECT TO_CHAR((created_at AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS d,
                    COUNT(*) AS cnt
             FROM matches
             WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date
             GROUP BY (created_at AT TIME ZONE 'Asia/Seoul')::date`,
            [startDate],
          ),
          // 점수 분포: 100점 단위 + 버킷 내 최빈 tier
          AppDataSource.query<{ range_start: string; range_end: string; cnt: string; tier: string }[]>(
            `SELECT
               (FLOOR(current_score / 100) * 100)::int AS range_start,
               (FLOOR(current_score / 100) * 100 + 99)::int AS range_end,
               COUNT(*) AS cnt,
               MODE() WITHIN GROUP (ORDER BY tier) AS tier
             FROM sports_profiles
             WHERE is_active = TRUE
             GROUP BY FLOOR(current_score / 100)
             ORDER BY range_start ASC`,
          ),
          // 지역 히트맵: 기간 내 match_requests.location_point 0.01도(~1km) 격자 집계
          AppDataSource.query<{ lat: string; lng: string; cnt: string }[]>(
            `SELECT
               AVG(ST_Y(location_point::geometry))::float AS lat,
               AVG(ST_X(location_point::geometry))::float AS lng,
               COUNT(*) AS cnt
             FROM match_requests
             WHERE created_at >= $1
               AND location_point IS NOT NULL
             GROUP BY
               ROUND((ST_Y(location_point::geometry) / 0.01)::numeric),
               ROUND((ST_X(location_point::geometry) / 0.01)::numeric)
             ORDER BY cnt DESC
             LIMIT 30`,
            [startDateUtc],
          ),
          // 기간 내 매치 성사율 (생성된 매치 중 COMPLETED 비율)
          AppDataSource.query<{ total: string; completed: string }[]>(
            `SELECT
               COUNT(*) AS total,
               COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed
             FROM matches
             WHERE (created_at AT TIME ZONE 'Asia/Seoul')::date >= $1::date`,
            [startDate],
          ),
        ]);

      // 일별 트렌드 배열 구성 (N일치 빠짐없이, 빈 날짜 0)
      const newUserMap = new Map(newUserRows.map((r) => [r.d, parseInt(r.cnt, 10)]));
      const matchesMap = new Map(matchesRows.map((r) => [r.d, parseInt(r.cnt, 10)]));

      const trends: { date: string; dau: number; newUsers: number; matches: number }[] = [];
      for (let i = periodDays - 1; i >= 0; i--) {
        const ymd = kstDateString(i);
        const mmdd = kstMonthDay(i);
        const dauIdx = periodDays - 1 - i;
        trends.push({
          date: mmdd,
          dau: dauCounts[dauIdx] ?? 0,
          newUsers: newUserMap.get(ymd) ?? 0,
          matches: matchesMap.get(ymd) ?? 0,
        });
      }

      // 점수 분포 버킷
      const scoreBuckets = scoreRows.map((r) => ({
        rangeStart: parseInt(r.range_start, 10),
        rangeEnd: parseInt(r.range_end, 10),
        count: parseInt(r.cnt, 10),
        tier: r.tier,
      }));

      // 지역 히트맵 (intensity = 0~100 정규화)
      const maxCnt = heatmapRows.reduce((m, r) => Math.max(m, parseInt(r.cnt, 10)), 0);
      const heatmapPoints = heatmapRows.map((r) => {
        const cnt = parseInt(r.cnt, 10);
        return {
          lat: Number(r.lat),
          lng: Number(r.lng),
          intensity: maxCnt > 0 ? Math.round((cnt / maxCnt) * 100) : 0,
          label: `요청 ${cnt}건`,
        };
      });

      // 매칭 성사율
      const total = parseInt(matchSuccessRow[0]?.total ?? '0', 10);
      const completed = parseInt(matchSuccessRow[0]?.completed ?? '0', 10);
      const matchSuccessRate = total > 0 ? Math.round((completed / total) * 1000) / 1000 : 0;

      // 요약 집계
      const totalNewUsers = trends.reduce((s, t) => s + t.newUsers, 0);
      const totalMatches = trends.reduce((s, t) => s + t.matches, 0);
      const avgDau = trends.length > 0
        ? Math.round(trends.reduce((s, t) => s + t.dau, 0) / trends.length)
        : 0;

      return reply.send({
        success: true,
        data: {
          periodDays,
          summary: {
            avgDau,
            totalNewUsers,
            totalMatches,
            matchSuccessRate,
          },
          trends,
          scoreDistribution: { buckets: scoreBuckets },
          regionHeatmap: { points: heatmapPoints },
          generatedAt: new Date().toISOString(),
        },
      });
    },
  );
}
