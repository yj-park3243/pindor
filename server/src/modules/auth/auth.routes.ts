import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AuthService } from './auth.service.js';
import {
  kakaoLoginSchema,
  googleLoginSchema,
  appleLoginSchema,
  naverLoginSchema,
  refreshTokenSchema,
  logoutSchema,
  type KakaoLoginDto,
  type GoogleLoginDto,
  type AppleLoginDto,
  type NaverLoginDto,
  type RefreshTokenDto,
  type LogoutDto,
} from './auth.schema.js';
import { AppDataSource } from '../../config/database.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { env } from '../../config/env.js';
import { authRateLimitConfig } from '../../shared/middleware/rate-limit.js';

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  const authService = new AuthService(AppDataSource);

  // ─── POST /auth/kakao ───
  fastify.post(
    '/auth/kakao',
    {
      ...authRateLimitConfig,
      schema: {
        tags: ['Auth'],
        summary: '카카오 소셜 로그인',
        body: {
          type: 'object',
          required: ['accessToken'],
          properties: {
            accessToken: { type: 'string' },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: KakaoLoginDto }>, reply: FastifyReply) => {
      const dto = kakaoLoginSchema.parse(request.body);
      const result = await authService.kakaoLogin(dto);

      return reply.status(200).send({
        success: true,
        data: result,
      });
    },
  );

  // ─── POST /auth/naver ───
  fastify.post(
    '/auth/naver',
    {
      ...authRateLimitConfig,
      schema: {
        tags: ['Auth'],
        summary: '네이버 소셜 로그인',
        body: {
          type: 'object',
          required: ['accessToken'],
          properties: {
            accessToken: { type: 'string' },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: NaverLoginDto }>, reply: FastifyReply) => {
      const dto = naverLoginSchema.parse(request.body);
      const result = await authService.naverLogin(dto);

      return reply.status(200).send({
        success: true,
        data: result,
      });
    },
  );

  // ─── POST /auth/google ───
  fastify.post(
    '/auth/google',
    {
      ...authRateLimitConfig,
      schema: {
        tags: ['Auth'],
        summary: 'Google 소셜 로그인',
        body: {
          type: 'object',
          required: ['idToken'],
          properties: {
            idToken: { type: 'string' },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: GoogleLoginDto }>, reply: FastifyReply) => {
      const dto = googleLoginSchema.parse(request.body);
      const result = await authService.googleLogin(dto);

      return reply.status(200).send({
        success: true,
        data: result,
      });
    },
  );

  // ─── POST /auth/apple ───
  fastify.post(
    '/auth/apple',
    {
      ...authRateLimitConfig,
      schema: {
        tags: ['Auth'],
        summary: 'Apple 소셜 로그인',
        body: {
          type: 'object',
          required: ['identityToken', 'authorizationCode'],
          properties: {
            identityToken: { type: 'string' },
            authorizationCode: { type: 'string' },
            email: { type: 'string' },
            fullName: { type: 'string' },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: AppleLoginDto }>, reply: FastifyReply) => {
      const dto = appleLoginSchema.parse(request.body);
      const result = await authService.appleLogin(dto);

      return reply.status(200).send({
        success: true,
        data: result,
      });
    },
  );

  // ─── POST /auth/refresh ───
  fastify.post(
    '/auth/refresh',
    {
      ...authRateLimitConfig,
      schema: {
        tags: ['Auth'],
        summary: '액세스 토큰 갱신',
        body: {
          type: 'object',
          required: ['refreshToken'],
          properties: {
            refreshToken: { type: 'string' },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: RefreshTokenDto }>, reply: FastifyReply) => {
      const dto = refreshTokenSchema.parse(request.body);
      const tokens = await authService.refreshToken(dto.refreshToken);

      return reply.status(200).send({
        success: true,
        data: tokens,
      });
    },
  );

  // ─── POST /auth/dev/email-login (DEV ONLY) ───
  // Firebase 우회 — 이메일만으로 즉시 토큰 발급. NODE_ENV='production'이면 404.
  fastify.post(
    '/auth/dev/email-login',
    {
      schema: {
        tags: ['Auth'],
        summary: '[DEV] 이메일 즉시 로그인 (Firebase 우회)',
        body: {
          type: 'object',
          required: ['email'],
          properties: { email: { type: 'string' } },
        },
      },
    },
    async (request: FastifyRequest<{ Body: { email: string } }>, reply: FastifyReply) => {
      // 다중 가드 — NODE_ENV + DATABASE_URL이 rds.amazonaws.com(=운영)이면 무조건 차단
      const isProd = env.NODE_ENV === 'production' || env.DATABASE_URL.includes('rds.amazonaws.com');
      if (isProd) {
        return reply.status(404).send({ success: false, error: { code: 'NOT_FOUND' } });
      }
      const result = await authService.devLoginByEmail(request.body.email);
      return reply.status(200).send({ success: true, data: result });
    },
  );

  // ─── POST /auth/logout ───
  fastify.post(
    '/auth/logout',
    {
      onRequest: [fastify.authenticate],
      schema: {
        tags: ['Auth'],
        summary: '로그아웃',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest<{ Body: LogoutDto }>, reply: FastifyReply) => {
      const dto = logoutSchema.parse(request.body ?? {});
      await authService.logout(request.user.userId, dto.pushToken);

      return reply.status(200).send({
        success: true,
        data: { message: '로그아웃 되었습니다.' },
      });
    },
  );
}
