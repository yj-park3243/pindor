import { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { bullmqRedis } from '../../config/redis.js';
import {
  User,
  SportsProfile,
  Match,
  MatchRequest,
  MatchAcceptance,
  AutoMatchOffer,
} from '../../entities/index.js';
import {
  MatchRequestStatus,
  AutoMatchState,
  AutoMatchOfferStatus,
} from '../../entities/index.js';
import type { INotificationService } from '../../shared/types/index.js';

// ─────────────────────────────────────
// 타임아웃/상한 (staging E2E 에서 env로 단축 가능)
// ─────────────────────────────────────
// 후보(B) 제안 응답 대기 — 기본 2분
const AUTO_OFFER_TIMEOUT_MS = parseInt(
  process.env.AUTO_OFFER_TIMEOUT_MS ?? `${2 * 60 * 1000}`,
  10,
);
// 요청자(A) 최종확인 대기 — 기본 10분 (B 수락 후부터)
const AUTO_CONFIRM_TIMEOUT_MS = parseInt(
  process.env.AUTO_CONFIRM_TIMEOUT_MS ?? `${10 * 60 * 1000}`,
  10,
);
// 후보 1명이 하루에 받을 수 있는 자동매칭 제안 상한 (무한 타진 방지)
const AUTO_OFFER_DAILY_CAP = parseInt(process.env.AUTO_OFFER_DAILY_CAP ?? '10', 10);
// 친선/일반 점수 허용 범위
const RANKED_SCORE_RANGE = 150;
const CASUAL_SCORE_RANGE = 600;
// 자동매칭 요청 유효 기간 — 기본 2시간
const AUTO_REQUEST_TTL_MS = parseInt(
  process.env.AUTO_REQUEST_TTL_MS ?? `${2 * 60 * 60 * 1000}`,
  10,
);

// notification_settings.auto_match_schedule jsonb 의 요일 키 (0=일)
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

// 만 나이 계산 (matching.service 와 동일 규칙)
function calculateAge(birthDate: Date): number {
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const m = today.getMonth() - birthDate.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) age--;
  return age;
}

interface StartAutoMatchDto {
  sportType: string;
  pinId: string;
  isCasual?: boolean;
}

interface CandidateRow {
  sportsProfileId: string;
  userId: string;
  currentScore: number;
  nickname: string;
  gender: string | null;
  birthDate: string | null;
  autoMatchSchedule: Record<string, [string, string][]> | null;
}

/**
 * 자동 추천 매칭 서비스.
 *
 * 흐름(완전 자동):
 *  A startAutoMatch → MatchRequest(is_auto, SEARCHING) 생성 → offerNext 큐
 *  offerNext → 후보 1명 선택 → createOffer(Match PENDING_ACCEPT auto_matched, B 에게만 알림)
 *  B 수락(기존 acceptMatch) → WAITING_OPPONENT → onCandidateAccepted → A 에게 최종확인 알림
 *  A 수락(기존 acceptMatch) → CHAT → onConfirmed
 *  B/A 거절·타임아웃 → onOfferDeclined → 다음 후보 (offerNext)
 *  후보 소진/요청 만료 → expireRequest → A 에게 "상대 못 찾음"
 *
 * 기존 acceptMatch 는 그대로 재사용한다(match_request 미참조). rejectMatch 만
 * auto_matched 분기로 패널티/쿨다운을 스킵한다.
 */
export class AutoMatchService {
  private userRepo;
  private sportsProfileRepo;
  private matchRepo;
  private matchRequestRepo;
  private matchAcceptanceRepo;
  private offerRepo;

  // 다음 후보 타진 트리거 큐
  readonly offerNextQueue: Queue;
  // B 응답 타임아웃 큐 (delayed job)
  readonly offerTimeoutQueue: Queue;
  // A(요청자) 최종확인 타임아웃 큐 (B 수락 후부터, delayed job)
  readonly confirmTimeoutQueue: Queue;

  // matching.service 와 동일 패턴 — 라우트 register 시점 의존성 회피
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
    this.userRepo = dataSource.getRepository(User);
    this.sportsProfileRepo = dataSource.getRepository(SportsProfile);
    this.matchRepo = dataSource.getRepository(Match);
    this.matchRequestRepo = dataSource.getRepository(MatchRequest);
    this.matchAcceptanceRepo = dataSource.getRepository(MatchAcceptance);
    this.offerRepo = dataSource.getRepository(AutoMatchOffer);

    this.offerNextQueue = new Queue('auto-match-offer-next', { connection: bullmqRedis });
    this.offerTimeoutQueue = new Queue('auto-match-offer-timeout', { connection: bullmqRedis });
    this.confirmTimeoutQueue = new Queue('auto-match-confirm-timeout', { connection: bullmqRedis });
  }

  // ─────────────────────────────────────
  // A: 자동매칭 시작
  // ─────────────────────────────────────
  async startAutoMatch(userId: string, dto: StartAutoMatchDto) {
    const profile = await this.sportsProfileRepo.findOne({
      where: { userId, sportType: dto.sportType as any, isActive: true },
    });
    if (!profile) {
      throw AppError.badRequest(
        ErrorCode.PROFILE_NOT_FOUND,
        '해당 종목의 활성 프로필이 없습니다.',
      );
    }

    // 이미 진행 중인 자동매칭 요청이 있으면 그대로 반환 (중복 방지)
    const existing = await this.matchRequestRepo.findOne({
      where: {
        requesterId: userId,
        sportType: dto.sportType as any,
        isAuto: true,
        status: MatchRequestStatus.WAITING,
      },
    });
    if (existing) {
      // 아직 유효하면 그대로. TTL 지난 좀비(후보 소진 대기 중 만료)면 정리하고 새로 시작.
      if (new Date() <= existing.expiresAt) {
        return { requestId: existing.id, state: existing.autoState, alreadyRunning: true };
      }
      await this.expireRequest(existing.id);
    }

    const isCasual = dto.isCasual === true;
    const range = isCasual ? CASUAL_SCORE_RANGE : RANKED_SCORE_RANGE;
    const score = profile.currentScore ?? 1000;

    const request = await this.matchRequestRepo.save(
      this.matchRequestRepo.create({
        requesterId: userId,
        sportsProfileId: profile.id,
        pinId: (await this.resolvePinId(userId)) ?? dto.pinId,
        sportType: dto.sportType as any,
        minOpponentScore: Math.max(100, score - range),
        maxOpponentScore: score + range,
        genderPreference: 'ANY',
        status: MatchRequestStatus.WAITING,
        isCasual,
        isAuto: true,
        autoState: AutoMatchState.SEARCHING,
        expiresAt: new Date(Date.now() + AUTO_REQUEST_TTL_MS),
      }),
    );

    // 즉시 첫 후보 타진
    await this.offerNextQueue.add(
      'offer-next',
      { requestId: request.id },
      { jobId: `auto-offer-${request.id}-${request.createdAt.getTime()}` },
    );

    return { requestId: request.id, state: AutoMatchState.SEARCHING, alreadyRunning: false };
  }

  private async resolvePinId(userId: string): Promise<string | null> {
    const rows = await this.dataSource.query<Array<{ favorite_pin_id: string | null }>>(
      `SELECT favorite_pin_id FROM users WHERE id = $1::uuid`,
      [userId],
    );
    return rows[0]?.favorite_pin_id ?? null;
  }

  // ─────────────────────────────────────
  // A: 자동매칭 취소
  // ─────────────────────────────────────
  async cancelAutoMatch(userId: string) {
    const request = await this.matchRequestRepo.findOne({
      where: { requesterId: userId, isAuto: true, status: MatchRequestStatus.WAITING },
      order: { createdAt: 'DESC' },
    });
    if (!request) return { cancelled: false };

    await this.matchRequestRepo.update(request.id, {
      status: MatchRequestStatus.CANCELLED,
      autoState: AutoMatchState.EXPIRED,
    });
    return { cancelled: true };
  }

  // ─────────────────────────────────────
  // A: 자동매칭 진행 상태 조회
  // ─────────────────────────────────────
  async getStatus(userId: string) {
    const request = await this.matchRequestRepo.findOne({
      where: { requesterId: userId, isAuto: true, status: MatchRequestStatus.WAITING },
      order: { createdAt: 'DESC' },
    });
    if (!request) return { active: false };

    const declined = await this.offerRepo.count({
      where: [
        { requestId: request.id, status: AutoMatchOfferStatus.B_REJECTED },
        { requestId: request.id, status: AutoMatchOfferStatus.B_TIMEOUT },
      ],
    });
    return {
      active: true,
      requestId: request.id,
      state: request.autoState,
      declinedCount: declined,
    };
  }

  // ─────────────────────────────────────
  // 워커: 다음 후보에게 제안
  // ─────────────────────────────────────
  async offerNext(requestId: string): Promise<void> {
    const request = await this.matchRequestRepo.findOne({ where: { id: requestId } });
    if (!request || !request.isAuto) return;
    if (request.status !== MatchRequestStatus.WAITING) return; // 이미 매칭/취소됨
    // 이미 제안 진행 중(OFFERING)이거나 A 확인 대기면 새 후보 타진 안 함
    if (
      request.autoState === AutoMatchState.OFFERING ||
      request.autoState === AutoMatchState.REQUESTER_CONFIRM
    ) {
      return;
    }
    if (new Date() > request.expiresAt) {
      await this.expireRequest(requestId);
      return;
    }

    const candidate = await this.pickCandidate(request);
    if (!candidate) {
      // 후보 소진 → 즉시 만료하지 않고 대기(SEARCHING). 누군가 제안 대기를 켜면
      // onCandidateBecameAvailable 가 이 요청을 다시 타진한다. TTL(expiresAt) 경과 시에만 만료.
      if (request.autoState !== AutoMatchState.SEARCHING) {
        await this.matchRequestRepo.update(requestId, {
          autoState: AutoMatchState.SEARCHING,
        });
      }
      return;
    }

    await this.createOffer(request, candidate);
  }

  // ─────────────────────────────────────
  // 일반 매칭 요청 → 제안대기(auto_match_enabled) 후보 1명에게 1회 오퍼.
  // "자동매칭(제안대기) 켠 사람"에게 누가 같은 핀·종목으로 매칭 신청하면 제안이 가게 하는 동작.
  // 후보 없으면 아무것도 안 함(워커 일반 매칭에 맡김). 거절/타임아웃 시 onOfferDeclined 의
  // 비-auto 분기가 autoState 를 비워 워커 일반 매칭으로 복귀시킨다(offerNext 루프/만료 미사용).
  // ─────────────────────────────────────
  async offerWaitingRequestToCandidate(requestId: string): Promise<void> {
    const request = await this.matchRequestRepo.findOne({ where: { id: requestId } });
    if (!request || request.status !== MatchRequestStatus.WAITING) return;
    if (request.isAuto) return; // 자동매칭 요청은 기존 offerNext 경로 사용
    if (
      request.autoState === AutoMatchState.OFFERING ||
      request.autoState === AutoMatchState.REQUESTER_CONFIRM
    ) {
      return; // 이미 오퍼 진행 중
    }
    const candidate = await this.pickCandidate(request);
    if (!candidate) return; // 제안대기 후보 없음 → 워커 일반 매칭에 맡김
    await this.createOffer(request, candidate);
    console.info(`[MatchService] 일반 요청 ${requestId} → 제안대기 후보 ${candidate.userId} 에게 오퍼 생성`);
  }

  // ─────────────────────────────────────
  // 후보(userId)가 제안 대기를 켰을 때 — 그를 후보로 삼을 수 있는 대기 중(SEARCHING)
  // 자동매칭 요청들을 다시 타진한다. 이미 거절한 요청은 pickCandidate 가 중복 제외한다.
  // ─────────────────────────────────────
  async onCandidateBecameAvailable(userId: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ requestId: string }>>(
      `SELECT mr.id AS "requestId"
       FROM match_requests mr
       JOIN users bu ON bu.id = $1::uuid
       JOIN sports_profiles bsp
         ON bsp.user_id = bu.id AND bsp.sport_type = mr.sport_type AND bsp.is_active = true
       WHERE mr.is_auto = true
         AND mr.status = 'WAITING'
         AND mr.auto_state = 'SEARCHING'
         AND mr.requester_id != $1::uuid
         AND mr.pin_id = bu.favorite_pin_id
         AND mr.expires_at > NOW()
         AND bsp.current_score >= mr.min_opponent_score
         AND bsp.current_score <= mr.max_opponent_score
         AND NOT EXISTS (
           SELECT 1 FROM auto_match_offers o
           WHERE o.request_id = mr.id AND o.candidate_profile_id = bsp.id
         )`,
      [userId],
    );
    for (const row of rows) {
      await this.offerNextQueue.add(
        'offer-next',
        { requestId: row.requestId },
        { jobId: `auto-offer-${row.requestId}-avail-${Date.now()}` },
      );
    }

    // [일반 요청 재타진] A가 먼저 일반 매칭을 신청(당시 후보 없음)한 뒤 B가 제안대기를 켜면,
    // A의 WAITING 일반 요청을 B(후보)에게 제안한다. (방향: 요청 먼저 → 후보 나중)
    const regularRows = await this.dataSource.query<Array<{ requestId: string }>>(
      `SELECT mr.id AS "requestId"
       FROM match_requests mr
       JOIN users bu ON bu.id = $1::uuid
       JOIN sports_profiles bsp
         ON bsp.user_id = bu.id AND bsp.sport_type = mr.sport_type AND bsp.is_active = true
       WHERE COALESCE(mr.is_auto, false) = false
         AND mr.status = 'WAITING'
         AND (mr.auto_state IS NULL OR mr.auto_state NOT IN ('OFFERING', 'REQUESTER_CONFIRM'))
         AND mr.requester_id != $1::uuid
         AND mr.pin_id = bu.favorite_pin_id
         AND mr.expires_at > NOW()
         AND bsp.current_score >= mr.min_opponent_score
         AND bsp.current_score <= mr.max_opponent_score
         AND NOT EXISTS (
           SELECT 1 FROM auto_match_offers o
           WHERE o.request_id = mr.id AND o.candidate_profile_id = bsp.id
         )
       ORDER BY mr.created_at ASC`,
      [userId],
    );
    for (const row of regularRows) {
      await this.offerWaitingRequestToCandidate(row.requestId);
    }
  }

  private async pickCandidate(request: MatchRequest): Promise<CandidateRow | null> {
    const rows = await this.dataSource.query<CandidateRow[]>(
      `SELECT
        sp.id AS "sportsProfileId",
        sp.user_id AS "userId",
        sp.current_score AS "currentScore",
        u.nickname,
        u.gender,
        u.birth_date AS "birthDate",
        ns.auto_match_schedule AS "autoMatchSchedule"
      FROM notification_settings ns
      JOIN users u ON u.id = ns.user_id
      JOIN sports_profiles sp
        ON sp.user_id = u.id
       AND sp.sport_type = $2::"SportType"
       AND sp.is_active = true
      WHERE ns.auto_match_enabled = true
        AND u.favorite_pin_id = $1::uuid
        AND u.id != $3::uuid
        AND u.status = 'ACTIVE'
        AND sp.current_score >= $4
        AND sp.current_score <= $5
        AND NOT EXISTS (
          SELECT 1 FROM user_blocks ub
          WHERE (ub.blocker_id = $3::uuid AND ub.blocked_id = u.id)
             OR (ub.blocker_id = u.id AND ub.blocked_id = $3::uuid)
        )
        AND NOT EXISTS (
          SELECT 1 FROM auto_match_offers o
          WHERE o.request_id = $6::uuid AND o.candidate_profile_id = sp.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM matches m
          WHERE (m.requester_profile_id = sp.id OR m.opponent_profile_id = sp.id)
            AND m.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
        )
        AND NOT EXISTS (
          SELECT 1 FROM matches rm
          WHERE rm.created_at > NOW() - INTERVAL '24 hours'
            AND rm.status IN ('CHAT', 'CONFIRMED', 'COMPLETED')
            AND (
              (rm.requester_profile_id = $9::uuid AND rm.opponent_profile_id = sp.id)
              OR (rm.opponent_profile_id = $9::uuid AND rm.requester_profile_id = sp.id)
            )
        )
        AND (
          SELECT COUNT(*) FROM auto_match_offers o2
          WHERE o2.candidate_profile_id = sp.id
            AND o2.offered_at > NOW() - INTERVAL '1 day'
        ) < $7
      ORDER BY ABS(sp.current_score - $8) ASC
      LIMIT 30`,
      [
        request.pinId,
        request.sportType,
        request.requesterId,
        request.minOpponentScore,
        request.maxOpponentScore,
        request.id,
        AUTO_OFFER_DAILY_CAP,
        (request.minOpponentScore + request.maxOpponentScore) / 2,
        request.sportsProfileId,
      ],
    );

    // 요청자 성별 — 요청의 성별 선호(SAME/OPPOSITE) 판정용
    const reqUser = await this.dataSource.query<Array<{ gender: string | null }>>(
      `SELECT gender FROM users WHERE id = $1::uuid`,
      [request.requesterId],
    );
    const requesterGender = reqUser[0]?.gender ?? null;

    const now = new Date();
    for (const row of rows) {
      if (!this.matchesGenderAge(request, requesterGender, row)) continue;
      if (this.isWithinSchedule(row.autoMatchSchedule, now)) {
        return row;
      }
    }
    return null;
  }

  // 요청의 성별/나이 조건을 후보에게 적용 (단방향 — 후보는 별도 선호가 없는 제안대기 수신자).
  // 자동매칭 요청(genderPreference='ANY', min/maxAge=null)은 항상 통과한다.
  private matchesGenderAge(
    request: MatchRequest,
    requesterGender: string | null,
    candidate: CandidateRow,
  ): boolean {
    if (request.genderPreference === 'SAME') {
      if (!requesterGender || !candidate.gender) return false;
      if (candidate.gender !== requesterGender) return false;
    }
    if (request.genderPreference === 'OPPOSITE') {
      if (!requesterGender || !candidate.gender) return false;
      if (candidate.gender === requesterGender) return false;
    }
    const age = candidate.birthDate ? calculateAge(new Date(candidate.birthDate)) : null;
    if (request.minAge != null) {
      if (age === null || age < request.minAge) return false;
    }
    if (request.maxAge != null) {
      if (age === null || age > request.maxAge) return false;
    }
    return true;
  }

  /** auto_match_schedule(jsonb) 가 null 이면 항상 활성. 아니면 현재 요일·시각이 범위 내인지. */
  private isWithinSchedule(
    schedule: Record<string, [string, string][]> | null,
    now: Date,
  ): boolean {
    if (!schedule) return true;
    const dayKey = WEEKDAY_KEYS[now.getDay()];
    const ranges = schedule[dayKey];
    if (!ranges || ranges.length === 0) return false;
    const cur = now.getHours() * 60 + now.getMinutes();
    for (const [start, end] of ranges) {
      const s = this.parseHM(start);
      const e = this.parseHM(end);
      if (s === null || e === null) continue;
      if (s <= e) {
        if (cur >= s && cur <= e) return true;
      } else {
        // 자정 넘는 구간 (예: 22:00~02:00)
        if (cur >= s || cur <= e) return true;
      }
    }
    return false;
  }

  private parseHM(hm: string): number | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  // ─────────────────────────────────────
  // 후보(B)에게 제안 생성 — Match(PENDING_ACCEPT, auto_matched) + acceptance 2개 + offer
  // ─────────────────────────────────────
  private async createOffer(request: MatchRequest, candidate: CandidateRow): Promise<void> {
    let matchId = '';
    await this.dataSource.transaction(async (manager) => {
      // match_request_id 는 unique 제약 → 한 자동매칭 요청이 후보를 순차로 여러 명
      // 타진하면 중복 위반. 자동매칭은 offer(auto_match_offers)로 요청↔매치를 추적하므로
      // Match.matchRequestId 는 비워둔다(null 은 unique 중복 허용).
      const match = manager.create(Match, {
        matchRequestId: null,
        requesterProfileId: request.sportsProfileId,
        opponentProfileId: candidate.sportsProfileId,
        pinId: request.pinId,
        sportType: request.sportType as any,
        status: 'PENDING_ACCEPT' as any,
        autoMatched: true,
      });
      const savedMatch = await manager.save(Match, match);
      matchId = savedMatch.id;

      // A 는 B 수락 후부터 응답 → 만료를 넉넉히. B 는 짧게(2분).
      const aExpiresAt = new Date(Date.now() + AUTO_OFFER_TIMEOUT_MS + AUTO_CONFIRM_TIMEOUT_MS);
      const bExpiresAt = new Date(Date.now() + AUTO_OFFER_TIMEOUT_MS);

      await manager.save(MatchAcceptance, [
        manager.create(MatchAcceptance, {
          matchId: savedMatch.id,
          userId: request.requesterId,
          accepted: null,
          expiresAt: aExpiresAt,
        }),
        manager.create(MatchAcceptance, {
          matchId: savedMatch.id,
          userId: candidate.userId,
          accepted: null,
          expiresAt: bExpiresAt,
        }),
      ]);

      await manager.save(AutoMatchOffer, manager.create(AutoMatchOffer, {
        requestId: request.id,
        candidateProfileId: candidate.sportsProfileId,
        matchId: savedMatch.id,
        status: AutoMatchOfferStatus.OFFERED,
        offeredAt: new Date(),
      }));

      await manager.update(MatchRequest, request.id, {
        autoState: AutoMatchState.OFFERING,
      });
    });

    // B 에게만 제안 푸시 (A 는 B 수락 후 onCandidateAccepted 에서)
    const requester = await this.userRepo.findOne({
      where: { id: request.requesterId },
      select: { nickname: true } as any,
    });
    if (this.notificationService) {
      await this.notificationService.send({
        userId: candidate.userId,
        type: 'AUTO_MATCH_OFFER',
        title: '자동 매칭 제안이 도착했어요!',
        body: `${(requester as any)?.nickname ?? '상대'}님과 매칭할까요? 수락하면 상대가 최종 확인합니다.`,
        data: { matchId, deepLink: `/matches/${matchId}/accept` },
      });
    }

    // B 응답 타임아웃 등록
    await this.offerTimeoutQueue.add(
      'offer-timeout',
      { matchId, requestId: request.id, candidateUserId: candidate.userId },
      { delay: AUTO_OFFER_TIMEOUT_MS, jobId: `auto-offer-timeout-${matchId}` },
    );
  }

  // ─────────────────────────────────────
  // B 수락됨 (matching.acceptMatch 의 WAITING_OPPONENT 분기에서 호출)
  // → A 에게 최종확인 알림
  // ─────────────────────────────────────
  async onCandidateAccepted(matchId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({
      where: { matchId, status: AutoMatchOfferStatus.OFFERED },
    });
    if (!offer) return;

    await this.offerRepo.update(offer.id, {
      status: AutoMatchOfferStatus.B_ACCEPTED,
      respondedAt: new Date(),
    });
    await this.matchRequestRepo.update(offer.requestId, {
      autoState: AutoMatchState.REQUESTER_CONFIRM,
    });

    // A 최종확인 타임아웃 예약 — 기한 내 미확인 시 취소하고 후보 해제
    await this.confirmTimeoutQueue.add(
      'confirm-timeout',
      { matchId },
      { delay: AUTO_CONFIRM_TIMEOUT_MS, jobId: `auto-confirm-timeout-${matchId}` },
    );

    const request = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });
    const candidate = await this.sportsProfileRepo.findOne({
      where: { id: offer.candidateProfileId },
      relations: { user: true } as any,
    });
    if (request && this.notificationService) {
      await this.notificationService.send({
        userId: request.requesterId,
        type: 'MATCH_PENDING_ACCEPT',
        title: '상대가 수락했어요! 매칭할까요?',
        body: `${(candidate as any)?.user?.nickname ?? '상대'}님이 매칭을 수락했습니다. 최종 수락해 주세요.`,
        data: { matchId, deepLink: `/matches/${matchId}/accept` },
      });
    }
  }

  // ─────────────────────────────────────
  // A 최종 수락 → 성사 (matching.acceptMatch 양측 수락 후 호출)
  // ─────────────────────────────────────
  async onConfirmed(matchId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({
      where: { matchId, status: AutoMatchOfferStatus.B_ACCEPTED },
    });
    if (!offer) return;
    await this.offerRepo.update(offer.id, { status: AutoMatchOfferStatus.A_CONFIRMED });
    await this.matchRequestRepo.update(offer.requestId, {
      status: MatchRequestStatus.MATCHED,
      autoState: AutoMatchState.MATCHED,
    });
  }

  // ─────────────────────────────────────
  // 거절/타임아웃 → 다음 후보 (matching.rejectMatch / 타임아웃 워커가 호출)
  // ─────────────────────────────────────
  async onOfferDeclined(
    matchId: string,
    reason: AutoMatchOfferStatus.A_REJECTED | AutoMatchOfferStatus.B_REJECTED | AutoMatchOfferStatus.B_TIMEOUT,
  ): Promise<void> {
    const offer = await this.offerRepo.findOne({ where: { matchId } });
    if (!offer) return;
    // 이미 종결된 offer 면 무시
    if (
      offer.status === AutoMatchOfferStatus.A_CONFIRMED ||
      offer.status === AutoMatchOfferStatus.A_REJECTED ||
      offer.status === AutoMatchOfferStatus.B_REJECTED ||
      offer.status === AutoMatchOfferStatus.B_TIMEOUT
    ) {
      return;
    }

    await this.offerRepo.update(offer.id, {
      status: reason,
      respondedAt: new Date(),
    });

    const request = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });
    if (!request || request.status !== MatchRequestStatus.WAITING) return;

    // 일반 요청에 대한 오퍼였으면: 다른 제안대기 후보가 있으면 그에게 다시 타진하고,
    // 없으면 autoState 를 비운 채(=offerWaitingRequestToCandidate 가 no-op) 워커 일반 매칭에 맡긴다.
    // (거절한 후보는 NOT EXISTS auto_match_offers 로 중복 제외되므로 다음 후보가 선택된다)
    if (!request.isAuto) {
      await this.matchRequestRepo.update(request.id, { autoState: null as any });
      await this.offerWaitingRequestToCandidate(request.id);
      return;
    }

    // 다시 탐색 상태로 → 다음 후보 타진 (자동매칭)
    await this.matchRequestRepo.update(request.id, { autoState: AutoMatchState.SEARCHING });
    await this.offerNextQueue.add(
      'offer-next',
      { requestId: request.id },
      { jobId: `auto-offer-${request.id}-${Date.now()}` },
    );
  }

  // ─────────────────────────────────────
  // B 응답 타임아웃 처리 (타임아웃 워커가 호출)
  // ─────────────────────────────────────
  async handleOfferTimeout(matchId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({ where: { matchId } });
    if (!offer || offer.status !== AutoMatchOfferStatus.OFFERED) return; // 이미 응답함

    // Match 취소 + B acceptance 무효
    await this.matchRepo.update(matchId, { status: 'CANCELLED' as any });
    await this.onOfferDeclined(matchId, AutoMatchOfferStatus.B_TIMEOUT);
  }

  // ─────────────────────────────────────
  // A(요청자) 최종확인 타임아웃 처리 (확인 타임아웃 워커가 호출)
  // B 수락 후 요청자가 기한 내 확인하지 않으면 취소 → 후보 해제 + 다음 후보/워커 복귀
  // ─────────────────────────────────────
  async handleConfirmTimeout(matchId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({ where: { matchId } });
    if (!offer || offer.status !== AutoMatchOfferStatus.B_ACCEPTED) return; // 이미 성사/취소됨
    const match = await this.matchRepo.findOne({ where: { id: matchId } });
    if (!match || (match.status as any) !== 'PENDING_ACCEPT') return; // 이미 CHAT(성사)/취소

    // 요청자 미확인 → 취소하고 후보 해제, A_REJECTED 로 다음 후보/워커 복귀
    await this.matchRepo.update(matchId, { status: 'CANCELLED' as any });
    await this.onOfferDeclined(matchId, AutoMatchOfferStatus.A_REJECTED);

    // 수락했던 후보(B)에게 취소 알림 — 수락 대기 화면에서 벗어나게
    const candidate = await this.sportsProfileRepo.findOne({
      where: { id: offer.candidateProfileId },
    });
    if (candidate && this.notificationService) {
      await this.notificationService.send({
        userId: candidate.userId,
        type: 'MATCH_CANCELLED',
        title: '매칭이 취소되었어요',
        body: '상대가 시간 내에 확인하지 않아 매칭이 취소되었습니다.',
        data: { matchId, deepLink: '/home' },
      });
    }
  }

  // ─────────────────────────────────────
  // 요청 만료 — 후보 소진 또는 TTL 경과
  // ─────────────────────────────────────
  async expireRequest(requestId: string): Promise<void> {
    const request = await this.matchRequestRepo.findOne({ where: { id: requestId } });
    if (!request || request.status !== MatchRequestStatus.WAITING) return;

    await this.matchRequestRepo.update(requestId, {
      status: MatchRequestStatus.CANCELLED,
      autoState: AutoMatchState.EXPIRED,
    });

    if (this.notificationService) {
      await this.notificationService.send({
        userId: request.requesterId,
        type: 'AUTO_MATCH_NO_RESULT',
        title: '아직 상대를 못 찾았어요',
        body: '주변에 매칭 가능한 상대가 없어요. 잠시 후 다시 시도해 주세요.',
        data: { deepLink: '/home' },
      });
    }
  }
}
