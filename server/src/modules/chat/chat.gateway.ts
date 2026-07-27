import { Server, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { In } from 'typeorm';
import { verifyAccessToken } from '../../shared/utils/jwt.js';
import { getKSTDateString, getKSTHour } from '../../shared/utils/timezone.js';
import { AppDataSource } from '../../config/database.js';
import { User } from '../../entities/user.entity.js';
import { ChatRoom } from '../../entities/chat-room.entity.js';
import { Match } from '../../entities/match.entity.js';
import { MatchRequest } from '../../entities/match-request.entity.js';
import { Message } from '../../entities/message.entity.js';
import { OpenRoomMember } from '../../entities/open-room-member.entity.js';
import { OpenRoomChatRoom } from '../../entities/open-room-chat-room.entity.js';
import { OpenRoomChatMessage } from '../../entities/open-room-chat-message.entity.js';
import { TeamChatRoom } from '../../entities/team-chat-room.entity.js';
import { TeamChatRoomMember } from '../../entities/team-chat-room-member.entity.js';
import { TeamChatMessage } from '../../entities/team-chat-message.entity.js';
import { ChatService } from './chat.service.js';

// ─────────────────────────────────────
// 타입 정의
// ─────────────────────────────────────

interface JoinRoomData {
  roomId: string;
}

interface SendMessageData {
  roomId: string;
  content: string;
  messageType: 'TEXT' | 'IMAGE' | 'LOCATION' | 'VERIFICATION_CODE';
  extraData?: Record<string, unknown>;
}

interface TypingData {
  roomId: string;
}

// 매칭 요청 룸 입장/퇴장 데이터
interface JoinMatchRequestData {
  requestId: string;
}

// 매칭 룸 입장/퇴장 데이터
interface JoinMatchData {
  matchId: string;
}

// 오픈 매칭 룸 입장/퇴장 데이터
interface JoinOpenRoomData {
  openRoomId: string;
}

// ─────────────────────────────────────
// 읽음 처리 헬퍼 (JOIN_ROOM / MARK_READ 공용)
// ─────────────────────────────────────

async function _markReadAndNotify(
  roomId: string,
  userId: string,
  io: Server,
  chatService: ChatService,
): Promise<void> {
  const readMessageIds = await chatService.markMessagesRead(userId, roomId);
  if (readMessageIds.length === 0) return;

  // 채팅방의 모든 소켓(상대방 포함)에 읽음 이벤트 전송
  // 각 앱 클라이언트는 readByUserId를 통해 자신이 보낸 메시지인지 판단
  io.to(`room:${roomId}`).emit('MESSAGES_READ', {
    roomId,
    readByUserId: userId,
    messageIds: readMessageIds,
  });
}

// ─────────────────────────────────────
// 소켓 게이트웨이 설정
// PRD 섹션 4.10.6 상세 설계 기반
// ─────────────────────────────────────

export function setupSocketGateway(io: Server, redis: Redis): void {
  // Redis Adapter 설정 (멀티 서버 인스턴스 간 이벤트 동기화)
  const pubClient = redis.duplicate();
  const subClient = redis.duplicate();
  io.adapter(createAdapter(pubClient, subClient));

  const userRepo = AppDataSource.getRepository(User);
  const chatRoomRepo = AppDataSource.getRepository(ChatRoom);
  const matchRepo = AppDataSource.getRepository(Match);
  const matchRequestRepo = AppDataSource.getRepository(MatchRequest);
  const messageRepo = AppDataSource.getRepository(Message);
  const openRoomMemberRepo = AppDataSource.getRepository(OpenRoomMember);
  const openRoomChatRoomRepo = AppDataSource.getRepository(OpenRoomChatRoom);
  const openRoomChatMessageRepo = AppDataSource.getRepository(OpenRoomChatMessage);
  const teamChatRoomRepo = AppDataSource.getRepository(TeamChatRoom);
  const teamChatRoomMemberRepo = AppDataSource.getRepository(TeamChatRoomMember);
  const teamChatMessageRepo = AppDataSource.getRepository(TeamChatMessage);
  const chatService = new ChatService();

  // ─── 채팅 rate-limit 카운터 (in-memory, 오픈 매칭 룸 전용) ───
  // 동일 유저 1초당 5메시지 제한 (D-06)
  const chatRateLimitMap = new Map<string, { count: number; resetAt: number }>();

  function checkChatRateLimit(userId: string): boolean {
    const now = Date.now();
    const key = `chat_rl:${userId}`;
    const entry = chatRateLimitMap.get(key);

    if (!entry || now >= entry.resetAt) {
      chatRateLimitMap.set(key, { count: 1, resetAt: now + 1000 });
      return true;
    }

    if (entry.count >= 5) return false;
    entry.count++;
    return true;
  }

  // ─── 1:1 채팅방 참여자 인가 (SEND_MESSAGE / MARK_READ 공용) ───
  // roomId 소속 매치의 참여자(requester/opponent userId)인지 1회 findOne으로 판정한다.
  // 매치가 없는 방(팀/기타 룸 타입)은 이 판정 대상이 아니므로 통과시킨다 (JOIN_ROOM과 동일 정책).
  async function assertRoomParticipant(userId: string, roomId: string): Promise<boolean> {
    const match = await matchRepo.findOne({
      where: { chatRoomId: roomId },
      relations: { requesterProfile: true, opponentProfile: true },
    });
    if (!match) return true;
    return [match.requesterProfile.userId, match.opponentProfile.userId].includes(userId);
  }

  // ─── 인증 미들웨어 ───
  io.use(async (socket: Socket, next) => {
    try {
      const token =
        (socket.handshake.auth as Record<string, string>)?.token ??
        (socket.handshake.query?.token as string);

      if (!token) {
        return next(new Error('NO_TOKEN'));
      }

      const payload = await verifyAccessToken(token);

      // 사용자 상태 확인
      const user = await userRepo.findOne({
        where: { id: payload.userId },
        select: { id: true, status: true },
      });

      if (!user || user.status !== 'ACTIVE') {
        return next(new Error('UNAUTHORIZED'));
      }

      socket.data.userId = payload.userId;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  // ─── 연결 핸들러 ───
  io.on('connection', async (socket: Socket) => {
    const userId = socket.data.userId as string;

    // 사용자 전용 룸 자동 조인 (알림 수신용)
    await socket.join(`user:${userId}`);

    // 온라인 상태 기록
    await redis.sadd('online_users', userId);
    await redis.set(`user_socket:${userId}`, socket.id, 'EX', 86400);

    // ─── Analytics: DAU / 시간대별 / 세션 추적 ───
    const todayStr = getKSTDateString(); // YYYY-MM-DD (KST)
    const currentHour = getKSTHour();

    // DAU 추적 (일별 유니크 유저)
    await redis.sadd(`dau:${todayStr}`, userId);
    await redis.expire(`dau:${todayStr}`, 172800); // 48시간 후 자동 삭제

    // 시간대별 접속자 추적
    await redis.sadd(`hourly:${todayStr}:${currentHour}`, userId);
    await redis.expire(`hourly:${todayStr}:${currentHour}`, 172800);

    // 세션 시작 시간 기록 (체류 시간 계산용)
    await redis.set(`session_start:${userId}`, Date.now().toString(), 'EX', 86400);

    // ─── 재연결 시 매칭 관련 룸 자동 복구 ───
    // 연결 해제 시에도 룸 추적 정보를 유지하므로 재연결 시 자동으로 재입장
    try {
      // 매칭 요청 룸 복구 (WAITING 상태인 요청만)
      // user_match_rooms 정리와 동일하게 1번의 IN() 쿼리로 상태 확인 후 stale 제거
      const matchRequestRooms = await redis.smembers(`user_matchrequest_rooms:${userId}`);
      if (matchRequestRooms.length > 0) {
        const reqRows = await matchRequestRepo.find({
          where: { id: In(matchRequestRooms) },
          select: { id: true, status: true } as any,
        });
        const reqStatusById = new Map(reqRows.map((r) => [r.id, r.status as string]));
        const staleRequests: string[] = [];
        for (const requestId of matchRequestRooms) {
          if (reqStatusById.get(requestId) === 'WAITING') {
            await socket.join(`matchrequest:${requestId}`);
          } else {
            staleRequests.push(requestId);
          }
        }
        // MATCHED/EXPIRED/CANCELLED/존재하지 않는 요청은 추적 목록에서 한 번에 제거
        if (staleRequests.length > 0) {
          await redis.srem(`user_matchrequest_rooms:${userId}`, ...staleRequests);
        }
      }

      // 매칭 룸 복구 (활성 상태인 매칭만)
      // 매칭 N개 → 1번의 IN() 쿼리로 전부 가져온 뒤 메모리에서 분기
      // (과거: 매칭마다 findOne — 재연결 폭주 시 DB pool 스파이크 원인)
      const matchRooms = await redis.smembers(`user_match_rooms:${userId}`);
      if (matchRooms.length > 0) {
        const rows = await matchRepo.find({
          where: { id: In(matchRooms) },
          select: { id: true, status: true } as any,
        });
        const statusById = new Map(rows.map((r) => [r.id, r.status as string]));
        const stale: string[] = [];
        for (const matchId of matchRooms) {
          const status = statusById.get(matchId);
          if (status && !['COMPLETED', 'CANCELLED'].includes(status)) {
            await socket.join(`match:${matchId}`);
          } else {
            stale.push(matchId);
          }
        }
        // 완료/취소/존재하지 않는 매칭은 추적 목록에서 한 번에 제거
        if (stale.length > 0) {
          await redis.srem(`user_match_rooms:${userId}`, ...stale);
        }
      }
    } catch (reconnectErr) {
      console.warn(`[WS] Failed to restore rooms for ${userId}:`, reconnectErr);
    }

    console.info(`[WS] Connected: ${userId} (${socket.id})`);

    // ─── 채팅방 입장 ───
    socket.on('JOIN_ROOM', async (data: JoinRoomData): Promise<void> => {
      try {
        const room = await chatRoomRepo.findOne({
          where: { id: data.roomId },
        });

        if (!room) {
          console.warn(`[WS] JOIN_ROOM 실패(ROOM_NOT_FOUND) user=${userId} room=${data.roomId}`);
          socket.emit('ERROR', { code: 'ROOM_NOT_FOUND', message: '채팅방을 찾을 수 없습니다.' });
          return;
        }

        if (room.status === 'BLOCKED' as any) {
          console.warn(`[WS] JOIN_ROOM 실패(ROOM_BLOCKED) user=${userId} room=${data.roomId}`);
          socket.emit('ERROR', { code: 'ROOM_BLOCKED', message: '차단된 채팅방입니다.' });
          return;
        }

        // Match를 통해 참여자 확인 (Match가 chatRoomId를 외래키로 가짐)
        const match = await matchRepo.findOne({
          where: { chatRoomId: data.roomId },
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
            console.warn(`[WS] JOIN_ROOM 실패(FORBIDDEN) user=${userId} room=${data.roomId}`);
            socket.emit('ERROR', { code: 'FORBIDDEN', message: '접근 권한이 없습니다.' });
            return;
          }
        }

        await socket.join(`room:${data.roomId}`);

        // 현재 활성 채팅방 기록 (푸시 스킵 판단용)
        await redis.set(`user_active_room:${userId}`, data.roomId, 'EX', 3600);

        socket.emit('ROOM_JOINED', { roomId: data.roomId });

        // 읽음 처리는 클라이언트의 명시적 MARK_READ 이벤트로만 수행한다.
        // (JOIN_ROOM 은 소켓 룸 구독일 뿐 화면 가시성을 보장하지 않으므로,
        //  소켓 재연결 시 자동 재입장만으로 미열람 메시지가 읽음 처리되는 버그를 방지)
      } catch (err) {
        console.error('[WS] JOIN_ROOM error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '오류가 발생했습니다.' });
      }
    });

    // ─── 채팅방 퇴장 ───
    socket.on('LEAVE_ROOM', async (data: JoinRoomData) => {
      await socket.leave(`room:${data.roomId}`);
      await redis.del(`user_active_room:${userId}`);
      socket.emit('ROOM_LEFT', { roomId: data.roomId });
    });

    // ─── 메시지 전송 ───
    socket.on('SEND_MESSAGE', async (
      data: SendMessageData,
      ack?: (res: { ok: boolean; id?: string }) => void,
    ): Promise<void> => {
      try {
        // LOCATION/VERIFICATION_CODE 타입은 content 없이 extraData로 전송
        if (!data.roomId || (!['LOCATION', 'VERIFICATION_CODE'].includes(data.messageType) && !data.content)) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '필수 데이터가 없습니다.' });
          ack?.({ ok: false });
          return;
        }

        if (data.messageType === 'TEXT' && data.content.length > 2000) {
          socket.emit('ERROR', { code: 'MESSAGE_TOO_LONG', message: '메시지는 최대 2000자입니다.' });
          ack?.({ ok: false });
          return;
        }

        // LOCATION 타입: extraData 검증
        if (data.messageType === 'LOCATION') {
          const extra = data.extraData ?? {};
          if (!extra.latitude || !extra.longitude) {
            socket.emit('ERROR', { code: 'INVALID_DATA', message: '위치 데이터가 없습니다.' });
            ack?.({ ok: false });
            return;
          }
        }

        // 방 참여자 인가 — 소속 매치 참여자가 아니면 저장/브로드캐스트 차단
        if (!(await assertRoomParticipant(userId, data.roomId))) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '접근 권한이 없습니다.' });
          ack?.({ ok: false });
          return;
        }

        // DB 저장
        const newMessage = messageRepo.create({
          chatRoomId: data.roomId,
          senderId: userId,
          messageType: data.messageType as any,
          content: data.messageType === 'LOCATION'
            ? '위치를 공유했습니다'
            : data.messageType === 'VERIFICATION_CODE'
            ? '인증번호를 전송했습니다'
            : data.content,
          extraData: data.extraData ?? {},
        });
        const savedMessage = await messageRepo.save(newMessage);

        // sender 정보 로드
        const message = await messageRepo.findOne({
          where: { id: savedMessage.id },
          relations: { sender: true },
        });

        if (!message) {
          throw new Error('Failed to load saved message');
        }

        // 채팅방 lastMessageAt 업데이트
        await chatRoomRepo.update(data.roomId, { lastMessageAt: savedMessage.createdAt });

        // 같은 채팅방의 모든 소켓에 실시간 전달
        // TypeORM 엔티티 직렬화 이슈 방지를 위해 sender를 plain object로 전달
        io.to(`room:${data.roomId}`).emit('NEW_MESSAGE', {
          id: message.id,
          roomId: data.roomId,
          senderId: message.sender.id,
          sender: {
            id: message.sender.id,
            nickname: message.sender.nickname,
            profileImageUrl: message.sender.profileImageUrl,
          },
          content: message.content,
          messageType: message.messageType,
          extraData: message.extraData,
          readAt: message.readAt,
          createdAt: message.createdAt,
        });

        // 전송 성공 ACK — 클라이언트가 실제 서버 도달을 확인 (좀비 연결 감지용)
        ack?.({ ok: true, id: message.id });

        // 상대방에게 알림 발송
        const match = await matchRepo.findOne({
          where: { chatRoomId: data.roomId },
          relations: {
            requesterProfile: true,
            opponentProfile: true,
          },
        });

        if (match) {
          const opponentUserId =
            match.requesterProfile.userId === userId
              ? match.opponentProfile.userId
              : match.requesterProfile.userId;

          const notifType =
            data.messageType === 'IMAGE'
              ? 'CHAT_IMAGE'
              : data.messageType === 'LOCATION'
              ? 'CHAT_LOCATION'
              : 'CHAT_MESSAGE';
          const senderName = message.sender.nickname;
          const notifTitle =
            data.messageType === 'IMAGE'
              ? `${senderName}님이 사진을 보냈습니다`
              : data.messageType === 'LOCATION'
              ? `${senderName}님이 위치를 공유했습니다`
              : data.messageType === 'VERIFICATION_CODE'
              ? `${senderName}님이 인증번호를 보냈습니다`
              : `${senderName}님이 메시지를 보냈습니다`;
          // 사진/위치/인증번호 타입은 title만 사용 (body 비움)
          const notifBody =
            data.messageType === 'IMAGE' ||
            data.messageType === 'LOCATION' ||
            data.messageType === 'VERIFICATION_CODE'
              ? ''
              : data.content.substring(0, 100);

          // socket.io를 통해 알림 전송 (user:${opponentUserId} 룸)
          io.to(`user:${opponentUserId}`).emit('notification', {
            type: notifType,
            title: notifTitle,
            body: notifBody,
            data: {
              roomId: data.roomId,
              senderId: userId,
              deepLink: `/chats/${data.roomId}`,
            },
            createdAt: new Date().toISOString(),
          });

          // FCM 푸시는 BullMQ 큐에 넣음 (NotificationService가 처리)
          // 직접 import하면 순환 참조가 생길 수 있으므로 Redis pub/sub 활용
          await redis.publish(
            'push_notification',
            JSON.stringify({
              userId: opponentUserId,
              type: notifType,
              title: notifTitle,
              body: notifBody,
              data: {
                roomId: data.roomId,
                senderId: userId,
                deepLink: `/chats/${data.roomId}`,
              },
              saveToDb: false,
            }),
          );
        }
      } catch (err) {
        console.error('[WS] SEND_MESSAGE error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '메시지 전송에 실패했습니다.' });
        ack?.({ ok: false });
      }
    });

    // ─── 읽음 처리 ───
    socket.on('MARK_READ', async (data: JoinRoomData): Promise<void> => {
      try {
        if (!(await assertRoomParticipant(userId, data.roomId))) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '접근 권한이 없습니다.' });
          return;
        }
        await _markReadAndNotify(data.roomId, userId, io, chatService);
      } catch (err) {
        console.error('[WS] MARK_READ error:', err);
      }
    });

    // ─── 타이핑 표시 ───
    socket.on('TYPING', (data: TypingData) => {
      socket.to(`room:${data.roomId}`).emit('USER_TYPING', {
        userId,
        roomId: data.roomId,
      });
    });

    // ─── 매칭 요청 룸 입장 ───
    // 클라이언트가 매칭 요청 생성 후 실시간 매칭 알림을 받기 위해 룸에 입장
    socket.on('JOIN_MATCH_REQUEST', async (data: JoinMatchRequestData): Promise<void> => {
      try {
        const { requestId } = data;
        if (!requestId) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '요청 ID가 없습니다.' });
          return;
        }
        await socket.join(`matchrequest:${requestId}`);
        // 재연결 복구를 위해 Redis에 룸 추적 정보 저장
        await redis.sadd(`user_matchrequest_rooms:${userId}`, requestId);
        socket.emit('MATCH_REQUEST_ROOM_JOINED', { requestId });
      } catch (err) {
        console.error('[WS] JOIN_MATCH_REQUEST error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '오류가 발생했습니다.' });
      }
    });

    // ─── 매칭 요청 룸 퇴장 ───
    socket.on('LEAVE_MATCH_REQUEST', async (data: JoinMatchRequestData): Promise<void> => {
      try {
        const { requestId } = data;
        if (!requestId) return;
        await socket.leave(`matchrequest:${requestId}`);
        await redis.srem(`user_matchrequest_rooms:${userId}`, requestId);
        socket.emit('MATCH_REQUEST_ROOM_LEFT', { requestId });
      } catch (err) {
        console.error('[WS] LEAVE_MATCH_REQUEST error:', err);
      }
    });

    // ─── 매칭 룸 입장 ───
    // 클라이언트가 매칭 상세 화면 진입 시 실시간 상태 변경을 받기 위해 룸에 입장
    socket.on('JOIN_MATCH', async (data: JoinMatchData): Promise<void> => {
      try {
        const { matchId } = data;
        if (!matchId) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '매칭 ID가 없습니다.' });
          return;
        }

        // 참여자 여부 확인
        const match = await matchRepo.findOne({
          where: { id: matchId },
          relations: {
            requesterProfile: true,
            opponentProfile: true,
          },
        });

        if (!match) {
          socket.emit('ERROR', { code: 'MATCH_NOT_FOUND', message: '매칭을 찾을 수 없습니다.' });
          return;
        }

        const participantIds = [
          match.requesterProfile.userId,
          match.opponentProfile.userId,
        ];

        if (!participantIds.includes(userId)) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '접근 권한이 없습니다.' });
          return;
        }

        await socket.join(`match:${matchId}`);
        // 재연결 복구를 위해 Redis에 룸 추적 정보 저장
        await redis.sadd(`user_match_rooms:${userId}`, matchId);
        socket.emit('MATCH_ROOM_JOINED', { matchId });
      } catch (err) {
        console.error('[WS] JOIN_MATCH error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '오류가 발생했습니다.' });
      }
    });

    // ─── 매칭 룸 퇴장 ───
    socket.on('LEAVE_MATCH', async (data: JoinMatchData): Promise<void> => {
      try {
        const { matchId } = data;
        if (!matchId) return;
        await socket.leave(`match:${matchId}`);
        await redis.srem(`user_match_rooms:${userId}`, matchId);
        socket.emit('MATCH_ROOM_LEFT', { matchId });
      } catch (err) {
        console.error('[WS] LEAVE_MATCH error:', err);
      }
    });

    // ─── 오픈 매칭 룸 입장 (상태 변경 이벤트 수신용) ───
    // D-11: 활성 멤버(left_at IS NULL, kicked_at IS NULL)만 허용
    socket.on('JOIN_OPEN_ROOM', async (data: JoinOpenRoomData): Promise<void> => {
      try {
        const { openRoomId } = data;
        if (!openRoomId) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '룸 ID가 없습니다.' });
          return;
        }

        // 활성 멤버 확인 미들웨어 (D-11)
        const activeMember = await openRoomMemberRepo.findOne({
          where: { openRoomId, userId },
        });
        if (!activeMember || activeMember.leftAt || activeMember.kickedAt) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '활성 멤버만 룸 이벤트를 수신할 수 있습니다.' });
          return;
        }

        await socket.join(`openroom:${openRoomId}`);
        socket.emit('OPEN_ROOM_JOINED', { openRoomId });
      } catch (err) {
        console.error('[WS] JOIN_OPEN_ROOM error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '오류가 발생했습니다.' });
      }
    });

    // ─── 오픈 매칭 룸 퇴장 ───
    socket.on('LEAVE_OPEN_ROOM', async (data: JoinOpenRoomData): Promise<void> => {
      try {
        const { openRoomId } = data;
        if (!openRoomId) return;
        await socket.leave(`openroom:${openRoomId}`);
        socket.emit('OPEN_ROOM_LEFT', { openRoomId });
      } catch (err) {
        console.error('[WS] LEAVE_OPEN_ROOM error:', err);
      }
    });

    // ─── 오픈 매칭 룸 채팅 메시지 전송 ───
    // JOIN_ROOM 이벤트로 room:${chatRoomId} 에 조인한 후 SEND_OPEN_ROOM_MESSAGE로 전송
    // rate-limit: 동일 유저 1초당 5메시지 (D-06)
    // 지원 messageType: TEXT(기본), IMAGE, LOCATION, SYSTEM(동전던지기/숫자뽑기)
    socket.on('SEND_OPEN_ROOM_MESSAGE', async (
      data: { openRoomId: string; content: string; messageType?: string; extraData?: Record<string, unknown> },
      ack?: (res: { ok: boolean; id?: string }) => void,
    ): Promise<void> => {
      try {
        const allowedTypes = ['TEXT', 'IMAGE', 'LOCATION', 'SYSTEM'];
        const msgType = (data.messageType ?? 'TEXT').toUpperCase();

        if (!data.openRoomId) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '필수 데이터가 없습니다.' });
          ack?.({ ok: false });
          return;
        }

        if (!allowedTypes.includes(msgType)) {
          socket.emit('ERROR', { code: 'INVALID_TYPE', message: `지원하지 않는 메시지 타입입니다: ${msgType}` });
          ack?.({ ok: false });
          return;
        }

        // TEXT 타입은 content 필수. 나머지(IMAGE/LOCATION/SYSTEM)는 content 없어도 허용.
        if (msgType === 'TEXT' && !data.content) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '텍스트 메시지는 내용이 필요합니다.' });
          ack?.({ ok: false });
          return;
        }

        // IMAGE 타입: extraData.imageUrl 필수
        if (msgType === 'IMAGE' && !data.extraData?.imageUrl) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '이미지 메시지는 imageUrl이 필요합니다.' });
          ack?.({ ok: false });
          return;
        }

        // LOCATION 타입: extraData.latitude, longitude 필수
        if (msgType === 'LOCATION') {
          if (data.extraData?.latitude == null || data.extraData?.longitude == null) {
            socket.emit('ERROR', { code: 'INVALID_DATA', message: '위치 메시지는 latitude, longitude가 필요합니다.' });
            ack?.({ ok: false });
            return;
          }
        }

        // SYSTEM 타입: extraData.systemType 필수 (COIN_FLIP | NUMBER_DRAW)
        if (msgType === 'SYSTEM') {
          const systemType = data.extraData?.systemType as string | undefined;
          if (!systemType || !['COIN_FLIP', 'NUMBER_DRAW'].includes(systemType)) {
            socket.emit('ERROR', { code: 'INVALID_DATA', message: 'SYSTEM 메시지는 systemType(COIN_FLIP|NUMBER_DRAW)이 필요합니다.' });
            ack?.({ ok: false });
            return;
          }
        }

        // rate-limit 체크 (1초당 5메시지)
        if (!checkChatRateLimit(userId)) {
          socket.emit('ERROR', { code: 'RATE_LIMITED', message: '메시지를 너무 빠르게 전송하고 있습니다.' });
          ack?.({ ok: false });
          return;
        }

        const contentStr = data.content ?? '';
        if (contentStr.length > 2000) {
          socket.emit('ERROR', { code: 'MESSAGE_TOO_LONG', message: '메시지는 최대 2000자입니다.' });
          ack?.({ ok: false });
          return;
        }

        // 활성 멤버 확인
        const activeMember = await openRoomMemberRepo.findOne({
          where: { openRoomId: data.openRoomId, userId },
        });
        if (!activeMember || activeMember.leftAt || activeMember.kickedAt) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '참여 중인 룸에서만 메시지를 전송할 수 있습니다.' });
          ack?.({ ok: false });
          return;
        }

        // chat_room_id 조회
        const chatRoom = await openRoomChatRoomRepo.findOne({
          where: { openRoomId: data.openRoomId },
        });
        if (!chatRoom) {
          socket.emit('ERROR', { code: 'ROOM_NOT_FOUND', message: '채팅방을 찾을 수 없습니다.' });
          ack?.({ ok: false });
          return;
        }

        // 메시지 저장
        const newMsg = openRoomChatMessageRepo.create({
          chatRoomId: chatRoom.id,
          senderId: userId,
          messageType: msgType as any,
          content: contentStr,
          extraData: data.extraData ?? {},
        });
        const savedMsg = await openRoomChatMessageRepo.save(newMsg);

        // lastMessageAt 업데이트
        await openRoomChatRoomRepo.update(chatRoom.id, { lastMessageAt: savedMsg.createdAt });

        // sender 정보 로드
        const senderRow = await userRepo.findOne({
          where: { id: userId },
          select: { id: true, nickname: true, profileImageUrl: true },
        });

        // 채팅 룸 소켓에 브로드캐스트 (room:${chatRoomId})
        io.to(`room:${chatRoom.id}`).emit('NEW_MESSAGE', {
          id: savedMsg.id,
          roomId: chatRoom.id,
          openRoomId: data.openRoomId,
          senderId: userId,
          sender: senderRow
            ? { id: senderRow.id, nickname: senderRow.nickname, profileImageUrl: senderRow.profileImageUrl }
            : null,
          content: savedMsg.content,
          messageType: savedMsg.messageType,
          extraData: savedMsg.extraData,
          createdAt: savedMsg.createdAt,
        });

        ack?.({ ok: true, id: savedMsg.id });
      } catch (err) {
        console.error('[WS] SEND_OPEN_ROOM_MESSAGE error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '메시지 전송에 실패했습니다.' });
        ack?.({ ok: false });
      }
    });

    // ─── 오픈 매칭 룸 읽음 처리 ───
    // open_room_members.last_read_at = now() (활성 멤버만 허용)
    socket.on('MARK_READ_OPEN_ROOM', async (
      data: { openRoomId: string },
      ack?: (res: { ok: boolean }) => void,
    ): Promise<void> => {
      try {
        if (!data?.openRoomId) {
          ack?.({ ok: false });
          return;
        }
        const member = await openRoomMemberRepo.findOne({
          where: { openRoomId: data.openRoomId, userId },
        });
        if (!member || member.leftAt || member.kickedAt) {
          ack?.({ ok: false });
          return;
        }
        await openRoomMemberRepo.update(member.id, { lastReadAt: new Date() });
        ack?.({ ok: true });
      } catch (err) {
        console.error('[WS] MARK_READ_OPEN_ROOM error:', err);
        ack?.({ ok: false });
      }
    });

    // ─── 팀 채팅방 입장 ───
    // team_chat_rooms(상시 팀방/매치방) 전용. team_chat_room_members 기반 인가.
    socket.on('JOIN_TEAM_ROOM', async (data: { teamRoomId: string }): Promise<void> => {
      try {
        const { teamRoomId } = data ?? {};
        if (!teamRoomId) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '룸 ID가 없습니다.' });
          return;
        }

        const room = await teamChatRoomRepo.findOne({ where: { id: teamRoomId } });
        if (!room || room.status !== 'ACTIVE' as any) {
          socket.emit('ERROR', { code: 'ROOM_NOT_FOUND', message: '채팅방을 찾을 수 없습니다.' });
          return;
        }

        const membership = await teamChatRoomMemberRepo.findOne({
          where: { teamChatRoomId: teamRoomId, userId },
        });
        if (!membership) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '접근 권한이 없습니다.' });
          return;
        }

        await socket.join(`teamroom:${teamRoomId}`);
        await redis.set(`user_active_room:${userId}`, teamRoomId, 'EX', 3600);
        socket.emit('TEAM_ROOM_JOINED', { teamRoomId });
      } catch (err) {
        console.error('[WS] JOIN_TEAM_ROOM error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '오류가 발생했습니다.' });
      }
    });

    // ─── 팀 채팅방 퇴장 ───
    socket.on('LEAVE_TEAM_ROOM', async (data: { teamRoomId: string }) => {
      const { teamRoomId } = data ?? {};
      if (!teamRoomId) return;
      await socket.leave(`teamroom:${teamRoomId}`);
      await redis.del(`user_active_room:${userId}`);
      socket.emit('TEAM_ROOM_LEFT', { teamRoomId });
    });

    // ─── 팀 채팅 메시지 전송 (TEXT 전용, rate-limit 공용) ───
    socket.on('SEND_TEAM_ROOM_MESSAGE', async (
      data: { teamRoomId: string; content: string },
      ack?: (res: { ok: boolean; id?: string }) => void,
    ): Promise<void> => {
      try {
        const { teamRoomId, content } = data ?? {};
        if (!teamRoomId || !content) {
          socket.emit('ERROR', { code: 'INVALID_DATA', message: '필수 데이터가 없습니다.' });
          ack?.({ ok: false });
          return;
        }
        if (content.length > 2000) {
          socket.emit('ERROR', { code: 'MESSAGE_TOO_LONG', message: '메시지는 최대 2000자입니다.' });
          ack?.({ ok: false });
          return;
        }
        if (!checkChatRateLimit(userId)) {
          socket.emit('ERROR', { code: 'RATE_LIMITED', message: '메시지를 너무 빠르게 전송하고 있습니다.' });
          ack?.({ ok: false });
          return;
        }

        const room = await teamChatRoomRepo.findOne({ where: { id: teamRoomId } });
        if (!room || room.status !== 'ACTIVE' as any) {
          socket.emit('ERROR', { code: 'ROOM_NOT_FOUND', message: '채팅방을 찾을 수 없습니다.' });
          ack?.({ ok: false });
          return;
        }

        // 방 멤버 인가 — 멤버가 아니면 저장/브로드캐스트 차단
        const membership = await teamChatRoomMemberRepo.findOne({
          where: { teamChatRoomId: teamRoomId, userId },
        });
        if (!membership) {
          socket.emit('ERROR', { code: 'FORBIDDEN', message: '접근 권한이 없습니다.' });
          ack?.({ ok: false });
          return;
        }

        const savedMsg = await teamChatMessageRepo.save(
          teamChatMessageRepo.create({
            teamChatRoomId: teamRoomId,
            senderId: userId,
            messageType: 'TEXT' as any,
            content,
          }),
        );
        await teamChatRoomRepo.update(teamRoomId, { lastMessageAt: savedMsg.createdAt });

        const senderRow = await userRepo.findOne({
          where: { id: userId },
          select: { id: true, nickname: true, profileImageUrl: true },
        });

        io.to(`teamroom:${teamRoomId}`).emit('NEW_TEAM_MESSAGE', {
          id: savedMsg.id,
          teamRoomId,
          senderId: userId,
          sender: senderRow
            ? { id: senderRow.id, nickname: senderRow.nickname, profileImageUrl: senderRow.profileImageUrl }
            : null,
          content: savedMsg.content,
          messageType: savedMsg.messageType,
          createdAt: savedMsg.createdAt,
        });

        ack?.({ ok: true, id: savedMsg.id });

        // 다른 멤버에게 푸시 (1:1과 동일하게 Redis pub/sub 경유, saveToDb 없음)
        const members = await teamChatRoomMemberRepo.find({ where: { teamChatRoomId: teamRoomId } });
        const senderName = senderRow?.nickname ?? '팀원';
        for (const m of members) {
          if (m.userId === userId) continue;
          await redis.publish(
            'push_notification',
            JSON.stringify({
              userId: m.userId,
              type: 'TEAM_CHAT_MESSAGE',
              title: `${senderName}님이 팀 채팅을 보냈습니다`,
              body: content.substring(0, 100),
              data: { roomId: teamRoomId, teamRoomId, senderId: userId, deepLink: `/team-chats/${teamRoomId}` },
              saveToDb: false,
            }),
          );
        }
      } catch (err) {
        console.error('[WS] SEND_TEAM_ROOM_MESSAGE error:', err);
        socket.emit('ERROR', { code: 'INTERNAL_ERROR', message: '메시지 전송에 실패했습니다.' });
        ack?.({ ok: false });
      }
    });

    // ─── 연결 해제 ───
    // 룸 추적 정보는 재연결 복구를 위해 삭제하지 않음
    socket.on('disconnect', async () => {
      // 다기기 정리 경합 방지: 현재 이 소켓이 여전히 유저의 활성 소켓일 때만
      // 온라인/활성룸 상태를 정리한다. 다른 기기가 이미 user_socket을 재점유했다면
      // 그 기기의 살아있는 상태를 지우지 않도록 이 3개는 건드리지 않는다.
      const currentSocketId = await redis.get(`user_socket:${userId}`);
      if (currentSocketId === socket.id) {
        await redis.srem('online_users', userId);
        await redis.del(`user_socket:${userId}`);
        await redis.del(`user_active_room:${userId}`);
      }

      // ─── Analytics: 세션 종료 → 체류 시간 기록 ───
      const sessionStart = await redis.get(`session_start:${userId}`);
      if (sessionStart) {
        const duration = Math.floor((Date.now() - parseInt(sessionStart, 10)) / 1000); // 초
        if (duration > 0 && duration < 86400) { // 24시간 이하만 유효한 세션으로 처리
          const todayStr = getKSTDateString(); // YYYY-MM-DD (KST)
          await redis.rpush(`sessions:${todayStr}`, duration.toString());
          await redis.expire(`sessions:${todayStr}`, 172800);
        }
        await redis.del(`session_start:${userId}`);
      }

      console.info(`[WS] Disconnected: ${userId}`);
    });

    // ─── 에러 핸들러 ───
    socket.on('error', (err) => {
      console.error(`[WS] Socket error for ${userId}:`, err);
    });
  });
}
