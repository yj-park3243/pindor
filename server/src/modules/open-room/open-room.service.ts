import { DataSource, In } from 'typeorm';
import { Server as SocketServer } from 'socket.io';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { OpenRoomStatus, ClosedReason, KickReason, MannerRatingSource } from '../../entities/enums.js';
import { OpenRoom } from '../../entities/open-room.entity.js';
import { OpenRoomMember } from '../../entities/open-room-member.entity.js';
import { OpenRoomChatRoom } from '../../entities/open-room-chat-room.entity.js';
import { OpenRoomChatMessage } from '../../entities/open-room-chat-message.entity.js';
import { OpenRoomMute } from '../../entities/open-room-mute.entity.js';
import { MannerRating } from '../../entities/manner-rating.entity.js';
import { User } from '../../entities/user.entity.js';
import { OPEN_ROOM_SPORTS, validateMemberCount, NO_BETTING_SPORTS } from './sport-rules.js';
import { openRoomQueue } from '../../queues/open-room-queue.js';
import type { NotificationService } from '../notifications/notification.service.js';

// ─────────────────────────────────────
// DTO 타입
// ─────────────────────────────────────

export interface CreateOpenRoomDto {
  sportType: string;
  title?: string;
  description?: string;
  venueName: string;
  venueLatitude: number;
  venueLongitude: number;
  scheduledAt: string;
  maxMembers: number;
  isBetting?: boolean;
  genderConstraint?: 'ANY' | 'MALE_ONLY' | 'FEMALE_ONLY';
}

export interface UpdateOpenRoomDto {
  title?: string;
  description?: string;
  venueName?: string;
  venueLatitude?: number;
  venueLongitude?: number;
  scheduledAt?: string;
  maxMembers?: number;
  isBetting?: boolean;
  genderConstraint?: 'ANY' | 'MALE_ONLY' | 'FEMALE_ONLY';
}

export interface ListOpenRoomsQuery {
  sportType?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  status?: string;
  limit?: number;
}

export interface MannerRatingItem {
  ratedUserId: string;
  score: number;
}

export interface SubmitMannerRatingsDto {
  ratings: MannerRatingItem[];
}

// ─────────────────────────────────────
// 소켓 이벤트 헬퍼
// ─────────────────────────────────────

function emitOpenRoomEvent(io: SocketServer | undefined, openRoomId: string, event: string, data: object): void {
  if (!io) return;
  io.to(`openroom:${openRoomId}`).emit(event, data);
}

export function emitOpenRoomMemberJoined(io: SocketServer | undefined, openRoomId: string, user: { id: string; nickname: string; profileImageUrl: string | null }, currentMembers: number): void {
  emitOpenRoomEvent(io, openRoomId, 'OPEN_ROOM_MEMBER_JOINED', { openRoomId, user, currentMembers });
}

export function emitOpenRoomMemberLeft(io: SocketServer | undefined, openRoomId: string, userId: string, currentMembers: number): void {
  emitOpenRoomEvent(io, openRoomId, 'OPEN_ROOM_MEMBER_LEFT', { openRoomId, userId, currentMembers });
}

export function emitOpenRoomKicked(io: SocketServer | undefined, openRoomId: string, userId: string, reason: string): void {
  // 강퇴는 해당 유저에게만 전달
  if (io) {
    io.to(`user:${userId}`).emit('OPEN_ROOM_KICKED', { openRoomId, userId, reason });
  }
}

export function emitOpenRoomUpdated(io: SocketServer | undefined, openRoomId: string, changes: object): void {
  emitOpenRoomEvent(io, openRoomId, 'OPEN_ROOM_UPDATED', { openRoomId, changes });
}

export function emitOpenRoomClosed(io: SocketServer | undefined, openRoomId: string, closedReason: string): void {
  emitOpenRoomEvent(io, openRoomId, 'OPEN_ROOM_CLOSED', { openRoomId, closedReason });
}

export function emitOpenRoomEnded(io: SocketServer | undefined, openRoomId: string, endedAt: Date): void {
  emitOpenRoomEvent(io, openRoomId, 'OPEN_ROOM_ENDED', { openRoomId, endedAt: endedAt.toISOString() });
}

export function emitOpenRoomCancelled(io: SocketServer | undefined, openRoomId: string): void {
  emitOpenRoomEvent(io, openRoomId, 'OPEN_ROOM_CANCELLED', { openRoomId });
}

// ─────────────────────────────────────
// OpenRoomService
// ─────────────────────────────────────

export class OpenRoomService {
  private openRoomRepo = this.dataSource.getRepository(OpenRoom);
  private memberRepo = this.dataSource.getRepository(OpenRoomMember);
  private chatRoomRepo = this.dataSource.getRepository(OpenRoomChatRoom);
  private chatMessageRepo = this.dataSource.getRepository(OpenRoomChatMessage);
  private muteRepo = this.dataSource.getRepository(OpenRoomMute);
  private mannerRatingRepo = this.dataSource.getRepository(MannerRating);

  constructor(
    private dataSource: DataSource,
    private notificationService?: NotificationService,
    private io?: SocketServer,
  ) {}

  // ─── 번개 생성 ───
  async createRoom(userId: string, dto: CreateOpenRoomDto): Promise<OpenRoom> {
    // sportType 검증
    if (!OPEN_ROOM_SPORTS.includes(dto.sportType)) {
      throw new AppError(ErrorCode.CONFLICT, 400, '번개를 지원하지 않는 종목입니다.');
    }

    // maxMembers 검증
    if (!validateMemberCount(dto.sportType, dto.maxMembers)) {
      throw new AppError(ErrorCode.CONFLICT, 400, '해당 종목의 인원 규칙을 위반했습니다.');
    }

    // scheduledAt 검증: 현재 + 30분 초과
    const scheduledAt = new Date(dto.scheduledAt);
    const minScheduled = new Date(Date.now() + 30 * 60 * 1000);
    if (scheduledAt <= minScheduled) {
      throw new AppError(ErrorCode.BAD_REQUEST, 400, '경기 시각은 현재 시각으로부터 30분 후 이상이어야 합니다.');
    }

    // 동시 활성 번개 3개 제한 (OPEN/CLOSED)
    const activeCount = await this.openRoomRepo.count({
      where: [
        { hostUserId: userId, status: OpenRoomStatus.OPEN },
        { hostUserId: userId, status: OpenRoomStatus.CLOSED },
      ],
    });
    if (activeCount >= 3) {
      throw new AppError(ErrorCode.CONFLICT, 409, '동시에 활성 번개는 최대 3개까지 보유할 수 있습니다.');
    }

    // 2단계 트랜잭션: chat_room 먼저 생성, open_room 생성 후 chat_room_id 채움
    const result = await this.dataSource.transaction(async (manager) => {
      // 1) open_room_chat_rooms 먼저 생성 (open_room_id는 나중에 채움)
      const chatRoom = manager.create(OpenRoomChatRoom, {
        openRoomId: null,
        status: 'ACTIVE' as any,
      });
      const savedChatRoom = await manager.save(OpenRoomChatRoom, chatRoom);

      // 2) open_rooms 생성
      const openRoom = manager.create(OpenRoom, {
        hostUserId: userId,
        sportType: dto.sportType as any,
        title: dto.title ?? null,
        description: dto.description ?? null,
        venueName: dto.venueName,
        venueLocation: () => `ST_SetSRID(ST_MakePoint(${dto.venueLongitude}, ${dto.venueLatitude}), 4326)`,
        scheduledAt,
        maxMembers: dto.maxMembers,
        currentMembers: 1,
        status: OpenRoomStatus.OPEN,
        chatRoomId: savedChatRoom.id,
        // 내기 비활성 종목은 강제 false
        isBetting: NO_BETTING_SPORTS.has(dto.sportType) ? false : (dto.isBetting ?? false),
        genderConstraint: (dto.genderConstraint ?? 'ANY') as any,
      } as any);
      const savedRoom = await manager.save(OpenRoom, openRoom);

      // 3) chat_room의 open_room_id 업데이트
      await manager.update(OpenRoomChatRoom, savedChatRoom.id, { openRoomId: savedRoom.id });

      // 4) 방장을 첫 멤버로 등록
      const member = manager.create(OpenRoomMember, {
        openRoomId: savedRoom.id,
        userId,
      });
      await manager.save(OpenRoomMember, member);

      return savedRoom;
    });

    // BullMQ Delayed Job 3개 예약
    const closeDelay = scheduledAt.getTime() - Date.now();
    const endDelay = scheduledAt.getTime() + 60 * 60 * 1000 - Date.now();
    const remindDelay = scheduledAt.getTime() - 30 * 60 * 1000 - Date.now();

    const jobData = { openRoomId: result.id, title: dto.title ?? '번개', hostUserId: userId };

    if (closeDelay > 0) {
      await openRoomQueue.add('OPEN_ROOM_CLOSE', jobData, {
        delay: closeDelay,
        jobId: `close_${result.id}`,
      });
    }

    if (endDelay > 0) {
      await openRoomQueue.add('OPEN_ROOM_END', jobData, {
        delay: endDelay,
        jobId: `end_${result.id}`,
      });
    }

    if (remindDelay > 0) {
      await openRoomQueue.add('OPEN_ROOM_REMIND', jobData, {
        delay: remindDelay,
        jobId: `remind_${result.id}`,
      });
    }

    // 좌표를 포함해 재조회
    const room = await this._findRoomWithLocation(result.id);

    // 가장 가까운 핀의 멤버들에게 비동기 푸시 알림 (번개 생성 응답 지연 방지)
    this._notifyNearbyPinMembers(userId, room, dto).catch((err) => {
      console.error('[createRoom] nearby pin push error:', err);
    });

    return room;
  }

  /** 새 번개 생성 시 가장 가까운 핀의 멤버들에게 푸시 알림 */
  private async _notifyNearbyPinMembers(
    hostUserId: string,
    room: OpenRoom,
    dto: CreateOpenRoomDto,
  ): Promise<void> {
    if (!this.notificationService) return;

    // 가장 가까운 활성 핀 조회
    const pinRows = await this.dataSource.query<Array<{ id: string; name: string }>>(
      `SELECT id, name
         FROM pins
        WHERE is_active = true
        ORDER BY center <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
        LIMIT 1`,
      [dto.venueLongitude, dto.venueLatitude],
    );
    if (pinRows.length === 0) return;

    const pin = pinRows[0];

    // 핀 멤버 조회
    const memberRows = await this.dataSource.query<Array<{ user_id: string }>>(
      `SELECT user_id FROM user_pins WHERE pin_id = $1`,
      [pin.id],
    );
    if (memberRows.length === 0) return;

    const sportName = this._sportDisplayName(dto.sportType);
    const roomTitle = dto.title ?? `${sportName} 번개`;
    const body = `${pin.name}에서 ${sportName} 번개 — ${roomTitle}`;

    for (const row of memberRows) {
      if (row.user_id === hostUserId) continue; // 방장 본인 제외
      await this.notificationService.send({
        userId: row.user_id,
        type: 'OPEN_ROOM_CREATED',
        title: '근처에 새 번개가 생겼어요',
        body,
        data: { deepLink: `/open-rooms/${room.id}`, openRoomId: room.id },
      });
    }
  }

  /** 종목 타입 → 표시 이름 (푸시 본문용) */
  private _sportDisplayName(sportType: string): string {
    const map: Record<string, string> = {
      GOLF: '골프', BILLIARDS: '당구', BILLIARDS_4BALL: '당구 4구',
      BILLIARDS_3CUSHION: '당구 3쿠션', TENNIS: '테니스', TABLE_TENNIS: '탁구',
      BADMINTON: '배드민턴', BOWLING: '볼링', SOCCER: '축구',
      BASKETBALL: '농구', BASEBALL: '야구', POLICE_AND_THIEF: '경찰과 도둑',
    };
    return map[sportType] ?? sportType;
  }

  // ─── 번개 목록 ───
  async listRooms(userId: string, query: ListOpenRoomsQuery): Promise<OpenRoom[]> {
    const { sportType, lat, lng, radiusKm = 20, status, limit = 50 } = query;
    const effectiveStatus = status ?? 'OPEN';
    const effectiveLimit = Math.min(limit, 200);

    // 양방향 차단 관계 조회
    const blockRows = await this.dataSource.query<Array<{ other_id: string }>>(
      `SELECT CASE WHEN blocker_id = $1 THEN blocked_id ELSE blocker_id END AS other_id
         FROM user_blocks
        WHERE blocker_id = $1 OR blocked_id = $1`,
      [userId],
    );
    const blockedUserIds = blockRows.map((r) => r.other_id);

    let sql = `
      SELECT r.id, r.host_user_id, r.sport_type, r.title, r.description,
             r.venue_name,
             ST_Y(r.venue_location::geometry) AS venue_latitude,
             ST_X(r.venue_location::geometry) AS venue_longitude,
             r.scheduled_at, r.max_members, r.current_members,
             r.status, r.closed_reason, r.ended_at, r.skip_manner_rating,
             r.is_betting, r.gender_constraint,
             r.chat_room_id, r.created_at, r.updated_at
        FROM open_rooms r
       WHERE r.status = $1
    `;
    const params: unknown[] = [effectiveStatus];
    let paramIdx = 2;

    if (sportType) {
      sql += ` AND r.sport_type = $${paramIdx++}`;
      params.push(sportType);
    }

    // 차단 유저 번개 제외 (strong block)
    if (blockedUserIds.length > 0) {
      sql += ` AND (r.host_user_id IS NULL OR r.host_user_id NOT IN (${blockedUserIds.map(() => `$${paramIdx++}`).join(',')}))`;
      params.push(...blockedUserIds);
    }

    // 반경 필터
    if (lat !== undefined && lng !== undefined) {
      sql += ` AND ST_DWithin(r.venue_location, ST_SetSRID(ST_MakePoint($${paramIdx++}, $${paramIdx++}), 4326)::geography, $${paramIdx++})`;
      params.push(lng, lat, Math.min(radiusKm, 100) * 1000);
    }

    sql += ` ORDER BY r.scheduled_at ASC LIMIT $${paramIdx++}`;
    params.push(effectiveLimit);

    const rows = await this.dataSource.query(sql, params);
    const rooms = rows.map(mapRoomRow);

    // 내가 참여 중인 번개 목록에 unreadCount 부여
    if (rooms.length === 0) return rooms;

    const roomIds = rooms.map((r: OpenRoom) => r.id);
    const unreadRows = await this.dataSource.query<Array<{ open_room_id: string; unread: string }>>(
      `SELECT m.open_room_id,
              COUNT(msg.id) AS unread
         FROM open_room_members m
         JOIN open_room_chat_rooms cr ON cr.open_room_id = m.open_room_id
    LEFT JOIN open_room_chat_messages msg
           ON msg.chat_room_id = cr.id
          AND (m.last_read_at IS NULL OR msg.created_at > m.last_read_at)
        WHERE m.user_id = $1
          AND m.left_at IS NULL
          AND m.kicked_at IS NULL
          AND m.open_room_id = ANY($2::uuid[])
     GROUP BY m.open_room_id`,
      [userId, roomIds],
    );
    const unreadMap = new Map(unreadRows.map((r) => [r.open_room_id, parseInt(r.unread, 10)]));

    return rooms.map((r: OpenRoom) => ({
      ...r,
      unreadCount: unreadMap.get(r.id) ?? 0,
    }));
  }

  // ─── 번개 상세 ───
  async getRoom(userId: string, roomId: string): Promise<OpenRoom & { members: OpenRoomMember[]; unreadCount: number }> {
    // 차단 관계 확인 (strong block)
    const room = await this._findRoomWithLocation(roomId);
    if (!room) {
      throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    }

    if (room.hostUserId) {
      const isBlocked = await this._isBlocked(userId, room.hostUserId);
      if (isBlocked) {
        throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
      }
    }

    const members = await this.memberRepo.find({
      where: { openRoomId: roomId },
      relations: { user: true },
      order: { joinedAt: 'ASC' },
    });

    const unreadCount = await this.getUnreadCount(userId, roomId);

    return { ...room, members, unreadCount };
  }

  // ─── 번개 수정 (방장 전용, OPEN 상태만) ───
  async updateRoom(userId: string, roomId: string, dto: UpdateOpenRoomDto): Promise<OpenRoom> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    if (room.hostUserId !== userId) throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '방장만 수정할 수 있습니다.');
    if (room.status !== OpenRoomStatus.OPEN) throw AppError.conflict(ErrorCode.CONFLICT, '모집 중인 번개만 수정할 수 있습니다.');

    if (dto.maxMembers !== undefined && !validateMemberCount(room.sportType, dto.maxMembers)) {
      throw new AppError(ErrorCode.CONFLICT, 400, '해당 종목의 인원 규칙을 위반했습니다.');
    }

    if (dto.scheduledAt !== undefined) {
      const newScheduledAt = new Date(dto.scheduledAt);
      const minScheduled = new Date(Date.now() + 30 * 60 * 1000);
      if (newScheduledAt <= minScheduled) {
        throw new AppError(ErrorCode.BAD_REQUEST, 400, '경기 시각은 현재 시각으로부터 30분 후 이상이어야 합니다.');
      }
    }

    const updatePayload: Partial<OpenRoom> = {};
    if (dto.title !== undefined) updatePayload.title = dto.title;
    if (dto.description !== undefined) updatePayload.description = dto.description;
    if (dto.venueName !== undefined) updatePayload.venueName = dto.venueName;
    if (dto.maxMembers !== undefined) updatePayload.maxMembers = dto.maxMembers;
    if (dto.scheduledAt !== undefined) updatePayload.scheduledAt = new Date(dto.scheduledAt);
    if (dto.isBetting !== undefined) updatePayload.isBetting = dto.isBetting;
    if (dto.genderConstraint !== undefined) (updatePayload as any).genderConstraint = dto.genderConstraint;

    // 좌표 변경 처리 (raw SQL update)
    if (dto.venueLatitude !== undefined && dto.venueLongitude !== undefined) {
      await this.dataSource.query(
        `UPDATE open_rooms SET venue_location = ST_SetSRID(ST_MakePoint($1, $2), 4326) WHERE id = $3`,
        [dto.venueLongitude, dto.venueLatitude, roomId],
      );
    }

    await this.openRoomRepo.update(roomId, updatePayload);

    // scheduledAt 변경 시 BullMQ 작업 재예약
    if (dto.scheduledAt !== undefined) {
      const newScheduledAt = new Date(dto.scheduledAt);
      await this._rescheduleJobs(roomId, newScheduledAt, room.title ?? '번개', userId);
    }

    const updatedRoom = await this._findRoomWithLocation(roomId);

    // 소켓 이벤트 발행
    emitOpenRoomUpdated(this.io, roomId, dto);

    // 참여자 전원 푸시 알림
    await this._notifyActiveMembers(roomId, userId, {
      type: 'OPEN_ROOM_UPDATED',
      titleStr: '번개 정보가 변경되었습니다',
      body: `${room.title ?? '번개'}의 일정 또는 장소가 변경되었습니다`,
      deepLink: `/open-rooms/${roomId}`,
    });

    return updatedRoom;
  }

  // ─── 번개 참여 ───
  async joinRoom(userId: string, roomId: string): Promise<{ chatRoomId: string }> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');

    if (room.status === OpenRoomStatus.ENDED) throw AppError.conflict(ErrorCode.CONFLICT, '이미 종료된 번개입니다.');
    if (room.status === OpenRoomStatus.CANCELLED) throw AppError.conflict(ErrorCode.CONFLICT, '취소된 번개입니다.');
    if (room.status === OpenRoomStatus.CLOSED) throw AppError.conflict(ErrorCode.CONFLICT, '모집이 마감된 번개입니다.');

    // 강퇴 여부 확인
    const kicked = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId },
      // kicked_at IS NOT NULL
    });
    if (kicked?.kickedAt) throw AppError.conflict(ErrorCode.CONFLICT, '이 번개에서 강퇴된 사용자입니다.');

    // 이미 참여 중 여부 확인
    if (kicked && !kicked.leftAt && !kicked.kickedAt) {
      throw AppError.conflict(ErrorCode.CONFLICT, '이미 참여 중인 번개입니다.');
    }

    // 정원 확인
    if (room.currentMembers >= room.maxMembers) {
      throw AppError.conflict(ErrorCode.CONFLICT, '정원이 초과되었습니다.');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      // 멤버 추가 (재참여는 새 row 삽입)
      const member = manager.create(OpenRoomMember, {
        openRoomId: roomId,
        userId,
      });
      await manager.save(OpenRoomMember, member);

      // current_members +1
      await manager.increment(OpenRoom, { id: roomId }, 'currentMembers', 1);

      // 정원 도달 시 CLOSED(FULL) 전환
      const newCount = room.currentMembers + 1;
      let newStatus = room.status;
      if (newCount >= room.maxMembers) {
        await manager.update(OpenRoom, roomId, {
          status: OpenRoomStatus.CLOSED,
          closedReason: ClosedReason.FULL,
        });
        newStatus = OpenRoomStatus.CLOSED;
      }

      return { newCount, newStatus };
    });

    // 정원 도달 시 CLOSED 소켓 이벤트
    if (result.newStatus === OpenRoomStatus.CLOSED) {
      emitOpenRoomClosed(this.io, roomId, ClosedReason.FULL);
    }

    // 참여 소켓 이벤트
    const userRow = await this.dataSource.query<Array<{ id: string; nickname: string; profile_image_url: string | null }>>(
      `SELECT id, nickname, profile_image_url FROM users WHERE id = $1`,
      [userId],
    );
    if (userRow.length > 0) {
      const u = userRow[0];
      emitOpenRoomMemberJoined(this.io, roomId, {
        id: u.id,
        nickname: u.nickname,
        profileImageUrl: u.profile_image_url,
      }, result.newCount);
    }

    // 방장에게 새 참여자 알림 (방장 ≠ 신규 참여자)
    if (room.hostUserId && room.hostUserId !== userId) {
      const userNick = userRow[0]?.nickname ?? '누군가';
      const isMuted = await this._isMuted(room.hostUserId, roomId);
      if (!isMuted) {
        await this.notificationService?.send({
          userId: room.hostUserId,
          type: 'OPEN_ROOM_MEMBER_JOINED',
          title: '새 참여자가 입장했습니다',
          body: `${userNick}님이 ${room.title ?? '번개'}에 참여했습니다`,
          data: { deepLink: `/open-rooms/${roomId}`, openRoomId: roomId },
        });
      }
    }

    return { chatRoomId: room.chatRoomId! };
  }

  // ─── 번개 퇴장 (자발적) ───
  async leaveRoom(userId: string, roomId: string): Promise<void> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');

    if (room.hostUserId === userId) {
      throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '방장은 퇴장할 수 없습니다. 번개를 종료하거나 삭제해 주세요.');
    }

    const member = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId },
    });
    if (!member || member.leftAt || member.kickedAt) {
      throw AppError.notFound(ErrorCode.NOT_FOUND, '활성 멤버가 아닙니다.');
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.update(OpenRoomMember, member.id, { leftAt: new Date() });
      await manager.decrement(OpenRoom, { id: roomId }, 'currentMembers', 1);

      // CLOSED(FULL) → OPEN 복귀
      if (room.status === OpenRoomStatus.CLOSED && room.closedReason === ClosedReason.FULL) {
        const updated = await manager.findOne(OpenRoom, { where: { id: roomId } });
        if (updated && updated.currentMembers < updated.maxMembers) {
          await manager.update(OpenRoom, roomId, {
            status: OpenRoomStatus.OPEN,
            closedReason: null,
          });
        }
      }
    });

    // 번개의 최신 currentMembers 조회
    const updated = await this.openRoomRepo.findOne({ where: { id: roomId } });
    emitOpenRoomMemberLeft(this.io, roomId, userId, updated?.currentMembers ?? 0);
  }

  // ─── 번개 종료 (방장 수동) ───
  async endRoom(userId: string, roomId: string): Promise<void> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    if (room.hostUserId !== userId) throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '방장만 종료할 수 있습니다.');
    if (room.status === OpenRoomStatus.ENDED) throw AppError.conflict(ErrorCode.CONFLICT, '이미 종료된 번개입니다.');
    if (room.status === OpenRoomStatus.CANCELLED) throw AppError.conflict(ErrorCode.CONFLICT, '취소된 번개입니다.');

    const endedAt = new Date();
    await this.openRoomRepo.update(roomId, { status: OpenRoomStatus.ENDED, endedAt });

    emitOpenRoomEnded(this.io, roomId, endedAt);

    // 참여자(방장 제외)에게 종료 푸시
    if (!room.skipMannerRating) {
      await this._notifyActiveMembers(roomId, userId, {
        type: 'OPEN_ROOM_ENDED',
        titleStr: '경기가 종료되었습니다',
        body: `${room.title ?? '번개'}을 함께한 분들을 평가해 주세요`,
        deepLink: `/open-rooms/${roomId}/manner-ratings`,
      });
    }
  }

  // ─── 번개 삭제 (soft delete → CANCELLED) ───
  async cancelRoom(userId: string, roomId: string): Promise<void> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    if (room.hostUserId !== userId) throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '방장만 삭제할 수 있습니다.');
    if (room.status === OpenRoomStatus.ENDED) throw AppError.conflict(ErrorCode.CONFLICT, '이미 종료된 번개입니다.');
    if (room.status === OpenRoomStatus.CANCELLED) throw AppError.conflict(ErrorCode.CONFLICT, '이미 취소된 번개입니다.');

    await this.openRoomRepo.update(roomId, { status: OpenRoomStatus.CANCELLED });
    emitOpenRoomCancelled(this.io, roomId);
  }

  // ─── 참여자 목록 ───
  async listMembers(roomId: string): Promise<OpenRoomMember[]> {
    return this.memberRepo.find({
      where: { openRoomId: roomId },
      relations: { user: true },
      order: { joinedAt: 'ASC' },
    });
  }

  // ─── 강퇴 (방장 전용) ───
  async kickMember(userId: string, roomId: string, targetUserId: string, reason?: KickReason): Promise<void> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    if (room.hostUserId !== userId) throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '방장만 강퇴할 수 있습니다.');
    if (room.status === OpenRoomStatus.ENDED) throw AppError.conflict(ErrorCode.CONFLICT, '종료된 번개에서는 강퇴할 수 없습니다.');
    if (room.status === OpenRoomStatus.CANCELLED) throw AppError.conflict(ErrorCode.CONFLICT, '취소된 번개에서는 강퇴할 수 없습니다.');
    if (userId === targetUserId) throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '자기 자신을 강퇴할 수 없습니다.');

    const member = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId: targetUserId },
    });
    if (!member || member.leftAt || member.kickedAt) {
      throw AppError.notFound(ErrorCode.NOT_FOUND, '해당 멤버를 찾을 수 없습니다.');
    }

    const kickReason = reason ?? KickReason.OTHER;
    await this.dataSource.transaction(async (manager) => {
      await manager.update(OpenRoomMember, member.id, {
        kickedAt: new Date(),
        kickReason,
      });
      await manager.decrement(OpenRoom, { id: roomId }, 'currentMembers', 1);
    });

    // 소켓 이벤트 (강퇴된 유저에게만)
    emitOpenRoomKicked(this.io, roomId, targetUserId, kickReason);

    // 강퇴 푸시 (음소거 무관 전달)
    await this.notificationService?.send({
      userId: targetUserId,
      type: 'OPEN_ROOM_KICKED',
      title: '번개에서 퇴장되었습니다',
      body: `${room.title ?? '번개'}에서 퇴장 처리되었습니다`,
      data: { openRoomId: roomId, deepLink: `/open-rooms/${roomId}` },
    });
  }

  // ─── 채팅 메시지 목록 (cursor 기반) ───
  async listMessages(userId: string, roomId: string, cursor?: string, limit = 50): Promise<{
    data: OpenRoomChatMessage[];
    meta: { cursor: string | null; hasMore: boolean };
  }> {
    const effectiveLimit = Math.min(limit, 100);
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');

    // ENDED 상태 90일 조회 가능 (아직 아카이브 배치 없으므로 단순 조회)
    // sender 관계 join 대신 senderId 수집 후 별도 lookup (typeorm 관계 메타데이터 회피)
    // orderBy는 DB 컬럼명('created_at')이 아닌 엔티티 property path('createdAt') 사용.
    // take()+joinAttributes 조합 시 TypeORM이 distinct alias 서브쿼리 경로로 진입하면서
    // findColumnWithPropertyPath(propertyPath)로 컬럼 메타데이터를 찾는데,
    // snake_case를 넘기면 undefined → column.databaseName TypeError 발생(과거 500 에러 원인).
    const qb = this.chatMessageRepo
      .createQueryBuilder('msg')
      .where('msg.chatRoomId = :chatRoomId', { chatRoomId: room.chatRoomId })
      .orderBy('msg.createdAt', 'DESC')
      .take(effectiveLimit + 1);

    if (cursor) {
      qb.andWhere('msg.createdAt < :cursor', { cursor: new Date(cursor) });
    }

    const messages = await qb.getMany();
    const hasMore = messages.length > effectiveLimit;
    const items = hasMore ? messages.slice(0, effectiveLimit) : messages;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    // sender 일괄 lookup
    const senderIds = Array.from(new Set(items.map((m) => m.senderId).filter((v): v is string => !!v)));
    const senders = senderIds.length
      ? await this.dataSource.getRepository(User).find({
          where: { id: In(senderIds) },
          select: { id: true, nickname: true, profileImageUrl: true },
        })
      : [];
    const senderMap = new Map(senders.map((u) => [u.id, u]));
    const enriched = items.map((m) => ({
      ...m,
      sender: m.senderId ? senderMap.get(m.senderId) ?? null : null,
    }));

    return { data: enriched as any, meta: { cursor: nextCursor, hasMore } };
  }

  // ─── 채팅 메시지 전송 (HTTP 폴백) ───
  // 소켓 SEND_OPEN_ROOM_MESSAGE 핸들러와 동일한 검증·저장·브로드캐스트를 HTTP로 재현한다.
  // rate-limit은 소켓 전용(in-memory)이라 생략. 반환/브로드캐스트 페이로드는 소켓 NEW_MESSAGE와 동일 필드.
  async sendMessage(
    userId: string,
    roomId: string,
    dto: { content?: string; messageType?: string; extraData?: Record<string, unknown> },
  ): Promise<{
    id: string;
    roomId: string;
    openRoomId: string;
    senderId: string;
    sender: { id: string; nickname: string; profileImageUrl: string | null } | null;
    content: string;
    messageType: string;
    extraData: Record<string, unknown>;
    createdAt: Date;
  }> {
    const allowedTypes = ['TEXT', 'IMAGE', 'LOCATION', 'SYSTEM'];
    const msgType = (dto.messageType ?? 'TEXT').toUpperCase();

    if (!allowedTypes.includes(msgType)) {
      throw AppError.badRequest(ErrorCode.BAD_REQUEST, `지원하지 않는 메시지 타입입니다: ${msgType}`);
    }

    // TEXT는 content 필수. 나머지(IMAGE/LOCATION/SYSTEM)는 content 없어도 허용.
    if (msgType === 'TEXT' && !dto.content) {
      throw AppError.badRequest(ErrorCode.BAD_REQUEST, '텍스트 메시지는 내용이 필요합니다.');
    }
    if (msgType === 'IMAGE' && !dto.extraData?.imageUrl) {
      throw AppError.badRequest(ErrorCode.BAD_REQUEST, '이미지 메시지는 imageUrl이 필요합니다.');
    }
    if (msgType === 'LOCATION') {
      if (dto.extraData?.latitude == null || dto.extraData?.longitude == null) {
        throw AppError.badRequest(ErrorCode.BAD_REQUEST, '위치 메시지는 latitude, longitude가 필요합니다.');
      }
    }
    if (msgType === 'SYSTEM') {
      const systemType = dto.extraData?.systemType as string | undefined;
      if (!systemType || !['COIN_FLIP', 'NUMBER_DRAW'].includes(systemType)) {
        throw AppError.badRequest(ErrorCode.BAD_REQUEST, 'SYSTEM 메시지는 systemType(COIN_FLIP|NUMBER_DRAW)이 필요합니다.');
      }
    }

    const contentStr = dto.content ?? '';
    if (contentStr.length > 2000) {
      throw AppError.badRequest(ErrorCode.CHAT_MESSAGE_TOO_LONG);
    }

    // 활성 멤버 확인
    const activeMember = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId },
    });
    if (!activeMember || activeMember.leftAt || activeMember.kickedAt) {
      throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '참여 중인 룸에서만 메시지를 전송할 수 있습니다.');
    }

    // chat_room 조회
    const chatRoom = await this.chatRoomRepo.findOne({
      where: { openRoomId: roomId },
    });
    if (!chatRoom) {
      throw AppError.notFound(ErrorCode.CHAT_ROOM_NOT_FOUND, '채팅방을 찾을 수 없습니다.');
    }

    // 메시지 저장
    const newMsg = this.chatMessageRepo.create({
      chatRoomId: chatRoom.id,
      senderId: userId,
      messageType: msgType as any,
      content: contentStr,
      extraData: dto.extraData ?? {},
    });
    const savedMsg = await this.chatMessageRepo.save(newMsg);

    // lastMessageAt 업데이트
    await this.chatRoomRepo.update(chatRoom.id, { lastMessageAt: savedMsg.createdAt });

    // sender 정보 로드
    const senderRow = await this.dataSource.getRepository(User).findOne({
      where: { id: userId },
      select: { id: true, nickname: true, profileImageUrl: true },
    });

    const payload = {
      id: savedMsg.id,
      roomId: chatRoom.id,
      openRoomId: roomId,
      senderId: userId,
      sender: senderRow
        ? { id: senderRow.id, nickname: senderRow.nickname, profileImageUrl: senderRow.profileImageUrl }
        : null,
      content: savedMsg.content ?? '',
      messageType: savedMsg.messageType as string,
      extraData: savedMsg.extraData,
      createdAt: savedMsg.createdAt,
    };

    // 채팅 룸 소켓에 브로드캐스트 (소켓 경로와 동일하게 room:${chatRoomId})
    if (this.io) {
      this.io.to(`room:${chatRoom.id}`).emit('NEW_MESSAGE', payload);
    }

    return payload;
  }

  // ─── 읽음 처리 ───
  // open_room_members.last_read_at을 현재 시각으로 갱신 (활성 멤버만 허용)
  async markRead(userId: string, roomId: string): Promise<Date> {
    const member = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId },
    });
    if (!member || member.leftAt || member.kickedAt) {
      throw AppError.forbidden(ErrorCode.AUTH_FORBIDDEN, '활성 멤버만 읽음 처리를 할 수 있습니다.');
    }
    const now = new Date();
    await this.memberRepo.update(member.id, { lastReadAt: now });
    return now;
  }

  // ─── unread count 계산 ───
  // 해당 멤버의 last_read_at 이후 메시지 수
  async getUnreadCount(userId: string, roomId: string): Promise<number> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room?.chatRoomId) return 0;

    const member = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId },
    });
    if (!member) return 0;

    const rows = await this.dataSource.query<Array<{ count: string }>>(
      `SELECT COUNT(*) AS count
         FROM open_room_chat_messages
        WHERE chat_room_id = $1
          AND ($2::timestamptz IS NULL OR created_at > $2)`,
      [room.chatRoomId, member.lastReadAt ?? null],
    );
    return parseInt(rows[0]?.count ?? '0', 10);
  }

  // ─── 매너 평가 제출 ───
  async submitMannerRatings(userId: string, roomId: string, dto: SubmitMannerRatingsDto): Promise<void> {
    const room = await this.openRoomRepo.findOne({ where: { id: roomId } });
    if (!room) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    if (room.status !== OpenRoomStatus.ENDED) {
      throw AppError.conflict(ErrorCode.CONFLICT, '종료된 번개에서만 매너 평가를 제출할 수 있습니다.');
    }

    // 72시간 제한
    if (room.endedAt) {
      const expiredAt = new Date(room.endedAt.getTime() + 72 * 60 * 60 * 1000);
      if (new Date() > expiredAt) {
        throw AppError.conflict(ErrorCode.CONFLICT, '매너 평가 기간이 만료되었습니다.');
      }
    }

    // 평가자 참여 여부 확인
    const raterMember = await this.memberRepo.findOne({
      where: { openRoomId: roomId, userId },
    });
    if (!raterMember) {
      throw AppError.badRequest(ErrorCode.BAD_REQUEST, '해당 번개의 참여자가 아닙니다.');
    }

    for (const item of dto.ratings) {
      if (item.score < 1 || item.score > 5) {
        throw AppError.badRequest(ErrorCode.BAD_REQUEST, '점수는 1~5점 사이여야 합니다.');
      }
      if (item.ratedUserId === userId) {
        throw AppError.badRequest(ErrorCode.BAD_REQUEST, '자신을 평가할 수 없습니다.');
      }

      // 피평가자 참여 여부 확인
      const targetMember = await this.memberRepo.findOne({
        where: { openRoomId: roomId, userId: item.ratedUserId },
      });
      if (!targetMember) {
        throw AppError.badRequest(ErrorCode.BAD_REQUEST, `${item.ratedUserId}는 이 번개의 참여자가 아닙니다.`);
      }

      // 중복 평가 확인 (부분 인덱스가 DB에서 보장하지만 사전 체크)
      const existing = await this.mannerRatingRepo.findOne({
        where: {
          openRoomId: roomId,
          raterId: userId,
          ratedUserId: item.ratedUserId,
          source: MannerRatingSource.OPEN_ROOM,
        },
      });
      if (existing) {
        throw AppError.conflict(ErrorCode.CONFLICT, '이미 평가한 사용자입니다.');
      }

      // 피평가자의 sports_profile 조회 (동일 종목)
      const profileRows = await this.dataSource.query<Array<{ id: string }>>(
        `SELECT id FROM sports_profiles WHERE user_id = $1 AND sport_type = $2 LIMIT 1`,
        [item.ratedUserId, room.sportType],
      );
      const profileId = profileRows[0]?.id;
      if (!profileId) continue; // 프로필 없으면 스킵

      // manner_rating 저장
      const rating = this.mannerRatingRepo.create({
        openRoomId: roomId,
        raterId: userId,
        ratedUserId: item.ratedUserId,
        ratedProfileId: profileId,
        score: item.score,
        source: MannerRatingSource.OPEN_ROOM,
      });
      await this.mannerRatingRepo.save(rating);

      // sports_profiles.manner_total / manner_count 갱신
      await this.dataSource.query(
        `UPDATE sports_profiles
            SET manner_total = manner_total + $1,
                manner_count = manner_count + 1
          WHERE id = $2`,
        [item.score, profileId],
      );
    }
  }

  // ─── 음소거 토글 ───
  async muteRoom(userId: string, roomId: string): Promise<void> {
    const existing = await this.muteRepo.findOne({ where: { userId, openRoomId: roomId } });
    if (existing) return; // 이미 음소거 중

    const mute = this.muteRepo.create({ userId, openRoomId: roomId });
    await this.muteRepo.save(mute);
  }

  async unmuteRoom(userId: string, roomId: string): Promise<void> {
    await this.muteRepo.delete({ userId, openRoomId: roomId });
  }

  // ─────────────────────────────────��───
  // 내부 헬퍼
  // ─────────────────────────────────────

  private async _findRoomWithLocation(roomId: string): Promise<OpenRoom> {
    const rows = await this.dataSource.query<any[]>(
      `SELECT id, host_user_id, sport_type, title, description,
              venue_name,
              ST_Y(venue_location::geometry) AS venue_latitude,
              ST_X(venue_location::geometry) AS venue_longitude,
              scheduled_at, max_members, current_members,
              status, closed_reason, ended_at, skip_manner_rating,
              is_betting, gender_constraint,
              chat_room_id, created_at, updated_at
         FROM open_rooms WHERE id = $1`,
      [roomId],
    );
    if (!rows[0]) throw AppError.notFound(ErrorCode.NOT_FOUND, '번개를 찾을 수 없습니다.');
    return mapRoomRow(rows[0]);
  }

  private async _isBlocked(userA: string, userB: string): Promise<boolean> {
    const rows = await this.dataSource.query<Array<{ count: string }>>(
      `SELECT COUNT(*) AS count FROM user_blocks
        WHERE (blocker_id = $1 AND blocked_id = $2)
           OR (blocker_id = $2 AND blocked_id = $1)`,
      [userA, userB],
    );
    return parseInt(rows[0]?.count ?? '0', 10) > 0;
  }

  private async _isMuted(userId: string, openRoomId: string): Promise<boolean> {
    const count = await this.muteRepo.count({ where: { userId, openRoomId } });
    return count > 0;
  }

  /** 활성 멤버(좌장 제외) 전원에게 푸시 알림 발송 */
  private async _notifyActiveMembers(
    roomId: string,
    excludeUserId: string,
    payload: { type: any; titleStr: string; body: string; deepLink: string },
  ): Promise<void> {
    const members = await this.memberRepo.find({
      where: { openRoomId: roomId },
    });
    const activeMembers = members.filter(
      (m) => !m.leftAt && !m.kickedAt && m.userId !== excludeUserId,
    );
    for (const member of activeMembers) {
      const isMuted = await this._isMuted(member.userId, roomId);
      if (isMuted) continue;
      await this.notificationService?.send({
        userId: member.userId,
        type: payload.type,
        title: payload.titleStr,
        body: payload.body,
        data: { deepLink: payload.deepLink, openRoomId: roomId },
      });
    }
  }

  /** BullMQ 작업 재예약 (scheduledAt 변경 시) */
  private async _rescheduleJobs(
    openRoomId: string,
    newScheduledAt: Date,
    title: string,
    hostUserId: string,
  ): Promise<void> {
    // 기존 작업 제거
    for (const prefix of ['close', 'end', 'remind']) {
      const job = await openRoomQueue.getJob(`${prefix}_${openRoomId}`);
      if (job) await job.remove();
    }

    const jobData = { openRoomId, title, hostUserId };
    const closeDelay = newScheduledAt.getTime() - Date.now();
    const endDelay = newScheduledAt.getTime() + 60 * 60 * 1000 - Date.now();
    const remindDelay = newScheduledAt.getTime() - 30 * 60 * 1000 - Date.now();

    if (closeDelay > 0) {
      await openRoomQueue.add('OPEN_ROOM_CLOSE', jobData, { delay: closeDelay, jobId: `close_${openRoomId}` });
    }
    if (endDelay > 0) {
      await openRoomQueue.add('OPEN_ROOM_END', jobData, { delay: endDelay, jobId: `end_${openRoomId}` });
    }
    if (remindDelay > 0) {
      await openRoomQueue.add('OPEN_ROOM_REMIND', jobData, { delay: remindDelay, jobId: `remind_${openRoomId}` });
    }
  }
}

// ─────────────────────────────────────
// DB row → OpenRoom 매핑 헬퍼
// ─────────────────────────────────────

function mapRoomRow(row: any): OpenRoom {
  const room = new OpenRoom();
  room.id = row.id;
  room.hostUserId = row.host_user_id;
  room.sportType = row.sport_type;
  room.title = row.title;
  room.description = row.description;
  room.venueName = row.venue_name;
  // 클라이언트가 위도/경도로 읽을 수 있도록 가상 필드 추가
  (room as any).venueLatitude = typeof row.venue_latitude === 'string'
    ? parseFloat(row.venue_latitude)
    : row.venue_latitude;
  (room as any).venueLongitude = typeof row.venue_longitude === 'string'
    ? parseFloat(row.venue_longitude)
    : row.venue_longitude;
  room.scheduledAt = row.scheduled_at;
  room.maxMembers = row.max_members;
  room.currentMembers = row.current_members;
  room.status = row.status;
  room.closedReason = row.closed_reason;
  room.endedAt = row.ended_at;
  room.skipMannerRating = row.skip_manner_rating;
  room.isBetting = row.is_betting ?? false;
  room.genderConstraint = row.gender_constraint ?? 'ANY';
  room.chatRoomId = row.chat_room_id;
  room.createdAt = row.created_at;
  room.updatedAt = row.updated_at;
  return room;
}
