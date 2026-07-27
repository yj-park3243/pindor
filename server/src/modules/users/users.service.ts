import { DataSource } from 'typeorm';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { updateUserHomeLocation } from '../../shared/utils/geo.js';
import { getTierInfo } from '../../shared/utils/elo.js';
import { User, SportsProfile, Game, UserStatus, MatchRequest, Match, MatchRequestStatus, MatchStatus, SportType } from '../../entities/index.js';
import type { UpdateUserDto, UpdateLocationDto } from './users.schema.js';
import { sendAdminAlert, escapeHtml } from '../../shared/services/telegram.service.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { TeamsService } from '../teams/teams.service.js';

export class UsersService {
  constructor(private dataSource: DataSource) {}

  // ─────────────────────────────────────
  // 닉네임 중복 확인
  // ─────────────────────────────────────

  async checkNickname(nickname: string, excludeUserId?: string): Promise<boolean> {
    if (excludeUserId) {
      const rows = await this.dataSource.query(
        `SELECT id FROM users WHERE nickname = $1 AND id != $2::uuid LIMIT 1`,
        [nickname, excludeUserId],
      );
      return rows.length === 0;
    }
    const userRepo = this.dataSource.getRepository(User);
    const existing = await userRepo.findOne({ where: { nickname } });
    return !existing;
  }

  // ─────────────────────────────────────
  // 내 정보 조회
  // ─────────────────────────────────────

  async getMe(userId: string) {
    const userRepo = this.dataSource.getRepository(User);

    const user = await userRepo.findOne({
      where: { id: userId },
      relations: { sportsProfiles: true },
    });

    if (!user) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }

    // 활성 스포츠 프로필만 필터링
    const activeSportsProfiles = user.sportsProfiles
      .filter((p) => p.isActive)
      .map((p) => {
        const isPlacement = p.isPlacement ?? true;
        const placementGamesRemaining = Math.max(0, 5 - (p.gamesPlayed ?? 0));
        // displayScore: 사용자에게 보이는 점수 (glickoRating + activityBonus)
        // 배치 게임 중에는 비공개. glickoRating은 내부 MMR이므로 API에서 노출하지 않음
        const visibleScore = isPlacement ? null : (p.displayScore ?? p.currentScore);
        return {
          id: p.id,
          sportType: p.sportType,
          displayName: p.displayName,
          currentScore: visibleScore,
          displayScore: visibleScore,
          tier: isPlacement ? null : p.tier,
          tierInfo: isPlacement ? null : getTierInfo(p.displayScore ?? p.currentScore),
          gHandicap: p.gHandicap,
          gamesPlayed: p.gamesPlayed,
          wins: p.wins,
          losses: p.losses,
          draws: p.draws,
          isVerified: p.isVerified,
          winStreak: p.winStreak,
          noShowCount: p.noShowCount,
          matchBanUntil: p.matchBanUntil,
          isPlacement,
          placementGamesRemaining,
        };
      });

    // 위치 정보 조회 (raw SQL for PostGIS)
    const locationRows = await this.dataSource.query<
      Array<{
        homeAddress: string | null;
        matchRadiusKm: number;
        homePointLat: number | null;
        homePointLng: number | null;
      }>
    >(
      `SELECT
        home_address AS "homeAddress",
        match_radius_km AS "matchRadiusKm",
        ST_Y(home_point::geography::geometry) AS "homePointLat",
        ST_X(home_point::geography::geometry) AS "homePointLng"
      FROM user_locations
      WHERE user_id = $1::uuid
      LIMIT 1`,
      [userId],
    );

    const location = locationRows[0] ?? null;

    return {
      id: user.id,
      email: user.email,
      nickname: user.nickname,
      profileImageUrl: user.profileImageUrl,
      gender: user.gender ?? null,
      birthDate: user.birthDate ?? null,
      realName: user.realName ?? null,
      phoneNumber: user.phoneNumber ?? null,
      status: user.status,
      // DI(중복식별자) 없으면 KCP 본인인증 미통과 — is_verified 컬럼이 잘못 true 라도 false 로 응답.
      // (DB 정합성 사고로 di=null && is_verified=true 인 user 가 본인인증 화면을 건너뛰는 것 방지)
      isVerified: ((user as any).isVerified ?? false) && !!user.di,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      preferredSportType: user.preferredSportType,
      // 가입 온보딩 진행 단계 (0=시작전 ~ 4=완료) — 앱이 재시작 시 이 값으로 이어갈 단계 결정
      setupStep: user.setupStep ?? 0,
      sportsProfiles: activeSportsProfiles,
      location: location
        ? {
            homeAddress: location.homeAddress,
            matchRadiusKm: location.matchRadiusKm,
            homePoint: location.homePointLat != null
              ? { lat: location.homePointLat, lng: location.homePointLng }
              : null,
          }
        : null,
    };
  }

  // ─────────────────────────────────────
  // 내 정보 수정
  // ─────────────────────────────────────

  async updateMe(userId: string, dto: UpdateUserDto) {
    const userRepo = this.dataSource.getRepository(User);

    // 닉네임 중복 확인
    if (dto.nickname) {
      const existing = await this.dataSource.query<Array<{ id: string }>>(
        `SELECT id FROM users WHERE nickname = $1 AND id != $2 LIMIT 1`,
        [dto.nickname, userId],
      );
      if (existing.length > 0) {
        throw AppError.conflict(ErrorCode.USER_NICKNAME_TAKEN);
      }
    }

    await userRepo.update(userId, {
      ...(dto.nickname && { nickname: dto.nickname }),
      ...(dto.profileImageUrl && { profileImageUrl: dto.profileImageUrl }),
      ...(dto.gender && { gender: dto.gender }),
      ...(dto.birthDate && { birthDate: new Date(dto.birthDate) }),
      ...(dto.preferredSportType !== undefined && { preferredSportType: dto.preferredSportType }),
    });

    // 선호 종목을 변경하면 그 종목으로 곧바로 매칭(특히 자동매칭)이 돌 수 있도록,
    // 해당 종목의 활성 프로필이 없으면 기본 점수·배치 단계로 자동 생성한다.
    // (자동매칭 후보 SQL 은 preferred_sport_type 과 같은 종목의 활성 프로필이 있어야 후보로 잡는다)
    if (
      dto.preferredSportType &&
      Object.values(SportType).includes(dto.preferredSportType as SportType)
    ) {
      const profileRepo = this.dataSource.getRepository(SportsProfile);
      const exists = await profileRepo.findOne({
        where: { userId, sportType: dto.preferredSportType as SportType, isActive: true },
      });
      if (!exists) {
        const u = await userRepo.findOne({ where: { id: userId } });
        try {
          await new ProfilesService(this.dataSource).createProfile(userId, {
            sportType: dto.preferredSportType as SportType,
            displayName: u?.nickname ?? undefined,
          });
        } catch (err) {
          console.error(
            '[updateMe] 선호 종목 프로필 자동 생성 실패:',
            err instanceof Error ? err.message : err,
          );
        }
      }
    }

    const updated = await userRepo.findOne({
      where: { id: userId },
      relations: { sportsProfiles: true },
    });

    return updated;
  }

  // ─────────────────────────────────────
  // 가입 온보딩 단계 저장 (후퇴 방지 — 더 높은 단계만 반영)
  // ─────────────────────────────────────

  async updateSetupStep(userId: string, step: number) {
    const userRepo = this.dataSource.getRepository(User);
    const user = await userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }

    const next = Math.max(user.setupStep ?? 0, step);
    if (next !== user.setupStep) {
      await userRepo.update(userId, { setupStep: next });
    }
    return { setupStep: next };
  }

  // ─────────────────────────────────────
  // 활동 지역 설정
  // ─────────────────────────────────────

  async updateLocation(userId: string, dto: UpdateLocationDto) {
    await updateUserHomeLocation(
      userId,
      dto.latitude,
      dto.longitude,
      dto.address,
      dto.matchRadiusKm,
    );

    return {
      latitude: dto.latitude,
      longitude: dto.longitude,
      address: dto.address,
      matchRadiusKm: dto.matchRadiusKm,
    };
  }

  // ─────────────────────────────────────
  // 타 사용자 프로필 조회 (공개 정보)
  // ─────────────────────────────────────

  async getUsersByIds(ids: string[]) {
    if (ids.length === 0) return [];

    const userRepo = this.dataSource.getRepository(User);
    const users = await userRepo
      .createQueryBuilder('user')
      .where('user.id IN (:...ids)', { ids })
      .andWhere('user.status = :status', { status: UserStatus.ACTIVE })
      .select([
        'user.id',
        'user.nickname',
        'user.profileImageUrl',
        'user.status',
        'user.createdAt',
      ])
      .getMany();

    return users.map((u) => ({
      id: u.id,
      nickname: u.nickname,
      profileImageUrl: u.profileImageUrl,
      status: u.status,
      createdAt: u.createdAt,
    }));
  }

  async getUserProfile(targetUserId: string, requestUserId?: string) {
    const userRepo = this.dataSource.getRepository(User);

    const user = await userRepo.findOne({
      where: { id: targetUserId },
      relations: { sportsProfiles: true },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }

    // 활성 스포츠 프로필만 필터링
    const activeSportsProfiles = user.sportsProfiles
      .filter((p) => p.isActive)
      .map((p) => {
        const isPlacement = p.isPlacement ?? true;
        const placementGamesRemaining = Math.max(0, 5 - (p.gamesPlayed ?? 0));
        // displayScore: 사용자에게 보이는 점수 (glickoRating + activityBonus)
        // 배치 게임 중에는 비공개. glickoRating은 내부 MMR이므로 API에서 노출하지 않음
        const visibleScore = isPlacement ? null : (p.displayScore ?? p.currentScore);
        return {
          id: p.id,
          sportType: p.sportType,
          displayName: p.displayName,
          currentScore: visibleScore,
          displayScore: visibleScore,
          tier: isPlacement ? null : p.tier,
          tierInfo: isPlacement ? null : getTierInfo(p.displayScore ?? p.currentScore),
          gHandicap: p.gHandicap,
          gamesPlayed: p.gamesPlayed,
          wins: p.wins,
          losses: p.losses,
          draws: p.draws,
          isVerified: p.isVerified,
          isPlacement,
          placementGamesRemaining,
        };
      });

    // 최근 경기 기록 (최대 5건) — 중첩 관계 조건을 QueryBuilder로 처리
    const gameRepo = this.dataSource.getRepository(Game);
    const recentGames = await gameRepo
      .createQueryBuilder('game')
      .leftJoinAndSelect('game.match', 'match')
      .leftJoinAndSelect('match.requesterProfile', 'requesterProfile')
      .leftJoinAndSelect('requesterProfile.user', 'requesterUser')
      .leftJoinAndSelect('match.opponentProfile', 'opponentProfile')
      .leftJoinAndSelect('opponentProfile.user', 'opponentUser')
      .where('game.resultStatus = :status', { status: 'VERIFIED' })
      .andWhere(
        '(requesterProfile.userId = :userId OR opponentProfile.userId = :userId)',
        { userId: targetUserId },
      )
      .orderBy('game.verifiedAt', 'DESC')
      .take(5)
      .getMany();

    // requesterUser/opponentUser의 select 필드를 응답에서 제한
    const formattedRecentGames = recentGames.map((game) => ({
      ...game,
      match: game.match
        ? {
            ...game.match,
            requesterProfile: game.match.requesterProfile
              ? {
                  ...game.match.requesterProfile,
                  user: game.match.requesterProfile.user
                    ? {
                        nickname: game.match.requesterProfile.user.nickname,
                        profileImageUrl: game.match.requesterProfile.user.profileImageUrl,
                      }
                    : undefined,
                }
              : undefined,
            opponentProfile: game.match.opponentProfile
              ? {
                  ...game.match.opponentProfile,
                  user: game.match.opponentProfile.user
                    ? {
                        nickname: game.match.opponentProfile.user.nickname,
                        profileImageUrl: game.match.opponentProfile.user.profileImageUrl,
                      }
                    : undefined,
                }
              : undefined,
          }
        : undefined,
    }));

    return {
      id: user.id,
      nickname: user.nickname,
      profileImageUrl: user.profileImageUrl,
      status: user.status,
      createdAt: user.createdAt,
      sportsProfiles: activeSportsProfiles,
      recentGames: formattedRecentGames,
    };
  }

  // ─────────────────────────────────────
  // 회원 탈퇴
  // ─────────────────────────────────────

  async deleteMe(userId: string): Promise<void> {
    const userRepo = this.dataSource.getRepository(User);

    // 닉네임 마스킹 전에 원본 닉네임 보관 → 텔레그램 알림용
    const before = await userRepo.findOne({ where: { id: userId } });

    await this.dataSource.transaction(async (manager) => {
      // 1. 회원 탈퇴 처리
      await manager.getRepository(User).update(userId, {
        status: UserStatus.WITHDRAWN,
        email: null,
        phoneNumber: null,
        nickname: `탈퇴회원_${Date.now()}`,
      });

      // 2. 진행 중인 match_requests 취소 (requester_id 직접 참조)
      await manager.getRepository(MatchRequest).update(
        { requesterId: userId, status: MatchRequestStatus.WAITING },
        { status: MatchRequestStatus.CANCELLED },
      );

      // 3. 진행 중인 matches 취소 (sports_profile을 통한 참조)
      //    - 서브쿼리로 해당 user의 sports_profile id 목록을 조회해 한 번에 update
      await manager.query(
        `UPDATE matches
           SET status = $1, cancel_reason = '탈퇴회원 자동 정리', updated_at = NOW()
         WHERE status IN ($2, $3, $4)
           AND (
             requester_profile_id IN (SELECT id FROM sports_profiles WHERE user_id = $5::uuid)
             OR
             opponent_profile_id  IN (SELECT id FROM sports_profiles WHERE user_id = $5::uuid)
           )`,
        [
          MatchStatus.CANCELLED,
          MatchStatus.PENDING_ACCEPT,
          MatchStatus.CHAT,
          MatchStatus.CONFIRMED,
          userId,
        ],
      );
    });

    // 4. 팀 정리 — 소속 팀 전부 탈퇴 처리 (주장 승계·마지막 멤버 시 해산은 leaveTeam이 수행)
    //    본 트랜잭션과 분리 실행: 팀 한 곳의 실패가 탈퇴 자체를 막지 않도록 개별 격리
    const teamsService = new TeamsService();
    const memberships: Array<{ team_id: string }> = await this.dataSource.query(
      `SELECT tm.team_id FROM team_members tm JOIN teams t ON t.id = tm.team_id
        WHERE tm.user_id = $1::uuid AND tm.status = 'ACTIVE' AND t.status = 'ACTIVE'::"TeamStatus"`,
      [userId],
    );
    for (const m of memberships) {
      try {
        await teamsService.leaveTeam(userId, m.team_id);
      } catch (e) {
        console.error(
          `[Users] 탈퇴 팀 정리 실패 (team=${m.team_id}):`,
          e instanceof Error ? e.message : e,
        );
      }
    }

    // 5. 받은 PENDING 팀 초대 만료 처리
    await this.dataSource.query(
      `UPDATE team_invites SET status = 'EXPIRED'::"TeamInviteStatus", responded_at = NOW()
        WHERE invitee_user_id = $1::uuid AND status = 'PENDING'::"TeamInviteStatus"`,
      [userId],
    );

    void sendAdminAlert(
      `👋 <b>회원 탈퇴</b>\n` +
        `• 닉네임: ${escapeHtml(before?.nickname ?? '-')}\n` +
        `• ID: <code>${escapeHtml(userId)}</code>`,
    );
  }
}
