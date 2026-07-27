import { In, type EntityManager } from 'typeorm';
import type { Server as SocketServer } from 'socket.io';
import { AppDataSource } from '../../config/database.js';
import {
  Team,
  TeamMember,
  TeamMatchRequest,
  TeamMatch,
  TeamInvite,
  TeamChatRoom,
  TeamChatRoomMember,
  TeamChatMessage,
  TeamPost,
  TeamPostComment,
  User,
} from '../../entities/index.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { wktPoint } from '../../shared/utils/geo.js';
import type { INotificationService, NotificationType } from '../../shared/types/index.js';
import type {
  CreateTeamDto,
  UpdateTeamDto,
  ChangeRoleDto,
  CreateTeamMatchRequestDto,
  SubmitTeamResultDto,
  CreateTeamPostDto,
  UpdateTeamPostDto,
  CreateTeamPostCommentDto,
  SearchTeamsQuery,
  NearbyTeamsQuery,
  ListTeamPostsQuery,
  GetTeamMessagesQuery,
} from './teams.schema.js';

// ─────────────────────────────────────
// 내부 헬퍼
// ─────────────────────────────────────

function generateSlug(name: string): string {
  // 한글을 포함한 팀명을 slug로 변환
  // 영문+숫자는 소문자로, 그 외는 그대로 + 타임스탬프 suffix
  const base = name
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9가-힣-]/g, '')
    .slice(0, 30);
  const suffix = Date.now().toString(36).slice(-6);
  return `${base}-${suffix}`;
}

// 2:2 팀 매칭 비허용 종목 (docs/team-2v2-design.md §4.7)
const TEAM_DISALLOWED_SPORTS: string[] = ['ROCK_PAPER_SCISSORS', 'ARM_WRESTLING'];

export class TeamsService {
  constructor(
    private readonly notificationService?: INotificationService,
    private readonly io?: SocketServer,
  ) {}

  // ─────────────────────────────────────
  // 팀 생성
  // ─────────────────────────────────────

  async createTeam(userId: string, dto: CreateTeamDto) {
    if (TEAM_DISALLOWED_SPORTS.includes(dto.sportType)) {
      throw AppError.badRequest(ErrorCode.TEAM_SPORT_NOT_ALLOWED);
    }
    // 종목당 1팀 제한
    await this.assertNotInSameSportTeam(userId, dto.sportType);

    const slug = generateSlug(dto.name);

    // 트랜잭션: 팀 생성 + 생성자를 CAPTAIN으로 등록
    const result = await AppDataSource.transaction(async (manager) => {
      // 유저 단위 직렬화 — 동시 생성/가입/초대수락의 종목당 1팀 레이스 방지
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [
        `team-membership:${userId}`,
      ]);
      const inSport = await manager.query(
        `SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
          WHERE tm.user_id = $1::uuid AND tm.status = 'ACTIVE'
            AND t.status = 'ACTIVE'::"TeamStatus" AND t.sport_type = $2::"SportType" LIMIT 1`,
        [userId, dto.sportType],
      );
      if (inSport.length > 0) {
        throw AppError.conflict(ErrorCode.TEAM_ALREADY_IN_SPORT_TEAM);
      }

      let teamId: string;

      if (dto.latitude !== undefined && dto.longitude !== undefined) {
        // homePoint는 PostGIS raw SQL로 처리
        const pointWkt = wktPoint(dto.latitude, dto.longitude);
        const rows = await manager.query<Array<{ id: string }>>(
          `INSERT INTO teams (
            name, slug, sport_type, logo_url, description,
            home_pin_id, home_point, activity_region,
            min_members, max_members, current_members, is_recruiting, status
          ) VALUES (
            $1, $2, $3::"SportType", $4, $5,
            $6::uuid, ST_GeogFromText($7), $8,
            $9, $10, 1, TRUE, 'ACTIVE'::"TeamStatus"
          )
          RETURNING id`,
          [
            dto.name,
            slug,
            dto.sportType,
            dto.logoUrl ?? null,
            dto.description ?? null,
            dto.homePinId ?? null,
            pointWkt,
            dto.activityRegion ?? null,
            dto.minMembers,
            dto.maxMembers,
          ],
        );
        teamId = rows[0].id;
      } else {
        const teamRepo = manager.getRepository(Team);
        const team = teamRepo.create({
          name: dto.name,
          slug,
          sportType: dto.sportType as any,
          logoUrl: dto.logoUrl ?? null,
          description: dto.description ?? null,
          homePinId: dto.homePinId ?? null,
          activityRegion: dto.activityRegion ?? null,
          minMembers: dto.minMembers,
          maxMembers: dto.maxMembers,
          currentMembers: 1,
        });
        const saved = await teamRepo.save(team);
        teamId = saved.id;
      }

      // 생성자를 CAPTAIN으로 등록
      const memberRepo = manager.getRepository(TeamMember);
      const member = memberRepo.create({
        teamId,
        userId,
        role: 'CAPTAIN' as any,
        status: 'ACTIVE' as any,
        joinedAt: new Date(),
      });
      await memberRepo.save(member);

      // 팀 상시 채팅방 개설 + 캡틴 입장
      await this.ensureInternalRoomMember(manager, teamId, userId);

      const teamRepo = manager.getRepository(Team);
      return teamRepo.findOne({ where: { id: teamId } });
    });

    return result;
  }

  // ─────────────────────────────────────
  // 팀 상세 조회
  // ─────────────────────────────────────

  async getTeam(teamId: string) {
    const teamRepo = AppDataSource.getRepository(Team);
    const team = await teamRepo.findOne({ where: { id: teamId } });

    if (!team) {
      throw AppError.notFound(ErrorCode.TEAM_NOT_FOUND);
    }

    if (team.status === 'DISBANDED' as any) {
      throw AppError.badRequest(ErrorCode.TEAM_DISBANDED);
    }

    // 활성 멤버 조회 (role + joinedAt 정렬)
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const members = await memberRepo
      .createQueryBuilder('member')
      .leftJoinAndSelect('member.user', 'user')
      .where('member.teamId = :teamId', { teamId })
      .andWhere('member.status = :status', { status: 'ACTIVE' })
      .orderBy("CASE member.role WHEN 'CAPTAIN' THEN 0 WHEN 'VICE_CAPTAIN' THEN 1 ELSE 2 END", 'ASC')
      .addOrderBy('member.joinedAt', 'ASC')
      .getMany();

    return { ...team, members };
  }

  // ─────────────────────────────────────
  // 팀 수정 (CAPTAIN만)
  // ─────────────────────────────────────

  async updateTeam(userId: string, teamId: string, dto: UpdateTeamDto) {
    await this.assertCaptain(userId, teamId);

    // homePoint 업데이트가 필요한 경우 raw SQL
    if (dto.latitude !== undefined && dto.longitude !== undefined) {
      const pointWkt = wktPoint(dto.latitude, dto.longitude);
      await AppDataSource.query(
        `UPDATE teams SET home_point = ST_GeogFromText($1), updated_at = NOW() WHERE id = $2::uuid`,
        [pointWkt, teamId],
      );
    }

    const updateData: Partial<Team> = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.logoUrl !== undefined) updateData.logoUrl = dto.logoUrl ?? null;
    if (dto.description !== undefined) updateData.description = dto.description ?? null;
    if (dto.homePinId !== undefined) updateData.homePinId = dto.homePinId ?? null;
    if (dto.activityRegion !== undefined) updateData.activityRegion = dto.activityRegion ?? null;
    if (dto.minMembers !== undefined) updateData.minMembers = dto.minMembers;
    if (dto.maxMembers !== undefined) updateData.maxMembers = dto.maxMembers;
    if (dto.isRecruiting !== undefined) updateData.isRecruiting = dto.isRecruiting;

    const teamRepo = AppDataSource.getRepository(Team);
    await teamRepo.update(teamId, updateData);

    return teamRepo.findOne({ where: { id: teamId } });
  }

  // ─────────────────────────────────────
  // 팀 해산 (CAPTAIN만)
  // ─────────────────────────────────────

  async disbandTeam(userId: string, teamId: string) {
    await this.assertCaptain(userId, teamId);

    // 해산 시 진행 중 신청/매치 정리 (docs/team-2v2-design.md §7-4)
    const cancelledMatches = await AppDataSource.transaction(async (manager) => {
      await manager.getRepository(Team).update(teamId, { status: 'DISBANDED' as any, isRecruiting: false });

      await manager.getRepository(TeamMatchRequest).update(
        { requesterTeamId: teamId, status: 'WAITING' as any },
        { status: 'CANCELLED' as any },
      );

      const matchRepo = manager.getRepository(TeamMatch);
      const active = await matchRepo
        .createQueryBuilder('m')
        .where('(m.homeTeamId = :teamId OR m.awayTeamId = :teamId)', { teamId })
        .andWhere("m.status IN ('CHAT', 'CONFIRMED')")
        .getMany();
      if (active.length > 0) {
        await matchRepo.update(active.map((m) => m.id), { status: 'CANCELLED' as any });
      }

      await manager.getRepository(TeamChatRoom).update(
        { teamId, roomType: 'TEAM_INTERNAL' as any },
        { status: 'ARCHIVED' as any },
      );

      return active;
    });

    // 상대 팀에 매치 취소 알림
    for (const m of cancelledMatches) {
      const otherTeamId = m.homeTeamId === teamId ? m.awayTeamId : m.homeTeamId;
      await this.notifyTeamMembers(
        otherTeamId,
        'TEAM_MATCH_CANCELLED',
        '팀 매치가 취소되었어요',
        '상대 팀이 해산되어 매치가 취소되었습니다.',
        { teamMatchId: m.id, deepLink: `/team-matches/${m.id}` },
      );
    }
  }

  // ─────────────────────────────────────
  // 팀 검색
  // ─────────────────────────────────────

  async searchTeams(query: SearchTeamsQuery) {
    const { q, sportType, cursor, limit } = query;

    const teamRepo = AppDataSource.getRepository(Team);
    const qb = teamRepo
      .createQueryBuilder('team')
      .select([
        'team.id',
        'team.name',
        'team.slug',
        'team.sportType',
        'team.logoUrl',
        'team.activityRegion',
        'team.currentMembers',
        'team.maxMembers',
        'team.wins',
        'team.losses',
        'team.draws',
        'team.teamScore',
        'team.isRecruiting',
        'team.status',
        'team.createdAt',
      ])
      .where('team.status = :status', { status: 'ACTIVE' });

    if (q) {
      qb.andWhere(
        '(team.name ILIKE :q OR team.activityRegion ILIKE :q)',
        { q: `%${q}%` },
      );
    }
    if (sportType) {
      qb.andWhere('team.sportType = :sportType', { sportType });
    }
    if (cursor) {
      qb.andWhere('team.createdAt < :cursor', { cursor: new Date(cursor) });
    }

    const teams = await qb
      .orderBy('team.createdAt', 'DESC')
      .take(limit + 1)
      .getMany();

    const hasMore = teams.length > limit;
    const items = hasMore ? teams.slice(0, limit) : teams;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    return { items, nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // 주변 팀 조회 (PostGIS)
  // ─────────────────────────────────────

  async getNearbyTeams(query: NearbyTeamsQuery) {
    const { lat, lng, radiusKm, sportType } = query;
    const pointWkt = wktPoint(lat, lng);
    const radiusMeters = radiusKm * 1000;

    type NearbyTeamRow = {
      id: string;
      name: string;
      slug: string;
      sport_type: string;
      logo_url: string | null;
      activity_region: string | null;
      current_members: number;
      max_members: number;
      wins: number;
      losses: number;
      draws: number;
      team_score: number;
      is_recruiting: boolean;
      created_at: Date;
      distance_meters: number;
    };

    let queryStr: string;
    let queryParams: (string | number)[];

    if (sportType) {
      queryStr = `SELECT
        id,
        name,
        slug,
        sport_type,
        logo_url,
        activity_region,
        current_members,
        max_members,
        wins,
        losses,
        draws,
        team_score,
        is_recruiting,
        created_at,
        ST_Distance(home_point, ST_GeogFromText($1)) AS distance_meters
      FROM teams
      WHERE status = 'ACTIVE'::"TeamStatus"
        AND home_point IS NOT NULL
        AND ST_DWithin(home_point, ST_GeogFromText($1), $2)
        AND sport_type = $3::"SportType"
      ORDER BY distance_meters ASC
      LIMIT 50`;
      queryParams = [pointWkt, radiusMeters, sportType];
    } else {
      queryStr = `SELECT
        id,
        name,
        slug,
        sport_type,
        logo_url,
        activity_region,
        current_members,
        max_members,
        wins,
        losses,
        draws,
        team_score,
        is_recruiting,
        created_at,
        ST_Distance(home_point, ST_GeogFromText($1)) AS distance_meters
      FROM teams
      WHERE status = 'ACTIVE'::"TeamStatus"
        AND home_point IS NOT NULL
        AND ST_DWithin(home_point, ST_GeogFromText($1), $2)
      ORDER BY distance_meters ASC
      LIMIT 50`;
      queryParams = [pointWkt, radiusMeters];
    }

    const rows = await AppDataSource.query<NearbyTeamRow[]>(queryStr, queryParams);

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      sportType: r.sport_type,
      logoUrl: r.logo_url,
      activityRegion: r.activity_region,
      currentMembers: r.current_members,
      maxMembers: r.max_members,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
      teamScore: r.team_score,
      isRecruiting: r.is_recruiting,
      createdAt: r.created_at,
      distanceMeters: r.distance_meters,
    }));
  }

  // ─────────────────────────────────────
  // 내 팀 목록 (내가 ACTIVE 멤버인 팀)
  // ─────────────────────────────────────

  async getMyTeams(userId: string) {
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const memberships = await memberRepo
      .createQueryBuilder('member')
      .leftJoinAndSelect('member.team', 'team')
      .where('member.userId = :userId', { userId })
      .andWhere("member.status = 'ACTIVE'")
      .andWhere("team.status != 'DISBANDED'")
      .orderBy('member.joinedAt', 'ASC')
      .getMany();

    return memberships.map((m) => ({ ...m.team, myRole: m.role }));
  }

  // ─────────────────────────────────────
  // 팀원 목록 조회
  // ─────────────────────────────────────

  async getTeamMembers(teamId: string) {
    await this.assertTeamExists(teamId);

    const memberRepo = AppDataSource.getRepository(TeamMember);
    return memberRepo.find({
      where: { teamId, status: 'ACTIVE' as any },
      relations: ['user'],
      order: { role: 'ASC', joinedAt: 'ASC' },
    });
  }

  // ─────────────────────────────────────
  // 팀 가입 신청
  // ─────────────────────────────────────

  async joinTeam(userId: string, teamId: string) {
    const team = await this.assertTeamExists(teamId);

    if (team.status === 'DISBANDED' as any) {
      throw AppError.badRequest(ErrorCode.TEAM_DISBANDED);
    }

    if (!team.isRecruiting) {
      throw AppError.badRequest(ErrorCode.TEAM_FULL, '현재 팀원을 모집하고 있지 않습니다.');
    }

    if (team.currentMembers >= team.maxMembers) {
      throw AppError.badRequest(ErrorCode.TEAM_FULL);
    }

    // 이미 멤버인지 확인 (BANNED 포함)
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const existing = await memberRepo.findOne({
      where: { teamId, userId },
    });

    if (existing) {
      if (existing.status === 'BANNED' as any) {
        throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER, '팀에서 추방된 사용자입니다.');
      }
      if (existing.status === 'ACTIVE' as any) {
        throw AppError.conflict(ErrorCode.TEAM_ALREADY_MEMBER);
      }
      // INACTIVE(탈퇴 이력)는 아래에서 재가입 처리
    }

    // 종목당 1팀 제한
    await this.assertNotInSameSportTeam(userId, team.sportType as any);

    const member = await AppDataSource.transaction(async (manager) => {
      // 유저 단위 직렬화 + 팀 행 잠금 — 정원/종목당1팀 check-then-act 레이스 방지
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [
        `team-membership:${userId}`,
      ]);
      const lockedRows = await manager.query(
        `SELECT status, is_recruiting, current_members, max_members, sport_type
           FROM teams WHERE id = $1::uuid FOR UPDATE`,
        [teamId],
      );
      const locked = lockedRows[0];
      if (!locked || locked.status !== 'ACTIVE') {
        throw AppError.badRequest(ErrorCode.TEAM_DISBANDED);
      }
      if (!locked.is_recruiting) {
        throw AppError.badRequest(ErrorCode.TEAM_FULL, '현재 팀원을 모집하고 있지 않습니다.');
      }
      if (locked.current_members >= locked.max_members) {
        throw AppError.badRequest(ErrorCode.TEAM_FULL);
      }
      const inSport = await manager.query(
        `SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
          WHERE tm.user_id = $1::uuid AND tm.status = 'ACTIVE'
            AND t.status = 'ACTIVE'::"TeamStatus" AND t.sport_type = $2::"SportType" LIMIT 1`,
        [userId, locked.sport_type],
      );
      if (inSport.length > 0) {
        throw AppError.conflict(ErrorCode.TEAM_ALREADY_IN_SPORT_TEAM);
      }

      const mRepo = manager.getRepository(TeamMember);
      let memberId: string;
      if (existing) {
        // 재가입: INACTIVE 행만 전환 — 동시 재가입의 카운트 이중 증가 방지
        const res = await mRepo.update(
          { teamId, userId, status: 'INACTIVE' as any },
          { status: 'ACTIVE' as any, role: 'MEMBER' as any, joinedAt: new Date() },
        );
        if (!res.affected) {
          throw AppError.conflict(ErrorCode.TEAM_ALREADY_MEMBER);
        }
        memberId = existing.id;
      } else {
        const m = mRepo.create({
          teamId,
          userId,
          role: 'MEMBER' as any,
          status: 'ACTIVE' as any,
          joinedAt: new Date(),
        });
        await mRepo.save(m);
        memberId = m.id;
      }

      await manager.getRepository(Team).update(teamId, {
        currentMembers: () => 'current_members + 1',
      } as any);

      // 팀 상시 채팅방 입장
      await this.ensureInternalRoomMember(manager, teamId, userId);

      return mRepo.findOne({
        where: { id: memberId },
        relations: ['user'],
      });
    });

    return member;
  }

  // ─────────────────────────────────────
  // 팀원 추방 (CAPTAIN만)
  // ─────────────────────────────────────

  async kickMember(captainUserId: string, teamId: string, targetUserId: string) {
    await this.assertCaptain(captainUserId, teamId);

    if (captainUserId === targetUserId) {
      throw AppError.badRequest(ErrorCode.TEAM_NOT_CAPTAIN, '자기 자신을 추방할 수 없습니다. 탈퇴 API를 사용해 주세요.');
    }

    const memberRepo = AppDataSource.getRepository(TeamMember);
    const targetMember = await memberRepo.findOne({
      where: { teamId, userId: targetUserId },
    });

    if (!targetMember || targetMember.status !== 'ACTIVE' as any) {
      throw AppError.notFound(ErrorCode.TEAM_NOT_MEMBER, '해당 팀원을 찾을 수 없습니다.');
    }

    const evictRoomIds = await AppDataSource.transaction(async (manager) => {
      // ACTIVE 행만 전환 — 추방 더블탭/탈퇴 경합의 카운트 이중 감소 방지
      const res = await manager.getRepository(TeamMember).update(
        { teamId, userId: targetUserId, status: 'ACTIVE' as any },
        { status: 'BANNED' as any },
      );
      if (!res.affected) {
        throw AppError.notFound(ErrorCode.TEAM_NOT_MEMBER, '해당 팀원을 찾을 수 없습니다.');
      }

      await manager.getRepository(Team).update(teamId, {
        currentMembers: () => 'current_members - 1',
      } as any);

      // 팀 채팅방(상시/매치)에서 제거 — 소켓 축출용으로 방 id 수집
      const roomRows: Array<{ team_chat_room_id: string }> = await manager.query(
        `SELECT team_chat_room_id FROM team_chat_room_members WHERE team_id = $1::uuid AND user_id = $2::uuid`,
        [teamId, targetUserId],
      );
      await manager.getRepository(TeamChatRoomMember).delete({ teamId, userId: targetUserId });
      return roomRows.map((r) => r.team_chat_room_id);
    });

    // 살아있는 소켓을 팀 채팅룸에서 축출 (추방 후 실시간 수신 차단)
    this.evictFromTeamRooms(targetUserId, evictRoomIds);
  }

  // ─────────────────────────────────────
  // 역할 변경 (CAPTAIN만)
  // ─────────────────────────────────────

  async changeRole(captainUserId: string, teamId: string, targetUserId: string, dto: ChangeRoleDto) {
    await this.assertCaptain(captainUserId, teamId);

    if (captainUserId === targetUserId) {
      throw AppError.badRequest(
        ErrorCode.TEAM_NOT_CAPTAIN,
        '방장은 자기 자신의 역할을 변경할 수 없습니다. 다른 멤버를 CAPTAIN으로 지정하여 방장을 양도해 주세요.',
      );
    }

    const memberRepo = AppDataSource.getRepository(TeamMember);
    const targetMember = await memberRepo.findOne({
      where: { teamId, userId: targetUserId },
    });

    if (!targetMember || targetMember.status !== 'ACTIVE' as any) {
      throw AppError.notFound(ErrorCode.TEAM_NOT_MEMBER, '해당 팀원을 찾을 수 없습니다.');
    }

    // CAPTAIN 양도: 기존 CAPTAIN → MEMBER, 대상 → CAPTAIN (트랜잭션)
    if (dto.role === 'CAPTAIN' as any) {
      await AppDataSource.transaction(async (manager) => {
        const mRepo = manager.getRepository(TeamMember);
        // 기존 CAPTAIN을 MEMBER로 변경
        await mRepo.update({ teamId, userId: captainUserId }, { role: 'MEMBER' as any });
        // 대상을 CAPTAIN으로 변경
        await mRepo.update({ teamId, userId: targetUserId }, { role: 'CAPTAIN' as any });
      });
    } else {
      // VICE_CAPTAIN 임명/해임 또는 MEMBER로 강등
      await memberRepo.update({ teamId, userId: targetUserId }, { role: dto.role as any });
    }
  }

  // ─────────────────────────────────────
  // 팀 탈퇴
  // ─────────────────────────────────────

  async leaveTeam(userId: string, teamId: string) {
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const member = await memberRepo.findOne({ where: { teamId, userId } });

    if (!member || member.status !== 'ACTIVE' as any) {
      throw AppError.notFound(ErrorCode.TEAM_NOT_MEMBER);
    }

    const evictRoomIds = await AppDataSource.transaction(async (manager) => {
      const mRepo = manager.getRepository(TeamMember);
      // ACTIVE 행만 전환 — 탈퇴 더블탭/추방 경합의 카운트 이중 감소 방지
      const res = await mRepo.update(
        { teamId, userId, status: 'ACTIVE' as any },
        { status: 'INACTIVE' as any },
      );
      if (!res.affected) {
        throw AppError.notFound(ErrorCode.TEAM_NOT_MEMBER);
      }

      await manager.getRepository(Team).update(teamId, {
        currentMembers: () => 'current_members - 1',
      } as any);

      // 팀 채팅방(상시/매치)에서 제거 — 소켓 축출용으로 방 id 수집
      const roomRows: Array<{ team_chat_room_id: string }> = await manager.query(
        `SELECT team_chat_room_id FROM team_chat_room_members WHERE team_id = $1::uuid AND user_id = $2::uuid`,
        [teamId, userId],
      );
      await manager.getRepository(TeamChatRoomMember).delete({ teamId, userId });

      // 주장 탈퇴 → 승계: 부주장 우선, 없으면 최선참. 남은 멤버 없으면 해산 (설계 §7-5)
      if (member.role === 'CAPTAIN' as any) {
        const heirs: Array<{ user_id: string }> = await manager.query(
          `SELECT user_id FROM team_members
            WHERE team_id = $1::uuid AND status = 'ACTIVE'
            ORDER BY CASE role WHEN 'VICE_CAPTAIN' THEN 0 ELSE 1 END, joined_at ASC
            LIMIT 1`,
          [teamId],
        );
        if (heirs.length > 0) {
          await mRepo.update({ teamId, userId: heirs[0].user_id }, { role: 'CAPTAIN' as any });
        } else {
          await manager.getRepository(Team).update(teamId, {
            status: 'DISBANDED' as any,
            isRecruiting: false,
          });
        }
      }

      return roomRows.map((r) => r.team_chat_room_id);
    });

    this.evictFromTeamRooms(userId, evictRoomIds);
  }

  // ─────────────────────────────────────
  // 팀 매칭 요청 생성 (CAPTAIN 또는 VICE_CAPTAIN만)
  // ─────────────────────────────────────

  async createTeamMatchRequest(userId: string, teamId: string, dto: CreateTeamMatchRequestDto) {
    await this.assertCaptainOrViceCaptain(userId, teamId);

    const team = await this.assertTeamExists(teamId);

    if (team.status !== 'ACTIVE' as any) {
      throw AppError.badRequest(ErrorCode.TEAM_DISBANDED);
    }
    if (TEAM_DISALLOWED_SPORTS.includes(team.sportType as any)) {
      throw AppError.badRequest(ErrorCode.TEAM_SPORT_NOT_ALLOWED);
    }
    if (team.currentMembers < 2) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '팀 매치 신청에는 팀원이 2명 이상 필요합니다.');
    }

    const expiresAt = dto.desiredDate
      ? new Date(`${dto.desiredDate}T23:59:59Z`)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    let requestId: string;

    if (dto.latitude !== undefined && dto.longitude !== undefined) {
      const pointWkt = wktPoint(dto.latitude, dto.longitude);
      const rows = await AppDataSource.query<Array<{ id: string }>>(
        `INSERT INTO team_match_requests (
          requester_team_id, requested_by, sport_type,
          desired_date, desired_time_slot,
          location_point, location_name,
          radius_km, message, status, expires_at
        ) VALUES (
          $1::uuid, $2::uuid, $3::"SportType",
          $4::date, $5::"TimeSlot",
          ST_GeogFromText($6), $7,
          $8, $9, 'WAITING'::"MatchRequestStatus", $10
        )
        RETURNING id`,
        [
          teamId,
          userId,
          team.sportType,
          dto.desiredDate ? new Date(dto.desiredDate) : null,
          dto.desiredTimeSlot ?? null,
          pointWkt,
          dto.locationName ?? null,
          dto.radiusKm,
          dto.message ?? null,
          expiresAt,
        ],
      );
      requestId = rows[0].id;
    } else {
      const reqRepo = AppDataSource.getRepository(TeamMatchRequest);
      const req = reqRepo.create({
        requesterTeamId: teamId,
        requestedBy: userId,
        sportType: team.sportType,
        desiredDate: dto.desiredDate ? new Date(dto.desiredDate) : null,
        desiredTimeSlot: dto.desiredTimeSlot as any ?? null,
        locationName: dto.locationName ?? null,
        radiusKm: dto.radiusKm,
        message: dto.message ?? null,
        status: 'WAITING' as any,
        expiresAt,
      });
      const saved = await reqRepo.save(req);
      requestId = saved.id;
    }

    return { id: requestId, status: 'WAITING', expiresAt };
  }

  // ─────────────────────────────────────
  // 팀 매칭 요청 취소
  // ─────────────────────────────────────

  async cancelTeamMatchRequest(userId: string, requestId: string) {
    const reqRepo = AppDataSource.getRepository(TeamMatchRequest);
    const req = await reqRepo.findOne({
      where: { id: requestId },
      relations: ['requesterTeam'],
    });

    if (!req) {
      throw AppError.notFound(ErrorCode.TEAM_MATCH_REQUEST_NOT_FOUND);
    }

    await this.assertCaptainOrViceCaptain(userId, req.requesterTeamId);

    if (req.status !== 'WAITING' as any) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '대기 중인 요청만 취소할 수 있습니다.');
    }

    // WAITING 인 경우에만 취소 — 수락과 경합 시 MATCHED 요청이 덮이지 않게 조건부 UPDATE
    const res = await reqRepo.update(
      { id: requestId, status: 'WAITING' as any },
      { status: 'CANCELLED' as any },
    );
    if (!res.affected) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '이미 매칭되었거나 처리된 요청입니다.');
    }
  }

  // ─────────────────────────────────────
  // 내 팀 매칭 요청 목록 (만료 lazy 처리)
  // ─────────────────────────────────────

  async getTeamMatchRequests(userId: string, teamId: string) {
    await this.assertTeamMember(userId, teamId);

    // 만료된 WAITING 요청은 조회 시점에 EXPIRED 전환 (워커 없이 self-heal)
    await AppDataSource.query(
      `UPDATE team_match_requests SET status = 'EXPIRED'
        WHERE requester_team_id = $1::uuid AND status = 'WAITING' AND expires_at <= NOW()`,
      [teamId],
    );

    const reqRepo = AppDataSource.getRepository(TeamMatchRequest);
    return reqRepo.find({
      where: { requesterTeamId: teamId },
      order: { createdAt: 'DESC' },
      take: 20,
    });
  }

  // ─────────────────────────────────────
  // 주변 팀 매칭 신청 목록 (받은 신청 둘러보기)
  // ─────────────────────────────────────

  async getNearbyTeamMatchRequests(userId: string, teamId: string) {
    await this.assertTeamMember(userId, teamId);
    const team = await this.assertTeamExists(teamId);

    type Row = {
      id: string;
      requester_team_id: string;
      sport_type: string;
      desired_date: string | null;
      desired_time_slot: string | null;
      location_name: string | null;
      message: string | null;
      radius_km: number;
      expires_at: Date;
      created_at: Date;
      team_name: string;
      logo_url: string | null;
      team_score: number;
      wins: number;
      losses: number;
      draws: number;
      current_members: number;
      distance_meters: number | null;
    };

    const rows = await AppDataSource.query<Row[]>(
      `SELECT r.id, r.requester_team_id, r.sport_type, to_char(r.desired_date, 'YYYY-MM-DD') AS desired_date, r.desired_time_slot,
              r.location_name, r.message, r.radius_km, r.expires_at, r.created_at,
              t.name AS team_name, t.logo_url, t.team_score, t.wins, t.losses, t.draws, t.current_members,
              CASE WHEN r.location_point IS NOT NULL AND my.home_point IS NOT NULL
                   THEN ST_Distance(r.location_point, my.home_point) END AS distance_meters
         FROM team_match_requests r
         JOIN teams t ON t.id = r.requester_team_id
         JOIN teams my ON my.id = $1::uuid
        WHERE r.status = 'WAITING'
          AND r.expires_at > NOW()
          AND r.requester_team_id <> $1::uuid
          AND r.sport_type = $2::"SportType"
          AND t.status = 'ACTIVE'::"TeamStatus"
          AND t.current_members >= 2
          AND (r.location_point IS NULL OR my.home_point IS NULL
               OR ST_DWithin(r.location_point, my.home_point, r.radius_km * 1000))
        ORDER BY r.created_at DESC
        LIMIT 50`,
      [teamId, team.sportType],
    );

    return rows.map((r) => ({
      id: r.id,
      sportType: r.sport_type,
      desiredDate: r.desired_date,
      desiredTimeSlot: r.desired_time_slot,
      locationName: r.location_name,
      message: r.message,
      radiusKm: r.radius_km,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      distanceMeters: r.distance_meters,
      requesterTeam: {
        id: r.requester_team_id,
        name: r.team_name,
        logoUrl: r.logo_url,
        teamScore: r.team_score,
        wins: r.wins,
        losses: r.losses,
        draws: r.draws,
        currentMembers: r.current_members,
      },
    }));
  }

  // ─────────────────────────────────────
  // 팀 매칭 요청 수락 → TeamMatch + 매치 채팅방 생성 (성사 파이프라인 핵심)
  // ─────────────────────────────────────

  async acceptTeamMatchRequest(userId: string, requestId: string, myTeamId: string) {
    await this.assertCaptainOrViceCaptain(userId, myTeamId);

    const created = await AppDataSource.transaction(async (manager) => {
      // 동시 수락 방지: row lock — 먼저 잡은 팀만 성사
      const reqRows = await manager.query(
        `SELECT * FROM team_match_requests WHERE id = $1::uuid FOR UPDATE`,
        [requestId],
      );
      const req = reqRows[0];
      if (!req) {
        throw AppError.notFound(ErrorCode.TEAM_MATCH_REQUEST_NOT_FOUND);
      }
      if (req.status !== 'WAITING' || new Date(req.expires_at) <= new Date()) {
        throw AppError.conflict(ErrorCode.TEAM_MATCH_REQUEST_NOT_AVAILABLE);
      }
      if (req.requester_team_id === myTeamId) {
        throw AppError.badRequest(ErrorCode.TEAM_MATCH_REQUEST_NOT_AVAILABLE, '자기 팀의 신청은 수락할 수 없습니다.');
      }

      // 양 팀 행 잠금 (id 순 — 데드락 방지). 해산/멤버 변동과의 경합으로 좀비 매치가 생기지 않게 한다.
      const teamRows: Array<{
        id: string; name: string; status: string; sport_type: string; current_members: number;
      }> = await manager.query(
        `SELECT id, name, status, sport_type, current_members
           FROM teams WHERE id IN ($1::uuid, $2::uuid)
          ORDER BY id FOR UPDATE`,
        [req.requester_team_id, myTeamId],
      );
      const myTeam = teamRows.find((t) => t.id === myTeamId);
      const requesterTeam = teamRows.find((t) => t.id === req.requester_team_id);
      if (!myTeam || myTeam.status !== 'ACTIVE') {
        throw AppError.notFound(ErrorCode.TEAM_NOT_FOUND);
      }
      if (myTeam.sport_type !== req.sport_type) {
        throw AppError.badRequest(ErrorCode.TEAM_MATCH_REQUEST_NOT_AVAILABLE, '종목이 다른 팀의 신청입니다.');
      }
      if (myTeam.current_members < 2) {
        throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '매치 수락에는 팀원이 2명 이상 필요합니다.');
      }
      if (!requesterTeam || requesterTeam.status !== 'ACTIVE' || requesterTeam.current_members < 2) {
        throw AppError.conflict(ErrorCode.TEAM_MATCH_REQUEST_NOT_AVAILABLE, '상대 팀이 매치를 진행할 수 없는 상태입니다.');
      }

      // 양팀 멤버 겹침(셀프매치) 차단
      const overlap = await manager.query(
        `SELECT 1 FROM team_members a JOIN team_members b ON a.user_id = b.user_id
          WHERE a.team_id = $1::uuid AND b.team_id = $2::uuid
            AND a.status = 'ACTIVE' AND b.status = 'ACTIVE' LIMIT 1`,
        [req.requester_team_id, myTeamId],
      );
      if (overlap.length > 0) {
        throw AppError.conflict(ErrorCode.TEAM_MEMBER_OVERLAP);
      }

      await manager.getRepository(TeamMatchRequest).update(requestId, { status: 'MATCHED' as any });

      const matchRepo = manager.getRepository(TeamMatch);
      const match = matchRepo.create({
        teamMatchRequestId: requestId,
        homeTeamId: req.requester_team_id,
        awayTeamId: myTeamId,
        sportType: req.sport_type,
        scheduledDate: req.desired_date,
        venueName: req.location_name,
        status: 'CHAT' as any,
      });
      await matchRepo.save(match);
      if (req.location_point) {
        await manager.query(
          `UPDATE team_matches
              SET venue_location = (SELECT location_point FROM team_match_requests WHERE id = $1::uuid)
            WHERE id = $2::uuid`,
          [requestId, match.id],
        );
      }

      // 매치 채팅방 + 양팀 ACTIVE 멤버 전원 입장
      const roomRepo = manager.getRepository(TeamChatRoom);
      const room = roomRepo.create({
        teamMatchId: match.id,
        roomType: 'TEAM_MATCH' as any,
        status: 'ACTIVE' as any,
      });
      await roomRepo.save(room);
      await manager.query(
        `INSERT INTO team_chat_room_members (team_chat_room_id, team_id, user_id, joined_at)
         SELECT $1::uuid, tm.team_id, tm.user_id, NOW()
           FROM team_members tm
          WHERE tm.team_id IN ($2::uuid, $3::uuid) AND tm.status = 'ACTIVE'
         ON CONFLICT DO NOTHING`,
        [room.id, req.requester_team_id, myTeamId],
      );
      await matchRepo.update(match.id, { chatRoomId: room.id });

      return {
        matchId: match.id,
        roomId: room.id,
        homeTeam: { id: requesterTeam.id, name: requesterTeam.name },
        awayTeam: { id: myTeam.id, name: myTeam.name },
      };
    });

    // 양팀 전원 알림 (트랜잭션 밖)
    await this.notifyTeamMembers(
      [created.homeTeam.id, created.awayTeam.id],
      'TEAM_MATCH_FOUND',
      '⚔️ 팀 매치가 성사됐어요!',
      `${created.homeTeam.name} vs ${created.awayTeam.name} — 매치 채팅방에서 일정을 조율해 보세요.`,
      { teamMatchId: created.matchId, roomId: created.roomId, deepLink: `/team-matches/${created.matchId}` },
    );

    return AppDataSource.getRepository(TeamMatch).findOne({
      where: { id: created.matchId },
      relations: ['homeTeam', 'awayTeam'],
    });
  }

  // ─────────────────────────────────────
  // 팀 매칭 목록 조회
  // ─────────────────────────────────────

  async getTeamMatches(userId: string, teamId: string) {
    await this.assertTeamMember(userId, teamId);

    const matchRepo = AppDataSource.getRepository(TeamMatch);
    const matches = await matchRepo
      .createQueryBuilder('match')
      .leftJoinAndSelect('match.homeTeam', 'homeTeam')
      .leftJoinAndSelect('match.awayTeam', 'awayTeam')
      .where('match.homeTeamId = :teamId OR match.awayTeamId = :teamId', { teamId })
      .orderBy('match.createdAt', 'DESC')
      .getMany();

    return matches;
  }

  // ─────────────────────────────────────
  // 팀 매칭 상세 조회
  // ─────────────────────────────────────

  async getTeamMatch(userId: string, matchId: string) {
    const matchRepo = AppDataSource.getRepository(TeamMatch);
    const match = await matchRepo.findOne({
      where: { id: matchId },
      relations: ['homeTeam', 'awayTeam'],
    });

    if (!match) {
      throw AppError.notFound(ErrorCode.TEAM_MATCH_NOT_FOUND);
    }

    // 참여 팀 멤버인지 확인
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const isMember =
      (await memberRepo
        .createQueryBuilder('member')
        .where('member.userId = :userId', { userId })
        .andWhere('member.teamId IN (:...teamIds)', { teamIds: [match.homeTeamId, match.awayTeamId] })
        .andWhere('member.status = :status', { status: 'ACTIVE' })
        .getOne()) !== null;

    if (!isMember) {
      throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER, '해당 팀 매칭의 참여자가 아닙니다.');
    }

    return match;
  }

  // ─────────────────────────────────────
  // 팀 매칭 확정
  // ─────────────────────────────────────

  async confirmTeamMatch(userId: string, matchId: string) {
    const matchRepo = AppDataSource.getRepository(TeamMatch);
    const match = await matchRepo.findOne({ where: { id: matchId } });

    if (!match) {
      throw AppError.notFound(ErrorCode.TEAM_MATCH_NOT_FOUND);
    }

    // homeTeam 또는 awayTeam 중 하나의 CAPTAIN/VICE_CAPTAIN이면 허용
    const isHomeLeader = await this.isTeamLeader(userId, match.homeTeamId);
    const isAwayLeader = await this.isTeamLeader(userId, match.awayTeamId);

    if (!isHomeLeader && !isAwayLeader) {
      throw AppError.forbidden(ErrorCode.TEAM_INSUFFICIENT_PERMISSION, '해당 팀 매칭의 CAPTAIN 또는 VICE_CAPTAIN만 확정할 수 있습니다.');
    }

    if (match.status !== 'CHAT' as any) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '채팅 상태에서만 확정할 수 있습니다.');
    }

    // CHAT 인 경우에만 전환 — 취소/해산과 경합 시 CANCELLED 매치가 부활하지 않게 조건부 UPDATE
    const res = await matchRepo.update(
      { id: matchId, status: 'CHAT' as any },
      { status: 'CONFIRMED' as any, confirmedAt: new Date() },
    );
    if (!res.affected) {
      throw AppError.conflict(ErrorCode.MATCH_INVALID_STATUS, '이미 상태가 변경된 매치입니다.');
    }

    return matchRepo.findOne({ where: { id: matchId } });
  }

  // ─────────────────────────────────────
  // 팀 경기 결과 입력 (CAPTAIN 또는 VICE_CAPTAIN만)
  // ─────────────────────────────────────

  async submitTeamResult(userId: string, matchId: string, dto: SubmitTeamResultDto) {
    const matchRepo = AppDataSource.getRepository(TeamMatch);
    const match = await matchRepo.findOne({ where: { id: matchId } });

    if (!match) {
      throw AppError.notFound(ErrorCode.TEAM_MATCH_NOT_FOUND);
    }

    // 양 팀 중 하나의 CAPTAIN/VICE_CAPTAIN 확인
    const isHomeLeader = await this.isTeamLeader(userId, match.homeTeamId);
    const isAwayLeader = await this.isTeamLeader(userId, match.awayTeamId);

    if (!isHomeLeader && !isAwayLeader) {
      throw AppError.forbidden(ErrorCode.TEAM_INSUFFICIENT_PERMISSION);
    }

    if (match.status !== 'CONFIRMED' as any && match.status !== 'CHAT' as any) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '확정된 경기만 결과를 입력할 수 있습니다.');
    }

    if (match.resultStatus !== 'PENDING' as any) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        match.resultStatus === 'PROOF_UPLOADED' as any
          ? '이미 결과가 제출되었습니다. 상대 팀의 확인을 기다려 주세요.'
          : '결과를 입력할 수 없는 상태입니다.',
      );
    }

    // 승자 결정 — 제출값 보관만. 상대 팀 확인 후 COMPLETED + 점수 반영 (맞대조, §4.4)
    let winnerTeamId: string | null = null;
    if (dto.homeScore > dto.awayScore) {
      winnerTeamId = match.homeTeamId;
    } else if (dto.awayScore > dto.homeScore) {
      winnerTeamId = match.awayTeamId;
    }

    const submitterTeamId = isHomeLeader ? match.homeTeamId : match.awayTeamId;

    const updateData: Partial<TeamMatch> = {
      homeScore: dto.homeScore,
      awayScore: dto.awayScore,
      winnerTeamId,
      resultSubmittedByTeamId: submitterTeamId,
      resultSubmittedAt: new Date(),
      resultStatus: 'PROOF_UPLOADED' as any,
    };

    if (dto.venueName) updateData.venueName = dto.venueName;

    // PENDING 인 경우에만 제출 반영 — 양팀 동시 제출 시 한쪽만 성공
    const res = await matchRepo.update(
      { id: matchId, resultStatus: 'PENDING' as any },
      updateData,
    );
    if (!res.affected) {
      throw AppError.conflict(ErrorCode.MATCH_INVALID_STATUS, '이미 결과가 제출되었습니다. 상대 팀의 확인을 기다려 주세요.');
    }

    // venueLocation PostGIS 업데이트
    if (dto.venueLatitude !== undefined && dto.venueLongitude !== undefined) {
      const pointWkt = wktPoint(dto.venueLatitude, dto.venueLongitude);
      await AppDataSource.query(
        `UPDATE team_matches SET venue_location = ST_GeogFromText($1) WHERE id = $2::uuid`,
        [pointWkt, matchId],
      );
    }

    // 상대 팀 리더에게 확인 요청 알림
    const opponentTeamId = submitterTeamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
    await this.notifyTeamLeaders(
      opponentTeamId,
      'TEAM_RESULT_SUBMITTED',
      '상대 팀이 경기 결과를 입력했어요',
      `제출된 스코어 ${dto.homeScore} : ${dto.awayScore} — 확인하고 승인해 주세요.`,
      { teamMatchId: matchId, deepLink: `/team-matches/${matchId}` },
    );

    return matchRepo.findOne({ where: { id: matchId } });
  }

  // ─────────────────────────────────────
  // 팀 경기 결과 확인/이의 (상대 팀 리더) — 맞대조 2단계
  // ─────────────────────────────────────

  async confirmTeamResult(userId: string, matchId: string, accept: boolean) {
    const matchRepo = AppDataSource.getRepository(TeamMatch);
    const match = await matchRepo.findOne({ where: { id: matchId } });

    if (!match) {
      throw AppError.notFound(ErrorCode.TEAM_MATCH_NOT_FOUND);
    }

    if (match.resultStatus !== 'PROOF_UPLOADED' as any || !match.resultSubmittedByTeamId) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '확인 대기 중인 결과가 없습니다.');
    }

    // 취소/해산된 매치의 결과 확정 방지 — 진행 상태에서만 확인 가능
    if (match.status !== 'CHAT' as any && match.status !== 'CONFIRMED' as any) {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '진행 중인 매치의 결과만 확인할 수 있습니다.');
    }

    // 제출한 팀의 상대 팀 리더만 확인/이의 가능
    const opponentTeamId =
      match.resultSubmittedByTeamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
    if (!(await this.isTeamLeader(userId, opponentTeamId))) {
      throw AppError.forbidden(
        ErrorCode.TEAM_INSUFFICIENT_PERMISSION,
        '결과를 제출받은 상대 팀의 CAPTAIN 또는 VICE_CAPTAIN만 확인할 수 있습니다.',
      );
    }

    if (!accept) {
      // 이의 제기 → DISPUTED (어드민 처리)
      const res = await matchRepo.update(
        { id: matchId, resultStatus: 'PROOF_UPLOADED' as any, status: In(['CHAT', 'CONFIRMED']) as any },
        { resultStatus: 'DISPUTED' as any, status: 'DISPUTED' as any },
      );
      if (!res.affected) {
        throw AppError.conflict(ErrorCode.MATCH_INVALID_STATUS, '이미 처리된 결과입니다.');
      }
      await this.notifyTeamLeaders(
        match.resultSubmittedByTeamId,
        'TEAM_RESULT_DISPUTED',
        '상대 팀이 결과에 이의를 제기했어요',
        '운영팀 확인 후 처리됩니다.',
        { teamMatchId: matchId, deepLink: `/team-matches/${matchId}` },
      );
      return matchRepo.findOne({ where: { id: matchId } });
    }

    const applied = await this.finalizeTeamResult(match);
    if (!applied) {
      throw AppError.conflict(ErrorCode.MATCH_INVALID_STATUS, '이미 처리된 결과입니다.');
    }

    await this.notifyTeamMembers(
      [match.homeTeamId, match.awayTeamId],
      'TEAM_RESULT_CONFIRMED',
      '팀 경기 결과가 확정됐어요',
      `최종 스코어 ${match.homeScore} : ${match.awayScore}`,
      { teamMatchId: matchId, deepLink: `/team-matches/${matchId}` },
    );

    return matchRepo.findOne({ where: { id: matchId } });
  }

  /**
   * 결과 확정 트랜잭션 — 조건부 UPDATE(중복 확정·취소 매치 부활 방지) + 팀 점수/전적 반영.
   * confirmTeamResult(수동)와 autoConfirmOverdueTeamResults(72h 자동)가 공용.
   * @returns 실제 확정 반영 여부 (false = 이미 처리됨)
   */
  private async finalizeTeamResult(match: TeamMatch): Promise<boolean> {
    let applied = false;
    await AppDataSource.transaction(async (manager) => {
      const res = await manager.getRepository(TeamMatch).update(
        { id: match.id, resultStatus: 'PROOF_UPLOADED' as any, status: In(['CHAT', 'CONFIRMED']) as any },
        { status: 'COMPLETED' as any, resultStatus: 'VERIFIED' as any, completedAt: new Date() },
      );
      if (!res.affected) return;
      applied = true;

      // 팀 점수/전적 반영 (승 +25 / 패 -15 하한 0 / 무승부 변동 없음)
      const tRepo = manager.getRepository(Team);
      if (match.winnerTeamId) {
        const loserTeamId = match.winnerTeamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
        await tRepo.update(match.winnerTeamId, {
          wins: () => 'wins + 1',
          teamScore: () => 'team_score + 25',
        } as any);
        await tRepo.update(loserTeamId, {
          losses: () => 'losses + 1',
          teamScore: () => 'GREATEST(team_score - 15, 0)',
        } as any);
      } else {
        await tRepo.update(match.homeTeamId, { draws: () => 'draws + 1' } as any);
        await tRepo.update(match.awayTeamId, { draws: () => 'draws + 1' } as any);
      }
    });
    return applied;
  }

  // ─────────────────────────────────────
  // 결과 확인 무응답 72h 자동 확정 (design §4.4 — server.ts 주기 호출)
  // ─────────────────────────────────────

  async autoConfirmOverdueTeamResults(): Promise<number> {
    const timeoutMs = Number(process.env.TEAM_RESULT_AUTO_CONFIRM_MS) || 72 * 60 * 60 * 1000;
    const cutoff = new Date(Date.now() - timeoutMs);

    // result_submitted_at이 없는 구버전 행은 updated_at으로 대체 판정
    const overdue = await AppDataSource.getRepository(TeamMatch)
      .createQueryBuilder('m')
      .where(`m.result_status = 'PROOF_UPLOADED'`)
      .andWhere(`m.status IN ('CHAT', 'CONFIRMED')`)
      .andWhere('m.result_submitted_by_team_id IS NOT NULL')
      .andWhere('COALESCE(m.result_submitted_at, m.updated_at) < :cutoff', { cutoff })
      .getMany();

    let confirmed = 0;
    for (const match of overdue) {
      try {
        if (!(await this.finalizeTeamResult(match))) continue;
        confirmed += 1;
        await this.notifyTeamMembers(
          [match.homeTeamId, match.awayTeamId],
          'TEAM_RESULT_CONFIRMED',
          '팀 경기 결과가 자동 확정됐어요',
          `상대 팀 확인 없이 72시간이 지나 제출된 스코어 ${match.homeScore} : ${match.awayScore}로 확정됐어요.`,
          { teamMatchId: match.id, deepLink: `/team-matches/${match.id}` },
        );
      } catch (e) {
        console.error(
          `[team-result-autoconfirm] match ${match.id} 확정 실패:`,
          e instanceof Error ? e.message : e,
        );
      }
    }
    return confirmed;
  }

  // ─────────────────────────────────────
  // 팀 초대 (docs/team-2v2-design.md §4.2)
  // ─────────────────────────────────────

  async createTeamInvite(userId: string, teamId: string, nickname: string) {
    await this.assertCaptainOrViceCaptain(userId, teamId);
    const team = await this.assertTeamExists(teamId);

    if (team.status !== 'ACTIVE' as any) {
      throw AppError.badRequest(ErrorCode.TEAM_DISBANDED);
    }
    if (team.currentMembers >= team.maxMembers) {
      throw AppError.badRequest(ErrorCode.TEAM_FULL);
    }

    const userRepo = AppDataSource.getRepository(User);
    const invitee = await userRepo.findOne({ where: { nickname } });
    if (!invitee || invitee.status !== 'ACTIVE' as any) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND, '해당 닉네임의 사용자를 찾을 수 없습니다.');
    }
    if (invitee.id === userId) {
      throw AppError.badRequest(ErrorCode.TEAM_INVITE_ALREADY_EXISTS, '자기 자신은 초대할 수 없습니다.');
    }

    const memberRepo = AppDataSource.getRepository(TeamMember);
    const existingMember = await memberRepo.findOne({ where: { teamId, userId: invitee.id } });
    if (existingMember && existingMember.status === 'ACTIVE' as any) {
      throw AppError.conflict(ErrorCode.TEAM_ALREADY_MEMBER, '이미 팀에 소속된 사용자입니다.');
    }
    if (existingMember && existingMember.status === 'BANNED' as any) {
      throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER, '팀에서 추방된 사용자는 초대할 수 없습니다.');
    }

    // 종목당 1팀 제한 (초대 시점 선검증 — 수락 시 재검증)
    await this.assertNotInSameSportTeam(invitee.id, team.sportType as any);

    const inviteRepo = AppDataSource.getRepository(TeamInvite);
    const pending = await inviteRepo.findOne({
      where: { teamId, inviteeUserId: invitee.id, status: 'PENDING' as any },
    });
    if (pending) {
      if (pending.expiresAt > new Date()) {
        throw AppError.conflict(ErrorCode.TEAM_INVITE_ALREADY_EXISTS);
      }
      await inviteRepo.update(pending.id, { status: 'EXPIRED' as any });
    }

    const invite = inviteRepo.create({
      teamId,
      inviterUserId: userId,
      inviteeUserId: invitee.id,
      status: 'PENDING' as any,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    try {
      await inviteRepo.save(invite);
    } catch (e: any) {
      // 부분 유니크 인덱스(PENDING 중복) 위반 — 동시 초대 경합
      if (e?.code === '23505' || e?.driverError?.code === '23505') {
        throw AppError.conflict(ErrorCode.TEAM_INVITE_ALREADY_EXISTS);
      }
      throw e;
    }

    await this.sendNotification(
      invitee.id,
      'TEAM_INVITED',
      `${team.name} 팀에서 초대장이 도착했어요`,
      '초대를 수락하면 바로 팀에 합류할 수 있어요.',
      { inviteId: invite.id, teamId, deepLink: '/teams/invites' },
    );

    return {
      ...invite,
      invitee: { id: invitee.id, nickname: invitee.nickname, profileImageUrl: invitee.profileImageUrl },
    };
  }

  async getMyTeamInvites(userId: string) {
    const inviteRepo = AppDataSource.getRepository(TeamInvite);
    return inviteRepo
      .createQueryBuilder('invite')
      .leftJoinAndSelect('invite.team', 'team')
      // inviter 는 공개 필드만 — 전체 User 직렬화 시 전화번호/실명 등 PII 노출
      .leftJoin('invite.inviter', 'inviter')
      .addSelect(['inviter.id', 'inviter.nickname', 'inviter.profileImageUrl'])
      .where('invite.inviteeUserId = :userId', { userId })
      .andWhere("invite.status = 'PENDING'")
      .andWhere('invite.expiresAt > NOW()')
      .orderBy('invite.createdAt', 'DESC')
      .getMany();
  }

  async acceptTeamInvite(userId: string, inviteId: string) {
    const joined = await AppDataSource.transaction(async (manager) => {
      // 유저 단위 직렬화 — 같은 종목 두 초대 동시 수락의 종목당 1팀 우회 방지
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [
        `team-membership:${userId}`,
      ]);

      const rows = await manager.query(
        `SELECT * FROM team_invites WHERE id = $1::uuid FOR UPDATE`,
        [inviteId],
      );
      const invite = rows[0];
      if (!invite || invite.invitee_user_id !== userId) {
        throw AppError.notFound(ErrorCode.TEAM_INVITE_NOT_FOUND);
      }
      if (invite.status !== 'PENDING') {
        throw AppError.badRequest(ErrorCode.TEAM_INVITE_NOT_FOUND, '이미 처리된 초대입니다.');
      }
      if (new Date(invite.expires_at) <= new Date()) {
        await manager.getRepository(TeamInvite).update(inviteId, { status: 'EXPIRED' as any });
        throw AppError.badRequest(ErrorCode.TEAM_INVITE_NOT_FOUND, '만료된 초대입니다.');
      }

      // 팀 행 잠금 후 정원/상태 재검증 (동시 수락 정원 초과 방지)
      const teamRows: Array<{
        id: string; name: string; sport_type: string; status: string;
        current_members: number; max_members: number;
      }> = await manager.query(
        `SELECT id, name, sport_type, status, current_members, max_members
           FROM teams WHERE id = $1::uuid FOR UPDATE`,
        [invite.team_id],
      );
      const team = teamRows[0];
      if (!team || team.status !== 'ACTIVE') {
        throw AppError.badRequest(ErrorCode.TEAM_DISBANDED);
      }
      if (team.current_members >= team.max_members) {
        throw AppError.badRequest(ErrorCode.TEAM_FULL);
      }

      // 종목당 1팀 재검증 (advisory lock 하에서 직렬화됨)
      const inSport = await manager.query(
        `SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
          WHERE tm.user_id = $1::uuid AND tm.status = 'ACTIVE'
            AND t.status = 'ACTIVE'::"TeamStatus" AND t.sport_type = $2::"SportType" LIMIT 1`,
        [userId, team.sport_type],
      );
      if (inSport.length > 0) {
        throw AppError.conflict(ErrorCode.TEAM_ALREADY_IN_SPORT_TEAM);
      }

      const mRepo = manager.getRepository(TeamMember);
      const existing = await mRepo.findOne({ where: { teamId: team.id, userId } });
      if (existing && existing.status === 'ACTIVE' as any) {
        throw AppError.conflict(ErrorCode.TEAM_ALREADY_MEMBER);
      }
      if (existing && existing.status === 'BANNED' as any) {
        throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER, '팀에서 추방된 사용자입니다.');
      }

      if (existing) {
        // 재가입: INACTIVE 행만 전환 — 카운트 이중 증가 방지
        const res = await mRepo.update(
          { teamId: team.id, userId, status: 'INACTIVE' as any },
          { status: 'ACTIVE' as any, role: 'MEMBER' as any, joinedAt: new Date() },
        );
        if (!res.affected) {
          throw AppError.conflict(ErrorCode.TEAM_ALREADY_MEMBER);
        }
      } else {
        await mRepo.save(
          mRepo.create({
            teamId: team.id,
            userId,
            role: 'MEMBER' as any,
            status: 'ACTIVE' as any,
            joinedAt: new Date(),
          }),
        );
      }
      await manager.getRepository(Team).update(team.id, {
        currentMembers: () => 'current_members + 1',
      } as any);

      await this.ensureInternalRoomMember(manager, team.id, userId);
      await manager.getRepository(TeamInvite).update(inviteId, {
        status: 'ACCEPTED' as any,
        respondedAt: new Date(),
      });

      return { id: team.id, name: team.name };
    });

    // 팀 전원(본인 제외) 합류 알림
    const me = await AppDataSource.getRepository(User).findOne({ where: { id: userId } });
    await this.notifyTeamMembers(
      joined.id,
      'TEAM_MEMBER_JOINED',
      '새 팀원이 합류했어요',
      `${me?.nickname ?? '새 멤버'}님이 ${joined.name} 팀에 합류했습니다.`,
      { teamId: joined.id, deepLink: `/teams/${joined.id}` },
      [userId],
    );

    return this.getTeam(joined.id);
  }

  async declineTeamInvite(userId: string, inviteId: string) {
    const inviteRepo = AppDataSource.getRepository(TeamInvite);
    const invite = await inviteRepo.findOne({ where: { id: inviteId } });
    if (!invite || invite.inviteeUserId !== userId) {
      throw AppError.notFound(ErrorCode.TEAM_INVITE_NOT_FOUND);
    }
    if (invite.status !== 'PENDING' as any) {
      throw AppError.badRequest(ErrorCode.TEAM_INVITE_NOT_FOUND, '이미 처리된 초대입니다.');
    }
    await inviteRepo.update(inviteId, { status: 'DECLINED' as any, respondedAt: new Date() });
  }

  // ─────────────────────────────────────
  // 팀 채팅방 목록
  // ─────────────────────────────────────

  async getTeamChatRooms(userId: string) {
    // TeamChatRoom 엔티티에는 members 관계가 없어 relation join 이 500 을 냈다 — raw SQL 로 조회.
    // 내가 멤버인 ACTIVE 방 + 방별 멤버(userId/teamId/닉네임) 목록을 함께 반환한다.
    type Row = {
      id: string;
      team_match_id: string | null;
      team_id: string | null;
      room_type: string;
      status: string;
      last_message_at: Date | null;
      created_at: Date;
      members: Array<{ userId: string; teamId: string; nickname: string | null }>;
    };

    const rows = await AppDataSource.query<Row[]>(
      `SELECT r.id, r.team_match_id, r.team_id, r.room_type, r.status,
              r.last_message_at, r.created_at,
              COALESCE(
                json_agg(json_build_object(
                  'userId', m2.user_id, 'teamId', m2.team_id, 'nickname', u.nickname
                )) FILTER (WHERE m2.id IS NOT NULL), '[]'
              ) AS members
         FROM team_chat_rooms r
         JOIN team_chat_room_members me ON me.team_chat_room_id = r.id AND me.user_id = $1::uuid
         LEFT JOIN team_chat_room_members m2 ON m2.team_chat_room_id = r.id
         LEFT JOIN users u ON u.id = m2.user_id
        WHERE r.status = 'ACTIVE'::"RoomStatus"
        GROUP BY r.id
        ORDER BY r.last_message_at DESC NULLS LAST, r.created_at DESC`,
      [userId],
    );

    return rows.map((r) => ({
      id: r.id,
      teamMatchId: r.team_match_id,
      teamId: r.team_id,
      roomType: r.room_type,
      status: r.status,
      lastMessageAt: r.last_message_at,
      createdAt: r.created_at,
      members: r.members,
    }));
  }

  // ─────────────────────────────────────
  // 팀 채팅 메시지 목록
  // ─────────────────────────────────────

  async getTeamChatMessages(userId: string, roomId: string, query: GetTeamMessagesQuery) {
    const { cursor, limit } = query;

    // 채팅방 존재 및 참여 여부 확인
    const roomRepo = AppDataSource.getRepository(TeamChatRoom);
    const room = await roomRepo.findOne({ where: { id: roomId } });

    if (!room) {
      throw AppError.notFound(ErrorCode.TEAM_CHAT_ROOM_NOT_FOUND);
    }

    const memberRoomRepo = AppDataSource.getRepository(TeamChatRoomMember);
    const membership = await memberRoomRepo.findOne({
      where: { teamChatRoomId: roomId, userId },
    });

    if (!membership) {
      throw AppError.forbidden(ErrorCode.CHAT_NOT_PARTICIPANT, '해당 채팅방의 참여자가 아닙니다.');
    }

    const msgRepo = AppDataSource.getRepository(TeamChatMessage);
    const qb = msgRepo
      .createQueryBuilder('msg')
      .leftJoinAndSelect('msg.sender', 'sender')
      .where('msg.teamChatRoomId = :roomId', { roomId });

    if (cursor) {
      qb.andWhere('msg.createdAt < :cursor', { cursor: new Date(cursor) });
    }

    const messages = await qb
      .orderBy('msg.createdAt', 'DESC')
      .take(limit + 1)
      .getMany();

    const hasMore = messages.length > limit;
    const items = hasMore ? messages.slice(0, limit) : messages;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    return { items, nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // 팀 게시판: 게시글 목록
  // ─────────────────────────────────────

  async getTeamPosts(teamId: string, query: ListTeamPostsQuery) {
    await this.assertTeamExists(teamId);

    const { category, cursor, limit } = query;

    const postRepo = AppDataSource.getRepository(TeamPost);
    const qb = postRepo
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.author', 'author')
      .where('post.teamId = :teamId', { teamId });

    if (category) {
      qb.andWhere('post.category = :category', { category });
    }
    if (cursor) {
      qb.andWhere('post.createdAt < :cursor', { cursor: new Date(cursor) });
    }

    const posts = await qb
      .orderBy('post.isPinned', 'DESC')
      .addOrderBy('post.createdAt', 'DESC')
      .take(limit + 1)
      .getMany();

    const hasMore = posts.length > limit;
    const items = hasMore ? posts.slice(0, limit) : posts;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    return { items, nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // 팀 게시판: 게시글 생성
  // ─────────────────────────────────────

  async createTeamPost(userId: string, teamId: string, dto: CreateTeamPostDto) {
    await this.assertTeamMember(userId, teamId);

    // NOTICE 카테고리는 CAPTAIN/VICE_CAPTAIN만
    if (dto.category === 'NOTICE' as any) {
      await this.assertCaptainOrViceCaptain(userId, teamId);
    }

    const postRepo = AppDataSource.getRepository(TeamPost);
    const post = postRepo.create({
      teamId,
      authorId: userId,
      category: dto.category as any,
      title: dto.title,
      content: dto.content,
      isPinned: dto.isPinned ?? false,
    });
    await postRepo.save(post);

    return postRepo.findOne({
      where: { id: post.id },
      relations: ['author'],
    });
  }

  // ─────────────────────────────────────
  // 팀 게시판: 게시글 상세
  // ─────────────────────────────────────

  async getTeamPost(teamId: string, postId: string) {
    const postRepo = AppDataSource.getRepository(TeamPost);
    const post = await postRepo.findOne({
      where: { id: postId, teamId },
      relations: ['author'],
    });

    if (!post) {
      throw AppError.notFound(ErrorCode.TEAM_POST_NOT_FOUND);
    }

    // parentId가 null인 댓글만 (TypeORM에서 null 처리)
    const commentRepo = AppDataSource.getRepository(TeamPostComment);
    const rootComments = await commentRepo
      .createQueryBuilder('comment')
      .leftJoinAndSelect('comment.author', 'author')
      .where('comment.teamPostId = :postId', { postId })
      .andWhere('comment.parentId IS NULL')
      .orderBy('comment.createdAt', 'ASC')
      .getMany();

    // 대댓글 조회
    const replies = await commentRepo
      .createQueryBuilder('reply')
      .leftJoinAndSelect('reply.author', 'author')
      .where('reply.teamPostId = :postId', { postId })
      .andWhere('reply.parentId IS NOT NULL')
      .orderBy('reply.createdAt', 'ASC')
      .getMany();

    // 대댓글을 부모에 붙이기
    const rootCommentsWithReplies = rootComments.map((c) => ({
      ...c,
      replies: replies.filter((r) => r.parentId === c.id),
    }));

    return { ...post, comments: rootCommentsWithReplies };
  }

  // ─────────────────────────────────────
  // 팀 게시판: 게시글 수정
  // ─────────────────────────────────────

  async updateTeamPost(userId: string, teamId: string, postId: string, dto: UpdateTeamPostDto) {
    const postRepo = AppDataSource.getRepository(TeamPost);
    const post = await postRepo.findOne({ where: { id: postId, teamId } });

    if (!post) {
      throw AppError.notFound(ErrorCode.TEAM_POST_NOT_FOUND);
    }

    if (post.authorId !== userId) {
      throw AppError.forbidden(ErrorCode.TEAM_POST_NOT_AUTHOR);
    }

    // isPinned 변경은 CAPTAIN/VICE_CAPTAIN만
    if (dto.isPinned !== undefined) {
      await this.assertCaptainOrViceCaptain(userId, teamId);
    }

    const updateData: Record<string, unknown> = {};
    if (dto.category !== undefined) updateData['category'] = dto.category;
    if (dto.title !== undefined) updateData['title'] = dto.title;
    if (dto.content !== undefined) updateData['content'] = dto.content;
    if (dto.isPinned !== undefined) updateData['isPinned'] = dto.isPinned;

    await postRepo.update(postId, updateData as any);

    return postRepo.findOne({
      where: { id: postId },
      relations: ['author'],
    });
  }

  // ─────────────────────────────────────
  // 팀 게시판: 게시글 삭제
  // ─────────────────────────────────────

  async deleteTeamPost(userId: string, teamId: string, postId: string) {
    const postRepo = AppDataSource.getRepository(TeamPost);
    const post = await postRepo.findOne({ where: { id: postId, teamId } });

    if (!post) {
      throw AppError.notFound(ErrorCode.TEAM_POST_NOT_FOUND);
    }

    // 작성자 또는 CAPTAIN만 삭제 가능
    if (post.authorId !== userId) {
      await this.assertCaptain(userId, teamId);
    }

    await postRepo.delete(postId);
  }

  // ─────────────────────────────────────
  // 팀 게시판: 댓글 생성
  // ─────────────────────────────────────

  async createTeamPostComment(userId: string, teamId: string, postId: string, dto: CreateTeamPostCommentDto) {
    await this.assertTeamMember(userId, teamId);

    const postRepo = AppDataSource.getRepository(TeamPost);
    const post = await postRepo.findOne({ where: { id: postId, teamId } });

    if (!post) {
      throw AppError.notFound(ErrorCode.TEAM_POST_NOT_FOUND);
    }

    // 대댓글 깊이 체크: 부모 댓글이 대댓글이면 더 이상 허용 안 함
    if (dto.parentId) {
      const commentRepo = AppDataSource.getRepository(TeamPostComment);
      const parentComment = await commentRepo.findOne({ where: { id: dto.parentId } });

      if (!parentComment) {
        throw AppError.notFound(ErrorCode.TEAM_COMMENT_NOT_FOUND, '부모 댓글을 찾을 수 없습니다.');
      }

      if (parentComment.parentId) {
        throw AppError.badRequest(ErrorCode.COMMENT_DEPTH_EXCEEDED, '대댓글에는 답글을 달 수 없습니다.');
      }
    }

    const commentRepo = AppDataSource.getRepository(TeamPostComment);
    const comment = commentRepo.create({
      teamPostId: postId,
      authorId: userId,
      parentId: dto.parentId ?? null,
      content: dto.content,
    });
    await commentRepo.save(comment);

    return commentRepo.findOne({
      where: { id: comment.id },
      relations: ['author'],
    });
  }

  // ─────────────────────────────────────
  // 내부 헬퍼 메서드
  // ─────────────────────────────────────

  private async assertTeamExists(teamId: string) {
    const teamRepo = AppDataSource.getRepository(Team);
    const team = await teamRepo.findOne({ where: { id: teamId } });
    if (!team) {
      throw AppError.notFound(ErrorCode.TEAM_NOT_FOUND);
    }
    return team;
  }

  private async assertTeamMember(userId: string, teamId: string) {
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const member = await memberRepo.findOne({ where: { teamId, userId } });

    if (!member || member.status !== 'ACTIVE' as any) {
      throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER);
    }

    return member;
  }

  private async assertCaptain(userId: string, teamId: string) {
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const member = await memberRepo.findOne({ where: { teamId, userId } });

    if (!member || member.status !== 'ACTIVE' as any) {
      throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER);
    }

    if (member.role !== 'CAPTAIN' as any) {
      throw AppError.forbidden(ErrorCode.TEAM_NOT_CAPTAIN);
    }

    return member;
  }

  private async assertCaptainOrViceCaptain(userId: string, teamId: string) {
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const member = await memberRepo.findOne({ where: { teamId, userId } });

    if (!member || member.status !== 'ACTIVE' as any) {
      throw AppError.forbidden(ErrorCode.TEAM_NOT_MEMBER);
    }

    if (member.role !== 'CAPTAIN' as any && member.role !== 'VICE_CAPTAIN' as any) {
      throw AppError.forbidden(ErrorCode.TEAM_INSUFFICIENT_PERMISSION);
    }

    return member;
  }

  private async isTeamLeader(userId: string, teamId: string): Promise<boolean> {
    const memberRepo = AppDataSource.getRepository(TeamMember);
    const member = await memberRepo.findOne({ where: { teamId, userId } });
    return !!(
      member &&
      member.status === 'ACTIVE' as any &&
      (member.role === 'CAPTAIN' as any || member.role === 'VICE_CAPTAIN' as any)
    );
  }

  // 종목당 1팀 제한 — 생성/가입/초대(발송·수락) 공통 가드
  private async assertNotInSameSportTeam(userId: string, sportType: string) {
    const rows = await AppDataSource.query(
      `SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id
        WHERE tm.user_id = $1::uuid AND tm.status = 'ACTIVE'
          AND t.status = 'ACTIVE'::"TeamStatus" AND t.sport_type = $2::"SportType" LIMIT 1`,
      [userId, sportType],
    );
    if (rows.length > 0) {
      throw AppError.conflict(ErrorCode.TEAM_ALREADY_IN_SPORT_TEAM);
    }
  }

  // 팀 상시 채팅방 보장 + 멤버 입장. 방이 없으면 생성하며 기존 멤버 전원 동기화(구 데이터 self-heal)
  private async ensureInternalRoomMember(manager: EntityManager, teamId: string, userId: string) {
    const roomRepo = manager.getRepository(TeamChatRoom);
    let room = await roomRepo.findOne({ where: { teamId, roomType: 'TEAM_INTERNAL' as any } });
    if (!room) {
      room = roomRepo.create({ teamId, roomType: 'TEAM_INTERNAL' as any, status: 'ACTIVE' as any });
      await roomRepo.save(room);
      await manager.query(
        `INSERT INTO team_chat_room_members (team_chat_room_id, team_id, user_id, joined_at)
         SELECT $1::uuid, tm.team_id, tm.user_id, NOW() FROM team_members tm
          WHERE tm.team_id = $2::uuid AND tm.status = 'ACTIVE'
         ON CONFLICT DO NOTHING`,
        [room.id, teamId],
      );
    }
    await manager.query(
      `INSERT INTO team_chat_room_members (team_chat_room_id, team_id, user_id, joined_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, NOW()) ON CONFLICT DO NOTHING`,
      [room.id, teamId, userId],
    );
    return room;
  }

  // 추방/탈퇴한 유저의 살아있는 소켓을 팀 채팅룸에서 축출 (redis adapter 경유 클러스터 전체)
  private evictFromTeamRooms(userId: string, roomIds: string[]) {
    if (!this.io || roomIds.length === 0) return;
    try {
      this.io.in(`user:${userId}`).socketsLeave(roomIds.map((r) => `teamroom:${r}`));
    } catch (e) {
      console.warn('[Teams] 소켓 축출 실패:', (e as Error).message);
    }
  }

  // ─────────────────────────────────────
  // 알림 헬퍼 — 발송 실패가 본 요청을 실패시키지 않도록 삼킨다
  // ─────────────────────────────────────

  private async sendNotification(
    userId: string,
    type: NotificationType,
    title: string,
    body: string,
    data?: Record<string, string>,
  ) {
    if (!this.notificationService) return;
    try {
      await this.notificationService.send({ userId, type, title, body, data });
    } catch (e) {
      console.warn('[Teams] 알림 발송 실패:', (e as Error).message);
    }
  }

  private async notifyTeamMembers(
    teamIds: string | string[],
    type: NotificationType,
    title: string,
    body: string,
    data?: Record<string, string>,
    excludeUserIds: string[] = [],
  ) {
    if (!this.notificationService) return;
    try {
      const ids = Array.isArray(teamIds) ? teamIds : [teamIds];
      const members = await AppDataSource.getRepository(TeamMember).find({
        where: { teamId: In(ids), status: 'ACTIVE' as any },
      });
      const targets = [...new Set(members.map((m) => m.userId))].filter(
        (id) => !excludeUserIds.includes(id),
      );
      if (targets.length === 0) return;
      await this.notificationService.sendBulk(
        targets.map((uid) => ({ userId: uid, type, title, body, data })),
      );
    } catch (e) {
      console.warn('[Teams] 팀 알림 발송 실패:', (e as Error).message);
    }
  }

  private async notifyTeamLeaders(
    teamId: string,
    type: NotificationType,
    title: string,
    body: string,
    data?: Record<string, string>,
  ) {
    if (!this.notificationService) return;
    try {
      const leaders = await AppDataSource.getRepository(TeamMember).find({
        where: { teamId, status: 'ACTIVE' as any, role: In(['CAPTAIN', 'VICE_CAPTAIN']) as any },
      });
      if (leaders.length === 0) return;
      await this.notificationService.sendBulk(
        leaders.map((m) => ({ userId: m.userId, type, title, body, data })),
      );
    } catch (e) {
      console.warn('[Teams] 리더 알림 발송 실패:', (e as Error).message);
    }
  }
}
