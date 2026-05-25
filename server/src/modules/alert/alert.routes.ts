// ⚠️ WeekdayAlarm(이번주 알람) iOS 앱 전용 — 삭제 금지.
//    App Store 배포본이 api.pins.kr 를 직접 호출한다.
//    상세: docs/weekday-alarm-integration.md
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AppDataSource } from '../../config/database.js';
import { AlertCheckin, AlertConfig } from '../../entities/index.js';
import { sendAdminAlert, escapeHtml } from '../../shared/services/telegram.service.js';

function clientIp(req: FastifyRequest): string | null {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.ip || null;
}

type CheckinBody = {
  version?: string;
  build?: string;
};

export async function alertRoutes(fastify: FastifyInstance): Promise<void> {
  // ─── POST /alert/checkin ── 이번주 알람 앱 접속 기록 + 광고 노출 여부 (공개) ───
  fastify.post(
    '/alert/checkin',
    {
      schema: {
        tags: ['Alert'],
        summary: '이번주 알람 앱 접속 기록 + 광고 노출 여부 (공개)',
        body: {
          type: 'object',
          properties: {
            version: { type: 'string', maxLength: 20 },
            build: { type: 'string', maxLength: 20 },
          },
        },
      },
    },
    async (req: FastifyRequest<{ Body: CheckinBody }>, reply: FastifyReply) => {
      const body = req.body ?? {};
      const version = body.version ? body.version.slice(0, 20) : null;
      const build = body.build ? body.build.slice(0, 20) : null;
      const ip = clientIp(req);

      // 접속 기록 저장
      await AppDataSource.getRepository(AlertCheckin).insert({
        appVersion: version,
        buildNumber: build,
        ipAddress: ip,
      });

      // 텔레그램 알림
      void sendAdminAlert(
        `📟 <b>이번주 알람 앱 접속</b>\n` +
          `• 버전: ${escapeHtml(version ?? '-')} (빌드 ${escapeHtml(build ?? '-')})\n` +
          `• IP: <code>${escapeHtml(ip ?? '-')}</code>`,
      );

      // 광고 노출 여부 — 단일 설정 행. 없으면 기본값으로 생성한다.
      const configRepo = AppDataSource.getRepository(AlertConfig);
      let config = (await configRepo.find({ take: 1 }))[0];
      if (!config) {
        config = await configRepo.save(configRepo.create({ adsEnabled: true }));
      }

      return reply.send({
        success: true,
        data: {
          adsEnabled: config.adsEnabled,
          latestVersion: config.latestVersion,
        },
      });
    },
  );
}
