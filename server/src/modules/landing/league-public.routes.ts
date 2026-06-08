import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { League } from '../../entities/index.js';

/**
 * 대회 정보 공개 페이지(SSR) + 공개 순위 API. design-league-system.md §9.
 * 인증 불필요(공개). PII 금지 — nickname/score/rank/gamesPlayed 만 노출.
 * 운영: Nginx vhost 에 `location /cup/ { proxy_pass ...; }` 수동 추가 필요(레포 밖).
 */

/** HTML 텍스트 노드용 이스케이프 */
function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
/** HTML 속성값용 이스케이프 (따옴표 포함 — 속성 컨텍스트 XSS 방지) */
function escapeAttr(s: unknown): string {
  return escapeHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function loadLeagueWithRankings(slug: string) {
  const league = await AppDataSource.getRepository(League)
    .createQueryBuilder('l')
    .leftJoinAndSelect('l.pin', 'pin')
    .where('l.slug = :slug', { slug })
    .getOne();
  if (!league) return null;
  const rankings = await AppDataSource.query<
    Array<{ rank: number | null; score: number; gamesPlayed: number; nickname: string }>
  >(
    `SELECT e.rank, e.score, e.games_played AS "gamesPlayed", u.nickname
       FROM league_entries e
       JOIN users u ON u.id = e.user_id
      WHERE e.league_id = $1::uuid
      ORDER BY e.score DESC
      LIMIT 20`,
    [league.id],
  );
  return { league, rankings };
}

const STATUS_LABEL: Record<string, string> = {
  SCHEDULED: '시작 예정',
  ACTIVE: '진행 중',
  ENDED: '종료',
};

function renderCupHtml(league: any, rankings: any[]): string {
  const pinName = league.pin?.name ?? '';
  const title = `${league.name} | Spots 리그`;
  const desc = league.prizeDescription
    ? `${pinName} · 상품: ${league.prizeDescription}`
    : `${pinName} 리그`;
  const ogImage = league.bannerImageUrl ?? 'https://pins.kr/pindor-logo.png';
  const statusLabel = STATUS_LABEL[league.status] ?? '';
  const endsAtIso = new Date(league.endsAt).toISOString();
  const rows =
    rankings
      .map(
        (r, i) => `<tr>
        <td class="rank">${r.rank ?? i + 1}</td>
        <td>${escapeHtml(r.nickname)}</td>
        <td class="score">${Number(r.score)}</td>
        <td class="games">${Number(r.gamesPlayed)}</td>
      </tr>`,
      )
      .join('') || '<tr><td colspan="4" class="empty">아직 참가자가 없어요.</td></tr>';

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta property="og:title" content="${escapeAttr(title)}">
<meta property="og:description" content="${escapeAttr(desc)}">
<meta property="og:image" content="${escapeAttr(ogImage)}">
<meta property="og:type" content="website">
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo',sans-serif;background:#0f1115;color:#e8eaed;padding:16px}
  .wrap{max-width:560px;margin:0 auto}
  .banner{width:100%;border-radius:14px;margin-bottom:16px;display:block}
  h1{font-size:24px;font-weight:800;margin-bottom:6px}
  .meta{color:#9aa0a6;font-size:14px;margin-bottom:12px}
  .countdown{display:inline-block;background:#1f2937;color:#fbbf24;font-weight:700;padding:6px 12px;border-radius:8px;font-size:14px;margin-bottom:12px}
  .prize{background:#172554;border:1px solid #1e40af;color:#bfdbfe;padding:12px 14px;border-radius:10px;margin-bottom:16px;font-weight:600}
  table{width:100%;border-collapse:collapse;background:#171a21;border-radius:12px;overflow:hidden}
  th,td{padding:12px 10px;text-align:center;font-size:14px;border-bottom:1px solid #232730}
  th{background:#1f2430;color:#9aa0a6;font-weight:600}
  td:nth-child(2){text-align:left}
  .rank{font-weight:800;color:#fbbf24;width:48px}
  .score{font-weight:700}
  .games{color:#9aa0a6}
  .empty{color:#9aa0a6;padding:24px}
  .cta{display:block;text-align:center;background:#2563eb;color:#fff;text-decoration:none;font-weight:700;padding:14px;border-radius:12px;margin-top:18px}
</style>
</head>
<body>
<div class="wrap">
  ${league.bannerImageUrl ? `<img class="banner" src="${escapeAttr(league.bannerImageUrl)}" alt="">` : ''}
  <h1>${escapeHtml(league.name)}</h1>
  <p class="meta">${escapeHtml(pinName)}${statusLabel ? ' · ' + escapeHtml(statusLabel) : ''}</p>
  ${league.status === 'ACTIVE' ? '<p class="countdown" id="cd">마감까지 계산 중…</p>' : ''}
  ${league.prizeDescription ? `<div class="prize">🏆 ${escapeHtml(league.prizeDescription)}</div>` : ''}
  <table>
    <thead><tr><th>순위</th><th>닉네임</th><th>점수</th><th>경기</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <a class="cta" href="https://pins.kr/download.html">앱에서 참여하기</a>
</div>
${
  league.status === 'ACTIVE'
    ? `<script>
  var end = new Date("${endsAtIso}").getTime();
  function tick(){
    var d = end - Date.now();
    var el = document.getElementById('cd');
    if(!el) return;
    if(d < 0){ el.textContent = '종료됨'; return; }
    var days = Math.floor(d/86400000), h = Math.floor(d%86400000/3600000), m = Math.floor(d%3600000/60000);
    el.textContent = '마감까지 ' + days + '일 ' + h + '시간 ' + m + '분';
  }
  tick(); setInterval(tick, 60000);
</script>`
    : ''
}
</body>
</html>`;
}

/** 공개 순위 JSON API (앱 화면/웹뷰 재사용) — /v1 prefix 하위 */
export async function leaguePublicApiRoutes(fastify: FastifyInstance): Promise<void> {
  // 핀+종목으로 진행/예정 리그 1개 조회 (앱 홈 배너 노출 판단)
  fastify.get(
    '/leagues/active',
    {
      schema: {
        tags: ['Leagues'],
        summary: '핀+종목 활성/예정 리그 조회',
        querystring: {
          type: 'object',
          properties: { pinId: { type: 'string' }, sportType: { type: 'string' } },
        },
      },
    },
    async (
      request: FastifyRequest<{ Querystring: { pinId?: string; sportType?: string } }>,
      reply: FastifyReply,
    ) => {
      const { pinId, sportType } = request.query;
      if (!pinId || !sportType) return reply.send({ success: true, data: null });
      const league = await AppDataSource.getRepository(League)
        .createQueryBuilder('l')
        .where("l.pinId = :pinId AND l.sportType = :sportType AND l.status IN ('SCHEDULED','ACTIVE')", {
          pinId,
          sportType,
        })
        .orderBy("CASE WHEN l.status = 'ACTIVE' THEN 0 ELSE 1 END", 'ASC')
        .getOne();
      if (!league) return reply.send({ success: true, data: null });
      return reply.send({
        success: true,
        data: {
          name: league.name,
          slug: league.slug,
          status: league.status,
          sportType: league.sportType,
          startsAt: league.startsAt,
          endsAt: league.endsAt,
          prizeDescription: league.prizeDescription,
          bannerImageUrl: league.bannerImageUrl,
        },
      });
    },
  );

  fastify.get(
    '/leagues/:slug/rankings',
    {
      schema: {
        tags: ['Leagues'],
        summary: '리그 공개 순위',
        params: { type: 'object', properties: { slug: { type: 'string' } } },
      },
    },
    async (request: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply) => {
      const data = await loadLeagueWithRankings(request.params.slug);
      if (!data || data.league.status === 'DRAFT') {
        return reply
          .status(404)
          .send({ success: false, error: { code: 'NOT_FOUND', message: '리그를 찾을 수 없습니다.' } });
      }
      const { league, rankings } = data;
      reply.header('Cache-Control', 'public, max-age=30');
      return reply.send({
        success: true,
        data: {
          league: {
            name: league.name,
            slug: league.slug,
            status: league.status,
            pinName: (league as any).pin?.name ?? null,
            sportType: league.sportType,
            startsAt: league.startsAt,
            endsAt: league.endsAt,
            prizeDescription: league.prizeDescription,
            bannerImageUrl: league.bannerImageUrl,
            winnerUserId: league.winnerUserId,
          },
          rankings, // nickname/score/rank/gamesPlayed (PII 금지)
        },
      });
    },
  );
}

/** 대회 정보 SSR 페이지 — prefix 없이 (pins.kr/cup/:slug) */
export async function leagueCupPageRoute(fastify: FastifyInstance): Promise<void> {
  fastify.get(
    '/cup/:slug',
    { schema: { tags: ['Leagues'], summary: '대회 정보 페이지(SSR)' } },
    async (request: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply) => {
      const data = await loadLeagueWithRankings(request.params.slug);
      // setNotFoundHandler 가 JSON 404 를 반환하므로 HTML 404 를 직접 send
      if (!data || data.league.status === 'DRAFT' || data.league.status === 'ARCHIVED') {
        return reply
          .status(404)
          .header('Content-Type', 'text/html; charset=utf-8')
          .send('<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>대회를 찾을 수 없습니다</title></head><body style="font-family:sans-serif;text-align:center;padding:40px"><h1>대회를 찾을 수 없습니다</h1></body></html>');
      }
      const html = renderCupHtml(data.league, data.rankings);
      return reply
        .status(200)
        .header('Content-Type', 'text/html; charset=utf-8')
        .header('Cache-Control', 'public, max-age=30')
        .send(html);
    },
  );
}
