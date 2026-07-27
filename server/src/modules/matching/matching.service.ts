import { DataSource, Not } from 'typeorm';
import { Queue } from 'bullmq';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { wktPoint, MATCH_RADIUS_M } from '../../shared/utils/geo.js';
import { updateGlicko2 } from '../../shared/utils/glicko2.js';
import type { Glicko2Rating, Glicko2Result } from '../../shared/utils/glicko2.js';
import type {
  CreateMatchRequestDto,
  InstantMatchDto,
  ListMatchRequestsQuery,
  ListMatchesQuery,
  ConfirmMatchDto,
  CancelMatchDto,
} from './matching.schema.js';
import type { INotificationService, MatchAcceptTimeoutJobData } from '../../shared/types/index.js';
import { redis, bullmqRedis } from '../../config/redis.js';
import {
  User,
  SportsProfile,
  Match,
  MatchRequest,
  MatchAcceptance,
  ChatRoom,
  Game,
  Message,
  ScoreHistory,
  RankingEntry,
  Report,
  NoshowReport,
  MannerRating,
  DeviceToken,
} from '../../entities/index.js';
import { MatchRequestStatus, RequestType, ScoreChangeType, MannerRatingSource, AutoMatchOfferStatus } from '../../entities/index.js';
import { sendAdminAlert, escapeHtml } from '../../shared/services/telegram.service.js';
import { AutoMatchService } from './auto-match.service.js';

// ─────────────────────────────────────
// 수락 타임아웃 — 기본 60분. staging E2E 에서만 짧게 (ACCEPT_TIMEOUT_MS env)
// ─────────────────────────────────────
const ACCEPT_TIMEOUT_MS = parseInt(
  process.env.ACCEPT_TIMEOUT_MS ?? `${60 * 60 * 1000}`,
  10,
);
const ACCEPT_REMINDER_HALFWAY_MS = Math.floor(ACCEPT_TIMEOUT_MS / 2);
const ACCEPT_REMINDER_NEAR_END_MS = Math.floor(ACCEPT_TIMEOUT_MS * 0.9);
// 리마인더 라벨("N분 남음")은 예약 시점의 남은시간에서 계산 — TIMEOUT 변경 시 자동 반영.
const ACCEPT_REMINDER_HALFWAY_LABEL = `${Math.round((ACCEPT_TIMEOUT_MS - ACCEPT_REMINDER_HALFWAY_MS) / 60000)}분`;
const ACCEPT_REMINDER_NEAR_END_LABEL = `${Math.round((ACCEPT_TIMEOUT_MS - ACCEPT_REMINDER_NEAR_END_MS) / 60000)}분`;

// ─────────────────────────────────────
// 나이 계산 헬퍼
// ─────────────────────────────────────

function calculateAge(birthDate: Date): number {
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const m = today.getMonth() - birthDate.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
    age--;
  }
  return age;
}

export class MatchingService {
  private matchAcceptTimeoutQueue: Queue<MatchAcceptTimeoutJobData>;
  private userRepo;
  private sportsProfileRepo;
  private matchRepo;
  private matchRequestRepo;
  private matchAcceptanceRepo;
  private chatRoomRepo;
  private gameRepo;
  private messageRepo;

  // 라우트 register가 NotificationService 생성보다 먼저라 constructor의 인자가 undefined일 수 있음.
  // 매 호출 시점에 global에서 fresh lookup → 알림이 누락되지 않도록 보장.
  get notificationService(): INotificationService | undefined {
    return this._notificationService ?? (global as any).__notificationService;
  }
  set notificationService(v: INotificationService | undefined) {
    this._notificationService = v;
  }
  private _notificationService?: INotificationService;

  constructor(
    private dataSource: DataSource,
    notificationService?: INotificationService,
  ) {
    this._notificationService = notificationService;
    this.matchAcceptTimeoutQueue = new Queue<MatchAcceptTimeoutJobData>(
      'match-accept-timeout',
      { connection: bullmqRedis },
    );
    this.userRepo = dataSource.getRepository(User);
    this.sportsProfileRepo = dataSource.getRepository(SportsProfile);
    this.matchRepo = dataSource.getRepository(Match);
    this.matchRequestRepo = dataSource.getRepository(MatchRequest);
    this.matchAcceptanceRepo = dataSource.getRepository(MatchAcceptance);
    this.chatRoomRepo = dataSource.getRepository(ChatRoom);
    this.gameRepo = dataSource.getRepository(Game);
    this.messageRepo = dataSource.getRepository(Message);
  }

  // 자동 추천 매칭 서비스 (lazy singleton — BullMQ 큐 중복 생성 방지)
  private _autoMatchService?: AutoMatchService;
  private getAutoMatchService(): AutoMatchService {
    if (!this._autoMatchService) {
      this._autoMatchService = new AutoMatchService(this.dataSource);
    }
    return this._autoMatchService;
  }

  // ─────────────────────────────────────
  // 만료된 PENDING_ACCEPT 매칭 lazy cleanup
  // BullMQ timeout 워커가 처리 못 한 경우(잡 누락/Redis 재시작 등)를 보정.
  // 매칭 조회 API 진입 시 호출되어 stale 매칭이 응답에 섞이지 않도록 한다.
  // ─────────────────────────────────────

  private async cleanupExpiredPendingMatches(): Promise<void> {
    try {
      // accepted IS NULL 인 미응답 acceptance 만 만료 대상. 이미 수락한(accepted=true)
      // 쪽이 있는 매치(특히 자동매칭: 후보 수락 후 요청자 확인 대기, 후보 acceptance 는
      // 30분 만료지만 요청자 확인창은 그보다 김)는 무단 취소하지 않는다.
      // TypeORM raw query 는 UPDATE ... RETURNING 에서 [rows, affectedCount] 튜플을 반환한다.
      const [cancelledRows] = (await this.dataSource.query(
        `UPDATE matches SET status = 'CANCELLED', cancel_reason = 'expires_at 경과 자동 정리'
         WHERE status = 'PENDING_ACCEPT'
           AND id IN (
             SELECT match_id FROM match_acceptances
             WHERE expires_at < NOW() AND accepted IS NULL
           )
           AND id NOT IN (
             SELECT match_id FROM match_acceptances WHERE accepted = true
           )
         RETURNING requester_profile_id, opponent_profile_id`,
      )) as [Array<{ requester_profile_id: string; opponent_profile_id: string }>, number];

      // 취소된 매치의 match_requests 도 정리 — 방치하면 MATCHED 유령 행이 목록에 영구 잔존한다.
      // ⚠️ MATCHED 는 종착 상태라 매치가 COMPLETED 돼도 요청은 MATCHED 로 남는다. 따라서 프로필의
      // "모든" MATCHED 를 취소하면 과거 완료 매칭 이력까지 변조된다 → 프로필별 "최신 1건"만 대상으로
      // 좁힌다(방금 취소된 매치의 요청이 그 프로필의 최신 MATCHED 일 가능성이 높다).
      // 또한 그 프로필이 다른 활성 매치에 묶여 있으면(진행 중 매치의 요청일 수 있음) 제외한다.
      const profileIds = cancelledRows.flatMap((r) => [
        r.requester_profile_id,
        r.opponent_profile_id,
      ]);
      if (profileIds.length > 0) {
        await this.dataSource.query(
          `UPDATE match_requests SET status = 'CANCELLED'
           WHERE id IN (
             SELECT DISTINCT ON (sports_profile_id) id
             FROM match_requests
             WHERE status = 'MATCHED' AND sports_profile_id = ANY($1::uuid[])
             ORDER BY sports_profile_id, updated_at DESC
           )
             AND NOT EXISTS (
               SELECT 1 FROM matches m2
               WHERE m2.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
                 AND (m2.requester_profile_id = match_requests.sports_profile_id
                      OR m2.opponent_profile_id = match_requests.sports_profile_id)
             )`,
          [profileIds],
        );
      }
    } catch (err) {
      console.warn('[MatchingService] cleanupExpiredPendingMatches failed:', (err as Error).message);
    }
  }

  // ─────────────────────────────────────
  // 매칭 라이프사이클 이벤트 발행 헬퍼
  // Redis pub/sub을 통해 Socket.io 서버로 이벤트 전달
  // ─────────────────────────────────────

  private async emitMatchEvent(event: string, data: Record<string, any>): Promise<void> {
    try {
      await redis.publish('match_lifecycle', JSON.stringify({ event, ...data }));
    } catch (err) {
      // 이벤트 발행 실패는 비치명적 — 로그만 남기고 계속 진행
      console.warn(`[MatchService] emitMatchEvent failed (${event}):`, err);
    }
  }

  // ─────────────────────────────────────
  // 매칭 요청 생성
  // ─────────────────────────────────────

  async createMatchRequest(userId: string, dto: CreateMatchRequestDto) {
    // 같은 유저의 동시 신청(더블탭/클라 재시도)을 advisory lock 으로 직렬화한다.
    // 중복검사~INSERT 가 락 밖이라 두 호출이 동시에 '활성 없음'을 읽고 2요청·2매치(더블부킹)를
    // 만드는 것을 방지 — 첫 호출이 INSERT 후 락 해제, 두 번째는 그때 INSERT 를 보고 차단된다.
    return this.withUserLock(userId, () => this._createMatchRequest(userId, dto));
  }

  // 유저 단위 advisory xact lock 래퍼 — qr 트랜잭션 종료(commit/rollback) 시 락 자동 해제.
  private async withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(`SELECT pg_advisory_xact_lock(hashtext($1::text)::bigint)`, [userId]);
      const result = await fn();
      await qr.commitTransaction();
      return result;
    } catch (e) {
      await qr.rollbackTransaction();
      throw e;
    } finally {
      await qr.release();
    }
  }

  // 여러 유저를 한 트랜잭션에서 정렬 순서로 advisory lock — 양방 동시 성사 직렬화(deadlock 회피).
  private async withUserLocks<T>(userIds: string[], fn: () => Promise<T>): Promise<T> {
    const sorted = [...new Set(userIds)].sort();
    if (sorted.length === 0) return fn();
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      for (const uid of sorted) {
        await qr.query(`SELECT pg_advisory_xact_lock(hashtext($1::text)::bigint)`, [uid]);
      }
      const result = await fn();
      await qr.commitTransaction();
      return result;
    } catch (e) {
      await qr.rollbackTransaction();
      throw e;
    } finally {
      await qr.release();
    }
  }

  private async _createMatchRequest(userId: string, dto: CreateMatchRequestDto) {
    // 거절 쿨다운 체크
    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: {
        id: true,
        nickname: true,
        gender: true,
        birthDate: true,
        rejectionCount: true,
        rejectionCooldownUntil: true,
      } as any,
    });

    if (!user) {
      throw AppError.notFound(ErrorCode.USER_NOT_FOUND);
    }

    if ((user as any).rejectionCooldownUntil && (user as any).rejectionCooldownUntil > new Date()) {
      const remainingMs = (user as any).rejectionCooldownUntil.getTime() - Date.now();
      const remainingMinutes = Math.ceil(remainingMs / (60 * 1000));
      throw AppError.badRequest(
        ErrorCode.MATCH_REJECTION_COOLDOWN,
        `거절 쿨다운 중입니다. ${remainingMinutes}분 후에 다시 시도해 주세요.`,
        { cooldownUntil: (user as any).rejectionCooldownUntil, remainingMinutes },
      );
    }

    // 푸시 알림(활성 디바이스 토큰) 없으면 매칭 신청 차단 — 알림을 못 받으면 성사가 불가능
    const activeTokenCount = await this.dataSource
      .getRepository(DeviceToken)
      .count({ where: { userId, isActive: true } });
    if (activeTokenCount === 0) {
      throw AppError.badRequest(ErrorCode.MATCH_NO_DEVICE_TOKEN);
    }

    // 노쇼 밴 체크: 해당 종목 스포츠 프로필의 matchBanUntil(영구/장기) +
    // matchRequestBanUntil(노쇼 PENDING 즉시 24h 임시 차단) 두 가지 모두 검증
    const bannedProfileRows = await this.dataSource.query(
      `SELECT match_ban_until, match_request_ban_until
         FROM sports_profiles
        WHERE user_id = $1::uuid AND sport_type = $2::"SportType" AND is_active = true
        LIMIT 1`,
      [userId, dto.sportType],
    );
    if (bannedProfileRows.length > 0 && bannedProfileRows[0].match_ban_until) {
      const banUntil = new Date(bannedProfileRows[0].match_ban_until);
      if (banUntil > new Date()) {
        const remainingMs = banUntil.getTime() - Date.now();
        const remainingHours = Math.ceil(remainingMs / (60 * 60 * 1000));
        throw AppError.badRequest(
          ErrorCode.MATCH_REJECTION_COOLDOWN,
          `노쇼 패널티로 인해 매칭이 제한되었습니다. ${remainingHours}시간 후에 다시 시도해 주세요.`,
          { banUntil, remainingHours },
        );
      }
    }
    if (bannedProfileRows.length > 0 && bannedProfileRows[0].match_request_ban_until) {
      const banUntil = new Date(bannedProfileRows[0].match_request_ban_until);
      if (banUntil > new Date()) {
        const remainingMs = banUntil.getTime() - Date.now();
        const remainingHours = Math.ceil(remainingMs / (60 * 60 * 1000));
        throw AppError.badRequest(
          ErrorCode.MATCH_REJECTION_COOLDOWN,
          `노쇼 신고 검토 중으로 매칭 요청이 ${remainingHours}시간 동안 제한됩니다.`,
          { banUntil, remainingHours, reason: 'NOSHOW_REPORT_PENDING' },
        );
      }
    }

    // ─── 핀 접근 제약 검증 (종목/연령) — 스포츠 프로필 자동생성 전에 차단 ───
    {
      const { PinsService } = await import('../pins/pins.service.js');
      const eligibility = await new PinsService().checkPinEligibility(userId, dto.pinId, dto.sportType);
      if (!eligibility.ok) {
        if (eligibility.reason === 'VERIFY_REQUIRED') {
          throw AppError.badRequest(
            ErrorCode.VERIFICATION_REQUIRED,
            '본인인증 후 이용할 수 있어요.',
            { reason: 'VERIFY_REQUIRED', pinId: dto.pinId },
          );
        }
        if (eligibility.reason === 'SPORT_NOT_ALLOWED') {
          throw AppError.badRequest(
            ErrorCode.VALIDATION_ERROR,
            '이 핀에서는 허용된 종목만 매칭할 수 있습니다.',
            { reason: 'SPORT_NOT_ALLOWED', allowedSports: eligibility.allowedSports },
          );
        }
        throw AppError.badRequest(
          ErrorCode.VALIDATION_ERROR,
          '이 핀의 연령 제한에 해당하지 않습니다.',
          { reason: 'AGE_NOT_ALLOWED', minAge: eligibility.minAge, maxAge: eligibility.maxAge },
        );
      }
    }

    // 활성 스포츠 프로필 확인 — 없으면 자동 생성
    const spRows = await this.dataSource.query(
      `SELECT * FROM sports_profiles WHERE user_id = $1::uuid AND sport_type = $2::"SportType" AND is_active = true LIMIT 1`,
      [userId, dto.sportType],
    );
    let sportsProfile = spRows.length > 0
      ? this.sportsProfileRepo.create({
          id: spRows[0].id,
          userId: spRows[0].user_id,
          sportType: spRows[0].sport_type,
          currentScore: spRows[0].current_score,
          initialScore: spRows[0].initial_score,
          displayName: spRows[0].display_name,
          tier: spRows[0].tier,
          gHandicap: spRows[0].g_handicap,
          isActive: spRows[0].is_active,
          gamesPlayed: spRows[0].games_played,
          wins: spRows[0].wins,
          losses: spRows[0].losses,
          // tryAutoMatch 의 점수범위 정책(RD multiplier · 배치단계 PLACEMENT_CAP)에 쓰임.
          // 매핑 누락 시 항상 rd=350(HARD_CAP 250)·placement=false 로 동작해 정책이 무력화된다.
          // glickoRating 누락 시 requesterGlicko 가 항상 1000 폴백 → glicko 후보창이 엉뚱한 구간 조회.
          glickoRating: spRows[0].glicko_rating,
          glickoRd: spRows[0].glicko_rd,
          isPlacement: spRows[0].is_placement,
        })
      : null;

    if (!sportsProfile) {
      sportsProfile = this.sportsProfileRepo.create({
        userId,
        sportType: dto.sportType as any,
        displayName: user.nickname,
        initialScore: 1000,
        currentScore: 1000,
        tier: 'BRONZE' as any,
        isActive: true,
      });
      await this.sportsProfileRepo.save(sportsProfile);
    }

    // ─── 날짜 제한 체크: 오늘 또는 내일만 가능 ───
    const desiredDate = dto.desiredDate;
    if (desiredDate) {
      const now = new Date();
      const kstNow = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
      const kstHour = kstNow.getHours();
      const today = `${kstNow.getFullYear()}-${String(kstNow.getMonth() + 1).padStart(2, '0')}-${String(kstNow.getDate()).padStart(2, '0')}`;
      const tomorrowDate = new Date(kstNow.getFullYear(), kstNow.getMonth(), kstNow.getDate() + 1);
      const tomorrow = `${tomorrowDate.getFullYear()}-${String(tomorrowDate.getMonth() + 1).padStart(2, '0')}-${String(tomorrowDate.getDate()).padStart(2, '0')}`;

      // 밤 11시 이후 당일 매칭 차단
      if (desiredDate === today && kstHour >= 23) {
        throw AppError.badRequest(
          ErrorCode.VALIDATION_ERROR,
          '밤 11시 이후에는 당일 매칭 요청을 할 수 없습니다.',
        );
      }

      if (desiredDate !== today && desiredDate !== tomorrow) {
        throw AppError.badRequest(
          ErrorCode.VALIDATION_ERROR,
          '매칭은 오늘 또는 내일만 신청할 수 있습니다.',
        );
      }

      // 같은 날짜에 WAITING/MATCHED 요청 있는지
      const existingRequestForDate = await this.matchRequestRepo
        .createQueryBuilder('mr')
        .where('mr.requester_id = :userId', { userId })
        .andWhere('mr.desired_date = :date', { date: desiredDate })
        .andWhere('mr.status = :status', { status: 'WAITING' })
        .getOne();

      if (existingRequestForDate) {
        throw AppError.conflict(
          ErrorCode.MATCH_ALREADY_EXISTS,
          '해당 날짜에 이미 대기 중인 매칭 요청이 있습니다.',
        );
      }

      // 같은 날짜에 활성 매칭 있는지 (PENDING_ACCEPT, CHAT, CONFIRMED)
      // desired_date 또는 scheduled_date 둘 다 체크
      const activeMatchForDate = await this.matchRepo
        .createQueryBuilder('m')
        .leftJoin('m.requesterProfile', 'rp')
        .leftJoin('m.opponentProfile', 'op')
        .where('(rp.userId = :userId OR op.userId = :userId)', { userId })
        .andWhere('(m.desired_date = :date OR m.scheduled_date = :date)', { date: desiredDate })
        .andWhere('m.status IN (:...statuses)', { statuses: ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED'] })
        .getOne();

      if (activeMatchForDate) {
        throw AppError.conflict(
          ErrorCode.MATCH_ALREADY_EXISTS,
          '해당 날짜에 이미 진행 중인 매칭이 있습니다.',
        );
      }
    }

    // ─── desiredDate 없이도 활성 매칭/요청 중복 차단 ───
    // 날짜 미지정 요청이더라도 이미 활성 매칭이 있으면 차단
    if (!desiredDate) {
      const activeMatchAny = await this.matchRepo
        .createQueryBuilder('m')
        .leftJoin('m.requesterProfile', 'rp')
        .leftJoin('m.opponentProfile', 'op')
        .where('(rp.userId = :userId OR op.userId = :userId)', { userId })
        .andWhere('m.status IN (:...statuses)', { statuses: ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED'] })
        .getOne();

      if (activeMatchAny) {
        throw AppError.conflict(
          ErrorCode.MATCH_ALREADY_EXISTS,
          '진행 중인 매칭이 있습니다. 완료 후 다시 신청해주세요.',
        );
      }

      const waitingRequestAny = await this.matchRequestRepo
        .createQueryBuilder('mr')
        .where('mr.requester_id = :userId', { userId })
        .andWhere('mr.status = :status', { status: 'WAITING' })
        .getOne();

      if (waitingRequestAny) {
        throw AppError.conflict(
          ErrorCode.MATCH_ALREADY_EXISTS,
          '대기 중인 매칭 요청이 있습니다.',
        );
      }
    }

    // ─── CONFIRMED 매칭 중 결과 미입력 차단 ───
    const confirmedMatchesWithPendingResult = await this.dataSource.query<Array<{ count: string }>>(
      `SELECT COUNT(*)::int AS count
       FROM matches m
       JOIN sports_profiles rp ON rp.id = m.requester_profile_id
       JOIN sports_profiles op ON op.id = m.opponent_profile_id
       JOIN games g ON g.match_id = m.id
       WHERE (rp.user_id = $1::uuid OR op.user_id = $1::uuid)
         AND m.status = 'CONFIRMED'
         AND g.result_status = 'PENDING'`,
      [userId],
    );

    if (parseInt(confirmedMatchesWithPendingResult[0]?.count ?? '0', 10) > 0) {
      throw AppError.conflict(
        ErrorCode.MATCH_ALREADY_EXISTS,
        '결과 입력 대기 중인 매칭이 있습니다. 결과 입력 후 다시 신청해주세요.',
      );
    }

    // ─── 총 활성 매칭/요청 2개 제한 (오늘 1개 + 내일 1개) ───
    const totalActiveRequests = await this.matchRequestRepo
      .createQueryBuilder('mr')
      .where('mr.requester_id = :userId', { userId })
      .andWhere('mr.status = :status', { status: 'WAITING' })
      .getCount();

    const totalActiveMatches = await this.matchRepo
      .createQueryBuilder('m')
      .leftJoin('m.requesterProfile', 'rp')
      .leftJoin('m.opponentProfile', 'op')
      .where('(rp.userId = :userId OR op.userId = :userId)', { userId })
      .andWhere('m.status IN (:...statuses)', { statuses: ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED'] })
      .getCount();

    if (totalActiveRequests + totalActiveMatches >= 2) {
      throw AppError.conflict(
        ErrorCode.MATCH_ALREADY_EXISTS,
        '진행 중인 매칭이 2개 있습니다. 완료 후 다시 신청해주세요.',
      );
    }

    // 캐주얼 모드 처리: isCasual이 true이면 requestType을 CASUAL로, MMR 범위를 ±600으로 설정
    const isCasual = (dto as any).isCasual === true;
    if (isCasual) {
      (dto as any).requestType = RequestType.CASUAL;
      // 캐주얼은 더 넓은 MMR 범위 적용 (기본값 덮어쓰기)
      if (dto.minOpponentScore === 800 && dto.maxOpponentScore === 1200) {
        dto.minOpponentScore = Math.max(100, sportsProfile.currentScore - 600);
        dto.maxOpponentScore = sportsProfile.currentScore + 600;
      }
    }

    // 만료 시간 설정: 시간대 종료 시각 기준
    // 예) 12~15시 선택 → 해당 날 15:00 KST에 만료
    const timeSlotEndHour: Record<string, number> = {
      DAWN: 3, EARLY_MORNING: 6, MORNING: 9, LATE_MORNING: 12,
      AFTERNOON: 15, LATE_AFTERNOON: 18, EVENING: 21, NIGHT: 24, ANY: 24,
    };
    let expiresAt: Date;
    if (dto.requestType === RequestType.INSTANT || (dto.requestType as string) === 'INSTANT') {
      expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
    } else if (dto.desiredDate) {
      const endHour = timeSlotEndHour[dto.desiredTimeSlot ?? 'ANY'] ?? 24;
      if (endHour >= 24) {
        expiresAt = new Date(`${dto.desiredDate}T23:59:59+09:00`);
      } else {
        expiresAt = new Date(`${dto.desiredDate}T${String(endHour).padStart(2, '0')}:00:00+09:00`);
      }
      // 만료 최소 보장: 시간대 종료가 임박해도 최소 90분은 대기열에 머무르게 한다.
      // (예: 오후 슬롯을 14:50에 신청하면 15:00이 아니라 16:20까지 매칭을 시도)
      // 단, 희망 날짜의 자정은 넘기지 않는다 — 다음날로 넘어가 시간대가 어긋나는 것 방지.
      const MIN_MATCH_WINDOW_MS = 90 * 60 * 1000;
      const minExpiry = Date.now() + MIN_MATCH_WINDOW_MS;
      if (expiresAt.getTime() < minExpiry) {
        const endOfDesiredDate = new Date(`${dto.desiredDate}T23:59:59+09:00`).getTime();
        expiresAt = new Date(Math.min(minExpiry, endOfDesiredDate));
      }
    } else {
      // 날짜 미지정(상관없음) 요청 — 만료 없이 계속 대기열에 유지
      expiresAt = new Date('2099-12-31T23:59:59+09:00');
    }

    // Pin 조회 (pinId로 중심 좌표 가져오기)
    const pinRows = await this.dataSource.query(
      `SELECT id, name FROM pins WHERE id = $1::uuid`,
      [dto.pinId],
    );

    if (!pinRows || pinRows.length === 0) {
      throw AppError.notFound(ErrorCode.PIN_NOT_FOUND, '해당 핀을 찾을 수 없습니다.');
    }

    // Pin 중심 좌표에서 lat/lng 추출
    const pinCenter = await this.dataSource.query<Array<{ lat: number; lng: number }>>(
      `SELECT ST_Y(center::geometry) AS lat, ST_X(center::geometry) AS lng FROM pins WHERE id = $1::uuid`,
      [dto.pinId],
    );

    const lat = dto.latitude ?? pinCenter[0]?.lat;
    const lng = dto.longitude ?? pinCenter[0]?.lng;
    const hasCoords = lat !== undefined && lng !== undefined;
    const pointWkt = hasCoords ? wktPoint(lat, lng) : null;

    // ageRange → minAge/maxAge 계산 (유저 birthDate 기준)
    let resolvedMinAge: number | null = dto.minAge ?? null;
    let resolvedMaxAge: number | null = dto.maxAge ?? null;
    if (dto.ageRange !== undefined && dto.ageRange !== null) {
      const userRows = await this.dataSource.query<Array<{ birthDate: string | null }>>(
        `SELECT birth_date AS "birthDate" FROM users WHERE id = $1::uuid`,
        [userId],
      );
      const birthDate = userRows[0]?.birthDate;
      if (birthDate) {
        const myAge = calculateAge(new Date(birthDate));
        resolvedMinAge = Math.max(14, myAge - dto.ageRange);
        resolvedMaxAge = Math.min(100, myAge + dto.ageRange);
      }
    }

    // 매칭 요청 생성 (Pin 기반)
    const request = await this.dataSource.query<Array<{ id: string }>>(
      `INSERT INTO match_requests (
        requester_id, sports_profile_id, pin_id, sport_type, request_type,
        desired_date, desired_time_slot, location_point, location_name,
        min_opponent_score, max_opponent_score,
        gender_preference, min_age, max_age,
        message, is_casual, status, expires_at
      ) VALUES (
        $1::uuid,
        $2::uuid,
        $3::uuid,
        $4::"SportType",
        $5::"RequestType",
        $6::date,
        $7::"TimeSlot",
        CASE WHEN $8::text IS NOT NULL THEN ST_GeogFromText($8) ELSE NULL END,
        $9,
        $10,
        $11,
        $12,
        $13::int,
        $14::int,
        $15,
        $16,
        'WAITING',
        $17
      )
      RETURNING id`,
      [
        userId,
        sportsProfile.id,
        dto.pinId,
        dto.sportType,
        dto.requestType,
        dto.desiredDate ? new Date(dto.desiredDate) : null,
        dto.desiredTimeSlot ?? null,
        pointWkt,
        dto.locationName ?? null,
        dto.minOpponentScore,
        dto.maxOpponentScore,
        dto.genderPreference ?? 'ANY',
        resolvedMinAge,
        resolvedMaxAge,
        dto.message ?? null,
        isCasual,
        expiresAt,
      ],
    );

    const requestId = request[0].id;

    // 핀 활동 기록 (매칭 신청 시점에 활동 인구에 즉시 반영)
    // - PinActivity는 (pin_id, user_id) UNIQUE이므로 동일 핀 중복 신청은 무시됨
    // - 한 유저가 여러 핀에 신청하면 각 핀별로 활동 인구 +1 누적
    try {
      const { PinsService } = await import('../pins/pins.service.js');
      await new PinsService().recordActivity(dto.pinId, userId);
    } catch (e) {
      console.warn('[MatchService] recordActivity on request failed:', (e as Error).message);
    }

    // 자동 매칭 시도
    const candidatesCount = await this.tryAutoMatch(requestId, {
      sportType: dto.sportType,
      pinId: dto.pinId,
      minOpponentScore: dto.minOpponentScore,
      maxOpponentScore: dto.maxOpponentScore,
      requesterScore: sportsProfile.currentScore,
      requesterGlicko: (sportsProfile as any).glickoRating ?? 1000,
      requesterRd: (sportsProfile as any).glickoRd ?? 350,
      requesterIsPlacement: (sportsProfile as any).isPlacement ?? false,
      requesterUserId: userId,
      requesterGender: (user as any).gender,
      requesterBirthDate: (user as any).birthDate,
      genderPreference: dto.genderPreference ?? 'ANY',
      // ageRange(상대 나이밴드)로 계산된 resolved 값 전달 — dto.minAge/maxAge 는 undefined 라
      // 즉시매칭에서 나이 제한이 빠져 밴드 밖 상대와 성사되던 버그 수정(워커는 DB resolved 값 사용).
      minAge: resolvedMinAge ?? undefined,
      maxAge: resolvedMaxAge ?? undefined,
      desiredDate: dto.desiredDate ? new Date(dto.desiredDate) : null,
      desiredTimeSlot: dto.desiredTimeSlot ?? null,
      isCasual,
    });

    // tryAutoMatch 성공 시 상태가 MATCHED로 변경될 수 있으므로 DB에서 최신 상태 재조회
    const updatedRequest = await this.matchRequestRepo.findOne({
      where: { id: requestId },
      select: { status: true } as any,
    });

    // 즉시 매칭 성사된 경우 — 매칭 ID 조회해서 응답에 포함 (클라이언트 직접 이동용)
    let matchedId: string | null = null;
    if ((updatedRequest?.status ?? 'WAITING') === 'MATCHED') {
      const matched = await this.matchRepo.findOne({
        where: { matchRequestId: requestId },
        select: { id: true } as any,
        order: { createdAt: 'DESC' } as any,
      });
      matchedId = matched?.id ?? null;
    }

    // WAITING이면 매칭 큐 Worker에 이벤트 발행 (즉시 매칭 시도)
    if ((updatedRequest?.status ?? 'WAITING') === 'WAITING') {
      try {
        const { triggerMatchingProcess } = await import('../../workers/matching-queue.worker.js');
        await triggerMatchingProcess(dto.pinId, dto.sportType);
      } catch (e) {
        // 이벤트 발행 실패해도 매칭 요청 자체는 정상 반환
        console.warn('[MatchService] triggerMatchingProcess failed:', (e as Error).message);
      }

      // 제안대기(자동매칭) 켠 후보에게도 이 요청을 1회 오퍼 시도 (best-effort).
      // "자동매칭 켠 사람"에게 누가 같은 핀·종목으로 매칭 신청하면 제안이 가게 하는 동작.
      try {
        await this.getAutoMatchService().offerWaitingRequestToCandidate(requestId);
      } catch (e) {
        console.warn('[MatchService] offerWaitingRequestToCandidate failed:', (e as Error).message);
      }
    }

    // 핀을 홈그라운드로 등록한 유저들에게 매칭 요청 알림 (핀당 2시간 1회)
    void this.notifyPinFavoritesOfNewRequest(
      dto.pinId,
      userId,
      dto.sportType,
      isCasual,
      dto.locationName,
    );

    // 텔레그램 관리자 알림 — 매칭 시작
    void sendAdminAlert(
      `🎯 <b>매칭 시작</b>\n` +
        `• 닉네임: ${escapeHtml((user as any).nickname ?? '-')}\n` +
        `• 종목: ${escapeHtml(dto.sportType)}\n` +
        `• 핀: ${escapeHtml(pinRows[0]?.name ?? dto.locationName ?? dto.pinId)}`,
    );

    return {
      id: requestId,
      status: (updatedRequest?.status ?? 'WAITING') as MatchRequestStatus,
      expiresAt,
      candidatesCount,
      matchedMatchId: matchedId,
    };
  }

  // ─────────────────────────────────────
  // 핀 즐겨찾기 유저에게 매칭 요청 알림
  // ─────────────────────────────────────

  /**
   * 매칭 요청이 올라온 핀을 홈그라운드(users.favorite_pin_id)로 등록한 유저들에게
   * 푸시 알림을 보낸다. 핀당 2시간에 1회로 제한한다 (Redis rate limit).
   * 알림 수신 여부는 사용자별 notification_settings.match_request 설정을 따른다.
   */
  private async notifyPinFavoritesOfNewRequest(
    pinId: string,
    requesterUserId: string,
    sportType: string,
    isCasual: boolean,
    locationName?: string,
  ): Promise<void> {
    try {
      const ns = this.notificationService;
      if (!ns) return;

      // 핀당 2시간 1회 제한 — NX 로 키 선점, 이미 있으면 스킵
      const rateKey = `pin_match_push:${pinId}`;
      const acquired = await redis.set(rateKey, '1', 'EX', 2 * 60 * 60, 'NX');
      if (acquired === null) return;

      // 매칭 요청 핀에서 반경 10km 이내의 핀을 '홈그라운드'로 설정한 유저
      // — 요청자 본인 제외. (pin_activities 는 매칭 시 누적되는 활동 기록이라 제외)
      const rows = await this.dataSource.query<Array<{ user_id: string }>>(
        `SELECT u.id AS user_id
         FROM users u
         JOIN pins fp ON fp.id = u.favorite_pin_id
         WHERE u.id != $2::uuid
           AND ST_DWithin(
             fp.center::geography,
             (SELECT center::geography FROM pins WHERE id = $1::uuid),
             10000
           )`,
        [pinId, requesterUserId],
      );
      if (rows.length === 0) return;

      let pinName = locationName ?? '';
      if (!pinName) {
        const pinRows = await this.dataSource.query<Array<{ name: string }>>(
          `SELECT name FROM pins WHERE id = $1::uuid`,
          [pinId],
        );
        pinName = pinRows[0]?.name ?? '근처 핀';
      }

      const sportName = this._sportDisplayName(sportType);
      const modeLabel = isCasual ? '친선' : '랭크';

      await ns.sendBulk(
        rows.map((r) => ({
          userId: r.user_id,
          type: 'PIN_MATCH_REQUEST' as any,
          title: `근처 핀에 새 경기 요청(${modeLabel})`,
          body: `${pinName}에 ${sportName} ${modeLabel} 매칭 요청이 올라왔어요. 지금 도전해보세요!`,
          data: { pinId, deepLink: '/matches' },
        })),
      );
      console.info(
        `[MatchService] pin match push — pin=${pinId} sport=${sportType} mode=${modeLabel} → ${rows.length}명`,
      );
    } catch (e) {
      console.warn(
        '[MatchService] notifyPinFavoritesOfNewRequest failed:',
        (e as Error).message,
      );
    }
  }

  /** 종목 타입 → 푸시 본문용 한글 표시 이름 */
  private _sportDisplayName(sportType: string): string {
    const map: Record<string, string> = {
      GOLF: '골프', BILLIARDS: '당구', BILLIARDS_4BALL: '당구 4구',
      BILLIARDS_3CUSHION: '당구 3쿠션', TENNIS: '테니스', TABLE_TENNIS: '탁구',
      BADMINTON: '배드민턴', BOWLING: '볼링', SOCCER: '축구',
      BASKETBALL: '농구', BASEBALL: '야구', POLICE_AND_THIEF: '경찰과 도둑',
    };
    return map[sportType] ?? sportType;
  }

  // ─────────────────────────────────────
  // 즉시 매칭 (오늘 대결)
  // ─────────────────────────────────────

  async createInstantMatch(userId: string, dto: InstantMatchDto) {
    return this.createMatchRequest(userId, {
      sportType: dto.sportType,
      requestType: RequestType.INSTANT,
      pinId: dto.pinId,
      minOpponentScore: 800,
      maxOpponentScore: 1200,
      genderPreference: 'ANY',
      isCasual: false,
    } as any);
  }

  // ─────────────────────────────────────
  // 자동 매칭 시도 (전면 개편)
  // ─────────────────────────────────────

  private async tryAutoMatch(
    requestId: string,
    opts: {
      sportType: string;
      pinId: string;
      minOpponentScore: number;
      maxOpponentScore: number;
      requesterScore: number;
      requesterGlicko: number;
      requesterRd?: number;
      requesterIsPlacement?: boolean;
      requesterUserId: string;
      requesterGender: string | null;
      requesterBirthDate: Date | null;
      genderPreference: string;
      minAge?: number;
      maxAge?: number;
      desiredDate?: Date | null;
      desiredTimeSlot?: string | null;
      isCasual?: boolean;
    },
  ): Promise<number> {
    // 운영시간(KST 09~22)에만 즉시 매칭 — 새벽 매칭은 유저가 수락 못 해 만료된다.
    // 후보 0 을 반환하면 요청은 WAITING 으로 남아 운영시간에 페어링된다(processMatchingQueue/runPairing 과 동일 정책).
    if (process.env.AUTO_PAIRING_IGNORE_SCHEDULE !== 'true') {
      const kstHour = (new Date().getUTCHours() + 9) % 24;
      if (kstHour < 9 || kstHour >= 22) {
        return 0;
      }
    }

    // 점수축을 glicko_rating(매치메이킹 MMR)로 통일 — 큐 워커 findOptimalPairs 와 동일 축.
    // min/max_opponent_score 는 current 기준 절대값이므로, 요청자 기준 상대 폭(아래/위)을
    // glicko 축으로 평행이동해 보존한다. (current 와 glicko 가 수백점 벌어져도 의미 유지)
    const reqGlicko = opts.requesterGlicko;
    const glickoMin = reqGlicko - (opts.requesterScore - opts.minOpponentScore);
    const glickoMax = reqGlicko + (opts.maxOpponentScore - opts.requesterScore);

    // 1) 같은 Pin + 같은 종목 + WAITING 상태 + 점수 범위 내 후보 조회
    const rawCandidates = await this.dataSource.query<
      Array<{
        id: string;
        userId: string;
        currentScore: number;
        sportsProfileId: string;
        gender: string | null;
        birthDate: Date | null;
        nickname: string;
        matchRequestId: string;
        genderPreference: string;
        minAge: number | null;
        maxAge: number | null;
        isPlacement: boolean;
        pinId: string;
      }>
    >(
      // 인접 핀 매칭: 같은 핀ID 정확일치 대신, 후보 요청의 핀 center 가 기준 핀($1) center 에서
      // MATCH_RADIUS_M($10) 이내면 후보로 본다. 점수차 우선, 동점이면 가까운 핀 우선 정렬.
      `SELECT
        sp.id,
        sp.user_id AS "userId",
        sp.current_score AS "currentScore",
        sp.id AS "sportsProfileId",
        sp.is_placement AS "isPlacement",
        u.gender,
        u.birth_date AS "birthDate",
        u.nickname,
        mr.id AS "matchRequestId",
        mr.gender_preference AS "genderPreference",
        mr.min_age AS "minAge",
        mr.max_age AS "maxAge",
        mr.pin_id AS "pinId"
      FROM match_requests mr
      JOIN sports_profiles sp ON sp.id = mr.sports_profile_id
      JOIN users u ON u.id = mr.requester_id
      JOIN pins cp ON cp.id = mr.pin_id
      JOIN pins rp ON rp.id = $1::uuid
      WHERE ST_DWithin(cp.center, rp.center, $10)
        AND mr.sport_type = $2::"SportType"
        AND mr.status = 'WAITING'
        AND COALESCE(mr.is_auto, false) = false
        -- 제안대기 후보에게 오퍼 진행 중(동시 모드)인 요청은 이중 매칭 방지를 위해 제외.
        -- (matching-queue.worker 의 WAITING 스캔과 동일 기준. 거절/타임아웃 시
        --  onOfferDeclined 가 auto_state 를 비워 다시 포함된다)
        AND (mr.auto_state IS NULL OR mr.auto_state NOT IN ('OFFERING', 'REQUESTER_CONFIRM'))
        AND mr.requester_id != $3::uuid
        AND mr.expires_at > NOW()
        AND sp.glicko_rating >= $4
        AND sp.glicko_rating <= $5
        AND (
          mr.desired_date = $7::date
          OR mr.desired_date IS NULL
          OR $7::date IS NULL
        )
        AND COALESCE(mr.is_casual, false) = $8
        AND (
          $9::"TimeSlot" IS NULL
          OR $9::"TimeSlot" = 'ANY'::"TimeSlot"
          OR mr.desired_time_slot IS NULL
          OR mr.desired_time_slot = 'ANY'::"TimeSlot"
          OR mr.desired_time_slot = $9::"TimeSlot"
        )
        AND NOT EXISTS (
          SELECT 1 FROM user_blocks ub
          WHERE (ub.blocker_id = $3::uuid AND ub.blocked_id = mr.requester_id)
             OR (ub.blocker_id = mr.requester_id AND ub.blocked_id = $3::uuid)
        )
      ORDER BY ABS(sp.glicko_rating - $6) ASC, ST_Distance(cp.center, rp.center) ASC
      LIMIT 50`,
      [
        opts.pinId,
        opts.sportType,
        opts.requesterUserId,
        glickoMin,
        glickoMax,
        reqGlicko,
        opts.desiredDate ?? null,
        opts.isCasual === true,
        opts.desiredTimeSlot ?? null,
        MATCH_RADIUS_M,
      ],
    );

    if (rawCandidates.length === 0) return 0;

    const requesterAge = opts.requesterBirthDate
      ? calculateAge(new Date(opts.requesterBirthDate))
      : null;

    // 2) 필터링: 성별 조건 + 나이 조건 (양방향)
    const filteredCandidates = rawCandidates.filter((candidate) => {
      // --- 성별 조건 ---
      if (opts.genderPreference === 'SAME') {
        if (!opts.requesterGender || !candidate.gender) return false;
        if (candidate.gender !== opts.requesterGender) return false;
      }
      if (opts.genderPreference === 'OPPOSITE') {
        if (!opts.requesterGender || !candidate.gender) return false;
        if (candidate.gender === opts.requesterGender) return false;
      }
      if (candidate.genderPreference === 'SAME') {
        if (!opts.requesterGender || !candidate.gender) return false;
        if (opts.requesterGender !== candidate.gender) return false;
      }
      if (candidate.genderPreference === 'OPPOSITE') {
        if (!opts.requesterGender || !candidate.gender) return false;
        if (opts.requesterGender === candidate.gender) return false;
      }

      // --- 나이 조건 ---
      const candidateAge = candidate.birthDate
        ? calculateAge(new Date(candidate.birthDate))
        : null;

      if (opts.minAge !== undefined && opts.minAge !== null) {
        if (candidateAge === null || candidateAge < opts.minAge) return false;
      }
      if (opts.maxAge !== undefined && opts.maxAge !== null) {
        if (candidateAge === null || candidateAge > opts.maxAge) return false;
      }

      if (candidate.minAge !== null && candidate.minAge !== undefined) {
        if (requesterAge === null || requesterAge < candidate.minAge) return false;
      }
      if (candidate.maxAge !== null && candidate.maxAge !== undefined) {
        if (requesterAge === null || requesterAge > candidate.maxAge) return false;
      }

      return true;
    });

    if (filteredCandidates.length === 0) return 0;

    // 3) 점수 차이 계산
    const candidatesWithDiff = filteredCandidates.map((c) => ({
      ...c,
      scoreDiff: Math.abs(c.currentScore - opts.requesterScore),
    }));

    candidatesWithDiff.sort((a, b) => a.scoreDiff - b.scoreDiff);

    // 4) 점수 범위 정책 — 워커보다 약간 관대 (즉시 매칭 우선)
    //    BASE 150 + RD multiplier, 하드캡 250 (워커는 BASE 50으로 더 엄격)
    //    이유: API 즉시 매칭은 큐가 비어있는 첫 매칭자이므로 워커 진입 전 폭넓은 매칭 허용
    //    단, 한쪽이라도 배치 단계(isPlacement=true)면 PLACEMENT_CAP=100 적용 — 점수가
    //    아직 안정화 안 된 유저끼리 과한 점수차로 매칭되는 것 차단.
    const BASE_RANGE = 150;
    const HARD_CAP = 250;
    const PLACEMENT_CAP = 100;
    const requesterRd = opts.requesterRd ?? 350;
    const rdMultiplier = 1.0 + Math.max(0, (requesterRd - 50)) / 350;
    let effectiveRange = Math.min(BASE_RANGE * rdMultiplier, HARD_CAP);

    const bestCandidate = candidatesWithDiff[0];
    const anyPlacement =
      (opts.requesterIsPlacement ?? false) || (bestCandidate.isPlacement ?? false);
    if (anyPlacement) {
      effectiveRange = Math.min(effectiveRange, PLACEMENT_CAP);
    }
    if (bestCandidate.scoreDiff > effectiveRange) {
      // 점수 차이가 즉시 매칭 허용 범위를 초과 → 워커에 위임 (WAITING 유지)
      return 0;
    }

    await this.createMatch(requestId, bestCandidate, opts);

    return filteredCandidates.length;
  }

  // ─────────────────────────────────────
  // 매칭 성사 처리 (PENDING_ACCEPT 플로우)
  // ─────────────────────────────────────

  async createMatch(
    requestId: string,
    bestCandidate: {
      id: string;
      userId: string;
      currentScore: number;
      nickname: string;
      gender: string | null;
      birthDate: Date | null;
      matchRequestId: string;
      pinId?: string | null;
    },
    opts: {
      sportType: string;
      requesterUserId: string;
      pinId?: string;
    },
  ): Promise<void> {
    // 알림/소켓용 데이터는 트랜잭션 반환값으로 받는다(커밋 후 발송). let+클로저 할당은 TS 제어흐름이
    // 클로저 내 대입을 추적 못 해 커밋 이후 타입이 never 로 좁혀지므로 반환 방식이 정확하다.
    const pendingNotif = await this.dataSource.transaction(async (manager): Promise<{
      savedMatchId: string;
      requesterUserId: string;
      opponentUserId: string;
      requesterNickname: string;
      opponentNickname: string;
      requestId: string;
      opponentRequestId: string;
    } | null> => {
      // 동시 생성 더블부킹 방지: 양측 요청을 락하고 둘 다 WAITING 인지 재확인한다.
      // (즉시매칭/워커가 같은 후보를 동시에 집어 한 후보가 2매치에 묶이는 것을 차단)
      const lockedReqs = await manager
        .createQueryBuilder(MatchRequest, 'mr')
        .setLock('pessimistic_write')
        .where('mr.id IN (:...ids)', { ids: [requestId, bestCandidate.matchRequestId] })
        .getMany();
      if (lockedReqs.length !== 2 || lockedReqs.some((r) => (r.status as any) !== MatchRequestStatus.WAITING)) {
        return null; // 이미 다른 경로가 선점(MATCHED/취소) → 생성 중단
      }

      // 요청자 프로필 가져오기
      const requesterProfile = await manager.findOne(SportsProfile, {
        where: { userId: opts.requesterUserId, sportType: opts.sportType as any },
      });

      if (!requesterProfile) return null;

      // pinId가 없으면 매칭 요청에서 가져오기
      let pinId = opts.pinId;
      if (!pinId) {
        const matchRequest = await manager.findOne(MatchRequest, {
          where: { id: requestId },
          select: { pinId: true } as any,
        });
        pinId = matchRequest?.pinId ?? undefined;
      }

      // 요청자 정보 (알림용)
      const requester = await manager.findOne(User, {
        where: { id: opts.requesterUserId },
        select: { nickname: true, gender: true, birthDate: true } as any,
      });

      // 양쪽 요청의 시간대 resolve (ANY가 아닌 쪽 우선)
      const [reqMr, oppMr] = await Promise.all([
        manager.findOne(MatchRequest, { where: { id: requestId }, select: { desiredDate: true, desiredTimeSlot: true } as any }),
        manager.findOne(MatchRequest, { where: { id: bestCandidate.matchRequestId }, select: { desiredDate: true, desiredTimeSlot: true } as any }),
      ]);
      const slotA = (reqMr as any)?.desiredTimeSlot;
      const slotB = (oppMr as any)?.desiredTimeSlot;
      const resolvedSlot = (slotA && slotA !== 'ANY') ? slotA : (slotB && slotB !== 'ANY') ? slotB : (slotA || slotB || null);

      // 날짜 resolve — 상관없음(null) 요청이면 상대가 지정한 날짜를 채택
      const resolvedDate =
        (reqMr as any)?.desiredDate ?? (oppMr as any)?.desiredDate ?? null;

      // 인접 핀 매칭: 요청자/상대 각자 올린 핀을 따로 기록하고, 대표 pin_id 는 둘 중 랜덤(50:50).
      const requesterPinId = pinId ?? null;
      const opponentPinId = bestCandidate.pinId ?? requesterPinId;
      const representativePinId = Math.random() < 0.5 ? requesterPinId : opponentPinId;

      // 매칭 생성 (ChatRoom 없이 PENDING_ACCEPT 상태)
      const match = manager.create(Match, {
        matchRequestId: requestId,
        requesterProfileId: requesterProfile.id,
        opponentProfileId: bestCandidate.id,
        pinId: representativePinId,
        requesterPinId,
        opponentPinId,
        sportType: opts.sportType as any,
        status: 'PENDING_ACCEPT' as any,
        desiredDate: resolvedDate,
        desiredTimeSlot: resolvedSlot,
        scheduledDate: resolvedDate,
      });
      const savedMatch = await manager.save(Match, match);

      const expiresAt = new Date(Date.now() + ACCEPT_TIMEOUT_MS);

      // MatchAcceptance 레코드 2개 생성 (양측)
      await manager.save(MatchAcceptance, [
        manager.create(MatchAcceptance, {
          matchId: savedMatch.id,
          userId: opts.requesterUserId,
          accepted: null,
          expiresAt,
        }),
        manager.create(MatchAcceptance, {
          matchId: savedMatch.id,
          userId: bestCandidate.userId,
          accepted: null,
          expiresAt,
        }),
      ]);

      // 매칭 요청 상태를 MATCHED로 변경 (양측)
      await manager
        .createQueryBuilder()
        .update(MatchRequest)
        .set({ status: MatchRequestStatus.MATCHED })
        .where('id IN (:...ids)', { ids: [requestId, bestCandidate.matchRequestId] })
        .execute();

      // 60분 타임아웃 BullMQ delayed job 등록
      await this.matchAcceptTimeoutQueue.add(
        'accept-timeout',
        {
          matchId: savedMatch.id,
          requesterUserId: opts.requesterUserId,
          opponentUserId: bestCandidate.userId,
          requesterRequestId: requestId,
          opponentRequestId: bestCandidate.matchRequestId,
        },
        {
          delay: ACCEPT_TIMEOUT_MS,
          jobId: `accept-timeout-${savedMatch.id}`,
        },
      );

      // 매칭 수락 리마인더 job 등록 — 중간 + 종료 직전 (ACCEPT_TIMEOUT_MS 비율 기반)
      const reminders = [
        { delay: ACCEPT_REMINDER_HALFWAY_MS, label: ACCEPT_REMINDER_HALFWAY_LABEL },
        { delay: ACCEPT_REMINDER_NEAR_END_MS, label: ACCEPT_REMINDER_NEAR_END_LABEL },
      ];
      for (const { delay, label } of reminders) {
        for (const userId of [opts.requesterUserId, bestCandidate.userId]) {
          await this.matchAcceptTimeoutQueue.add(
            'accept-reminder',
            {
              matchId: savedMatch.id,
              requesterUserId: opts.requesterUserId,
              opponentUserId: bestCandidate.userId,
              requesterRequestId: requestId,
              opponentRequestId: bestCandidate.matchRequestId,
              reminderUserId: userId,
              reminderLabel: label,
            } as any,
            {
              delay,
              jobId: `accept-reminder-${savedMatch.id}-${userId}-${label}`,
            },
          );
        }
      }

      // 텔레그램 관리자 알림 — 매칭 잡힘 (PENDING_ACCEPT 진입)
      try {
        const pinNameRows = await manager.query<Array<{ name: string }>>(
          `SELECT name FROM pins WHERE id = $1::uuid`,
          [pinId],
        );
        void sendAdminAlert(
          `🤝 <b>매칭 잡힘</b>\n` +
            `• ${escapeHtml((requester as any)?.nickname ?? '-')} vs ${escapeHtml(bestCandidate.nickname)}\n` +
            `• 종목: ${escapeHtml(opts.sportType)}\n` +
            `• 핀: ${escapeHtml(pinNameRows[0]?.name ?? pinId ?? '-')}\n` +
            `• matchId: <code>${escapeHtml(savedMatch.id)}</code>`,
        );
      } catch (_) {
        /* 알림 실패는 무시 */
      }

      // 알림/소켓은 커밋 후 발송하도록 데이터만 수집한다.
      // 커밋 전 push.worker 가 잡을 집으면 매치 미커밋 상태로 발송돼 accept 딥링크가 404 나거나,
      // 트랜잭션 롤백 시 존재하지 않는 매치의 유령 푸시가 나간다.
      return {
        savedMatchId: savedMatch.id,
        requesterUserId: opts.requesterUserId,
        opponentUserId: bestCandidate.userId,
        requesterNickname: (requester as any)?.nickname ?? '',
        opponentNickname: bestCandidate.nickname,
        requestId,
        opponentRequestId: bestCandidate.matchRequestId,
      };
    });

    // ── 트랜잭션 커밋 후 발송 ──
    if (pendingNotif) {
      const n = pendingNotif;
      if (this.notificationService) {
        await this.notificationService.sendBulk([
          {
            userId: n.requesterUserId,
            type: 'MATCH_PENDING_ACCEPT',
            title: '매칭 상대를 찾았습니다!',
            body: `상대: ${n.opponentNickname}. 수락하시겠습니까?`,
            data: { matchId: n.savedMatchId, opponentNickname: n.opponentNickname, deepLink: `/matches/${n.savedMatchId}/accept` },
          },
          {
            userId: n.opponentUserId,
            type: 'MATCH_PENDING_ACCEPT',
            title: '매칭 상대를 찾았습니다!',
            body: `상대: ${n.requesterNickname}. 수락하시겠습니까?`,
            data: { matchId: n.savedMatchId, opponentNickname: n.requesterNickname, deepLink: `/matches/${n.savedMatchId}/accept` },
          },
        ]);
      }
      // matchrequest:{requestId} 룸에서 대기 중인 클라이언트에게 직접 전달
      await Promise.all([
        this.emitMatchEvent('MATCH_FOUND', { requestId: n.requestId, data: { matchId: n.savedMatchId, status: 'PENDING_ACCEPT' } }),
        this.emitMatchEvent('MATCH_FOUND', { requestId: n.opponentRequestId, data: { matchId: n.savedMatchId, status: 'PENDING_ACCEPT' } }),
      ]);
    }
  }

  // ─────────────────────────────────────
  // 매칭 수락
  // ─────────────────────────────────────

  async acceptMatch(userId: string, matchId: string) {
    // 동시 양방 성사로 한 유저가 2개 CHAT 에 묶이는 더블부킹(D7 위반)을 막기 위해
    // 매치 양측 유저를 advisory lock 으로 직렬화한다(정렬로 deadlock 회피).
    // per-match pessimistic_write 만으로는 한 유저의 서로 다른 두 매치 동시 수락을 막지 못한다.
    const lm = await this.matchRepo.findOne({
      where: { id: matchId },
      relations: { requesterProfile: true, opponentProfile: true },
    });
    if (!lm) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND, '매칭을 찾을 수 없습니다.');
    }
    const lockUsers = [
      (lm.requesterProfile as any)?.userId,
      (lm.opponentProfile as any)?.userId,
    ].filter(Boolean) as string[];
    return this.withUserLocks(lockUsers, () => this._acceptMatch(userId, matchId));
  }

  private async _acceptMatch(userId: string, matchId: string) {
    // 1) MatchAcceptance 찾기
    const acceptance = await this.matchAcceptanceRepo.findOne({
      where: { matchId, userId },
    });

    if (!acceptance) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND, '매칭 수락 정보를 찾을 수 없습니다.');
    }

    // 2) 이미 응답했으면 에러
    if (acceptance.accepted !== null) {
      throw AppError.badRequest(
        ErrorCode.MATCH_ALREADY_RESPONDED,
        '이미 응답한 매칭입니다.',
      );
    }

    // 3) 만료 여부 체크
    if (new Date() > acceptance.expiresAt) {
      throw AppError.badRequest(
        ErrorCode.MATCH_ACCEPT_EXPIRED,
        '매칭 수락 시간이 만료되었습니다.',
      );
    }

    // 4) 수락 처리 + 상대 확인을 트랜잭션으로 묶어 race condition 방지
    let createdChatRoomId: string | undefined;
    let notifData: any = null;
    let bothAccepted = false;
    let matchInvalid = false;
    let extendedExpiresMs = 0; // 일반매칭 한쪽 수락 시 연장된 상대 수락시한(ms). 0 = 연장 안 함

    await this.dataSource.transaction(async (manager) => {
      // Match 상태 가드 — 취소/cleanup/만료로 종결(CANCELLED/CHAT 등)된 매치의
      // 지각 수락(부활→오성사)을 차단한다. PENDING_ACCEPT 일 때만 진행.
      const lockedMatch = await manager
        .createQueryBuilder(Match, 'm')
        .setLock('pessimistic_write')
        .where('m.id = :matchId', { matchId })
        .getOne();
      if (!lockedMatch || (lockedMatch.status as any) !== 'PENDING_ACCEPT') {
        matchInvalid = true;
        return;
      }

      // SELECT FOR UPDATE로 양측 acceptance 락
      const lockedAcceptances = await manager
        .createQueryBuilder(MatchAcceptance, 'ma')
        .setLock('pessimistic_write')
        .where('ma.matchId = :matchId', { matchId })
        .getMany();

      const myAcc = lockedAcceptances.find((a) => a.userId === userId);
      if (!myAcc || myAcc.accepted !== null) return; // 이미 처리됨

      // 내 수락 처리
      await manager.update(MatchAcceptance, myAcc.id, {
        accepted: true,
        respondedAt: new Date(),
      });

      // 상대방 확인
      const opponentAcc = lockedAcceptances.find((a) => a.userId !== userId);
      if (opponentAcc?.accepted !== true) {
        // 상대가 아직 미응답 → 일반 매칭이면 상대 수락 시한을 +5분 연장한다.
        // (한쪽이 수락했으니, 상대가 푸시 받고 앱에 들어올 시간을 더 준다)
        if (opponentAcc && !(lockedMatch as any).autoMatched) {
          const newExpiresAt = new Date(opponentAcc.expiresAt.getTime() + 5 * 60 * 1000);
          await manager.update(MatchAcceptance, opponentAcc.id, { expiresAt: newExpiresAt });
          extendedExpiresMs = newExpiresAt.getTime();
        }
        return; // 상대 미수락 → 대기
      }

      // 더블부킹 방어(자동매칭 복수구독): 양측 중 누구든 이미 다른 진행 매치(CHAT/CONFIRMED)를
      // 가지면 이 매치를 성사시키지 않는다(유저당 1건). 트랜잭션 내 확인이라 먼저 커밋된 성사를 본다.
      // (완전한 동시-커밋 레이스는 user advisory lock 영역 — 흔한 시간차 케이스를 차단)
      const dupActive = await manager.query(
        `SELECT 1 FROM matches m2
           JOIN sports_profiles sp
             ON (sp.id = m2.requester_profile_id OR sp.id = m2.opponent_profile_id)
          WHERE m2.id <> $1::uuid
            AND m2.status IN ('CHAT', 'CONFIRMED')
            AND sp.user_id IN (
              SELECT user_id FROM sports_profiles WHERE id IN ($2::uuid, $3::uuid)
            )
          LIMIT 1`,
        [matchId, (lockedMatch as any).requesterProfileId, (lockedMatch as any).opponentProfileId],
      );
      if (dupActive.length > 0) {
        matchInvalid = true;
        return;
      }

      bothAccepted = true;
        // ChatRoom 생성
        const chatRoom = manager.create(ChatRoom, { roomType: 'MATCH' as any });
        const savedChatRoom = await manager.save(ChatRoom, chatRoom);
        createdChatRoomId = savedChatRoom.id;

        // Match 상태 CHAT으로 변경 + chatRoomId 연결
        await manager.update(Match, matchId, {
          status: 'CHAT' as any,
          chatRoomId: savedChatRoom.id,
        });

        // Match 정보 (알림용) 조회
        const match = await manager.findOne(Match, {
          where: { id: matchId },
          relations: {
            requesterProfile: { user: true } as any,
            opponentProfile: { user: true } as any,
          },
        });

        // ChatRoom에 matchId 연결
        await manager.update(ChatRoom, savedChatRoom.id, { matchId } as any);

        // 게임 레코드 생성 (결과 입력 기한: 72시간)
        const resultInputDeadline = new Date(Date.now() + 72 * 60 * 60 * 1000);
        await manager.save(Game, manager.create(Game, {
          matchId,
          sportType: match?.sportType,
          resultStatus: 'PENDING' as any,
          resultInputDeadline,
        }));

        // 시스템 메시지 삽입 (채팅방 생성 1초 전 시간으로 설정 — 항상 맨 위에 표시)
        await manager.save(Message, manager.create(Message, {
          chatRoomId: savedChatRoom.id,
          senderId: match?.requesterProfile?.userId,
          messageType: 'SYSTEM' as any,
          content: '매칭이 성사되었습니다! 상대방과 경기 일정을 조율해 보세요.',
          createdAt: new Date(Date.now() - 1000),
        }));

        // 트랜잭션 내부에서 알림용 데이터 수집
        notifData = match ? {
          requesterUserId: (match.requesterProfile as any).userId,
          opponentUserId: (match.opponentProfile as any).userId,
          requesterNickname: (match.requesterProfile as any).user?.nickname ?? '',
          opponentNickname: (match.opponentProfile as any).user?.nickname ?? '',
          chatRoomId: savedChatRoom.id,
          autoMatched: (match as any).autoMatched === true,
        } : null;
    });  // end transaction

    if (matchInvalid) {
      throw AppError.badRequest(
        ErrorCode.MATCH_ALREADY_RESPONDED,
        '이미 종료된 매칭입니다.',
      );
    }

    if (bothAccepted) {
      // 양측 수락 완료 → CHAT 상태 실시간 전달 (트랜잭션 커밋 후)
      console.info(`[MatchAccept] 양측 수락 완료 — MATCH_STATUS_CHANGED 발행: matchId=${matchId}, chatRoomId=${createdChatRoomId}`);
      await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
        matchId,
        data: { matchId, status: 'CHAT', chatRoomId: createdChatRoomId },
      });

      if (this.notificationService && notifData) {
        await this.notificationService.sendBulk([
          {
            userId: notifData.requesterUserId,
            type: 'MATCH_BOTH_ACCEPTED',
            title: '매칭이 확정되었습니다!',
            body: `${notifData.opponentNickname}님과의 매칭이 확정되었습니다.`,
            data: { matchId, chatRoomId: notifData.chatRoomId, deepLink: `/matches/${matchId}` },
          },
          {
            userId: notifData.opponentUserId,
            type: 'MATCH_BOTH_ACCEPTED',
            title: '매칭이 확정되었습니다!',
            body: `${notifData.requesterNickname}님과의 매칭이 확정되었습니다.`,
            data: { matchId, chatRoomId: notifData.chatRoomId, deepLink: `/matches/${matchId}` },
          },
        ]);
      }

      // 핀 활동 기록 — 인접 핀 매칭은 각 참가자를 자기가 올린 핀에 기록(같은 핀이면 동일).
      try {
        const matchForPin = await this.matchRepo.findOne({ where: { id: matchId } });
        if (matchForPin?.pinId) {
          const { PinsService } = await import('../pins/pins.service.js');
          const pinsService = new PinsService();
          const reqPinId = matchForPin.requesterPinId ?? matchForPin.pinId;
          const oppPinId = matchForPin.opponentPinId ?? matchForPin.pinId;
          const [reqProf, oppProf] = await Promise.all([
            this.sportsProfileRepo.findOne({ where: { id: matchForPin.requesterProfileId }, select: { userId: true } as any }),
            this.sportsProfileRepo.findOne({ where: { id: matchForPin.opponentProfileId }, select: { userId: true } as any }),
          ]);
          if (reqProf?.userId) await pinsService.recordActivities(reqPinId, [reqProf.userId]);
          if (oppProf?.userId) await pinsService.recordActivities(oppPinId, [oppProf.userId]);
        }
      } catch { /* 활동 기록 실패해도 매칭에 영향 없음 */ }

      // 자동매칭 성사 → offer A_CONFIRMED + 요청 MATCHED 마감
      if (notifData?.autoMatched) {
        try { await this.getAutoMatchService().onConfirmed(matchId); } catch { /* 비치명적 */ }
      }

      return { status: 'MATCHED', message: '매칭이 확정되었습니다!', chatRoomId: createdChatRoomId };
    }

    // 일반 매칭 한쪽 수락 → 상대 수락 시한 +5분 연장됨 → accept-timeout job 을 늘어난 시한으로 재등록.
    // (handleAcceptTimeout 은 expires_at 을 재확인하므로, 늘어난 시점에 다시 실행되도록 job 을 갱신한다)
    if (extendedExpiresMs > 0) {
      try {
        const jobId = `accept-timeout-${matchId}`;
        const existing = await this.matchAcceptTimeoutQueue.getJob(jobId);
        if (existing) {
          const data = existing.data;
          await existing.remove();
          const newDelay = Math.max(0, extendedExpiresMs - Date.now());
          await this.matchAcceptTimeoutQueue.add('accept-timeout', data, { delay: newDelay, jobId });
        }
      } catch (e) {
        console.warn(`[MatchAccept] accept-timeout 연장 재등록 실패 matchId=${matchId}:`, (e as Error).message);
      }
    }

    // 상대가 아직 응답 안 했으면 대기 알림
    // 발송 실패가 아래 상태 이벤트/자동매칭 진행(onCandidateAccepted)을 막으면 안 된다.
    if (this.notificationService) {
      try {
        await this.notificationService.send({
          userId,
          type: 'MATCH_WAITING_OPPONENT',
          title: '매칭 수락 완료',
          body: '상대방의 응답을 기다리고 있습니다.',
          data: { matchId, deepLink: `/matches/${matchId}` },
        });
      } catch (err) {
        console.error(`[MatchAccept] 대기 알림 발송 실패 matchId=${matchId}:`, (err as Error).message);
      }
    }

    // 한 명 수락 → 상태 변경 실시간 전달 (수락자가 기다리는 화면 갱신용)
    await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
      matchId,
      data: { matchId, status: 'PENDING_ACCEPT', subStatus: 'WAITING_OPPONENT' },
    });

    // 자동매칭이면 후보(B) 수락 → 요청자(A)에게 최종확인 알림
    {
      const mForAuto = await this.matchRepo.findOne({
        where: { id: matchId },
        select: { autoMatched: true } as any,
      });
      if ((mForAuto as any)?.autoMatched) {
        try { await this.getAutoMatchService().onCandidateAccepted(matchId); } catch { /* 비치명적 */ }
      }
    }

    return { status: 'WAITING_OPPONENT', message: '수락 완료. 상대의 응답을 기다리고 있습니다.' };
  }

  // ─────────────────────────────────────
  // 매칭 거절
  // ─────────────────────────────────────

  async rejectMatch(userId: string, matchId: string) {
    // 1) MatchAcceptance 찾기
    const acceptance = await this.matchAcceptanceRepo.findOne({
      where: { matchId, userId },
      relations: { match: true },
    });

    if (!acceptance) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND, '매칭 수락 정보를 찾을 수 없습니다.');
    }

    if (acceptance.accepted !== null) {
      throw AppError.badRequest(
        ErrorCode.MATCH_ALREADY_RESPONDED,
        '이미 응답한 매칭입니다.',
      );
    }

    // 상대방 MatchAcceptance 조회
    const opponentAcceptance = await this.matchAcceptanceRepo.findOne({
      where: { matchId, userId: Not(userId) },
    });

    // 거절자의 스포츠 프로필 조회 (패널티 적용용)
    const matchForReject = await this.matchRepo.findOne({
      where: { id: matchId },
      relations: {
        requesterProfile: true,
        opponentProfile: true,
      } as any,
    });

    // ── 자동매칭 거절: 점수 패널티/쿨다운/요청 복구 없이 처리 + 다음 후보 타진 ──
    if ((matchForReject as any)?.autoMatched) {
      let staleAuto = false;
      await this.dataSource.transaction(async (manager) => {
        // Match·내 acceptance 락 + 상태 재확인 (수락↔거절 동시/더블탭 lost-update·CHAT 유령취소 방지)
        const lockedMatch = await manager
          .createQueryBuilder(Match, 'm')
          .setLock('pessimistic_write')
          .where('m.id = :matchId', { matchId })
          .getOne();
        if (!lockedMatch || (lockedMatch.status as any) !== 'PENDING_ACCEPT') {
          staleAuto = true;
          return;
        }
        const myAcc = await manager
          .createQueryBuilder(MatchAcceptance, 'ma')
          .setLock('pessimistic_write')
          .where('ma.id = :id', { id: acceptance.id })
          .getOne();
        if (!myAcc || myAcc.accepted !== null) {
          staleAuto = true;
          return;
        }
        await manager.update(MatchAcceptance, acceptance.id, {
          accepted: false,
          respondedAt: new Date(),
        });
        await manager.update(Match, matchId, {
          status: 'CANCELLED' as any,
          cancelledBy: userId,
        });
      });
      if (staleAuto) {
        throw AppError.badRequest(ErrorCode.MATCH_ALREADY_RESPONDED, '이미 종료된 매칭입니다.');
      }

      const isRequester = (matchForReject!.requesterProfile as any)?.userId === userId;
      const reason = isRequester
        ? AutoMatchOfferStatus.A_REJECTED
        : AutoMatchOfferStatus.B_REJECTED;
      try {
        await this.getAutoMatchService().onOfferDeclined(matchId, reason);
      } catch { /* 다음 후보 트리거 실패는 비치명적 */ }

      if (this.notificationService && opponentAcceptance) {
        await this.notificationService.send({
          userId: opponentAcceptance.userId,
          type: 'MATCH_REJECTED',
          title: '매칭이 취소되었습니다',
          body: '상대가 자동 매칭을 거절했습니다.',
          data: { matchId },
        });
      }

      await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
        matchId,
        data: { matchId, status: 'CANCELLED', reason: 'REJECTED' },
      });

      return { status: 'CANCELLED', message: '매칭을 거절했습니다.' };
    }

    let staleReject = false;
    await this.dataSource.transaction(async (manager) => {
      // Match·내 acceptance 락 + 상태 재확인 (수락↔거절 동시/더블탭 lost-update·CHAT 유령취소 방지)
      const lockedMatch = await manager
        .createQueryBuilder(Match, 'm')
        .setLock('pessimistic_write')
        .where('m.id = :matchId', { matchId })
        .getOne();
      if (!lockedMatch || (lockedMatch.status as any) !== 'PENDING_ACCEPT') {
        staleReject = true;
        return;
      }
      const myAccLocked = await manager
        .createQueryBuilder(MatchAcceptance, 'ma')
        .setLock('pessimistic_write')
        .where('ma.id = :id', { id: acceptance.id })
        .getOne();
      if (!myAccLocked || myAccLocked.accepted !== null) {
        staleReject = true;
        return;
      }

      // 2) 거절 처리
      await manager.update(MatchAcceptance, acceptance.id, {
        accepted: false,
        respondedAt: new Date(),
      });

      // 3) Match status를 CANCELLED로
      await manager.update(Match, matchId, {
        status: 'CANCELLED' as any,
        cancelledBy: userId,
      });

      // 4) 거절자의 matchRequest → CANCELLED (큐에서 완전 제거)
      const rejecterMatchRequest = await manager
        .createQueryBuilder(MatchRequest, 'mr')
        .leftJoin('mr.sportsProfile', 'sp')
        .where('sp.userId = :userId AND mr.status = :status', {
          userId,
          status: MatchRequestStatus.MATCHED,
        })
        .orderBy('mr.updatedAt', 'DESC')
        .getOne();

      if (rejecterMatchRequest) {
        await manager.update(MatchRequest, rejecterMatchRequest.id, {
          status: MatchRequestStatus.CANCELLED,
        });
      }

      // 상대방의 matchRequest → WAITING (재매칭 가능)
      if (opponentAcceptance) {
        const opponentMatchRequest = await manager
          .createQueryBuilder(MatchRequest, 'mr')
          .leftJoin('mr.sportsProfile', 'sp')
          .where('sp.userId = :userId AND mr.status = :status', {
            userId: opponentAcceptance.userId,
            status: MatchRequestStatus.MATCHED,
          })
          .orderBy('mr.updatedAt', 'DESC')
          .getOne();

        if (opponentMatchRequest) {
          await manager.update(MatchRequest, opponentMatchRequest.id, {
            status: MatchRequestStatus.WAITING,
          });
        }
      }

      // 5) 거절한 유저의 rejectionCount + 1
      await manager
        .createQueryBuilder()
        .update(User)
        .set({ rejectionCount: () => 'rejection_count + 1' })
        .where('id = :id', { id: userId })
        .execute();

      const updatedUser = await manager.findOne(User, {
        where: { id: userId },
        select: { rejectionCount: true } as any,
      });

      // 6) 거절 쿨다운 적용 (분 단위)
      let cooldownMinutes = 0;
      const rejectionCount = (updatedUser as any)?.rejectionCount ?? 0;
      if (rejectionCount >= 20) {
        cooldownMinutes = 60; // 1시간
      } else if (rejectionCount >= 10) {
        cooldownMinutes = 30;
      } else if (rejectionCount >= 5) {
        cooldownMinutes = 15;
      }

      if (cooldownMinutes > 0) {
        const cooldownUntil = new Date(Date.now() + cooldownMinutes * 60 * 1000);
        await manager
          .createQueryBuilder()
          .update(User)
          .set({ rejectionCooldownUntil: cooldownUntil } as any)
          .where('id = :id', { id: userId })
          .execute();
      }

      // 7) 거절자 -5 displayScore 패널티 (기존 -15에서 1/3로 축소, glickoRating은 변경하지 않음)
      //    수락자에게 +5 displayScore 보상
      const REJECT_PENALTY_POINTS = 5;
      if (matchForReject) {
        const isRequester = (matchForReject.requesterProfile as any).userId === userId;
        const rejecterProfile = isRequester
          ? matchForReject.requesterProfile
          : matchForReject.opponentProfile;
        const acceptorProfile = isRequester
          ? matchForReject.opponentProfile
          : matchForReject.requesterProfile;

        // 거절자 패널티: displayScore/currentScore -REJECT_PENALTY_POINTS (glickoRating 불변)
        if (rejecterProfile) {
          const scoreBefore = (rejecterProfile as any).displayScore
            ?? (rejecterProfile as any).currentScore
            ?? 1000;
          const newScore = Math.max(100, scoreBefore - REJECT_PENALTY_POINTS);

          await manager
            .createQueryBuilder()
            .update(SportsProfile)
            .set({
              displayScore: newScore,
              currentScore: newScore,
            })
            .where('id = :id', { id: (rejecterProfile as any).id })
            .execute();

          await manager.save(ScoreHistory, manager.create(ScoreHistory, {
            sportsProfileId: (rejecterProfile as any).id,
            gameId: null,
            changeType: ScoreChangeType.NO_SHOW_PENALTY,
            scoreBefore,
            scoreChange: -REJECT_PENALTY_POINTS,
            scoreAfter: newScore,
          }));
        }

        // 수락자 보상: displayScore +5 (상대가 수락한 경우에만 — opponentAcceptance.accepted === true)
        if (acceptorProfile && opponentAcceptance && opponentAcceptance.accepted === true) {
          const acceptorScoreBefore = (acceptorProfile as any).displayScore
            ?? (acceptorProfile as any).currentScore
            ?? 1000;
          const acceptorNewScore = acceptorScoreBefore + 5;

          await manager
            .createQueryBuilder()
            .update(SportsProfile)
            .set({
              displayScore: acceptorNewScore,
              currentScore: acceptorNewScore,
            })
            .where('id = :id', { id: (acceptorProfile as any).id })
            .execute();

          await manager.save(ScoreHistory, manager.create(ScoreHistory, {
            sportsProfileId: (acceptorProfile as any).id,
            gameId: null,
            changeType: ScoreChangeType.NO_SHOW_COMPENSATION,
            scoreBefore: acceptorScoreBefore,
            scoreChange: 5,
            scoreAfter: acceptorNewScore,
          }));
        }

        // 수락자의 MatchRequest는 WAITING으로 복구 (재매칭 가능)
        // (위 4)번 코드에서 이미 WAITING으로 변경됨 — acceptorMatchRequest 별도 처리 불필요)
      }
    });

    if (staleReject) {
      throw AppError.badRequest(ErrorCode.MATCH_ALREADY_RESPONDED, '이미 종료된 매칭입니다.');
    }

    // 8) 양측 알림
    if (this.notificationService && opponentAcceptance) {
      await this.notificationService.sendBulk([
        {
          userId,
          type: 'MATCH_REJECTED',
          title: '매칭 거절 완료',
          body: '매칭을 거절했습니다. -5점 패널티가 적용되었습니다.',
          data: { matchId },
        },
        {
          userId: opponentAcceptance.userId,
          type: 'MATCH_REJECTED',
          title: '매칭이 취소되었습니다',
          body: '상대방이 매칭을 거절했습니다.',
          data: { matchId },
        },
      ]);
    } else if (this.notificationService) {
      await this.notificationService.send({
        userId,
        type: 'MATCH_REJECTED',
        title: '매칭 거절 완료',
        body: '매칭을 거절했습니다. -5점 패널티가 적용되었습니다.',
        data: { matchId },
      });
    }

    // 거절 → CANCELLED 상태 실시간 전달
    await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
      matchId,
      data: { matchId, status: 'CANCELLED', reason: 'REJECTED' },
    });

    return { status: 'CANCELLED', message: '매칭을 거절했습니다.' };
  }

  // ─────────────────────────────────────
  // 매칭 수락 상태 조회
  // ─────────────────────────────────────

  async getMatchAcceptStatus(userId: string, matchId: string) {
    // user 는 반환값에 안 쓰이므로 nested 로드하지 않는다(프로필의 user_id 컬럼만 사용).
    const match = await this.matchRepo.findOne({
      where: { id: matchId },
      relations: {
        acceptances: true,
        requesterProfile: true,
        opponentProfile: true,
      } as any,
    });

    if (!match) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND);
    }

    // 참여자 확인 — 프로필 relation 이 어떤 이유로든 누락돼도 500 대신 정상 흐름(취소/만료 매치도
    // status 200 으로 반환돼야 앱이 CANCELLED 를 감지한다). optional chaining 으로 방어.
    const isParticipant =
      (match.requesterProfile as any)?.userId === userId ||
      (match.opponentProfile as any)?.userId === userId;

    if (!isParticipant) {
      throw AppError.forbidden(ErrorCode.MATCH_NOT_PARTICIPANT);
    }

    const acceptances = (match as any).acceptances ?? [];
    const myAcceptance = acceptances.find((a: any) => a.userId === userId);
    const opponentAcceptance = acceptances.find((a: any) => a.userId !== userId);

    return {
      matchId,
      status: match.status,
      myAcceptance: myAcceptance
        ? {
            userId: myAcceptance.userId,
            accepted: myAcceptance.accepted,
            respondedAt: myAcceptance.respondedAt,
            expiresAt: myAcceptance.expiresAt,
          }
        : null,
      opponentAcceptance: opponentAcceptance
        ? {
            accepted: opponentAcceptance.accepted,
            respondedAt: opponentAcceptance.respondedAt,
          }
        : null,
    };
  }

  // ─────────────────────────────────────
  // 내 매칭 요청 목록
  // ─────────────────────────────────────

  async listMatchRequests(userId: string, query: ListMatchRequestsQuery) {
    const { status, sportType, cursor } = query;
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);

    const qb = this.matchRequestRepo
      .createQueryBuilder('mr')
      .leftJoinAndSelect('mr.sportsProfile', 'sp')
      .leftJoin('pins', 'p', 'p.id = mr.pin_id')
      .addSelect('p.name', 'pinName')
      .where('mr.requesterId = :userId', { userId });

    if (status) {
      qb.andWhere('mr.status = :status', { status });
    } else {
      // 기본: 만료/취소된 요청 숨기기
      qb.andWhere('mr.status NOT IN (:...hideStatuses)', { hideStatuses: ['EXPIRED', 'CANCELLED'] });
    }
    if (sportType) qb.andWhere('mr.sportType = :sportType', { sportType });
    if (cursor) qb.andWhere('mr.createdAt < :cursor', { cursor: new Date(cursor) });

    qb.orderBy('mr.createdAt', 'DESC').take(limit + 1);

    const rawAndEntities = await qb.getRawAndEntities();
    const requests = rawAndEntities.entities;
    const rawRows = rawAndEntities.raw;

    const hasMore = requests.length > limit;
    const items = hasMore ? requests.slice(0, limit) : requests;
    const rawItems = hasMore ? rawRows.slice(0, limit) : rawRows;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    const result = items.map((req, idx) => ({
      ...req,
      pinName: rawItems[idx]?.pinName ?? null,
    }));

    return { items: result, nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // 내 매칭 목록
  // ─────────────────────────────────────

  async listMatches(userId: string, query: ListMatchesQuery) {
    // 만료된 PENDING_ACCEPT 자동 정리 (응답에서 stale 데이터 제거)
    await this.cleanupExpiredPendingMatches();

    const { status, cursor } = query;
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);

    const qb = this.matchRepo
      .createQueryBuilder('match')
      .leftJoinAndSelect('match.requesterProfile', 'rp')
      .leftJoin('rp.user', 'rpUser')
      .addSelect(['rpUser.id', 'rpUser.nickname', 'rpUser.profileImageUrl'])
      .leftJoinAndSelect('match.opponentProfile', 'op')
      .leftJoin('op.user', 'opUser')
      .addSelect(['opUser.id', 'opUser.nickname', 'opUser.profileImageUrl'])
      .leftJoin(MatchRequest, 'mr', 'mr.id = match.matchRequestId')
      .addSelect('mr.isCasual', 'isCasual')
      .addSelect('mr.desired_date', 'mr_desired_date')
      .addSelect('mr.desired_time_slot', 'mr_desired_time_slot')
      .addSelect('mr.pin_id', 'mr_pin_id')
      .leftJoin('pins', 'pin', 'pin.id = mr.pin_id')
      .addSelect('pin.name', 'pin_name')
      .leftJoin(Game, 'game', 'game.match_id = match.id')
      .addSelect('game.id', 'game_id')
      .addSelect('game.winner_profile_id', 'game_winner_profile_id')
      .addSelect('game.result_status', 'game_result_status')
      .where('(rp.userId = :userId OR op.userId = :userId)', { userId });

    if (status) {
      qb.andWhere('match.status = :status', { status });
    } else {
      // 기본: 취소된 매칭 숨기기
      qb.andWhere('match.status != :hideCancelled', { hideCancelled: 'CANCELLED' });
    }
    if (cursor) qb.andWhere('match.createdAt < :cursor', { cursor: new Date(cursor) });

    qb.orderBy('match.createdAt', 'DESC').take(limit + 1);

    const rawAndEntities = await qb.getRawAndEntities();
    const matches = rawAndEntities.entities;
    const rawRows = rawAndEntities.raw;

    const hasMore = matches.length > limit;
    const items = hasMore ? matches.slice(0, limit) : matches;
    const rawItems = hasMore ? rawRows.slice(0, limit) : rawRows;

    // PENDING_ACCEPT 매칭의 수락 정보를 일괄 조회
    const pendingMatchIds = items
      .filter((m) => (m.status as string) === 'PENDING_ACCEPT')
      .map((m) => m.id);
    let acceptancesMap = new Map<string, MatchAcceptance[]>();
    if (pendingMatchIds.length > 0) {
      const allAcceptances = await this.matchAcceptanceRepo.find({
        where: pendingMatchIds.map((id) => ({ matchId: id })),
      });
      for (const acc of allAcceptances) {
        const list = acceptancesMap.get(acc.matchId) ?? [];
        list.push(acc);
        acceptancesMap.set(acc.matchId, list);
      }
    }

    // 노쇼 신고 일괄 조회 (REJECTED 제외 — 살아있는 신고만)
    const noshowMap = new Map<string, { reporterId: string; reportedUserId: string; status: string }>();
    if (items.length > 0) {
      const matchIds = items.map((m) => m.id);
      const noshowRows = await this.dataSource.query<
        Array<{ match_id: string; reporter_id: string; reported_user_id: string; status: string }>
      >(
        `SELECT match_id, reporter_id, reported_user_id, status
         FROM noshow_reports
         WHERE match_id = ANY($1) AND status IN ('PENDING', 'INSUFFICIENT', 'APPROVED')`,
        [matchIds],
      );
      for (const row of noshowRows) {
        noshowMap.set(row.match_id, {
          reporterId: row.reporter_id,
          reportedUserId: row.reported_user_id,
          status: row.status,
        });
      }
    }

    // 완료된 매칭의 점수 변동을 일괄 조회
    const completedGameIds = items
      .map((m, idx) => ({ gameId: rawItems[idx]?.game_id as string | null, match: m }))
      .filter((x) => x.match.status === 'COMPLETED' && x.gameId)
      .map((x) => x.gameId!);
    const scoreChangeMap = new Map<string, number>(); // gameId+profileId → scoreChange
    if (completedGameIds.length > 0) {
      const scoreRows = await this.dataSource.query<Array<{ game_id: string; sports_profile_id: string; score_change: number }>>(
        `SELECT game_id, sports_profile_id, score_change FROM score_histories WHERE game_id = ANY($1)`,
        [completedGameIds],
      );
      for (const row of scoreRows) {
        scoreChangeMap.set(`${row.game_id}_${row.sports_profile_id}`, row.score_change);
      }
    }

    // 각 매칭에서 상대방 정보 추출
    const result = items.map((match, idx) => {
      const isRequester = (match.requesterProfile as any).userId === userId;
      const opponent = isRequester ? match.opponentProfile : match.requesterProfile;
      const isCasual = rawItems[idx]?.isCasual === true;

      // 완료된 매칭의 승패 정보
      const winnerProfileId = rawItems[idx]?.game_winner_profile_id ?? null;
      const gameResultStatus = rawItems[idx]?.game_result_status ?? null;
      const myProfileId = isRequester
        ? (match.requesterProfile as any).id
        : (match.opponentProfile as any).id;
      let gameResult: string | null = null; // WIN | LOSS | DRAW | DISPUTED | NO_RESULT
      if (match.status === 'COMPLETED' && winnerProfileId) {
        gameResult = winnerProfileId === myProfileId ? 'WIN' : 'LOSS';
      } else if (
        match.status === 'COMPLETED' &&
        (gameResultStatus === 'VERIFIED' || gameResultStatus === 'DRAW_AUTO') &&
        !winnerProfileId
      ) {
        gameResult = 'DRAW';
      } else if (match.status === 'COMPLETED' && gameResultStatus === 'DISPUTED') {
        gameResult = 'DISPUTED';
      } else if (match.status === 'COMPLETED' && (!gameResultStatus || gameResultStatus === 'PENDING')) {
        gameResult = 'NO_RESULT';
      }

      // PENDING_ACCEPT 상태일 때만 myAcceptance 포함
      // userId 필드를 같이 내려줘야 클라이언트가 본인 수락 여부를 판별 가능 (자동 redirect 무한 루프 방지)
      let myAcceptance:
        | { userId: string; accepted: boolean | null; expiresAt: Date | null }
        | null = null;
      if ((match.status as string) === 'PENDING_ACCEPT') {
        const accs = acceptancesMap.get(match.id) ?? [];
        const myAcc = accs.find((a) => a.userId === userId);
        if (myAcc) {
          myAcceptance = {
            userId: myAcc.userId,
            accepted: myAcc.accepted ?? null,
            expiresAt: myAcc.expiresAt ?? null,
          };
        }
      }

      // 내 점수 변동 조회
      const gameId = rawItems[idx]?.game_id as string | null;
      const myScoreChange = gameId ? (scoreChangeMap.get(`${gameId}_${myProfileId}`) ?? null) : null;

      // 우리 만났어요 confirm 상태
      const myMetConfirmed = isRequester
        ? (match as any).requesterMetConfirmedAt != null
        : (match as any).opponentMetConfirmedAt != null;
      const opponentMetConfirmed = isRequester
        ? (match as any).opponentMetConfirmedAt != null
        : (match as any).requesterMetConfirmedAt != null;

      // 노쇼 신고 정보 (REJECTED는 제외됨)
      const noshow = noshowMap.get(match.id);
      const noshowReportedByMe = noshow?.reporterId === userId;
      const noshowReportedAgainstMe = noshow?.reportedUserId === userId;

      return {
        id: match.id,
        status: match.status,
        sportType: match.sportType,
        isCasual,
        opponent: {
          id: (opponent as any).user?.id,
          nickname: (opponent as any).user?.nickname,
          profileImageUrl: (opponent as any).user?.profileImageUrl,
          tier: (opponent as any).tier,
          matchMessage: (opponent as any).matchMessage ?? null,
        },
        myMetConfirmed,
        opponentMetConfirmed,
        bothMetConfirmed: myMetConfirmed && opponentMetConfirmed,
        scheduledDate: match.scheduledDate,
        chatRoomId: match.chatRoomId,
        createdAt: match.createdAt,
        gameResult,
        myScoreChange,
        pinName: rawItems[idx]?.pin_name ?? null,
        desiredDate: match.desiredDate ?? rawItems[idx]?.mr_desired_date ?? null,
        desiredTimeSlot: (match as any).desiredTimeSlot ?? rawItems[idx]?.mr_desired_time_slot ?? null,
        noshowReportedByMe,
        noshowReportedAgainstMe,
        ...(myAcceptance !== null ? { myAcceptance } : {}),
      };
    });

    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;
    return { items: result, nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // 매칭 상세 조회
  // ─────────────────────────────────────

  async getMatch(userId: string, matchId: string) {
    // 만료된 PENDING_ACCEPT 자동 정리 (이 매칭이 stale일 수도)
    await this.cleanupExpiredPendingMatches();

    const match = await this.matchRepo.findOne({
      where: { id: matchId },
      relations: {
        requesterProfile: { user: true } as any,
        opponentProfile: { user: true } as any,
      } as any,
    });

    if (!match) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND);
    }

    // 참여자 확인
    const isParticipant =
      (match.requesterProfile as any).userId === userId ||
      (match.opponentProfile as any).userId === userId;

    if (!isParticipant) {
      throw AppError.forbidden(ErrorCode.MATCH_NOT_PARTICIPANT);
    }

    // 상대방 프로필에서 currentScore 제거 (점수 비공개 정책)
    const isRequester = (match.requesterProfile as any).userId === userId;
    const opponentProfile = isRequester ? match.opponentProfile : match.requesterProfile;
    const myProfile = isRequester ? match.requesterProfile : match.opponentProfile;

    // matchRequest에서 isCasual, desiredDate, desiredTimeSlot 조회 + 핀 이름 단일 쿼리로 통합
    let isCasual = false;
    let desiredDate: string | null = null;
    let desiredTimeSlot: string | null = null;
    let pinName: string | null = null;

    if (match.matchRequestId) {
      const mrRows = await this.dataSource.query<
        Array<{
          isCasual: boolean;
          desiredDate: string | null;
          desiredTimeSlot: string | null;
          pinName: string | null;
        }>
      >(
        `SELECT
          mr.is_casual AS "isCasual",
          mr.desired_date AS "desiredDate",
          mr.desired_time_slot AS "desiredTimeSlot",
          p.name AS "pinName"
        FROM match_requests mr
        LEFT JOIN pins p ON p.id = mr.pin_id
        WHERE mr.id = $1::uuid
        LIMIT 1`,
        [match.matchRequestId],
      );

      if (mrRows.length > 0) {
        isCasual = mrRows[0].isCasual === true;
        desiredDate = mrRows[0].desiredDate ?? null;
        desiredTimeSlot = mrRows[0].desiredTimeSlot ?? null;
        pinName = mrRows[0].pinName ?? null;
      }

      // 상대 매칭 요청의 시간대 확인: ANY(하루종일) vs 구체적 시간 → 구체적 시간 우선
      // matchRequestId는 항상 매칭의 requester 것이므로, 상대는 항상 opponentProfile
      if (desiredTimeSlot === 'ANY' || desiredTimeSlot === null) {
        const opponentProfileId = match.opponentProfile.id;
        const opponentMr = await this.dataSource.query<
          Array<{ desiredTimeSlot: string | null }>
        >(
          `SELECT mr.desired_time_slot AS "desiredTimeSlot"
           FROM match_requests mr
           WHERE mr.sports_profile_id = $1::uuid
             AND mr.status = 'MATCHED'
             AND mr.sport_type = $2
           ORDER BY mr.updated_at DESC
           LIMIT 1`,
          [opponentProfileId, match.sportType],
        );
        const oppSlot = opponentMr[0]?.desiredTimeSlot ?? null;
        if (oppSlot && oppSlot !== 'ANY') {
          desiredTimeSlot = oppSlot;
        }
      }
    } else if (match.pinId) {
      // matchRequestId가 없는 경우: 양쪽 매칭 요청에서 시간대 조회
      const bothMr = await this.dataSource.query<
        Array<{
          desiredDate: string | null;
          desiredTimeSlot: string | null;
          pinName: string | null;
          isCasual: boolean;
        }>
      >(
        `SELECT
          mr.is_casual AS "isCasual",
          mr.desired_date AS "desiredDate",
          mr.desired_time_slot AS "desiredTimeSlot",
          p.name AS "pinName"
        FROM match_requests mr
        LEFT JOIN pins p ON p.id = mr.pin_id
        WHERE mr.sports_profile_id IN ($1::uuid, $2::uuid)
          AND mr.status = 'MATCHED'
          AND mr.sport_type = $3
        ORDER BY mr.updated_at DESC
        LIMIT 2`,
        [match.requesterProfile.id, match.opponentProfile.id, match.sportType],
      );

      if (bothMr.length > 0) {
        pinName = bothMr[0].pinName ?? null;
        desiredDate = bothMr[0].desiredDate ?? null;
        isCasual = bothMr[0].isCasual === true;
        // 구체적 시간 우선: ANY가 아닌 것을 선택
        const specificSlot = bothMr.find(r => r.desiredTimeSlot && r.desiredTimeSlot !== 'ANY');
        desiredTimeSlot = specificSlot?.desiredTimeSlot ?? bothMr[0].desiredTimeSlot ?? null;
      } else {
        // 매칭 요청 없으면 핀 이름만
        const pinRows = await this.dataSource.query<Array<{ name: string }>>(
          `SELECT name FROM pins WHERE id = $1::uuid LIMIT 1`,
          [match.pinId],
        );
        pinName = pinRows[0]?.name ?? null;
      }
    }

    // 상대와의 만남 횟수 조회 (완료된 매칭 수)
    const myUserId = userId;
    const opponentUserId = (opponentProfile as any).user?.id;
    let encounterCount = 0;
    let headToHead: {
      totalGames: number;
      wins: number;
      losses: number;
      draws: number;
      winRate: number;
      lastMetAt: string | null;
      recentForm: string[];
      pastGames: Array<{
        matchId: string;
        chatRoomId: string | null;
        result: string;
        date: string | null;
      }>;
    } = {
      totalGames: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      winRate: 0,
      lastMetAt: null,
      recentForm: [],
      pastGames: [],
    };
    if (opponentUserId) {
      const result = await this.matchRepo
        .createQueryBuilder('m')
        .leftJoin('m.requesterProfile', 'rp')
        .leftJoin('rp.user', 'ru')
        .leftJoin('m.opponentProfile', 'op')
        .leftJoin('op.user', 'ou')
        .where('m.status = :status', { status: 'COMPLETED' })
        .andWhere(
          '((ru.id = :myId AND ou.id = :oppId) OR (ru.id = :oppId AND ou.id = :myId))',
          { myId: myUserId, oppId: opponentUserId },
        )
        .getCount();
      encounterCount = result;

      // 상대전적 — 완료된 게임의 승/패/무 계산 (최근 50건, recentForm은 최근 10건)
      const games = await this.matchRepo
        .createQueryBuilder('m')
        .leftJoin('m.requesterProfile', 'rp')
        .leftJoin('rp.user', 'ru')
        .leftJoin('m.opponentProfile', 'op')
        .leftJoin('op.user', 'ou')
        .leftJoin('games', 'g', 'g.match_id = m.id')
        .leftJoin('sports_profiles', 'wp', 'wp.id = g.winner_profile_id')
        .where('m.status = :status', { status: 'COMPLETED' })
        .andWhere(
          '((ru.id = :myId AND ou.id = :oppId) OR (ru.id = :oppId AND ou.id = :myId))',
          { myId: myUserId, oppId: opponentUserId },
        )
        .andWhere("g.result_status = 'VERIFIED'")
        .select([
          'm.id AS "matchId"',
          'm.chat_room_id AS "chatRoomId"',
          'g.winner_profile_id AS "winnerProfileId"',
          'wp.user_id AS "winnerUserId"',
          'm.scheduled_date AS "scheduledDate"',
          'g.played_at AS "playedAt"',
        ])
        .orderBy('COALESCE(g.played_at, m.scheduled_date)', 'DESC')
        .limit(50)
        .getRawMany();

      let wins = 0;
      let losses = 0;
      let draws = 0;
      const recentForm: string[] = [];
      const pastGames: Array<{
        matchId: string;
        chatRoomId: string | null;
        result: string;
        date: string | null;
      }> = [];
      for (const g of games) {
        let result: 'W' | 'L' | 'D';
        if (!g.winnerUserId) {
          result = 'D';
          draws++;
        } else if (g.winnerUserId === myUserId) {
          result = 'W';
          wins++;
        } else {
          result = 'L';
          losses++;
        }
        if (recentForm.length < 10) recentForm.push(result);
        pastGames.push({
          matchId: g.matchId,
          chatRoomId: g.chatRoomId ?? null,
          result,
          date: g.playedAt
            ? new Date(g.playedAt).toISOString()
            : g.scheduledDate
              ? new Date(g.scheduledDate).toISOString()
              : null,
        });
      }
      const total = wins + losses + draws;
      const lastMetAt = games[0]
        ? (games[0].playedAt
            ? new Date(games[0].playedAt).toISOString()
            : games[0].scheduledDate
              ? new Date(games[0].scheduledDate).toISOString()
              : null)
        : null;
      headToHead = {
        totalGames: total,
        wins,
        losses,
        draws,
        winRate: total > 0 ? Math.round((wins / total) * 100) : 0,
        lastMetAt,
        recentForm,
        pastGames,
      };
    }

    // 수락 상태 정보 조회 (PENDING_ACCEPT 상태에서만 의미 있음)
    let myAcceptance:
      | { userId: string; accepted: boolean | null; expiresAt: Date }
      | null = null;
    let opponentAcceptance: { accepted: boolean | null } | null = null;
    let timeRemainingSeconds = 0;

    const acceptances = await this.matchAcceptanceRepo.find({
      where: { matchId },
    });

    const myAcceptanceRecord = acceptances.find((a) => a.userId === userId);
    const opponentAcceptanceRecord = acceptances.find((a) => a.userId !== userId);

    if (myAcceptanceRecord) {
      myAcceptance = {
        userId: myAcceptanceRecord.userId,
        accepted: myAcceptanceRecord.accepted,
        expiresAt: myAcceptanceRecord.expiresAt,
      };
      timeRemainingSeconds = Math.max(
        0,
        Math.floor((myAcceptanceRecord.expiresAt.getTime() - Date.now()) / 1000),
      );
    }

    if (opponentAcceptanceRecord) {
      opponentAcceptance = {
        accepted: opponentAcceptanceRecord.accepted,
      };
    }

    // Game 조회 (결과 제출 여부 + 승패 판정 포함)
    const game = await this.dataSource.getRepository(Game).findOne({
      where: { matchId },
      select: { id: true, requesterClaimedResult: true, opponentClaimedResult: true, winnerProfileId: true, resultStatus: true } as any,
    });
    const myResultSubmitted = game
      ? (isRequester ? game.requesterClaimedResult != null : game.opponentClaimedResult != null)
      : false;
    const opponentClaimedResult = game
      ? (isRequester ? game.opponentClaimedResult : game.requesterClaimedResult)
      : null;

    // 승패 결과 계산
    const myProfileId = (myProfile as any).id;
    let gameResult: string | null = null;
    if (match.status === 'COMPLETED' && game?.winnerProfileId) {
      gameResult = game.winnerProfileId === myProfileId ? 'WIN' : 'LOSS';
    } else if (
      match.status === 'COMPLETED' &&
      (game?.resultStatus === 'VERIFIED' || game?.resultStatus === 'DRAW_AUTO') &&
      !game?.winnerProfileId
    ) {
      gameResult = 'DRAW';
    } else if (match.status === 'COMPLETED' && game?.resultStatus === 'DISPUTED') {
      gameResult = 'DISPUTED';
    } else if (match.status === 'COMPLETED' && (!game?.resultStatus || game?.resultStatus === 'PENDING')) {
      gameResult = 'NO_RESULT';
    }

    // 우리 만났어요 confirm 상태
    const myMetConfirmed = isRequester
      ? match.requesterMetConfirmedAt != null
      : match.opponentMetConfirmedAt != null;
    const opponentMetConfirmed = isRequester
      ? match.opponentMetConfirmedAt != null
      : match.requesterMetConfirmedAt != null;
    const bothMetConfirmed = myMetConfirmed && opponentMetConfirmed;

    // 노쇼 신고 정보 (REJECTED 제외 — 살아있는 신고만)
    const noshowRows = await this.dataSource.query<
      Array<{ reporter_id: string; reported_user_id: string; status: string }>
    >(
      `SELECT reporter_id, reported_user_id, status
       FROM noshow_reports
       WHERE match_id = $1 AND status IN ('PENDING', 'INSUFFICIENT', 'APPROVED')
       LIMIT 1`,
      [matchId],
    );
    const noshowReportedByMe = noshowRows[0]?.reporter_id === userId;
    const noshowReportedAgainstMe = noshowRows[0]?.reported_user_id === userId;

    return {
      ...match,
      gameId: game?.id ?? null,
      myResultSubmitted,
      opponentClaimedResult,
      gameResult,
      isCasual,
      pinName,
      encounterCount,
      headToHead,
      desiredDate: match.desiredDate ?? desiredDate,
      desiredTimeSlot: (match as any).desiredTimeSlot ?? desiredTimeSlot,
      myAcceptance,
      opponentAcceptance,
      timeRemainingSeconds,
      myMetConfirmed,
      opponentMetConfirmed,
      bothMetConfirmed,
      noshowReportedByMe,
      noshowReportedAgainstMe,
      requesterProfile: isRequester
        ? myProfile
        : { ...opponentProfile, currentScore: undefined },
      opponentProfile: isRequester
        ? { ...opponentProfile, currentScore: undefined }
        : myProfile,
      opponent: await (async () => {
        // 핀별 점수/티어 조회 (해당 핀에서의 ranking_entry)
        let pinScore: number | null = null;
        let pinTier: string | null = null;
        let pinGamesPlayed: number | null = null;
        if (match.pinId) {
          const oppRankEntry = await this.dataSource.getRepository(RankingEntry).findOne({
            where: {
              pinId: match.pinId,
              sportsProfileId: (opponentProfile as any).id,
              sportType: (opponentProfile as any).sportType,
            },
          });
          if (oppRankEntry) {
            pinScore = oppRankEntry.score;
            pinTier = oppRankEntry.tier;
            pinGamesPlayed = oppRankEntry.gamesPlayed;
          }
        }
        const hasPinRecord = pinScore !== null;
        // 친선(캐주얼) 매치인 경우에만 상대 나이/성별 노출
        const oppUser = (opponentProfile as any).user;
        const oppBirth = oppUser?.birthDate ? new Date(oppUser.birthDate) : null;
        const oppAge = oppBirth ? calculateAge(oppBirth) : null;
        return {
          id: oppUser?.id,
          nickname: oppUser?.nickname,
          profileImageUrl: oppUser?.profileImageUrl,
          tier: pinTier ?? (opponentProfile as any).tier,
          wins: (opponentProfile as any).wins,
          losses: (opponentProfile as any).losses,
          draws: (opponentProfile as any).draws,
          matchMessage: (opponentProfile as any).matchMessage ?? null,
          gamesPlayed: pinGamesPlayed ?? (opponentProfile as any).gamesPlayed ?? 0,
          sportType: (opponentProfile as any).sportType,
          displayScore: hasPinRecord ? pinScore : null,
          isPlacement: !hasPinRecord,
          placementGamesRemaining: hasPinRecord ? null : 5,
          gender: isCasual ? (oppUser?.gender ?? null) : null,
          age: isCasual ? oppAge : null,
        };
      })(),
    };
  }

  // ─────────────────────────────────────
  // 경기 확정
  // ─────────────────────────────────────

  async confirmMatch(userId: string, matchId: string, dto: ConfirmMatchDto) {
    const match = await this.getMatch(userId, matchId);

    if (match.status !== 'CHAT') {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '채팅 상태에서만 경기를 확정할 수 있습니다.',
      );
    }

    const updateData: any = {
      status: 'CONFIRMED',
      confirmedAt: new Date(),
    };

    if (dto.scheduledDate) updateData.scheduledDate = new Date(dto.scheduledDate);
    if (dto.scheduledTime) {
      const [h, m] = dto.scheduledTime.split(':').map(Number);
      const timeDate = new Date(2000, 0, 1, h, m);
      updateData.scheduledTime = timeDate;
    }
    if (dto.venueName) updateData.venueName = dto.venueName;

    // CHAT 일 때만 CONFIRMED 로 전이 — 동시 confirm/cancel lost-update 방지(조건부 UPDATE).
    const confirmRes = await this.matchRepo.update({ id: matchId, status: 'CHAT' as any }, updateData);
    if ((confirmRes.affected ?? 0) === 0) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '채팅 상태에서만 경기를 확정할 수 있습니다.',
      );
    }

    // 위치 업데이트 (PostGIS)
    if (dto.venueLatitude && dto.venueLongitude) {
      const pointWkt = wktPoint(dto.venueLatitude, dto.venueLongitude);
      await this.dataSource.query(
        `UPDATE matches SET venue_location = ST_GeogFromText($1) WHERE id = $2::uuid`,
        [pointWkt, matchId],
      );
    }

    return this.matchRepo.findOne({ where: { id: matchId } });
  }

  // ─────────────────────────────────────
  // 매칭 취소
  // ─────────────────────────────────────

  async cancelMatch(userId: string, matchId: string, dto: CancelMatchDto) {
    const match = await this.getMatch(userId, matchId);

    if (['COMPLETED', 'CANCELLED'].includes(match.status)) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '이미 완료되었거나 취소된 매칭입니다.',
      );
    }

    // 경기 24시간 전까지만 취소 가능
    if (match.scheduledDate) {
      const scheduledDateTime = new Date(match.scheduledDate);
      const hoursUntilGame =
        (scheduledDateTime.getTime() - Date.now()) / (1000 * 60 * 60);
      if (hoursUntilGame < 24) {
        throw AppError.badRequest(ErrorCode.MATCH_CANCEL_TOO_LATE);
      }
    }

    // 매칭 취소 시 항상 패널티 적용 (취소자 -30, 상대방 +15)
    const shouldPenalize = true;

    // 취소 가능 상태(COMPLETED/CANCELLED 아님)일 때만 전이 — 동시 confirm/cancel·중복취소
    // lost-update 와 이미 종결된 매치에 패널티가 잘못 적용되는 것 방지(조건부 UPDATE).
    const cancelRes = await this.matchRepo
      .createQueryBuilder()
      .update(Match)
      .set({ status: 'CANCELLED' as any, cancelledBy: userId, cancelReason: dto.reason })
      .where('id = :id AND status NOT IN (:...exclude)', { id: matchId, exclude: ['COMPLETED', 'CANCELLED'] })
      .execute();
    if ((cancelRes.affected ?? 0) === 0) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '이미 완료되었거나 취소된 매칭입니다.',
      );
    }

    // matchRequest 상태도 EXPIRED로 변경 (중복 매칭 요청 방지)
    if (match.matchRequestId) {
      await this.matchRequestRepo.update(match.matchRequestId, {
        status: 'EXPIRED' as any,
      });
    }

    if (shouldPenalize) {
      await this.applyNoShowPenalty(userId, matchId, match);
    }

    // 양쪽 유저에게 MATCH_CANCELLED 알림 → 앱에서 즉시 반영
    if (this.notificationService) {
      const opponentUserId =
        (match.requesterProfile as any).userId === userId
          ? (match.opponentProfile as any).userId
          : (match.requesterProfile as any).userId;
      await this.notificationService.send({
        userId: opponentUserId,
        type: 'MATCH_CANCELLED',
        title: '매칭 취소',
        body: '상대방이 매칭을 취소했습니다.',
        data: { matchId, deepLink: '/matches' },
      });
    }

    // 취소 → CANCELLED 상태 실시간 전달
    await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
      matchId,
      data: { matchId, status: 'CANCELLED' },
    });

    return this.matchRepo.findOne({ where: { id: matchId } });
  }

  // ─────────────────────────────────────
  // 우리 만났어요 confirm
  // ─────────────────────────────────────

  async confirmMet(
    userId: string,
    matchId: string,
    location?: { latitude?: number; longitude?: number },
  ) {
    const match = await this.matchRepo.findOne({ where: { id: matchId } });
    if (!match) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND);
    }

    // CHAT/CONFIRMED 상태에서만 가능
    if (!['CHAT', 'CONFIRMED'].includes(match.status as string)) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '진행 중인 매칭에서만 만남 확인이 가능합니다.',
      );
    }

    const requesterProfile = await this.sportsProfileRepo.findOne({
      where: { id: match.requesterProfileId },
      select: ['userId'] as any,
    });
    const opponentProfile = await this.sportsProfileRepo.findOne({
      where: { id: match.opponentProfileId },
      select: ['userId'] as any,
    });
    const isRequester = (requesterProfile as any)?.userId === userId;
    const isOpponent = (opponentProfile as any)?.userId === userId;
    if (!isRequester && !isOpponent) {
      throw AppError.forbidden(ErrorCode.MATCH_NOT_PARTICIPANT);
    }

    // 이미 누른 경우 — 취소 불가, 멱등 처리
    const alreadyConfirmed = isRequester
      ? match.requesterMetConfirmedAt != null
      : match.opponentMetConfirmedAt != null;

    if (!alreadyConfirmed) {
      const now = new Date();
      const lat = typeof location?.latitude === 'number' ? location.latitude : null;
      const lng = typeof location?.longitude === 'number' ? location.longitude : null;
      const updatePayload: Record<string, any> = isRequester
        ? {
            requesterMetConfirmedAt: now,
            requesterMetLatitude: lat,
            requesterMetLongitude: lng,
          }
        : {
            opponentMetConfirmedAt: now,
            opponentMetLatitude: lat,
            opponentMetLongitude: lng,
          };
      await this.matchRepo.update(matchId, updatePayload);
    }

    // 갱신된 상태 재조회
    const updated = await this.matchRepo.findOne({ where: { id: matchId } });
    const requesterMetConfirmed = (updated as any)?.requesterMetConfirmedAt != null;
    const opponentMetConfirmed = (updated as any)?.opponentMetConfirmedAt != null;
    const bothMetConfirmed = requesterMetConfirmed && opponentMetConfirmed;

    // 양쪽 모두 confirm된 시점이면 채팅방에 시스템 메시지 전송
    if (bothMetConfirmed && !alreadyConfirmed && match.chatRoomId) {
      try {
        const messageRepo = this.dataSource.getRepository(Message);
        const chatRoomRepo = this.dataSource.getRepository(ChatRoom);
        const sysMsg = messageRepo.create({
          chatRoomId: match.chatRoomId,
          senderId: userId,
          messageType: 'SYSTEM' as any,
          content: '양쪽 모두 만남을 확인했습니다. 경기 결과를 입력해 주세요.',
          extraData: { type: 'MET_CONFIRMED' },
        });
        const savedMsg = await messageRepo.save(sysMsg);
        await chatRoomRepo.update(match.chatRoomId, { lastMessageAt: new Date() });

        const msgData = {
          id: savedMsg.id,
          roomId: match.chatRoomId,
          sender: null,
          content: savedMsg.content,
          messageType: 'SYSTEM',
          extraData: savedMsg.extraData,
          readAt: null,
          createdAt: savedMsg.createdAt,
        };
        const io = (global as any).__io;
        if (io) {
          io.to(`room:${match.chatRoomId}`).emit('NEW_MESSAGE', msgData);
        } else {
          await redis.publish('chat_room_message', JSON.stringify({ roomId: match.chatRoomId, message: msgData }));
        }
      } catch (e) {
        console.warn('[MatchService] confirmMet system message failed:', e);
      }
    }

    // 실시간 브로드캐스트: match:{matchId} 룸 + 양쪽 user 룸
    // 매칭 룸을 떠난 상태(앱 재시작 등)에서도 user 룸을 통해 받도록 이중 발행.
    const eventData = {
      matchId,
      requesterMetConfirmed,
      opponentMetConfirmed,
      bothMetConfirmed,
    };
    await this.emitMatchEvent('MATCH_MET_UPDATED', { matchId, data: eventData });

    const requesterUserId = (requesterProfile as any)?.userId;
    const opponentUserId = (opponentProfile as any)?.userId;
    try {
      const io = (global as any).__io;
      for (const uid of [requesterUserId, opponentUserId]) {
        if (!uid) continue;
        if (io) {
          io.to(`user:${uid}`).emit('MATCH_MET_UPDATED', eventData);
        } else {
          await redis.publish(
            'match_lifecycle_user',
            JSON.stringify({ event: 'MATCH_MET_UPDATED', userId: uid, data: eventData }),
          );
        }
      }
    } catch (e) {
      console.warn('[MatchService] confirmMet user broadcast failed:', e);
    }

    // socket이 끊긴 클라이언트도 받을 수 있도록 notification으로도 발송 (push fallback)
    // 양쪽 모두에게 보내 main_tab_screen socketNotificationProvider listener가 화면 갱신.
    if (this.notificationService && !alreadyConfirmed) {
      const opponentId = isRequester ? opponentUserId : requesterUserId;
      try {
        await this.notificationService.send({
          userId: opponentId,
          type: 'MATCH_MET_UPDATED' as any,
          title: bothMetConfirmed ? '양쪽 모두 만남 확인' : '상대가 만남을 확인했어요',
          body: bothMetConfirmed
            ? '경기 결과를 입력해주세요.'
            : '"우리 만났어요" 버튼을 눌러주세요.',
          data: {
            matchId,
            requesterMetConfirmed: String(requesterMetConfirmed),
            opponentMetConfirmed: String(opponentMetConfirmed),
            bothMetConfirmed: String(bothMetConfirmed),
            deepLink: `/matches/${matchId}`,
          },
        });
      } catch (e) {
        console.warn('[MatchService] confirmMet notification failed:', e);
      }
    }

    return {
      matchId,
      myMetConfirmed: isRequester ? requesterMetConfirmed : opponentMetConfirmed,
      opponentMetConfirmed: isRequester ? opponentMetConfirmed : requesterMetConfirmed,
      bothMetConfirmed,
    };
  }

  // ─────────────────────────────────────
  // 노쇼 패널티 적용
  // ─────────────────────────────────────

  private async applyNoShowPenalty(
    cancellerUserId: string,
    matchId: string,
    match: any,
  ): Promise<void> {
    // 취소한 유저와 상대방 스포츠 프로필 식별
    const isRequester = (match.requesterProfile as any).userId === cancellerUserId;
    const cancellerProfile = isRequester ? match.requesterProfile : match.opponentProfile;
    const opponentProfile = isRequester ? match.opponentProfile : match.requesterProfile;

    if (!cancellerProfile || !opponentProfile) return;

    const cancellerProfileId: string = (cancellerProfile as any).id;
    const opponentProfileId: string = (opponentProfile as any).id;
    const cancellerCurrentScore: number = (cancellerProfile as any).currentScore ?? 1000;
    const opponentCurrentScore: number = (opponentProfile as any).currentScore ?? 1000;

    // 점수 조정: 취소자 -30, 상대방 +15 (최소 100 보장)
    const cancellerNewScore = Math.max(100, cancellerCurrentScore - 30);
    const opponentNewScore = opponentCurrentScore + 15;

    await this.dataSource.transaction(async (manager) => {
      // 취소자 점수 차감 및 noShowCount 증가
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({ currentScore: cancellerNewScore, displayScore: cancellerNewScore })
        .where('id = :id', { id: cancellerProfileId })
        .execute();

      // noShowCount 증가 후 밴 기간 계산
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({ noShowCount: () => 'no_show_count + 1' })
        .where('id = :id', { id: cancellerProfileId })
        .execute();

      // 업데이트된 noShowCount 조회
      const updatedProfile = await manager.findOne(SportsProfile, {
        where: { id: cancellerProfileId },
        select: ['noShowCount'],
      });
      const noShowCount = updatedProfile?.noShowCount ?? 1;

      // 밴 기간 결정: 3회→24h, 5회→3days, 10회→7days
      let banHours = 0;
      if (noShowCount >= 10) banHours = 7 * 24;
      else if (noShowCount >= 5) banHours = 3 * 24;
      else if (noShowCount >= 3) banHours = 24;

      if (banHours > 0) {
        const banUntil = new Date(Date.now() + banHours * 60 * 60 * 1000);
        await manager
          .createQueryBuilder()
          .update(SportsProfile)
          .set({ matchBanUntil: banUntil })
          .where('id = :id', { id: cancellerProfileId })
          .execute();
      }

      // 상대방 점수 보상
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({ currentScore: opponentNewScore, displayScore: opponentNewScore })
        .where('id = :id', { id: opponentProfileId })
        .execute();

      // 점수 히스토리 기록 (취소자)
      await manager.save(ScoreHistory, [
        manager.create(ScoreHistory, {
          sportsProfileId: cancellerProfileId,
          gameId: null,
          changeType: ScoreChangeType.NO_SHOW_PENALTY,
          scoreBefore: cancellerCurrentScore,
          scoreChange: cancellerNewScore - cancellerCurrentScore,
          scoreAfter: cancellerNewScore,
        }),
        // 상대방 보상 히스토리
        manager.create(ScoreHistory, {
          sportsProfileId: opponentProfileId,
          gameId: null,
          changeType: ScoreChangeType.NO_SHOW_COMPENSATION,
          scoreBefore: opponentCurrentScore,
          scoreChange: 15,
          scoreAfter: opponentNewScore,
        }),
      ]);
    });

    // 알림 발송
    if (this.notificationService) {
      const opponentUserId: string = (opponentProfile as any).userId;
      await this.notificationService.sendBulk([
        {
          userId: cancellerUserId,
          type: 'MATCH_NO_SHOW_PENALTY',
          title: '노쇼 패널티 적용',
          body: `확정된 매칭을 취소하여 점수 -30점 패널티가 적용되었습니다.`,
          data: { matchId },
        },
        {
          userId: opponentUserId,
          type: 'MATCH_NO_SHOW_COMPENSATION',
          title: '매칭 취소 보상',
          body: `상대방이 매칭을 취소하여 점수 +15점 보상이 지급되었습니다.`,
          data: { matchId },
        },
      ]);
    }
  }

  // ─────────────────────────────────────
  // 매칭 요청 취소
  // ─────────────────────────────────────

  async cancelMatchRequest(userId: string, requestId: string) {
    const request = await this.matchRequestRepo.findOne({
      where: { id: requestId, requesterId: userId },
    });

    if (!request) {
      throw AppError.notFound(ErrorCode.MATCH_REQUEST_NOT_FOUND);
    }

    if (request.status !== MatchRequestStatus.WAITING) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '대기 중인 매칭 요청만 취소할 수 있습니다.',
      );
    }

    await this.matchRequestRepo.update(requestId, {
      status: MatchRequestStatus.CANCELLED,
    });
  }

  // ─────────────────────────────────────
  // 활성 매칭 조회 (앱 시작 시 리다이렉트용)
  // ─────────────────────────────────────

  async getActiveMatch(userId: string) {
    // 만료된 PENDING_ACCEPT 자동 정리 (활성 매칭이라 잘못 응답되는 것 방지)
    await this.cleanupExpiredPendingMatches();

    const match = await this.matchRepo
      .createQueryBuilder('match')
      .leftJoinAndSelect('match.requesterProfile', 'rp')
      .leftJoinAndSelect('rp.user', 'rpUser')
      .leftJoinAndSelect('match.opponentProfile', 'op')
      .leftJoinAndSelect('op.user', 'opUser')
      .where(
        '(rp.userId = :userId OR op.userId = :userId) AND match.status IN (:...statuses)',
        { userId, statuses: ['PENDING_ACCEPT', 'CHAT', 'CONFIRMED'] },
      )
      .orderBy('match.createdAt', 'DESC')
      .getOne();

    if (!match) return null;

    const isRequester = (match.requesterProfile as any).userId === userId;
    const opponentProfile = isRequester ? match.opponentProfile : match.requesterProfile;

    // 수락 상태 조회 (PENDING_ACCEPT 상태에서 필요)
    let myAcceptance: { accepted: boolean | null; expiresAt: Date } | null = null;
    let opponentAcceptance: { accepted: boolean | null } | null = null;
    let timeRemainingSeconds = 0;

    if ((match.status as string) === 'PENDING_ACCEPT') {
      const acceptances = await this.matchAcceptanceRepo.find({
        where: { matchId: match.id },
      });
      const myAcc = acceptances.find((a) => a.userId === userId);
      const oppAcc = acceptances.find((a) => a.userId !== userId);

      if (myAcc) {
        myAcceptance = { accepted: myAcc.accepted, expiresAt: myAcc.expiresAt };
        timeRemainingSeconds = Math.max(
          0,
          Math.floor((myAcc.expiresAt.getTime() - Date.now()) / 1000),
        );
      }
      if (oppAcc) {
        opponentAcceptance = { accepted: oppAcc.accepted };
      }
    }

    // [자동매칭 오퍼] 후보(opponent)가 아직 수락하지 않은 auto_matched PENDING_ACCEPT 매치는
    // 요청자(requester)에게 노출하지 않는다. 후보가 먼저 "상대를 찾았습니다"를 보고 수락하면
    // onCandidateAccepted 가 요청자에게 알림 → 그때 요청자가 확인한다.
    // (요청자·후보 둘 다 동시에 수락 화면이 뜨는 것 방지)
    // 동시 모드(simultaneous)는 요청자도 동시에 제안받아 수락해야 하므로 억제하지 않는다.
    // 순차 자동매칭만 "후보 먼저 수락 → 요청자 나중"이라 요청자 화면을 잠시 가린다.
    if (
      (match as any).autoMatched === true &&
      (match as any).simultaneous !== true &&
      (match.status as string) === 'PENDING_ACCEPT' &&
      isRequester &&
      (opponentAcceptance == null || opponentAcceptance.accepted == null)
    ) {
      return null;
    }

    // 친선(캐주얼) 여부 조회 — 캐주얼이면 상대 나이/성별 노출
    let isCasual = false;
    if (match.matchRequestId) {
      const mrRows = await this.dataSource.query<Array<{ isCasual: boolean }>>(
        `SELECT mr.is_casual AS "isCasual" FROM match_requests mr WHERE mr.id = $1 LIMIT 1`,
        [match.matchRequestId],
      );
      if (mrRows.length > 0) isCasual = mrRows[0].isCasual === true;
    }

    const oppUserActive = (opponentProfile as any).user;
    const oppBirthActive = oppUserActive?.birthDate ? new Date(oppUserActive.birthDate) : null;
    const oppAgeActive = oppBirthActive ? calculateAge(oppBirthActive) : null;

    return {
      id: match.id,
      status: match.status,
      sportType: match.sportType,
      chatRoomId: match.chatRoomId,
      createdAt: match.createdAt,
      isCasual,
      autoMatched: (match as any).autoMatched === true,
      myAcceptance,
      opponentAcceptance,
      timeRemainingSeconds,
      opponent: {
        id: oppUserActive?.id,
        nickname: oppUserActive?.nickname,
        profileImageUrl: oppUserActive?.profileImageUrl,
        tier: (opponentProfile as any).tier,
        gender: isCasual ? (oppUserActive?.gender ?? null) : null,
        age: isCasual ? oppAgeActive : null,
      },
    };
  }

  // ─────────────────────────────────────
  // 후보(B) 폴링 fallback — OFFERED offer 의 matchId 반환
  // ─────────────────────────────────────

  async getAutoPendingOffer(userId: string): Promise<string | null> {
    return this.getAutoMatchService().getPendingOffer(userId);
  }

  // ─────────────────────────────────────
  // 매칭 포기 (활성 매칭 중 포기 버튼)
  // ─────────────────────────────────────

  async forfeitMatch(userId: string, matchId: string) {
    // 1) 매칭 조회 및 참여자 확인
    const match = await this.matchRepo.findOne({
      where: { id: matchId },
      relations: {
        requesterProfile: true,
        opponentProfile: true,
      } as any,
    });

    if (!match) {
      throw AppError.notFound(ErrorCode.MATCH_NOT_FOUND);
    }

    const isRequester = (match.requesterProfile as any).userId === userId;
    const isOpponent = (match.opponentProfile as any).userId === userId;

    if (!isRequester && !isOpponent) {
      throw AppError.forbidden(ErrorCode.MATCH_NOT_PARTICIPANT);
    }

    // 2) 진행 중(PENDING_ACCEPT/CHAT/CONFIRMED) 매칭에서만 포기 가능 — 포기 = 즉시 패배.
    if (!['PENDING_ACCEPT', 'CHAT', 'CONFIRMED'].includes(match.status as string)) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '진행 중인 매칭에서만 포기할 수 있습니다.',
      );
    }

    const forfeitProfile = isRequester ? match.requesterProfile : match.opponentProfile;
    const winnerProfile = isRequester ? match.opponentProfile : match.requesterProfile;

    const forfeitProfileId = (forfeitProfile as any).id as string;
    const winnerProfileId = (winnerProfile as any).id as string;

    // 3) Glicko-2 계산 (포기 = 완전 패배)
    const forfeitGlickoIn: Glicko2Rating = {
      rating: (forfeitProfile as any).glickoRating ?? 1000,
      rd: (forfeitProfile as any).glickoRd ?? 350,
      volatility: (forfeitProfile as any).glickoVolatility ?? 0.06,
    };
    const winnerGlickoIn: Glicko2Rating = {
      rating: (winnerProfile as any).glickoRating ?? 1000,
      rd: (winnerProfile as any).glickoRd ?? 350,
      volatility: (winnerProfile as any).glickoVolatility ?? 0.06,
    };

    const forfeitResults: Glicko2Result[] = [{
      opponentRating: winnerGlickoIn.rating,
      opponentRd: winnerGlickoIn.rd,
      score: 0.0, // 패배
    }];
    const winnerResults: Glicko2Result[] = [{
      opponentRating: forfeitGlickoIn.rating,
      opponentRd: forfeitGlickoIn.rd,
      score: 1.0, // 승리
    }];

    const forfeitGlickoOut = updateGlicko2(forfeitGlickoIn, forfeitResults);
    const winnerGlickoOut = updateGlicko2(winnerGlickoIn, winnerResults);

    const forfeitScoreBefore = (forfeitProfile as any).currentScore ?? 1000;
    const winnerScoreBefore = (winnerProfile as any).currentScore ?? 1000;

    let gameId = '';
    await this.dataSource.transaction(async (manager) => {
      // 4) 포기자 패배 처리 (Glicko-2 반영)
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({
          currentScore: forfeitGlickoOut.rating,
          displayScore: forfeitGlickoOut.rating,
          glickoRating: forfeitGlickoOut.rating,
          glickoRd: forfeitGlickoOut.rd,
          glickoVolatility: forfeitGlickoOut.volatility,
          glickoLastUpdatedAt: new Date(),
          losses: () => 'losses + 1',
          gamesPlayed: () => 'games_played + 1',
          winStreak: 0,
          lossStreak: () => 'loss_streak + 1',
          isPlacement: () => `CASE WHEN games_played + 1 < 5 THEN true ELSE false END`,
        })
        .where('id = :id', { id: forfeitProfileId })
        .execute();

      // 5) 승자 승리 처리 (Glicko-2 반영)
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({
          currentScore: winnerGlickoOut.rating,
          displayScore: winnerGlickoOut.rating,
          glickoRating: winnerGlickoOut.rating,
          glickoRd: winnerGlickoOut.rd,
          glickoVolatility: winnerGlickoOut.volatility,
          glickoLastUpdatedAt: new Date(),
          wins: () => 'wins + 1',
          gamesPlayed: () => 'games_played + 1',
          winStreak: () => 'win_streak + 1',
          lossStreak: 0,
          isPlacement: () => `CASE WHEN games_played + 1 < 5 THEN true ELSE false END`,
        })
        .where('id = :id', { id: winnerProfileId })
        .execute();

      // 6) Game 레코드 — CHAT/CONFIRMED 에서는 이미 game 이 있을 수 있으므로
      //    있으면 forfeit 으로 덮어쓰고, 없으면 새로 생성한다.
      const existingGame = await manager.findOne(Game, { where: { matchId } });
      let savedGame: Game;
      if (existingGame) {
        await manager.update(Game, existingGame.id, {
          resultStatus: 'VERIFIED' as any,
          winnerProfileId,
          playedAt: existingGame.playedAt ?? new Date(),
          verifiedAt: new Date(),
          scoreData: {
            ...(existingGame.scoreData ?? {}),
            forfeit: true,
            forfeitUserId: userId,
          },
        });
        savedGame = (await manager.findOne(Game, { where: { id: existingGame.id } }))!;
      } else {
        const game = manager.create(Game, {
          matchId,
          sportType: match.sportType,
          resultStatus: 'VERIFIED' as any,
          winnerProfileId,
          playedAt: new Date(),
          verifiedAt: new Date(),
          scoreData: { forfeit: true, forfeitUserId: userId },
        });
        savedGame = await manager.save(Game, game);
      }

      // 7) 점수 히스토리 기록
      await manager.save(ScoreHistory, [
        manager.create(ScoreHistory, {
          sportsProfileId: forfeitProfileId,
          gameId: savedGame.id,
          changeType: ScoreChangeType.GAME_LOSS,
          scoreBefore: forfeitScoreBefore,
          scoreChange: forfeitGlickoOut.rating - forfeitScoreBefore,
          scoreAfter: forfeitGlickoOut.rating,
          rdBefore: forfeitGlickoIn.rd,
          rdAfter: forfeitGlickoOut.rd,
          volatilityBefore: forfeitGlickoIn.volatility,
          volatilityAfter: forfeitGlickoOut.volatility,
        }),
        manager.create(ScoreHistory, {
          sportsProfileId: winnerProfileId,
          gameId: savedGame.id,
          changeType: ScoreChangeType.GAME_WIN,
          scoreBefore: winnerScoreBefore,
          scoreChange: winnerGlickoOut.rating - winnerScoreBefore,
          scoreAfter: winnerGlickoOut.rating,
          rdBefore: winnerGlickoIn.rd,
          rdAfter: winnerGlickoOut.rd,
          volatilityBefore: winnerGlickoIn.volatility,
          volatilityAfter: winnerGlickoOut.volatility,
        }),
      ]);

      // 8) 매칭 상태 COMPLETED로 변경
      await manager.update(Match, matchId, {
        status: 'COMPLETED' as any,
        completedAt: new Date(),
      });

      gameId = savedGame.id;
    });

    // 9) 소켓 이벤트 — 양쪽 화면이 새로고침 없이 갱신되도록 (점수/랭킹/매칭목록)
    await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
      matchId,
      data: { matchId, status: 'COMPLETED', gameId, reason: 'FORFEIT' },
    });

    // 10) 알림 발송
    const winnerUserId = (winnerProfile as any).userId as string;
    if (this.notificationService) {
      await this.notificationService.sendBulk([
        {
          userId,
          type: 'MATCH_FORFEIT',
          title: '매칭 포기',
          body: '매칭을 포기했습니다. 패배 처리되었습니다.',
          data: { matchId },
        },
        {
          userId: winnerUserId,
          type: 'MATCH_FORFEIT_WIN',
          title: '상대방이 포기했습니다',
          body: '상대방이 매칭을 포기하여 승리 처리되었습니다.',
          data: { matchId },
        },
      ]);
    }

    return {
      status: 'COMPLETED',
      forfeitUserId: userId,
      winnerUserId,
      scoreChanges: {
        forfeit: {
          before: forfeitScoreBefore,
          after: forfeitGlickoOut.rating,
          change: forfeitGlickoOut.rating - forfeitScoreBefore,
        },
        winner: {
          before: winnerScoreBefore,
          after: winnerGlickoOut.rating,
          change: winnerGlickoOut.rating - winnerScoreBefore,
        },
      },
    };
  }

  // ─────────────────────────────────────
  // 노쇼 신고 (PENDING 접수 전환 버전)
  // ─────────────────────────────────────

  async reportNoshow(reporterUserId: string, matchId: string, imageUrls?: string[], reporterMessage?: string) {
    // 1. 신고자의 신고 자격 차단 여부 확인
    const reporterUser = await this.userRepo.findOne({
      where: { id: reporterUserId },
      select: ['id', 'noshowReportBanUntil'] as any,
    });
    if (reporterUser && (reporterUser as any).noshowReportBanUntil) {
      const banUntil = new Date((reporterUser as any).noshowReportBanUntil);
      if (banUntil > new Date()) {
        throw AppError.forbidden(
          ErrorCode.AUTH_FORBIDDEN,
          `신고 자격이 ${banUntil.toLocaleDateString('ko-KR')}까지 제한되어 있습니다.`,
        );
      }
    }

    // 2. Match 확인 — CHAT/CONFIRMED 상태만 신고 가능
    const match = await this.getMatch(reporterUserId, matchId);
    if (!['CHAT', 'CONFIRMED'].includes(match.status)) {
      throw AppError.badRequest(
        ErrorCode.MATCH_INVALID_STATUS,
        '진행 중인 매칭에서만 노쇼 신고가 가능합니다.',
      );
    }

    // 3. 상대방 식별
    const isRequester = (match.requesterProfile as any)?.userId === reporterUserId;
    const noshowUserId = isRequester
      ? (match.opponentProfile as any)?.userId
      : (match.requesterProfile as any)?.userId;
    const noshowProfileId = isRequester
      ? (match as any).opponentProfileId
      : (match as any).requesterProfileId;

    if (!noshowUserId || !noshowProfileId) {
      throw AppError.badRequest(ErrorCode.MATCH_NOT_PARTICIPANT, '상대방 정보를 확인할 수 없습니다.');
    }

    // 4. 같은 reporter → reported 24h 내 중복 신고 차단
    const recentReport = await this.dataSource.query(
      `SELECT id FROM noshow_reports
       WHERE reporter_id = $1 AND reported_user_id = $2
         AND created_at > NOW() - INTERVAL '24 hours'
       LIMIT 1`,
      [reporterUserId, noshowUserId],
    );
    if (recentReport.length > 0) {
      throw AppError.badRequest(
        ErrorCode.MATCH_ALREADY_EXISTS,
        '같은 상대에게 24시간 내 중복 신고는 불가합니다.',
      );
    }

    // 5. 이미 같은 매칭에 신고가 있는지 확인
    const existingReport = await this.dataSource.query(
      `SELECT id FROM noshow_reports WHERE match_id = $1 AND reporter_id = $2 LIMIT 1`,
      [matchId, reporterUserId],
    );
    if (existingReport.length > 0) {
      throw AppError.badRequest(ErrorCode.MATCH_ALREADY_EXISTS, '이미 이 매칭에 노쇼 신고를 접수했습니다.');
    }

    let noshowReportId = '';

    // 6. 트랜잭션: noshow_reports INSERT + 매칭 COMPLETED + 임시 차단
    await this.dataSource.transaction(async (manager) => {
      // 매칭 완료 처리 (노쇼 신고 시 즉시 매칭 종결)
      // CHAT/CONFIRMED 일 때만 전이 — 동시 취소/포기/타임아웃이 먼저 종결한 매치를 덮어쓰지 않는다.
      const noshowUpd = await manager
        .createQueryBuilder()
        .update(Match)
        .set({ status: 'COMPLETED' as any, completedAt: new Date() })
        .where('id = :id AND status IN (:...st)', { id: matchId, st: ['CHAT', 'CONFIRMED'] })
        .execute();
      if (!noshowUpd.affected) {
        throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '이미 종료된 매칭입니다.');
      }

      // noshow_reports INSERT
      const noshowRepo = manager.getRepository(NoshowReport);
      const report = noshowRepo.create({
        matchId,
        reporterId: reporterUserId,
        reportedUserId: noshowUserId,
        reportedProfileId: noshowProfileId,
        status: 'PENDING',
        evidenceUrls: imageUrls ?? [],
        reporterMessage: reporterMessage ?? null,
      });
      const saved = await noshowRepo.save(report);
      noshowReportId = saved.id;

      // 신고 대상에게 24h 임시 매칭 신청 차단 적용
      const banUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({ matchRequestBanUntil: banUntil } as any)
        .where('id = :id', { id: noshowProfileId })
        .execute();
    });

    // 7. 알림 발송 — 트랜잭션 외부 (실패해도 롤백 불필요)
    if (this.notificationService) {
      await this.notificationService.send({
        userId: noshowUserId,
        type: 'NOSHOW_REPORT_RECEIVED',
        title: '노쇼 신고 접수',
        body: '노쇼 신고가 접수되었습니다. 매칭이 종료되었습니다.',
        data: { matchId, reportId: noshowReportId },
      });
    }

    // 8. 매치 상태 변경 소켓 이벤트 — 양쪽 클라이언트가 매치를 종료 상태로 갱신
    await this.emitMatchEvent('MATCH_STATUS_CHANGED', {
      matchId,
      data: { matchId, status: 'COMPLETED' },
    });

    return { message: '노쇼 신고가 접수되었습니다. 관리자 검토 후 결과를 알려드릴게요.' };
  }

  // ─────────────────────────────────────
  // 노쇼 신고 승인 (어드민)
  // ─────────────────────────────────────

  async approveNoshowReport(reportId: string, adminId: string, memo: string) {
    const noshowRepo = this.dataSource.getRepository(NoshowReport);
    const report = await noshowRepo.findOne({ where: { id: reportId } });
    if (!report) {
      throw AppError.notFound(ErrorCode.NOT_FOUND, '노쇼 신고를 찾을 수 없습니다.');
    }
    if (report.status !== 'PENDING' && report.status !== 'INSUFFICIENT') {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '처리 가능한 상태가 아닙니다.');
    }

    // 누적 확정 횟수 조회
    const confirmedCountResult = await this.dataSource.query(
      `SELECT noshow_confirmed_count FROM sports_profiles WHERE id = $1`,
      [report.reportedProfileId],
    );
    const currentConfirmedCount: number = confirmedCountResult[0]?.noshow_confirmed_count ?? 0;
    const newConfirmedCount = currentConfirmedCount + 1;

    // 밴 기간 결정: 1회 → 7일, 2회 이상 → 영구(SUSPENDED)
    const isPermanent = newConfirmedCount >= 2;
    const banHours = isPermanent ? 0 : 7 * 24; // 영구는 별도 처리

    await this.dataSource.transaction(async (manager) => {
      // noshow_reports 상태 업데이트
      await manager.update(NoshowReport, reportId, {
        status: 'APPROVED',
        adminId,
        adminDecisionAt: new Date(),
        adminMemo: memo,
        appliedScoreChange: -30,
        appliedBanHours: isPermanent ? -1 : banHours, // -1 = 영구
      });

      // 노쇼 유저 패널티 적용
      if (isPermanent) {
        // 영구 정지: UserStatus → SUSPENDED (SUPER_ADMIN 호출 시에만 실제 적용)
        // 이 메서드는 MODERATOR가 승인할 때 호출되므로, 영구정지는 422를 라우트에서 처리
        // 여기서는 noshow_confirmed_count만 증가하고 장기 밴만 적용
        await manager
          .createQueryBuilder()
          .update(SportsProfile)
          .set({
            noshowConfirmedCount: newConfirmedCount,
            matchBanUntil: null, // 임시 차단 해제
            matchRequestBanUntil: null, // 임시 차단 해제
            displayScore: () => 'GREATEST(100, display_score - 30)',
            currentScore: () => 'GREATEST(100, current_score - 30)',
          } as any)
          .where('id = :id', { id: report.reportedProfileId })
          .execute();

        // 영구 정지: 사용자 계정 SUSPENDED
        await manager
          .createQueryBuilder()
          .update(User)
          .set({ status: 'SUSPENDED' as any })
          .where('id = :id', { id: report.reportedUserId })
          .execute();

        // 영구 정지 시 진행 중인 다른 매칭 강제 취소
        await manager
          .createQueryBuilder()
          .update(Match)
          .set({ status: 'CANCELLED' as any, cancelReason: '영구 정지로 인한 강제 취소' })
          .where(
            `(requester_profile_id = :profileId OR opponent_profile_id = :profileId)
             AND status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')`,
            { profileId: report.reportedProfileId },
          )
          .execute();
      } else {
        // 7일 밴
        const banUntil = new Date(Date.now() + banHours * 60 * 60 * 1000);
        await manager
          .createQueryBuilder()
          .update(SportsProfile)
          .set({
            noshowConfirmedCount: newConfirmedCount,
            matchBanUntil: banUntil,
            matchRequestBanUntil: null, // 임시 차단 해제 (정식 밴으로 대체)
            displayScore: () => 'GREATEST(100, display_score - 30)',
            currentScore: () => 'GREATEST(100, current_score - 30)',
          } as any)
          .where('id = :id', { id: report.reportedProfileId })
          .execute();
      }

      // 신고자 보상 +15
      const reporterProfile = await manager.query(
        `SELECT id FROM sports_profiles WHERE user_id = $1 LIMIT 1`,
        [report.reporterId],
      );
      if (reporterProfile.length > 0) {
        await manager
          .createQueryBuilder()
          .update(SportsProfile)
          .set({
            displayScore: () => 'display_score + 15',
            currentScore: () => 'current_score + 15',
          })
          .where('id = :id', { id: reporterProfile[0].id })
          .execute();
      }

      // 매너 점수 1점 강제 부여 (추가 누적 방식)
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({
          mannerTotal: () => 'manner_total + 1',
          mannerCount: () => 'manner_count + 1',
        })
        .where('id = :id', { id: report.reportedProfileId })
        .execute();

      // manner_ratings INSERT (NOSHOW_AUTO 소스)
      const mannerRatingRepo = manager.getRepository(MannerRating);
      await mannerRatingRepo
        .createQueryBuilder()
        .insert()
        .into(MannerRating)
        .values({
          matchId: report.matchId,
          raterId: report.reporterId,
          ratedUserId: report.reportedUserId,
          ratedProfileId: report.reportedProfileId,
          score: 1,
          source: MannerRatingSource.NOSHOW_AUTO,
          noshowReportId: reportId,
        })
        .orIgnore() // UNIQUE 충돌 시 무시 (이미 USER 평가가 있는 경우)
        .execute();
    });

    // 알림 발송
    if (this.notificationService) {
      const notifs = [
        this.notificationService.send({
          userId: report.reporterId,
          type: 'NOSHOW_REPORT_APPROVED',
          title: '노쇼 신고 승인',
          body: '노쇼 신고가 승인되었습니다. +15점 보상이 적용되었습니다.',
          data: { reportId },
        }),
      ];
      if (isPermanent) {
        notifs.push(
          this.notificationService.send({
            userId: report.reportedUserId,
            type: 'NOSHOW_BAN_PERMANENT',
            title: '계정 영구 정지',
            body: '노쇼 누적으로 계정이 영구 정지되었습니다.',
            data: { reportId },
          }),
        );
      }
      await Promise.allSettled(notifs);
    }

    return { message: '노쇼 신고가 승인되었습니다.' };
  }

  // ─────────────────────────────────────
  // 노쇼 신고 기각 (어드민)
  // ─────────────────────────────────────

  async rejectNoshowReport(
    reportId: string,
    adminId: string,
    memo: string,
    reporterPenalty: boolean = false,
  ) {
    const noshowRepo = this.dataSource.getRepository(NoshowReport);
    const report = await noshowRepo.findOne({ where: { id: reportId } });
    if (!report) {
      throw AppError.notFound(ErrorCode.NOT_FOUND, '노쇼 신고를 찾을 수 없습니다.');
    }
    if (report.status !== 'PENDING' && report.status !== 'INSUFFICIENT') {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, '처리 가능한 상태가 아닙니다.');
    }

    // 허위 신고 누적 — reporterPenalty=true인 경우만 카운트되어 2회 이상이면 영구 정지
    let isFalseReportPermanent = false;
    if (reporterPenalty) {
      const currentRow = await this.dataSource.query<Array<{ false_noshow_count: number }>>(
        `SELECT false_noshow_count FROM users WHERE id = $1 LIMIT 1`,
        [report.reporterId],
      );
      const currentFalseCount = currentRow[0]?.false_noshow_count ?? 0;
      isFalseReportPermanent = currentFalseCount + 1 >= 2;
    }

    await this.dataSource.transaction(async (manager) => {
      // 상태 업데이트
      await manager.update(NoshowReport, reportId, {
        status: 'REJECTED',
        adminId,
        adminDecisionAt: new Date(),
        adminMemo: memo,
      });

      // 임시 차단 해제
      await manager
        .createQueryBuilder()
        .update(SportsProfile)
        .set({ matchRequestBanUntil: null } as any)
        .where('id = :id', { id: report.reportedProfileId })
        .execute();

      // 신고자가 이 매칭에서 입력했던 USER 소스 매너 평가 무효화
      await manager
        .createQueryBuilder()
        .update(MannerRating)
        .set({ voidedAt: new Date() })
        .where(
          `match_id = :matchId AND rater_id = :raterId AND source = 'USER' AND voided_at IS NULL`,
          { matchId: report.matchId, raterId: report.reporterId },
        )
        .execute();

      // 무효화된 평가만큼 manner_total/count 차감 (무효화된 건의 score)
      await manager.query(
        `UPDATE sports_profiles
         SET manner_total = GREATEST(0, manner_total - sub.total_voided),
             manner_count = GREATEST(0, manner_count - sub.count_voided)
         FROM (
           SELECT COALESCE(SUM(score), 0) AS total_voided, COUNT(*) AS count_voided
           FROM manner_ratings
           WHERE match_id = $1 AND rater_id = $2
             AND source = 'USER'
             AND voided_at IS NOT NULL
         ) sub
         WHERE id = $3`,
        [report.matchId, report.reporterId, report.reportedProfileId],
      );

      // 악의적 신고자 패널티
      if (reporterPenalty) {
        const reporterProfiles = await manager.query(
          `SELECT id FROM sports_profiles WHERE user_id = $1 LIMIT 1`,
          [report.reporterId],
        );
        if (reporterProfiles.length > 0) {
          await manager
            .createQueryBuilder()
            .update(SportsProfile)
            .set({
              displayScore: () => 'GREATEST(100, display_score - 10)',
              currentScore: () => 'GREATEST(100, current_score - 10)',
            })
            .where('id = :id', { id: reporterProfiles[0].id })
            .execute();
        }

        // 허위 신고 누적 카운트 +1
        await manager.query(
          `UPDATE users SET false_noshow_count = false_noshow_count + 1 WHERE id = $1`,
          [report.reporterId],
        );

        if (isFalseReportPermanent) {
          // 누적 2회 이상 — 영구 정지 + 진행 중인 매칭 강제 취소
          await manager
            .createQueryBuilder()
            .update(User)
            .set({ status: 'SUSPENDED' as any, noshowReportBanUntil: null } as any)
            .where('id = :id', { id: report.reporterId })
            .execute();

          await manager
            .createQueryBuilder()
            .update(Match)
            .set({ status: 'CANCELLED' as any, cancelReason: '허위 신고 누적으로 인한 강제 취소' })
            .where(
              `(requester_profile_id IN (SELECT id FROM sports_profiles WHERE user_id = :uid)
                OR opponent_profile_id IN (SELECT id FROM sports_profiles WHERE user_id = :uid))
               AND status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')`,
              { uid: report.reporterId },
            )
            .execute();
        } else {
          // 1회차: 신고 자격 7일 차단
          const reportBanUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          await manager
            .createQueryBuilder()
            .update(User)
            .set({ noshowReportBanUntil: reportBanUntil } as any)
            .where('id = :id', { id: report.reporterId })
            .execute();
        }
      }
    });

    // 알림 발송
    if (this.notificationService) {
      const reporterBody = isFalseReportPermanent
        ? '허위 신고 누적으로 계정이 영구 정지되었습니다.'
        : '노쇼 신고가 기각되었습니다. 자세한 내용은 1:1 문의로 확인해주세요.';
      await Promise.allSettled([
        this.notificationService.send({
          userId: report.reporterId,
          type: isFalseReportPermanent ? 'NOSHOW_BAN_PERMANENT' : 'NOSHOW_REPORT_REJECTED',
          title: isFalseReportPermanent ? '계정 영구 정지' : '노쇼 신고 기각',
          body: reporterBody,
          data: { reportId },
        }),
        this.notificationService.send({
          userId: report.reportedUserId,
          type: 'NOSHOW_REPORT_REJECTED',
          title: '신고 처리 완료',
          body: '접수된 노쇼 신고가 기각되었습니다. 임시 제한이 해제됩니다.',
          data: { reportId, side: 'REPORTED' },
        }),
      ]);
    }

    return {
      message: isFalseReportPermanent
        ? '노쇼 신고가 기각되었으며, 신고자는 허위 신고 누적으로 영구 정지되었습니다.'
        : '노쇼 신고가 기각되었습니다.',
    };
  }

  // ─────────────────────────────────────
  // 노쇼 신고 자료 부족 (어드민)
  // ─────────────────────────────────────

  async requestMoreEvidence(reportId: string, adminId: string, memo: string) {
    const noshowRepo = this.dataSource.getRepository(NoshowReport);
    const report = await noshowRepo.findOne({ where: { id: reportId } });
    if (!report) {
      throw AppError.notFound(ErrorCode.NOT_FOUND, '노쇼 신고를 찾을 수 없습니다.');
    }
    if (report.status !== 'PENDING') {
      throw AppError.badRequest(ErrorCode.MATCH_INVALID_STATUS, 'PENDING 상태에서만 자료 요청이 가능합니다.');
    }

    await this.dataSource.getRepository(NoshowReport).update(reportId, {
      status: 'INSUFFICIENT',
      adminId,
      adminDecisionAt: new Date(),
      adminMemo: memo,
    });

    // 신고자에게 추가 자료 요청 알림
    if (this.notificationService) {
      await this.notificationService.send({
        userId: report.reporterId,
        type: 'NOSHOW_REPORT_INSUFFICIENT',
        title: '추가 자료 요청',
        body: '증거 자료가 부족합니다. 추가 자료를 첨부해주세요.',
        data: { reportId },
      });
    }

    return { message: '추가 자료 요청이 발송되었습니다.' };
  }
}
