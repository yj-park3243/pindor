import { IsNull, LessThan, MoreThan, Not } from 'typeorm';
import { AppDataSource } from '../../config/database.js';
import { redis } from '../../config/redis.js';
import { ChatRoom } from '../../entities/chat-room.entity.js';
import { Match } from '../../entities/match.entity.js';
import { Message } from '../../entities/message.entity.js';
import { User } from '../../entities/user.entity.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';

export class ChatService {
  private chatRoomRepo = AppDataSource.getRepository(ChatRoom);
  private matchRepo = AppDataSource.getRepository(Match);
  private messageRepo = AppDataSource.getRepository(Message);
  private userRepo = AppDataSource.getRepository(User);

  // ─────────────────────────────────────
  // 채팅방 목록 조회
  // ─────────────────────────────────────

  async getChatRooms(userId: string) {
    // 사용자가 참여한 매치의 채팅방 조회
    // Match 엔티티가 chatRoomId를 외래키로 가지므로, Match를 통해 조회
    const matches = await this.matchRepo.find({
      where: [
        { requesterProfile: { userId } },
        { opponentProfile: { userId } },
      ],
      relations: {
        requesterProfile: { user: true },
        opponentProfile: { user: true },
      },
    });

    if (matches.length === 0) return [];

    const chatRoomIds = matches
      .map((m) => m.chatRoomId)
      .filter((id): id is string => id !== null);

    if (chatRoomIds.length === 0) return [];

    // 채팅방 목록 조회 (status 필터 + 최신순 정렬)
    const rooms = await this.chatRoomRepo
      .createQueryBuilder('room')
      .where('room.id IN (:...ids)', { ids: chatRoomIds })
      .andWhere("room.status != 'ARCHIVED'")
      .orderBy('room.last_message_at', 'DESC', 'NULLS LAST')
      .getMany();

    // 마지막 메시지를 채팅방별로 조회
    const lastMessages = await Promise.all(
      chatRoomIds.map((id) =>
        this.messageRepo.findOne({
          where: { chatRoomId: id, isDeleted: false },
          order: { createdAt: 'DESC' },
        }),
      ),
    );

    const lastMessageMap = new Map<string, Message | null>();
    chatRoomIds.forEach((id, idx) => lastMessageMap.set(id, lastMessages[idx] ?? null));

    // 읽지 않은 메시지 수 (상대가 보낸 메시지 중 read_at이 null인 것)
    const unreadCounts = await this.messageRepo
      .createQueryBuilder('m')
      .select('m.chat_room_id', 'roomId')
      .addSelect('COUNT(*)', 'count')
      .where('m.chat_room_id IN (:...ids)', { ids: chatRoomIds })
      .andWhere('m.sender_id != :userId', { userId })
      .andWhere('m.read_at IS NULL')
      .andWhere('m.is_deleted = false')
      .andWhere("m.message_type != 'SYSTEM'")
      .groupBy('m.chat_room_id')
      .getRawMany<{ roomId: string; count: string }>();

    const unreadMap = new Map<string, number>();
    for (const row of unreadCounts) {
      unreadMap.set(row.roomId, parseInt(row.count, 10));
    }

    const matchByChatRoomId = new Map<string, typeof matches[0]>();
    for (const match of matches) {
      if (match.chatRoomId) {
        matchByChatRoomId.set(match.chatRoomId, match);
      }
    }

    return rooms
      .map((room) => {
        const match = matchByChatRoomId.get(room.id);
        if (!match) return null;

        const isRequester = match.requesterProfile.userId === userId;
        const opponent = isRequester ? match.opponentProfile : match.requesterProfile;
        const lastMessage = lastMessageMap.get(room.id) ?? null;

        return {
          id: room.id,
          matchId: room.matchId,
          status: room.status,
          opponent: {
            id: opponent.user.id,
            nickname: opponent.user.nickname,
            profileImageUrl: opponent.user.profileImageUrl,
          },
          lastMessage: lastMessage
            ? {
                content:
                  lastMessage.messageType === 'IMAGE'
                    ? '사진을 보냈습니다'
                    : lastMessage.messageType === 'LOCATION'
                    ? '위치를 공유했습니다'
                    : lastMessage.content,
                createdAt: lastMessage.createdAt,
              }
            : null,
          unreadCount:
            ['COMPLETED', 'CANCELLED'].includes(match.status as string)
              ? 0
              : (unreadMap.get(room.id) ?? 0),
          lastMessageAt: room.lastMessageAt,
          createdAt: room.createdAt,
        };
      })
      .filter(Boolean);
  }

  // ─────────────────────────────────────
  // 메시지 목록 (cursor 기반 페이지네이션)
  // ─────────────────────────────────────

  async getMessages(
    userId: string,
    roomId: string,
    opts: { cursor?: string; after?: string; limit?: number } = {},
  ) {
    const { cursor, after, limit = 50 } = opts;

    // 채팅방 참여자 확인
    await this.validateRoomParticipant(userId, roomId);

    const where: any = { chatRoomId: roomId, isDeleted: false };
    if (cursor) {
      where.createdAt = LessThan(new Date(cursor));
    }
    if (after) {
      where.createdAt = MoreThan(new Date(after));
    }

    const messages = await this.messageRepo.find({
      where,
      relations: { sender: true },
      order: { createdAt: 'DESC' },
      take: limit + 1,
    });

    const hasMore = messages.length > limit;
    const items = hasMore ? messages.slice(0, limit) : messages;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    return { items: items.reverse(), nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // HTTP Fallback: 메시지 전송
  // ─────────────────────────────────────

  async sendMessage(
    userId: string,
    roomId: string,
    dto: {
      messageType: 'TEXT' | 'IMAGE' | 'SYSTEM' | 'SCHEDULE_PROPOSAL' | 'LOCATION';
      content?: string;
      imageUrl?: string;
      extraData?: Record<string, unknown>;
    },
  ) {
    await this.validateRoomParticipant(userId, roomId);

    if (dto.messageType === 'TEXT' && dto.content) {
      if (dto.content.length > 2000) {
        throw AppError.badRequest(ErrorCode.CHAT_MESSAGE_TOO_LONG);
      }
    }

    // LOCATION 타입: content를 기본값으로 설정
    if (dto.messageType === 'LOCATION' && !dto.content) {
      dto.content = '위치를 공유했습니다';
    }

    const message = this.messageRepo.create({
      chatRoomId: roomId,
      senderId: userId,
      messageType: dto.messageType as any,
      content: dto.content,
      imageUrl: dto.imageUrl,
      extraData: dto.extraData ?? {},
    });

    const saved = await this.messageRepo.save(message);

    // sender 정보 로드
    const withSender = await this.messageRepo.findOne({
      where: { id: saved.id },
      relations: { sender: true },
    });

    // 채팅방 lastMessageAt 업데이트
    await this.chatRoomRepo.update(roomId, { lastMessageAt: saved.createdAt });

    return withSender!;
  }

  // ─────────────────────────────────────
  // 채팅 메시지 알림 헬퍼 (상대방에게 notification + FCM 푸시)
  // chat.gateway 의 SEND_MESSAGE 핸들러와 동일한 방식.
  // SYSTEM 메시지(숫자뽑기/동전던지기/게임결과 등)도 일반 채팅과 같은 푸시/배지/토스트를 받도록 한다.
  // ─────────────────────────────────────
  private async _emitChatNotification(params: {
    roomId: string;
    senderId: string;
    senderNickname: string;
    notifType: string;
    title: string;
    body: string;
  }): Promise<void> {
    const { roomId, senderId, senderNickname, notifType, title, body } = params;

    try {
      const match = await this.matchRepo.findOne({
        where: { chatRoomId: roomId },
        relations: { requesterProfile: true, opponentProfile: true },
      });
      if (!match) return;

      const opponentUserId =
        match.requesterProfile.userId === senderId
          ? match.opponentProfile.userId
          : match.requesterProfile.userId;

      const payload = {
        type: notifType,
        title,
        body,
        data: {
          roomId,
          senderId,
          senderNickname,
          deepLink: `/chats/${roomId}`,
        },
        createdAt: new Date().toISOString(),
      };

      const io = (global as any).__io;
      if (io) {
        io.to(`user:${opponentUserId}`).emit('notification', payload);
      }

      await redis.publish(
        'push_notification',
        JSON.stringify({
          userId: opponentUserId,
          type: notifType,
          title,
          body,
          data: payload.data,
          saveToDb: false,
        }),
      );
    } catch (err) {
      console.warn('[ChatService] _emitChatNotification 실패:', err);
    }
  }

  // ─────────────────────────────────────
  // 랜덤 숫자 뽑기 (1~100)
  // 양측에 SYSTEM 메시지로 결과 발송 — 서버에서 뽑아 변조 차단.
  // ─────────────────────────────────────

  async drawRandomNumber(
    userId: string,
    roomId: string,
  ): Promise<{ id: string; value: number; nickname: string; createdAt: Date }> {
    await this.validateRoomParticipant(userId, roomId);

    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: { id: true, nickname: true, profileImageUrl: true } as any,
    });
    if (!user) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }

    const value = Math.floor(Math.random() * 100) + 1; // 1~100
    const nickname = user.nickname;
    const content = `${nickname}님이 1~100 중 ${value}을(를) 뽑았습니다.`;

    const message = this.messageRepo.create({
      chatRoomId: roomId,
      senderId: userId,
      messageType: 'SYSTEM' as any,
      content,
      extraData: {
        type: 'RANDOM_NUMBER',
        value,
        drawnByUserId: userId,
        drawnByNickname: nickname,
      },
    });
    const saved = await this.messageRepo.save(message);
    await this.chatRoomRepo.update(roomId, { lastMessageAt: saved.createdAt });

    // 채팅방 모든 소켓에 NEW_MESSAGE 브로드캐스트 (chat.gateway 와 동일 페이로드).
    const msgData = {
      id: saved.id,
      roomId,
      senderId: userId,
      sender: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: (user as any).profileImageUrl ?? null,
      },
      content,
      messageType: 'SYSTEM',
      extraData: saved.extraData,
      readAt: null,
      createdAt: saved.createdAt,
    };
    try {
      const io = (global as any).__io;
      if (io) {
        io.to(`room:${roomId}`).emit('NEW_MESSAGE', msgData);
      }
    } catch (err) {
      console.warn('[ChatService] random-number broadcast 실패:', err);
    }

    await this._emitChatNotification({
      roomId,
      senderId: userId,
      senderNickname: nickname,
      notifType: 'CHAT_SYSTEM',
      title: `${nickname}님이 숫자를 뽑았습니다`,
      body: `1~100 중 ${value}이(가) 나왔습니다.`,
    });

    return {
      id: saved.id,
      value,
      nickname,
      createdAt: saved.createdAt,
    };
  }

  // ─────────────────────────────────────
  // 동전 던지기 (앞/뒤) — 서버 결정, 양측 SYSTEM 메시지 발송
  // ─────────────────────────────────────

  async flipCoin(
    userId: string,
    roomId: string,
  ): Promise<{ id: string; result: 'HEADS' | 'TAILS'; nickname: string; createdAt: Date }> {
    await this.validateRoomParticipant(userId, roomId);

    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: { id: true, nickname: true, profileImageUrl: true } as any,
    });
    if (!user) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }

    const result: 'HEADS' | 'TAILS' = Math.random() < 0.5 ? 'HEADS' : 'TAILS';
    const label = result === 'HEADS' ? '앞면' : '뒷면';
    const nickname = user.nickname;
    const content = `${nickname}님이 동전을 던져 ${label}이 나왔습니다.`;

    const message = this.messageRepo.create({
      chatRoomId: roomId,
      senderId: userId,
      messageType: 'SYSTEM' as any,
      content,
      extraData: {
        type: 'COIN_FLIP',
        result,
        drawnByUserId: userId,
        drawnByNickname: nickname,
      },
    });
    const saved = await this.messageRepo.save(message);
    await this.chatRoomRepo.update(roomId, { lastMessageAt: saved.createdAt });

    const msgData = {
      id: saved.id,
      roomId,
      senderId: userId,
      sender: {
        id: user.id,
        nickname: user.nickname,
        profileImageUrl: (user as any).profileImageUrl ?? null,
      },
      content,
      messageType: 'SYSTEM',
      extraData: saved.extraData,
      readAt: null,
      createdAt: saved.createdAt,
    };
    try {
      const io = (global as any).__io;
      if (io) {
        io.to(`room:${roomId}`).emit('NEW_MESSAGE', msgData);
      }
    } catch (err) {
      console.warn('[ChatService] coin-flip broadcast 실패:', err);
    }

    await this._emitChatNotification({
      roomId,
      senderId: userId,
      senderNickname: nickname,
      notifType: 'CHAT_SYSTEM',
      title: `${nickname}님이 동전을 던졌습니다`,
      body: `${label}이 나왔습니다.`,
    });

    return {
      id: saved.id,
      result,
      nickname,
      createdAt: saved.createdAt,
    };
  }

  // ─────────────────────────────────────
  // 읽음 처리
  // ─────────────────────────────────────

  /**
   * 채팅방의 상대방이 보낸 메시지 중 읽지 않은 것을 모두 읽음 처리
   * @returns 읽음 처리된 메시지 ID 목록
   */
  async markMessagesRead(userId: string, roomId: string): Promise<string[]> {
    // read_at이 null이고 내가 보낸 메시지가 아닌 것 조회
    const unreadMessages = await this.messageRepo.find({
      where: {
        chatRoomId: roomId,
        senderId: Not(userId),
        readAt: IsNull(),
        isDeleted: false,
      },
      select: { id: true },
    });

    if (unreadMessages.length === 0) return [];

    const ids = unreadMessages.map((m) => m.id);
    const readAt = new Date();

    await this.messageRepo
      .createQueryBuilder()
      .update(Message)
      .set({ readAt })
      .whereInIds(ids)
      .execute();

    return ids;
  }

  // ─────────────────────────────────────
  // 채팅방 참여자 검증
  // ─────────────────────────────────────

  async validateRoomParticipant(userId: string, roomId: string): Promise<void> {
    const room = await this.chatRoomRepo.findOne({
      where: { id: roomId },
    });

    if (!room) {
      throw AppError.notFound(ErrorCode.CHAT_ROOM_NOT_FOUND);
    }

    if (room.status === 'BLOCKED' as any) {
      throw AppError.forbidden(ErrorCode.CHAT_ROOM_BLOCKED);
    }

    // Match를 통해 참여자 확인 (Match가 chatRoomId를 외래키로 가짐)
    const match = await this.matchRepo.findOne({
      where: { chatRoomId: roomId },
      relations: {
        requesterProfile: true,
        opponentProfile: true,
      },
    });

    if (match) {
      const participantIds = [
        match.requesterProfile.userId,
        match.opponentProfile.userId,
      ];

      if (!participantIds.includes(userId)) {
        throw AppError.forbidden(ErrorCode.CHAT_NOT_PARTICIPANT);
      }
    }
  }
}
