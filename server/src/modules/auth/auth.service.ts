import { DataSource } from 'typeorm';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { issueTokenPair, verifyRefreshToken } from '../../shared/utils/jwt.js';
import { redis } from '../../config/redis.js';
import {
  User,
  SocialAccount,
  NotificationSettings,
  DeviceToken,
} from '../../entities/index.js';
import { SocialProvider } from '../../entities/index.js';
import type { KakaoLoginDto, KakaoUserInfo, GoogleLoginDto, GoogleUserInfo, AppleLoginDto, FirebaseSignupDto, FirebaseLoginDto, NaverLoginDto, NaverUserInfo } from './auth.schema.js';
import { createPublicKey } from 'crypto';
import * as jwt from 'jsonwebtoken';
import * as admin from 'firebase-admin';
import { getFirebaseApp } from '../../config/firebase.js';
import { sendAdminAlert, escapeHtml } from '../../shared/services/telegram.service.js';

// App Store 심사 대응 — 본인인증 우회 (env로 제어, 심사 통과 후 켜기)
const VERIFICATION_BYPASS = process.env.REQUIRE_VERIFIED_ENABLED !== 'true';
function effectiveIsVerified(actual: boolean | undefined): boolean {
  return VERIFICATION_BYPASS ? true : (actual ?? false);
}

/// 신규 가입 시 텔레그램 관리자 알림 (KCP 본인인증과 별개로 계정 생성 시점)
function notifyNewSignup(provider: string, user: { id: string; nickname: string; email: string | null }): void {
  void sendAdminAlert(
    `🆕 <b>신규 계정 생성</b> (${escapeHtml(provider)})\n` +
      `• ID: <code>${escapeHtml(user.id)}</code>\n` +
      `• 닉네임: ${escapeHtml(user.nickname)}\n` +
      `• 이메일: ${escapeHtml(user.email ?? '-')}`,
  );
}

export class AuthService {
  constructor(private dataSource: DataSource) {}

  // ─────────────────────────────────────
  // 카카오 OAuth 로그인
  // ─────────────────────────────────────

  async kakaoLogin(dto: KakaoLoginDto): Promise<{
    accessToken: string;
    refreshToken: string;
    user: {
      id: string;
      nickname: string;
      profileImageUrl: string | null;
      isNewUser: boolean;
      isVerified: boolean;
    };
  }> {
    // 카카오 사용자 정보 조회
    const kakaoUser = await this.fetchKakaoUserInfo(dto.accessToken);

    const providerId = String(kakaoUser.id);
    const email = kakaoUser.kakao_account?.email ?? null;
    const nickname =
      kakaoUser.kakao_account?.profile?.nickname ??
      kakaoUser.properties?.nickname ??
      null;
    const profileImageUrl =
      kakaoUser.kakao_account?.profile?.profile_image_url ??
      kakaoUser.properties?.profile_image ??
      null;

    // 성별 변환 (카카오: male/female → 서비스: MALE/FEMALE)
    const kakaoGender = kakaoUser.kakao_account?.gender;
    const gender =
      kakaoGender === 'male' ? 'MALE' :
      kakaoGender === 'female' ? 'FEMALE' :
      null;

    // 생년월일 변환 (birthyear: YYYY + birthday: MMDD → YYYY-MM-DD)
    const birthyear = kakaoUser.kakao_account?.birthyear;
    const birthday = kakaoUser.kakao_account?.birthday;
    let birthDate: Date | null = null;
    if (birthyear && birthday && birthday.length === 4) {
      const dateStr = `${birthyear}-${birthday.slice(0, 2)}-${birthday.slice(2, 4)}`;
      const parsed = new Date(dateStr);
      if (!isNaN(parsed.getTime())) {
        birthDate = parsed;
      }
    }

    const socialAccountRepo = this.dataSource.getRepository(SocialAccount);
    const userRepo = this.dataSource.getRepository(User);

    // 기존 소셜 계정 확인
    const existingSocial = await socialAccountRepo.findOne({
      where: { provider: SocialProvider.KAKAO, providerId },
      relations: { user: true },
    });

    let isNewUser = false;

    if (existingSocial) {
      // 기존 사용자 — 로그인 처리 (merged_into_user_id 체인 추적)
      const canonical = await this.resolveCanonicalUser(existingSocial.user);

      if (canonical.status === 'SUSPENDED') {
        throw new AppError(ErrorCode.USER_SUSPENDED, 403);
      }
      if (canonical.status === 'WITHDRAWN') {
        throw new AppError(ErrorCode.USER_WITHDRAWN, 403);
      }

      // 마지막 로그인 시간 업데이트 + 성별/생년월일 갱신 (카카오에서 받은 경우)
      await userRepo.update(canonical.id, {
        lastLoginAt: new Date(),
        ...(gender && !canonical.gender && { gender }),
        ...(birthDate && !canonical.birthDate && { birthDate }),
      });

      const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
      await this.storeRefreshToken(canonical.id, tokens.refreshToken);

      return {
        ...tokens,
        user: {
          id: canonical.id,
          nickname: canonical.nickname,
          profileImageUrl: canonical.profileImageUrl,
          isNewUser: false,
          isVerified: effectiveIsVerified(canonical.isVerified),
        },
      };
    }

    // 같은 이메일로 이미 가입된 유저가 있으면 카카오 계정만 연결
    if (email) {
      const existingUser = await userRepo.findOne({ where: { email } });
      if (existingUser) {
        if (existingUser.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
        if (existingUser.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

        const canonical = await this.resolveCanonicalUser(existingUser);

        await socialAccountRepo.save(socialAccountRepo.create({
          userId: canonical.id,
          provider: SocialProvider.KAKAO,
          providerId,
        }));
        await userRepo.update(canonical.id, {
          lastLoginAt: new Date(),
          ...(gender && !canonical.gender && { gender }),
          ...(birthDate && !canonical.birthDate && { birthDate }),
        });

        const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
        await this.storeRefreshToken(canonical.id, tokens.refreshToken);

        return {
          ...tokens,
          user: {
            id: canonical.id,
            nickname: canonical.nickname,
            profileImageUrl: canonical.profileImageUrl,
            isNewUser: false,
            isVerified: effectiveIsVerified(canonical.isVerified),
          },
        };
      }
    }

    // 완전 신규 사용자 — 회원 가입
    isNewUser = true;

    const uniqueNickname = await this.generateUniqueNickname(nickname);

    const user = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const newUser = manager.create(User, {
        email,
        nickname: uniqueNickname,
        profileImageUrl,
        lastLoginAt: now,
        updatedAt: now,
        ...(gender && { gender }),
        ...(birthDate && { birthDate }),
      });
      await manager.save(User, newUser);

      await manager.save(SocialAccount, manager.create(SocialAccount, {
        userId: newUser.id,
        provider: SocialProvider.KAKAO,
        providerId,
      }));

      await manager.save(NotificationSettings, manager.create(NotificationSettings, {
        userId: newUser.id,
      }));

      return newUser;
    });

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    notifyNewSignup('KAKAO', { id: user.id, nickname: user.nickname, email: user.email });

    return {
      ...tokens,
      user: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: user.profileImageUrl,
        isNewUser,
        isVerified: effectiveIsVerified(false),
      },
    };
  }

  // ─────────────────────────────────────
  // Naver OAuth 로그인 — 카카오와 같은 패턴 (앱이 accessToken 받아 서버로 전송)
  // ─────────────────────────────────────

  async naverLogin(dto: NaverLoginDto): Promise<{
    accessToken: string;
    refreshToken: string;
    user: {
      id: string;
      nickname: string;
      profileImageUrl: string | null;
      isNewUser: boolean;
      isVerified: boolean;
    };
  }> {
    const naverUser = await this.fetchNaverUserInfo(dto.accessToken);

    const providerId = naverUser.response.id;
    const email = naverUser.response.email ?? null;
    const nickname =
      naverUser.response.nickname ??
      naverUser.response.name ??
      null;
    const profileImageUrl = naverUser.response.profile_image ?? null;

    // 성별 변환 (네이버: F/M/U → 서비스: FEMALE/MALE)
    const naverGender = naverUser.response.gender;
    const gender =
      naverGender === 'M' ? 'MALE' :
      naverGender === 'F' ? 'FEMALE' :
      null;

    // 생년월일 (birthyear: YYYY + birthday: MM-DD → YYYY-MM-DD)
    const birthyear = naverUser.response.birthyear;
    const birthday = naverUser.response.birthday;
    let birthDate: Date | null = null;
    if (birthyear && birthday && /^\d{2}-\d{2}$/.test(birthday)) {
      const parsed = new Date(`${birthyear}-${birthday}`);
      if (!isNaN(parsed.getTime())) {
        birthDate = parsed;
      }
    }

    const socialAccountRepo = this.dataSource.getRepository(SocialAccount);
    const userRepo = this.dataSource.getRepository(User);

    const existingSocial = await socialAccountRepo.findOne({
      where: { provider: SocialProvider.NAVER, providerId },
      relations: { user: true },
    });

    let isNewUser = false;

    if (existingSocial) {
      const canonical = await this.resolveCanonicalUser(existingSocial.user);

      if (canonical.status === 'SUSPENDED') {
        throw new AppError(ErrorCode.USER_SUSPENDED, 403);
      }
      if (canonical.status === 'WITHDRAWN') {
        throw new AppError(ErrorCode.USER_WITHDRAWN, 403);
      }

      await userRepo.update(canonical.id, {
        lastLoginAt: new Date(),
        ...(gender && !canonical.gender && { gender }),
        ...(birthDate && !canonical.birthDate && { birthDate }),
      });

      const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
      await this.storeRefreshToken(canonical.id, tokens.refreshToken);

      return {
        ...tokens,
        user: {
          id: canonical.id,
          nickname: canonical.nickname,
          profileImageUrl: canonical.profileImageUrl,
          isNewUser: false,
          isVerified: effectiveIsVerified(canonical.isVerified),
        },
      };
    }

    // 같은 이메일로 이미 가입된 유저가 있으면 네이버 계정만 연결
    if (email) {
      const existingUser = await userRepo.findOne({ where: { email } });
      if (existingUser) {
        if (existingUser.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
        if (existingUser.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

        const canonical = await this.resolveCanonicalUser(existingUser);

        await socialAccountRepo.save(socialAccountRepo.create({
          userId: canonical.id,
          provider: SocialProvider.NAVER,
          providerId,
        }));
        await userRepo.update(canonical.id, {
          lastLoginAt: new Date(),
          ...(gender && !canonical.gender && { gender }),
          ...(birthDate && !canonical.birthDate && { birthDate }),
        });

        const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
        await this.storeRefreshToken(canonical.id, tokens.refreshToken);

        return {
          ...tokens,
          user: {
            id: canonical.id,
            nickname: canonical.nickname,
            profileImageUrl: canonical.profileImageUrl,
            isNewUser: false,
            isVerified: effectiveIsVerified(canonical.isVerified),
          },
        };
      }
    }

    // 완전 신규 사용자 — 회원 가입
    isNewUser = true;

    const uniqueNickname = await this.generateUniqueNickname(nickname);

    const user = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const newUser = manager.create(User, {
        email,
        nickname: uniqueNickname,
        profileImageUrl,
        lastLoginAt: now,
        updatedAt: now,
        ...(gender && { gender }),
        ...(birthDate && { birthDate }),
      });
      await manager.save(User, newUser);

      await manager.save(SocialAccount, manager.create(SocialAccount, {
        userId: newUser.id,
        provider: SocialProvider.NAVER,
        providerId,
      }));

      await manager.save(NotificationSettings, manager.create(NotificationSettings, {
        userId: newUser.id,
      }));

      return newUser;
    });

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    notifyNewSignup('NAVER', { id: user.id, nickname: user.nickname, email: user.email });

    return {
      ...tokens,
      user: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: user.profileImageUrl,
        isNewUser,
        isVerified: effectiveIsVerified(false),
      },
    };
  }

  // ─────────────────────────────────────
  // Google OAuth 로그인
  // ─────────────────────────────────────

  async googleLogin(dto: GoogleLoginDto): Promise<{
    accessToken: string;
    refreshToken: string;
    user: {
      id: string;
      nickname: string;
      profileImageUrl: string | null;
      isNewUser: boolean;
      isVerified: boolean;
    };
  }> {
    // Google ID Token 검증
    const googleUser = await this.verifyGoogleIdToken(dto.idToken);

    const providerId = googleUser.sub;
    const email = googleUser.email ?? null;
    const nickname = googleUser.name ?? googleUser.given_name ?? null;
    const profileImageUrl = googleUser.picture ?? null;

    const socialAccountRepo = this.dataSource.getRepository(SocialAccount);
    const userRepo = this.dataSource.getRepository(User);

    // 기존 소셜 계정 확인
    const existingSocial = await socialAccountRepo.findOne({
      where: { provider: SocialProvider.GOOGLE, providerId },
      relations: { user: true },
    });

    if (existingSocial) {
      // 기존 사용자 — 로그인 처리 (merged_into_user_id 체인 추적)
      const canonical = await this.resolveCanonicalUser(existingSocial.user);

      if (canonical.status === 'SUSPENDED') {
        throw new AppError(ErrorCode.USER_SUSPENDED, 403);
      }
      if (canonical.status === 'WITHDRAWN') {
        throw new AppError(ErrorCode.USER_WITHDRAWN, 403);
      }

      // 마지막 로그인 시간 업데이트
      await userRepo.update(canonical.id, { lastLoginAt: new Date() });

      const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
      await this.storeRefreshToken(canonical.id, tokens.refreshToken);

      return {
        ...tokens,
        user: {
          id: canonical.id,
          nickname: canonical.nickname,
          profileImageUrl: canonical.profileImageUrl,
          isNewUser: false,
          isVerified: effectiveIsVerified(canonical.isVerified),
        },
      };
    }

    // 같은 이메일로 이미 가입된 유저가 있으면 Google 계정만 연결
    if (email) {
      const existingUser = await userRepo.findOne({ where: { email } });
      if (existingUser) {
        if (existingUser.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
        if (existingUser.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

        const canonical = await this.resolveCanonicalUser(existingUser);

        await socialAccountRepo.save(socialAccountRepo.create({
          userId: canonical.id,
          provider: SocialProvider.GOOGLE,
          providerId,
        }));
        await userRepo.update(canonical.id, { lastLoginAt: new Date() });

        const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
        await this.storeRefreshToken(canonical.id, tokens.refreshToken);

        return {
          ...tokens,
          user: {
            id: canonical.id,
            nickname: canonical.nickname,
            profileImageUrl: canonical.profileImageUrl,
            isNewUser: false,
            isVerified: effectiveIsVerified(canonical.isVerified),
          },
        };
      }
    }

    // 완전 신규 사용자 — 회원 가입
    const uniqueNickname = await this.generateUniqueNickname(nickname);

    const user = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const newUser = manager.create(User, {
        email,
        nickname: uniqueNickname,
        profileImageUrl,
        lastLoginAt: now,
        updatedAt: now,
      });
      await manager.save(User, newUser);

      await manager.save(SocialAccount, manager.create(SocialAccount, {
        userId: newUser.id,
        provider: SocialProvider.GOOGLE,
        providerId,
      }));

      await manager.save(NotificationSettings, manager.create(NotificationSettings, {
        userId: newUser.id,
      }));

      return newUser;
    });

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    notifyNewSignup('GOOGLE', { id: user.id, nickname: user.nickname, email: user.email });

    return {
      ...tokens,
      user: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: user.profileImageUrl,
        isNewUser: true,
        isVerified: effectiveIsVerified(false),
      },
    };
  }

  // ─────────────────────────────────────
  // Apple OAuth 로그인
  // ─────────────────────────────────────

  async appleLogin(dto: AppleLoginDto): Promise<{
    accessToken: string;
    refreshToken: string;
    user: {
      id: string;
      nickname: string;
      profileImageUrl: string | null;
      isNewUser: boolean;
      isVerified: boolean;
    };
  }> {
    const applePayload = await this.verifyAppleIdentityToken(dto.identityToken);

    const providerId = applePayload.sub;
    const email = dto.email ?? applePayload.email ?? null;
    const nickname = dto.fullName ?? null;

    const socialAccountRepo = this.dataSource.getRepository(SocialAccount);
    const userRepo = this.dataSource.getRepository(User);

    const existingSocial = await socialAccountRepo.findOne({
      where: { provider: SocialProvider.APPLE, providerId },
      relations: { user: true },
    });

    if (existingSocial) {
      // merged_into_user_id 체인 추적
      const canonical = await this.resolveCanonicalUser(existingSocial.user);
      if (canonical.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
      if (canonical.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

      await userRepo.update(canonical.id, { lastLoginAt: new Date() });

      const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
      await this.storeRefreshToken(canonical.id, tokens.refreshToken);

      return {
        ...tokens,
        user: {
          id: canonical.id,
          nickname: canonical.nickname,
          profileImageUrl: canonical.profileImageUrl,
          isNewUser: false,
          isVerified: effectiveIsVerified(canonical.isVerified),
        },
      };
    }

    // 같은 이메일로 이미 가입된 유저가 있으면 Apple 계정만 연결
    if (email) {
      const existingUser = await userRepo.findOne({ where: { email } });
      if (existingUser) {
        if (existingUser.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
        if (existingUser.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

        const canonical = await this.resolveCanonicalUser(existingUser);

        await socialAccountRepo.save(socialAccountRepo.create({
          userId: canonical.id,
          provider: SocialProvider.APPLE,
          providerId,
        }));
        await userRepo.update(canonical.id, { lastLoginAt: new Date() });

        const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
        await this.storeRefreshToken(canonical.id, tokens.refreshToken);

        return {
          ...tokens,
          user: {
            id: canonical.id,
            nickname: canonical.nickname,
            profileImageUrl: canonical.profileImageUrl,
            isNewUser: false,
            isVerified: effectiveIsVerified(canonical.isVerified),
          },
        };
      }
    }

    // 완전 신규 사용자
    const uniqueNickname = await this.generateUniqueNickname(nickname);

    // Apple은 두 번째 로그인부터 email을 안 줌. email NULL + UNIQUE 충돌 방지를 위해
    // email이 없으면 providerId 기반 placeholder를 저장 (사용자에게 노출되지 않음)
    const safeEmail = email ?? `apple_${providerId}@privaterelay.pins.kr`;

    const user = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const newUser = manager.create(User, {
        email: safeEmail,
        nickname: uniqueNickname,
        lastLoginAt: now,
        updatedAt: now,
      });
      await manager.save(User, newUser);

      await manager.save(SocialAccount, manager.create(SocialAccount, {
        userId: newUser.id,
        provider: SocialProvider.APPLE,
        providerId,
      }));

      await manager.save(NotificationSettings, manager.create(NotificationSettings, {
        userId: newUser.id,
      }));

      return newUser;
    });

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    notifyNewSignup('APPLE', { id: user.id, nickname: user.nickname, email: user.email });

    return {
      ...tokens,
      user: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: user.profileImageUrl,
        isNewUser: true,
        isVerified: effectiveIsVerified(false),
      },
    };
  }

  // ─────────────────────────────────────
  // Firebase ID 토큰 검증
  // ─────────────────────────────────────

  private async verifyFirebaseIdToken(idToken: string): Promise<admin.auth.DecodedIdToken> {
    const app = getFirebaseApp();
    if (!app) {
      throw new AppError(ErrorCode.INTERNAL_SERVER_ERROR, 500, 'Firebase가 초기화되지 않았습니다.');
    }
    try {
      return await app.auth().verifyIdToken(idToken);
    } catch (e: any) {
      console.error('[Firebase] verifyIdToken error:', e.message);
      throw new AppError(ErrorCode.AUTH_INVALID_TOKEN, 401, 'Firebase 인증 토큰이 유효하지 않습니다.');
    }
  }

  // ─────────────────────────────────────
  // Firebase 이메일 회원가입
  // ─────────────────────────────────────

  async firebaseSignup(dto: FirebaseSignupDto) {
    const decoded = await this.verifyFirebaseIdToken(dto.idToken);
    const firebaseUid = decoded.uid;
    const email = decoded.email ?? null;

    const userRepo = this.dataSource.getRepository(User);

    // 이미 가입된 firebase_uid 확인
    const existing = await userRepo.findOne({ where: { firebaseUid } });
    if (existing) {
      // merged_into_user_id 체인 추적
      const canonical = await this.resolveCanonicalUser(existing);
      if (canonical.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
      if (canonical.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);
      // 이미 가입된 경우 — 로그인처럼 처리
      await userRepo.update(canonical.id, { lastLoginAt: new Date() });
      const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
      await this.storeRefreshToken(canonical.id, tokens.refreshToken);
      return {
        ...tokens,
        user: {
          id: canonical.id,
          nickname: canonical.nickname,
          profileImageUrl: canonical.profileImageUrl,
          isNewUser: false,
          isVerified: effectiveIsVerified(canonical.isVerified),
        },
      };
    }

    // 동일 이메일로 가입된 유저가 있으면 firebase_uid만 연결
    if (email) {
      const existingByEmail = await userRepo.findOne({ where: { email } });
      if (existingByEmail) {
        const canonical = await this.resolveCanonicalUser(existingByEmail);
        if (canonical.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
        if (canonical.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);
        await userRepo.update(canonical.id, {
          firebaseUid,
          lastLoginAt: new Date(),
        });
        const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
        await this.storeRefreshToken(canonical.id, tokens.refreshToken);
        return {
          ...tokens,
          user: {
            id: canonical.id,
            nickname: canonical.nickname,
            profileImageUrl: canonical.profileImageUrl,
            isNewUser: false,
            isVerified: effectiveIsVerified(canonical.isVerified),
          },
        };
      }
    }

    // 신규 유저 생성
    const nickname = await this.generateUniqueNickname(null);

    const user = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const newUser = manager.create(User, {
        email,
        firebaseUid,
        nickname,
        lastLoginAt: now,
        updatedAt: now,
      });
      await manager.save(User, newUser);

      await manager.save(NotificationSettings, manager.create(NotificationSettings, {
        userId: newUser.id,
      }));

      return newUser;
    });

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    notifyNewSignup('EMAIL', { id: user.id, nickname: user.nickname, email: user.email });

    return {
      ...tokens,
      user: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: user.profileImageUrl,
        isNewUser: true,
        isVerified: effectiveIsVerified(false),
      },
    };
  }

  // ─────────────────────────────────────
  // Firebase 이메일 로그인
  // ─────────────────────────────────────

  async firebaseLogin(dto: FirebaseLoginDto) {
    const decoded = await this.verifyFirebaseIdToken(dto.idToken);
    const firebaseUid = decoded.uid;
    const email = decoded.email ?? null;

    const userRepo = this.dataSource.getRepository(User);

    // firebase_uid로 유저 조회
    let user = await userRepo.findOne({ where: { firebaseUid } });

    // 없으면 이메일로 조회 (기존 가입 유저에 firebase_uid 연결)
    if (!user && email) {
      user = await userRepo.findOne({ where: { email } });
      if (user) {
        await userRepo.update(user.id, { firebaseUid });
      }
    }

    if (!user) {
      // 미가입 → 자동 가입 처리 (firebaseSignup과 동일한 신규 생성 흐름)
      return this.firebaseSignup(dto);
    }

    // merged_into_user_id 체인 추적
    const canonical = await this.resolveCanonicalUser(user);

    if (canonical.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
    if (canonical.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

    await userRepo.update(canonical.id, { lastLoginAt: new Date() });

    const tokens = await issueTokenPair({ userId: canonical.id, email: canonical.email });
    await this.storeRefreshToken(canonical.id, tokens.refreshToken);

    return {
      ...tokens,
      user: {
        id: canonical.id,
        nickname: canonical.nickname,
        profileImageUrl: canonical.profileImageUrl,
        isNewUser: false,
        isVerified: effectiveIsVerified(canonical.isVerified),
      },
    };
  }

  // ─────────────────────────────────────
  // 토큰 갱신
  // ─────────────────────────────────────

  async refreshToken(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken: string;
  }> {
    const payload = await verifyRefreshToken(refreshToken);

    // Redis에 저장된 토큰과 일치 확인
    const storedToken = await redis.get(`refresh_token:${payload.userId}`);
    if (!storedToken || storedToken !== refreshToken) {
      throw new AppError(ErrorCode.AUTH_REFRESH_INVALID, 401);
    }

    const userRepo = this.dataSource.getRepository(User);
    const user = await userRepo.findOne({
      where: { id: payload.userId },
      select: { id: true, email: true, status: true },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw new AppError(ErrorCode.AUTH_REFRESH_INVALID, 401);
    }

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    // 토큰 자동 갱신도 "활동 = 최근 접속"으로 간주해 갱신.
    // 미갱신 시 access 토큰이 살아있는 동안 last_login_at이 옛 시점에 멈춰 어드민에 며칠 전으로 찍힘.
    await userRepo.update(user.id, { lastLoginAt: new Date() });

    return tokens;
  }

  // ─────────────────────────────────────
  // 로그아웃
  // ─────────────────────────────────────

  async logout(userId: string, pushToken?: string): Promise<void> {
    // 리프레시 토큰 삭제
    await redis.del(`refresh_token:${userId}`);

    // 푸시 토큰 비활성화
    if (pushToken) {
      const deviceTokenRepo = this.dataSource.getRepository(DeviceToken);
      await deviceTokenRepo.update(
        { userId, token: pushToken },
        { isActive: false },
      );
    }
  }

  // ─────────────────────────────────────
  // Private 헬퍼 메서드
  // ─────────────────────────────────────

  private async verifyGoogleIdToken(idToken: string): Promise<GoogleUserInfo> {
    const response = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    );

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      console.error('[Google] tokeninfo error:', error);
      throw new AppError(
        ErrorCode.AUTH_GOOGLE_FAILED,
        401,
        'Google 인증에 실패했습니다.',
      );
    }

    const payload = await response.json() as GoogleUserInfo;

    // sub(Google user ID) 필수 확인
    if (!payload.sub) {
      throw new AppError(
        ErrorCode.AUTH_GOOGLE_FAILED,
        401,
        'Google ID Token에서 사용자 정보를 가져올 수 없습니다.',
      );
    }

    return payload;
  }

  private async verifyAppleIdentityToken(identityToken: string): Promise<{ sub: string; email?: string }> {
    // Apple 공개 키 가져오기
    const keysResponse = await fetch('https://appleid.apple.com/auth/keys');
    if (!keysResponse.ok) {
      throw new AppError(ErrorCode.AUTH_APPLE_FAILED ?? 'AUTH_APPLE_FAILED', 401, 'Apple 공개 키를 가져올 수 없습니다.');
    }
    const { keys } = await keysResponse.json() as { keys: Array<{ kid: string; kty: string; use: string; alg: string; n: string; e: string }> };

    // JWT 헤더에서 kid 추출
    const header = JSON.parse(Buffer.from(identityToken.split('.')[0], 'base64url').toString());
    const appleKey = keys.find((k: { kid: string }) => k.kid === header.kid);
    if (!appleKey) {
      throw new AppError(ErrorCode.AUTH_APPLE_FAILED ?? 'AUTH_APPLE_FAILED', 401, 'Apple 공개 키를 찾을 수 없습니다.');
    }

    // JWK → PEM 변환
    const publicKey = createPublicKey({
      key: { kty: appleKey.kty, n: appleKey.n, e: appleKey.e },
      format: 'jwk',
    });

    // JWT 검증
    try {
      const payload = jwt.verify(identityToken, publicKey, {
        algorithms: ['RS256'],
        issuer: 'https://appleid.apple.com',
        audience: 'kr.pins',
      }) as { sub: string; email?: string };

      if (!payload.sub) {
        throw new Error('sub missing');
      }

      return payload;
    } catch (e) {
      console.error('[Apple] JWT verify error:', e);
      throw new AppError(ErrorCode.AUTH_APPLE_FAILED ?? 'AUTH_APPLE_FAILED', 401, 'Apple 인증에 실패했습니다.');
    }
  }

  private async fetchKakaoUserInfo(accessToken: string): Promise<KakaoUserInfo> {
    const response = await fetch('https://kapi.kakao.com/v2/user/me', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      console.error('[Kakao] API error:', error);
      throw new AppError(
        ErrorCode.AUTH_KAKAO_FAILED,
        401,
        '카카오 사용자 정보 조회에 실패했습니다.',
      );
    }

    return response.json() as Promise<KakaoUserInfo>;
  }

  private async fetchNaverUserInfo(accessToken: string): Promise<NaverUserInfo> {
    const response = await fetch('https://openapi.naver.com/v1/nid/me', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      console.error('[Naver] API error:', error);
      throw new AppError(
        ErrorCode.AUTH_NAVER_FAILED,
        401,
        '네이버 사용자 정보 조회에 실패했습니다.',
      );
    }

    const body = (await response.json()) as NaverUserInfo;
    if (body.resultcode !== '00' || !body.response?.id) {
      console.error('[Naver] resultcode:', body.resultcode, body.message);
      throw new AppError(
        ErrorCode.AUTH_NAVER_FAILED,
        401,
        '네이버 사용자 정보 조회에 실패했습니다.',
      );
    }
    return body;
  }

  private async generateUniqueNickname(base: string | null): Promise<string> {
    const baseNickname = (base ?? '골퍼').slice(0, 14); // 최대 14자 (뒤에 번호 붙을 공간)

    const userRepo = this.dataSource.getRepository(User);

    // 닉네임 중복 확인
    const exists = await userRepo.findOne({ where: { nickname: baseNickname } });

    if (!exists) return baseNickname;

    // 중복 시 랜덤 숫자 부가
    for (let i = 0; i < 10; i++) {
      const suffix = Math.floor(Math.random() * 9999) + 1;
      const candidate = `${baseNickname}${suffix}`.slice(0, 20);
      const dup = await userRepo.findOne({ where: { nickname: candidate } });
      if (!dup) return candidate;
    }

    // 최후의 수단: 타임스탬프 사용
    return `사용자${Date.now().toString().slice(-8)}`;
  }

  private async storeRefreshToken(userId: string, token: string): Promise<void> {
    // 30일 TTL
    await redis.setex(`refresh_token:${userId}`, 30 * 24 * 3600, token);
  }

  /**
   * merged_into_user_id 체인을 따라 최종 canonical 유저를 반환한다.
   * 최대 5단계 루프 가드 — 초과 시 마지막 유저를 반환하고 에러를 기록한다.
   */
  private async resolveCanonicalUser(user: User): Promise<User> {
    const userRepo = this.dataSource.getRepository(User);
    let current = user;
    for (let i = 0; i < 5; i++) {
      if (!current.mergedIntoUserId) return current;
      const next = await userRepo.findOne({ where: { id: current.mergedIntoUserId } });
      if (!next) return current;
      current = next;
    }
    // 5단계 초과 — 비정상 체인이므로 기록 후 마지막 유저 반환
    console.error('[resolveCanonicalUser] merge chain depth exceeded for user:', user.id);
    return current;
  }

  /**
   * [DEV ONLY] 이메일만으로 즉시 토큰 발급 (Firebase 우회).
   * NODE_ENV !== 'production' 가드는 라우트에서 처리.
   * 사용자가 DB에 없으면 자동 생성하지 않음 — 404.
   */
  async devLoginByEmail(email: string) {
    const userRepo = this.dataSource.getRepository(User);
    const user = await userRepo.findOne({ where: { email } });
    if (!user) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }
    if (user.status === 'SUSPENDED') throw new AppError(ErrorCode.USER_SUSPENDED, 403);
    if (user.status === 'WITHDRAWN') throw new AppError(ErrorCode.USER_WITHDRAWN, 403);

    await userRepo.update(user.id, { lastLoginAt: new Date() });

    const tokens = await issueTokenPair({ userId: user.id, email: user.email });
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    return {
      ...tokens,
      user: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: user.profileImageUrl,
        isNewUser: (user.setupStep ?? 0) < 4,
        isVerified: effectiveIsVerified(user.isVerified) && !!user.di,
      },
    };
  }
}
