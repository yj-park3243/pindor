import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import https from 'node:https';
import { z } from 'zod';
import { env } from '../../config/env.js';

// ─────────────────────────────────────
// 카카오 로컬 검색 API 응답 타입
// ─────────────────────────────────────

interface KakaoLocalDocument {
  place_name: string;
  road_address_name: string;
  address_name: string;
  x: string; // longitude (WGS84)
  y: string; // latitude (WGS84)
}

interface KakaoLocalResponse {
  documents: KakaoLocalDocument[];
}

// ─────────────────────────────────────
// HTTPS GET 헬퍼 (EC2 IPv6 없음 — family: 4 강제)
// ─────────────────────────────────────

function httpsGet(url: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const reqOptions = new URL(url);
    const options = {
      hostname: reqOptions.hostname,
      path: reqOptions.pathname + reqOptions.search,
      method: 'GET',
      headers,
      family: 4, // IPv4 강제 (EC2 IPv6 없음)
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    });

    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy(new Error('KAKAO_API_TIMEOUT'));
    });
    req.end();
  });
}

// ─────────────────────────────────────
// 쿼리 스키마
// ─────────────────────────────────────

const searchQuerySchema = z.object({
  query: z.string().min(1).max(100),
  display: z.coerce.number().int().min(1).max(15).optional().default(10),
});

// ─────────────────────────────────────
// 라우트 등록
// ─────────────────────────────────────

export async function placesRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── GET /places/search ───
  fastify.get(
    '/places/search',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Places'],
        summary: '카카오 로컬 검색 API 프록시',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      // 환경변수 미설정 시 503
      if (!env.KAKAO_REST_API_KEY || env.KAKAO_REST_API_KEY === 'dev-kakao-key-placeholder') {
        return reply.status(503).send({
          success: false,
          error: {
            code: 'KAKAO_SEARCH_NOT_CONFIGURED',
            message: '장소 검색 서비스가 설정되지 않았습니다.',
          },
        });
      }

      const { query, display } = searchQuerySchema.parse(request.query);

      const apiUrl = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(query)}&size=${display}`;

      let rawResponse: string;
      try {
        rawResponse = await httpsGet(apiUrl, {
          Authorization: `KakaoAK ${env.KAKAO_REST_API_KEY}`,
        });
      } catch (err) {
        fastify.log.error({ err }, '[Places] Kakao API request failed');
        return reply.status(502).send({
          success: false,
          error: {
            code: 'KAKAO_API_ERROR',
            message: '장소 검색 서비스에 일시적인 오류가 발생했습니다.',
          },
        });
      }

      let parsed: KakaoLocalResponse;
      try {
        parsed = JSON.parse(rawResponse);
      } catch {
        return reply.status(502).send({
          success: false,
          error: { code: 'KAKAO_API_ERROR', message: '장소 검색 응답 파싱에 실패했습니다.' },
        });
      }

      const items = (parsed.documents ?? []).map((doc) => ({
        name: doc.place_name,
        roadAddress: doc.road_address_name ?? '',
        jibunAddress: doc.address_name ?? '',
        latitude: parseFloat(doc.y),
        longitude: parseFloat(doc.x),
      }));

      return reply.send({ success: true, data: items });
    },
  );

  // ─── GET /places/geocode ───
  // Daum 우편번호로 받은 주소 문자열 → 위경도 변환 (카카오 address 검색)
  fastify.get(
    '/places/geocode',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Places'],
        summary: '주소 → 좌표 변환 (카카오 address API)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!env.KAKAO_REST_API_KEY || env.KAKAO_REST_API_KEY === 'dev-kakao-key-placeholder') {
        return reply.status(503).send({
          success: false,
          error: { code: 'KAKAO_SEARCH_NOT_CONFIGURED', message: '주소 변환 서비스가 설정되지 않았습니다.' },
        });
      }

      const { query } = searchQuerySchema.parse(request.query);
      const apiUrl = `https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(query)}`;

      let rawResponse: string;
      try {
        rawResponse = await httpsGet(apiUrl, {
          Authorization: `KakaoAK ${env.KAKAO_REST_API_KEY}`,
        });
      } catch (err) {
        fastify.log.error({ err }, '[Places] Kakao geocode failed');
        return reply.status(502).send({
          success: false,
          error: { code: 'KAKAO_API_ERROR', message: '주소 변환에 일시적 오류가 발생했습니다.' },
        });
      }

      let parsed: { documents?: Array<{ x: string; y: string; address_name?: string; road_address?: { address_name?: string } | null }> };
      try {
        parsed = JSON.parse(rawResponse);
      } catch {
        return reply.status(502).send({
          success: false,
          error: { code: 'KAKAO_API_ERROR', message: '주소 변환 응답 파싱 실패' },
        });
      }

      const doc = parsed.documents?.[0];
      if (!doc) {
        return reply.status(404).send({
          success: false,
          error: { code: 'ADDRESS_NOT_FOUND', message: '해당 주소를 찾을 수 없습니다.' },
        });
      }

      return reply.send({
        success: true,
        data: {
          latitude: parseFloat(doc.y),
          longitude: parseFloat(doc.x),
          roadAddress: doc.road_address?.address_name ?? '',
          jibunAddress: doc.address_name ?? '',
        },
      });
    },
  );
}
