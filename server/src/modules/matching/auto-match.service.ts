import { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { bullmqRedis } from '../../config/redis.js';
import { calculateDistance, MATCH_RADIUS_M } from '../../shared/utils/geo.js';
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
  SportType,
} from '../../entities/index.js';
import type { INotificationService } from '../../shared/types/index.js';

// ─────────────────────────────────────
// 타임아웃/상한 (staging E2E 에서 env로 단축 가능)
// ─────────────────────────────────────
// 후보(B) 제안 응답 대기 — 기본 30분
const AUTO_OFFER_TIMEOUT_MS = parseInt(
  process.env.AUTO_OFFER_TIMEOUT_MS ?? `${30 * 60 * 1000}`,
  10,
);
// 요청자(A) 최종확인 대기 — 기본 30분 (B 수락 후부터)
const AUTO_CONFIRM_TIMEOUT_MS = parseInt(
  process.env.AUTO_CONFIRM_TIMEOUT_MS ?? `${30 * 60 * 1000}`,
  10,
);
// 후보 1명이 하루에 받을 수 있는 자동매칭 제안 상한 (무한 타진 방지)
const AUTO_OFFER_DAILY_CAP = parseInt(process.env.AUTO_OFFER_DAILY_CAP ?? '10', 10);
// 같은 두 사람을 다시 페어링하기까지의 쿨다운 — 기본 7일
const PAIR_COOLDOWN_DAYS = parseInt(process.env.AUTO_PAIR_COOLDOWN_DAYS ?? '7', 10);
// notification_settings.auto_match_daily_limit 의 기본값(컬럼 default 와 일치)
const DEFAULT_DAILY_LIMIT = 3;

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


interface CandidateRow {
  sportsProfileId: string;
  userId: string;
  currentScore: number;
  nickname: string;
  gender: string | null;
  birthDate: string | null;
  autoMatchSchedule: Record<string, [string, string][]> | null;
  // 후보의 홈그라운드 핀 (인접 핀 매칭에서 opponent_pin_id 로 사용)
  pinId: string | null;
}

// 백그라운드 페어링 대기자 (제안받기 ON 사용자의 종목 프로필 1건)
interface PairWaiter {
  sportsProfileId: string;
  userId: string;
  currentScore: number;
  isPlacement: boolean;
  pinId: string;
  // favorite_pin center 좌표 (인접 핀 거리 게이트용)
  pinLat: number;
  pinLng: number;
  sportType: string;
  nickname: string;
  lastLoginAt: Date;
  autoMatchSchedule: Record<string, [string, string][]> | null;
}

/**
 * 자동 추천 매칭 서비스.
 *
 * 진입(2경로):
 *  [능동] 일반 매칭 요청(createMatchRequest) → 제안대기 후보가 있으면 offerWaitingRequestToCandidate
 *         → createOffer(Match PENDING_ACCEPT auto_matched, 후보에게만 알림). 후보가 나중에
 *         제안대기를 켜면 onCandidateBecameAvailable 이 대기 중 요청을 재타진.
 *  [페어링] 양쪽 제안대기 ON → runPairing(주기) → createPairOffer → createOffer(점수 낮은 쪽 먼저).
 *
 * 공통 상태머신:
 *  후보(B) 수락(acceptMatch) → onCandidateAccepted → 요청자(A)에게 최종확인 알림
 *  A 수락(acceptMatch) → onConfirmed → CHAT 성사
 *  거절·타임아웃 → onOfferDeclined(자동매칭 1회성 종료) / handleOfferTimeout / handleConfirmTimeout
 *  요청 만료 → expireRequest (match-expiry grace 폴백 포함)
 *
 * acceptMatch 는 그대로 재사용(match_request 미참조). rejectMatch 만 auto_matched 분기로
 * 패널티/쿨다운을 스킵한다.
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

    // 잡 핸들러 일시 오류(DB 등)로 잡이 fail→유실되어 진행중 요청이 영구 좀비가 되는 것을 방어.
    const queueOpts = {
      connection: bullmqRedis,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential' as const, delay: 30000 },
        removeOnComplete: 100,
        removeOnFail: 50,
      },
    };
    this.offerNextQueue = new Queue('auto-match-offer-next', queueOpts);
    this.offerTimeoutQueue = new Queue('auto-match-offer-timeout', queueOpts);
    this.confirmTimeoutQueue = new Queue('auto-match-confirm-timeout', queueOpts);
  }


  // ─────────────────────────────────────
  // 백그라운드 페어링 스케줄러 (주기 실행 — auto-match.worker 가 호출)
  //
  // 제안받기(auto_match_enabled) 를 켠 대기자들을 핀·종목별로 모아 점수가 가까운 순으로
  // 페어를 만들고, 점수가 낮은 쪽(X)에게 먼저 제안한다. X 가 수락하면 onCandidateAccepted
  // 가 다른 쪽(Y)에게 최종확인을 요청하고, Y 까지 수락하면 성사된다(기존 createOffer 흐름 재사용).
  // 선호조건(성별/나이/점수폭)은 적용하지 않는다. 7일 내 페어였던 쌍·24시간 내 대전·차단·7일+ 미접속은 제외.
  // ─────────────────────────────────────
  async runPairing(): Promise<void> {
    // 운영시간(KST 09~22시)에만 페어링 — 새벽 매칭 알림 못 받는 문제.
    // staging E2E 는 AUTO_PAIRING_IGNORE_SCHEDULE=true 로 시간 가드를 우회한다.
    if (process.env.AUTO_PAIRING_IGNORE_SCHEDULE !== 'true') {
      const kstHour = (new Date().getUTCHours() + 9) % 24;
      if (kstHour < 9 || kstHour >= 22) {
        console.info(`[AutoMatch] runPairing skipped — 운영시간 외 (KST ${kstHour}시)`);
        return;
      }
      // 확률 게이트는 _runPairing 의 페어 단위로 이동 — 전체 1회로 싹 다/아무것도 안 하는 게 아니라
      // 성립한 각 쌍마다 dice 를 굴려 당첨된 쌍만 매칭 요청을 보낸다.
    }
    // 동시 실행 직렬화 — 잡 중첩/다중 워커 시 둘 다 같은 대기자를 '활성 없음'으로 읽어
    // 같은 유저가 2개 PENDING_ACCEPT 매치에 중복 페어링되는 TOCTOU 를 막는다.
    // 전용 QueryRunner(단일 커넥션)로 advisory lock 을 잡고 본체 동안 보유한다.
    const PAIRING_LOCK_KEY = 845921;
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    let locked = false;
    try {
      const r = await runner.query(`SELECT pg_try_advisory_lock($1) AS locked`, [PAIRING_LOCK_KEY]);
      locked = r[0]?.locked === true;
      if (!locked) {
        console.info('[AutoMatch] runPairing skipped — 다른 페어링 사이클 진행 중');
        return;
      }
      await this._runPairing();
    } finally {
      if (locked) await runner.query(`SELECT pg_advisory_unlock($1)`, [PAIRING_LOCK_KEY]);
      await runner.release();
    }
  }

  private async _runPairing(): Promise<void> {
    // 복수구독: auto_match_targets(유저×핀×종목, ≤9) 기준으로 대기자를 모은다.
    // 같은 (user,sport)를 여러 핀으로 구독하면 핀별로 여러 행이 나오지만,
    // 페어 루프의 usedUsers 가 한 사이클당 유저 1페어를 보장한다.
    // 진행가드(D7): sports_profile(종목) 단위가 아니라 user 단위 —
    // 어떤 종목이든 진행 중 매칭이 1건이라도 있으면 그 유저의 모든 조합을 제외한다.
    const waiters = await this.dataSource.query<PairWaiter[]>(
      `SELECT
        sp.id AS "sportsProfileId",
        amt.user_id AS "userId",
        COALESCE(sp.current_score, 1000) AS "currentScore",
        COALESCE(sp.is_placement, true) AS "isPlacement",
        amt.pin_id AS "pinId",
        ST_Y(tp.center::geometry) AS "pinLat",
        ST_X(tp.center::geometry) AS "pinLng",
        amt.sport_type::text AS "sportType",
        u.nickname,
        u.last_login_at AS "lastLoginAt",
        ns.auto_match_schedule AS "autoMatchSchedule"
      FROM auto_match_targets amt
      JOIN users u ON u.id = amt.user_id
      JOIN notification_settings ns ON ns.user_id = amt.user_id AND ns.auto_match_enabled = true
      JOIN sports_profiles sp ON sp.user_id = amt.user_id
        AND sp.sport_type = amt.sport_type AND sp.is_active = true
      JOIN pins tp ON tp.id = amt.pin_id
      WHERE u.status = 'ACTIVE'
        -- 7일+ 미접속 유저 제외 (오래 안 들어온 유저에게 제안해봐야 응답 없음 → 상대 시간만 낭비)
        AND u.last_login_at > NOW() - INTERVAL '7 days'
        AND EXISTS (
          SELECT 1 FROM device_tokens dt
          WHERE dt.user_id = u.id AND dt.is_active = true
        )
        AND NOT EXISTS (
          SELECT 1 FROM matches m
          JOIN sports_profiles msp
            ON (msp.id = m.requester_profile_id OR msp.id = m.opponent_profile_id)
          WHERE msp.user_id = amt.user_id
            AND m.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
        )
        AND NOT EXISTS (
          SELECT 1 FROM match_requests mr
          WHERE mr.requester_id = amt.user_id AND mr.is_auto = true
            AND mr.status = 'WAITING'
        )
        AND (
          ns.auto_match_daily_limit = 0
          OR (
            (
              SELECT COUNT(*) FROM auto_match_offers o
              WHERE o.candidate_profile_id = sp.id
                AND o.offered_at >= (date_trunc('day', (NOW() AT TIME ZONE 'Asia/Seoul')) AT TIME ZONE 'Asia/Seoul')
            )
            -- second(최종확인측)로 페어에 들어간 횟수도 상한에 포함 —
            -- candidate_profile_id 는 first 만 기록되므로 pair_generated 요청으로 센다.
            + (
              SELECT COUNT(*) FROM match_requests pmr
              WHERE pmr.requester_id = amt.user_id
                AND pmr.pair_generated = true
                AND pmr.created_at >= (date_trunc('day', (NOW() AT TIME ZONE 'Asia/Seoul')) AT TIME ZONE 'Asia/Seoul')
            )
          ) < ns.auto_match_daily_limit
        )
      ORDER BY amt.pin_id, amt.sport_type, COALESCE(sp.current_score, 1000)`,
    );

    if (waiters.length < 2) return;

    const now = new Date();
    const profileIds = waiters.map((w) => w.sportsProfileId);
    const userIds = [...new Set(waiters.map((w) => w.userId))];
    const { blockedUserPairs, excludedProfilePairs } = await this.loadExcludedPairs(
      userIds,
      profileIds,
    );

    // 종목별 그룹핑 — 인접 핀 매칭이라 핀ID는 그룹 키에서 제외(거리는 페어 단계에서 검사).
    const groups = new Map<string, PairWaiter[]>();
    for (const w of waiters) {
      const key = `${w.sportType}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(w);
    }

    const usedProfiles = new Set<string>();
    // 한 유저가 여러 종목 프로필로 한 사이클에 동시 페어(동시 2 PENDING_ACCEPT)되는 것 방지
    const usedUsers = new Set<string>();
    // 점수 범위 정책 — 일반 매칭과 동일하게 BASE 150 → HARD_CAP 250, 한쪽이라도 배치 단계면 100.
    // 가까운 쌍(150)부터 묶고, 250 초과 점수차는 페어하지 않는다(이전 ∞ 단계의 무제한 페어 제거 —
    // 1000 vs 3000 같은 극단 점수차 매칭 차단). matching.service.ts 의 BASE_RANGE/HARD_CAP/PLACEMENT_CAP 와 일치.
    const RANGE_STEPS = [150, 250] as const;
    const PLACEMENT_CAP = 100;
    for (const [, list] of groups) {
      // 활성 시간대 통과한 대기자만, 점수 오름차순
      const avail = list
        .filter((w) => this.isWithinSchedule(w.autoMatchSchedule, now))
        .sort((a, b) => a.currentScore - b.currentScore);

      for (const cap of RANGE_STEPS) {
        for (let i = 0; i < avail.length; i++) {
          const x = avail[i];
          if (usedProfiles.has(x.sportsProfileId) || usedUsers.has(x.userId)) continue;
          for (let j = i + 1; j < avail.length; j++) {
            const y = avail[j];
            if (usedProfiles.has(y.sportsProfileId) || usedUsers.has(y.userId)) continue;
            if (x.userId === y.userId) continue;
            // 점수 범위 게이트 — 한쪽이라도 배치 단계면 PLACEMENT_CAP(100). 일반 매칭과 동일.
            // (배치 여부가 쌍마다 달라 effCap 이 가변 → 단조 break 대신 continue 로 다음 후보 검사)
            const effCap = (x.isPlacement || y.isPlacement) ? Math.min(cap, PLACEMENT_CAP) : cap;
            if (y.currentScore - x.currentScore > effCap) continue;
            // 인접 핀 거리 게이트 — favorite_pin center 가 MATCH_RADIUS_M 초과면 페어 불가.
            // (거리는 단조성이 없으므로 break 가 아니라 continue)
            const pairDistKm = calculateDistance(
              { lat: Number(x.pinLat), lng: Number(x.pinLng) },
              { lat: Number(y.pinLat), lng: Number(y.pinLng) },
            );
            if (pairDistKm * 1000 > MATCH_RADIUS_M) continue;
            if (blockedUserPairs.has(this.pairKey(x.userId, y.userId))) continue;
            if (excludedProfilePairs.has(this.pairKey(x.sportsProfileId, y.sportsProfileId))) continue;

            // 매칭 제안 빈도 조절 — 성립한 '각 쌍마다' 확률 게이트(dice 7/11/19, ≈2.3%).
            // 전체 1회가 아니라 쌍 단위라, 한 사이클에 일부 쌍만 제안이 나간다(staging 은 IGNORE 로 항상 통과).
            if (process.env.AUTO_PAIRING_IGNORE_SCHEDULE !== 'true') {
              const dice = Math.floor(Math.random() * 131);
              if (dice !== 7 && dice !== 11 && dice !== 19) continue; // 이 쌍 미당첨 — 다음 후보로
            }

            // 페어 성립 — 더 최근에 접속한 쪽을 B(먼저 응답)로.
            // B 무응답 타임아웃이 성사 최대 병목이라, 반응 확률이 높은 쪽에 먼저 묻는다.
            const [first, second] =
              new Date(x.lastLoginAt) >= new Date(y.lastLoginAt) ? [x, y] : [y, x];
            usedProfiles.add(x.sportsProfileId);
            usedProfiles.add(y.sportsProfileId);
            usedUsers.add(x.userId);
            usedUsers.add(y.userId);
            try {
              await this.createPairOffer(first, second);
            } catch (err) {
              console.error(
                '[AutoMatch] createPairOffer failed:',
                err instanceof Error ? err.message : err,
              );
              // 실패 시 사용 해제하지 않음 — 다음 사이클에서 재시도(같은 쌍은 쿨다운 아님)
            }
            break;
          }
        }
      }
    }
  }

  // 차단(userId 쌍) / 7일내 페어·24시간내 대전(profileId 쌍) 을 미리 모아 둔다.
  private async loadExcludedPairs(
    userIds: string[],
    profileIds: string[],
  ): Promise<{ blockedUserPairs: Set<string>; excludedProfilePairs: Set<string> }> {
    const blockedUserPairs = new Set<string>();
    const excludedProfilePairs = new Set<string>();
    if (profileIds.length < 2) return { blockedUserPairs, excludedProfilePairs };

    const blocks = await this.dataSource.query<Array<{ a: string; b: string }>>(
      `SELECT blocker_id AS a, blocked_id AS b FROM user_blocks
       WHERE blocker_id = ANY($1::uuid[]) AND blocked_id = ANY($1::uuid[])`,
      [userIds],
    );
    for (const b of blocks) blockedUserPairs.add(this.pairKey(b.a, b.b));

    const cooldowns = await this.dataSource.query<Array<{ p1: string; p2: string }>>(
      `SELECT mr.sports_profile_id AS p1, o.candidate_profile_id AS p2
       FROM auto_match_offers o
       JOIN match_requests mr ON mr.id = o.request_id
       WHERE o.offered_at > NOW() - make_interval(days => $2)
         AND mr.sports_profile_id = ANY($1::uuid[])
         AND o.candidate_profile_id = ANY($1::uuid[])`,
      [profileIds, PAIR_COOLDOWN_DAYS],
    );
    for (const c of cooldowns) excludedProfilePairs.add(this.pairKey(c.p1, c.p2));

    const recents = await this.dataSource.query<Array<{ p1: string; p2: string }>>(
      `SELECT requester_profile_id AS p1, opponent_profile_id AS p2
       FROM matches
       WHERE created_at > NOW() - INTERVAL '24 hours'
         AND status IN ('CHAT', 'CONFIRMED', 'COMPLETED')
         AND requester_profile_id = ANY($1::uuid[])
         AND opponent_profile_id = ANY($1::uuid[])`,
      [profileIds],
    );
    for (const r of recents) excludedProfilePairs.add(this.pairKey(r.p1, r.p2));

    return { blockedUserPairs, excludedProfilePairs };
  }

  private pairKey(a: string, b: string): string {
    return a < b ? `${a}::${b}` : `${b}::${a}`;
  }

  // 페어 (first=먼저 제안받음, second=최종확인) → second 명의 1회성 요청 생성 후 first 에게 제안.
  // createOffer 는 candidate(first) 에게만 푸시하므로 "first 먼저 → second 확인" 순서가 된다.
  private async createPairOffer(first: PairWaiter, second: PairWaiter): Promise<void> {
    const ttlMs = AUTO_OFFER_TIMEOUT_MS + AUTO_CONFIRM_TIMEOUT_MS + 60 * 1000;
    const request = await this.matchRequestRepo.save(
      this.matchRequestRepo.create({
        requesterId: second.userId,
        sportsProfileId: second.sportsProfileId,
        pinId: second.pinId,
        sportType: second.sportType as any,
        minOpponentScore: 0,
        maxOpponentScore: 99999,
        genderPreference: 'ANY',
        status: MatchRequestStatus.WAITING,
        isCasual: false,
        isAuto: true,
        autoState: AutoMatchState.OFFERING,
        pairGenerated: true,
        expiresAt: new Date(Date.now() + ttlMs),
      }),
    );
    try {
      await this.createOffer(request, {
        sportsProfileId: first.sportsProfileId,
        userId: first.userId,
        currentScore: first.currentScore,
        nickname: first.nickname,
        gender: null,
        birthDate: null,
        autoMatchSchedule: null,
        pinId: first.pinId,
      });
    } catch (err) {
      // createOffer(Match/offer/푸시/타임아웃잡) 실패 시 second 요청이 OFFERING 좀비로
      // 페어링 풀을 막지 않도록 즉시 종료. 두 사람은 다음 사이클에서 다시 시도된다.
      await this.matchRequestRepo
        .update(request.id, {
          status: MatchRequestStatus.EXPIRED,
          autoState: AutoMatchState.EXPIRED,
        })
        .catch(() => {});
      throw err;
    }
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
    // 원자적 선점: 두 후보가 거의 동시에 같은 요청을 집어 2개 PENDING_ACCEPT(더블부킹)되는 것 방지.
    // status=WAITING 이고 다른 오퍼가 진행중이 아닐 때만 OFFERING 으로 전환, affected=0이면 abort.
    const claim = await this.dataSource.query(
      `UPDATE match_requests SET auto_state = 'OFFERING'
       WHERE id = $1 AND status = 'WAITING'
         AND (auto_state IS NULL OR auto_state NOT IN ('OFFERING', 'REQUESTER_CONFIRM'))
       RETURNING id`,
      [requestId],
    );
    if (claim.length === 0) return; // 다른 경로가 이미 이 요청을 선점함
    await this.createOffer(request, candidate);
    console.info(`[MatchService] 일반 요청 ${requestId} → 제안대기 후보 ${candidate.userId} 에게 오퍼 생성`);
  }

  // ─────────────────────────────────────
  // 후보(userId)가 제안 대기를 켰을 때 — 그를 후보로 삼을 수 있는 대기 중(SEARCHING)
  // 자동매칭 요청들을 다시 타진한다. 이미 거절한 요청은 pickCandidate 가 중복 제외한다.
  // ─────────────────────────────────────
  async onCandidateBecameAvailable(userId: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ requestId: string }>>(
      `SELECT DISTINCT mr.id AS "requestId"
       FROM match_requests mr
       JOIN auto_match_targets bamt ON bamt.user_id = $1::uuid AND bamt.sport_type = mr.sport_type
       JOIN sports_profiles bsp
         ON bsp.user_id = $1::uuid AND bsp.sport_type = mr.sport_type AND bsp.is_active = true
       JOIN pins mp ON mp.id = mr.pin_id
       JOIN pins bfp ON bfp.id = bamt.pin_id
       WHERE mr.is_auto = true
         AND mr.status = 'WAITING'
         AND mr.auto_state = 'SEARCHING'
         AND mr.requester_id != $1::uuid
         AND ST_DWithin(mp.center, bfp.center, $2)
         AND mr.expires_at > NOW()
         AND bsp.current_score >= mr.min_opponent_score
         AND bsp.current_score <= mr.max_opponent_score
         AND NOT EXISTS (
           SELECT 1 FROM auto_match_offers o
           WHERE o.request_id = mr.id AND o.candidate_profile_id = bsp.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM matches rm2
           JOIN sports_profiles rmsp
             ON (rmsp.id = rm2.requester_profile_id OR rmsp.id = rm2.opponent_profile_id)
           WHERE rmsp.user_id = mr.requester_id
             AND rm2.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
         )`,
      [userId, MATCH_RADIUS_M],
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
      `SELECT DISTINCT mr.id AS "requestId", mr.created_at AS "createdAt"
       FROM match_requests mr
       JOIN auto_match_targets bamt ON bamt.user_id = $1::uuid AND bamt.sport_type = mr.sport_type
       JOIN sports_profiles bsp
         ON bsp.user_id = $1::uuid AND bsp.sport_type = mr.sport_type AND bsp.is_active = true
       JOIN pins mp ON mp.id = mr.pin_id
       JOIN pins bfp ON bfp.id = bamt.pin_id
       WHERE COALESCE(mr.is_auto, false) = false
         AND mr.status = 'WAITING'
         AND (mr.auto_state IS NULL OR mr.auto_state NOT IN ('OFFERING', 'REQUESTER_CONFIRM'))
         AND mr.requester_id != $1::uuid
         AND ST_DWithin(mp.center, bfp.center, $2)
         AND mr.expires_at > NOW()
         AND bsp.current_score >= mr.min_opponent_score
         AND bsp.current_score <= mr.max_opponent_score
         AND NOT EXISTS (
           SELECT 1 FROM auto_match_offers o
           WHERE o.request_id = mr.id AND o.candidate_profile_id = bsp.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM matches rm2
           JOIN sports_profiles rmsp
             ON (rmsp.id = rm2.requester_profile_id OR rmsp.id = rm2.opponent_profile_id)
           WHERE rmsp.user_id = mr.requester_id
             AND rm2.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
         )
       ORDER BY mr.created_at ASC`,
      [userId, MATCH_RADIUS_M],
    );
    for (const row of regularRows) {
      await this.offerWaitingRequestToCandidate(row.requestId);
    }
  }

  private async pickCandidate(request: MatchRequest): Promise<CandidateRow | null> {
    const rows = await this.dataSource.query<CandidateRow[]>(
      `SELECT * FROM (
        SELECT DISTINCT ON (sp.id)
          sp.id AS "sportsProfileId",
          sp.user_id AS "userId",
          sp.current_score AS "currentScore",
          u.nickname,
          u.gender,
          u.birth_date AS "birthDate",
          amt.pin_id AS "pinId",
          ns.auto_match_schedule AS "autoMatchSchedule",
          (u.last_login_at > NOW() - INTERVAL '3 days') AS "isRecentActive",
          ST_Distance(cfp.center, rp.center) AS "dist"
        FROM auto_match_targets amt
        JOIN users u ON u.id = amt.user_id
        JOIN notification_settings ns ON ns.user_id = u.id AND ns.auto_match_enabled = true
        JOIN sports_profiles sp
          ON sp.user_id = u.id
         AND sp.sport_type = amt.sport_type
         AND sp.is_active = true
        JOIN pins cfp ON cfp.id = amt.pin_id
        JOIN pins rp ON rp.id = $1::uuid
        WHERE amt.sport_type = $2::"SportType"
          AND ST_DWithin(cfp.center, rp.center, $10)
          AND u.id != $3::uuid
          AND u.status = 'ACTIVE'
          -- 7일+ 미접속 유저는 자동매칭 후보에서 제외
          AND u.last_login_at > NOW() - INTERVAL '7 days'
          AND EXISTS (
            SELECT 1 FROM device_tokens dt
            WHERE dt.user_id = u.id AND dt.is_active = true
          )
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
            JOIN sports_profiles msp
              ON (msp.id = m.requester_profile_id OR msp.id = m.opponent_profile_id)
            WHERE msp.user_id = u.id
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
          -- 후보 개인의 일일 상한(auto_match_daily_limit)도 적용 — 시스템 상한($7)만 보면
          -- 유저가 3으로 줄여도 이 경로(동시모드/일반요청 타진)로는 10건까지 새어나간다.
          -- runPairing 게이트와 동일 기준(KST 달력일, 0=무제한, second측 pair_generated 포함).
          AND (
            ns.auto_match_daily_limit = 0
            OR (
              (
                SELECT COUNT(*) FROM auto_match_offers o3
                WHERE o3.candidate_profile_id = sp.id
                  AND o3.offered_at >= (date_trunc('day', (NOW() AT TIME ZONE 'Asia/Seoul')) AT TIME ZONE 'Asia/Seoul')
              )
              + (
                SELECT COUNT(*) FROM match_requests pmr
                WHERE pmr.requester_id = u.id
                  AND pmr.pair_generated = true
                  AND pmr.created_at >= (date_trunc('day', (NOW() AT TIME ZONE 'Asia/Seoul')) AT TIME ZONE 'Asia/Seoul')
              )
            ) < ns.auto_match_daily_limit
          )
        ORDER BY sp.id, ST_Distance(cfp.center, rp.center) ASC
      ) cand
      -- 3일 내 접속 후보 우선 타진 — 무응답 타임아웃(offer 사망 1위 원인) 완화
      ORDER BY cand."isRecentActive" DESC, ABS(cand."currentScore" - $8) ASC, cand."dist" ASC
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
        MATCH_RADIUS_M,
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
    // null 또는 빈 맵({})은 '항상 활성'으로 처리한다.
    // (앱이 _always=false인데 선택 요일 0개면 {}를 저장 → 영구 제외되던 버그 방어)
    if (!schedule || Object.keys(schedule).length === 0) return true;
    // 서버 프로세스 TZ가 UTC여도 KST 기준 요일·시각으로 판정한다(요일/시각 추출 전용).
    // 일일한도 SQL(AT TIME ZONE 'Asia/Seoul')과 기준을 일치시킨다.
    const kst = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
    const dayKey = WEEKDAY_KEYS[kst.getDay()];
    const ranges = schedule[dayKey];
    // 오염된 jsonb(비배열 ranges/엔트리)가 throw 로 그룹 페어링을 중단시키지 않도록 방어
    if (!Array.isArray(ranges) || ranges.length === 0) return false;
    const cur = kst.getHours() * 60 + kst.getMinutes();
    for (const r of ranges) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const [start, end] = r;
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
    if (typeof hm !== 'string') return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h > 23 || min > 59) return null; // 25:00, 19:99 등 비정상 값 무력화
    return h * 60 + min;
  }

  // ─────────────────────────────────────
  // 후보(B)에게 제안 생성 — Match(PENDING_ACCEPT, auto_matched) + acceptance 2개 + offer
  // ─────────────────────────────────────
  private async createOffer(request: MatchRequest, candidate: CandidateRow): Promise<void> {
    // 동시 모드: 일반 매칭요청(isAuto=false)에 자동매칭 후보를 붙인 경우.
    // 후보 먼저/요청자 나중(순차)이 아니라 양쪽에 동시에 같은 시한으로 제안하고,
    // 각자 수락해 둘 다 수락하면 성사한다(acceptMatch bothAccepted). onCandidateAccepted(순차
    // 전환)는 동시 모드에서 no-op 이고, onConfirmed 가 OFFERED 상태에서 요청을 MATCHED 마감한다.
    // 자동매칭끼리(isAuto=true)는 기존 순차(후보 먼저/요청자 최종확인) 유지.
    const simultaneous = !request.isAuto;
    let matchId = '';
    await this.dataSource.transaction(async (manager) => {
      // match_request_id 는 unique 제약 → 한 자동매칭 요청이 후보를 순차로 여러 명
      // 타진하면 중복 위반. 자동매칭은 offer(auto_match_offers)로 요청↔매치를 추적하므로
      // Match.matchRequestId 는 비워둔다(null 은 unique 중복 허용).
      // 인접 핀 매칭: 요청자(request)·후보(candidate) 각자 핀을 따로 기록, 대표 pin_id 는 둘 중 랜덤.
      const requesterPinId = request.pinId ?? null;
      const opponentPinId = candidate.pinId ?? requesterPinId;
      const representativePinId = Math.random() < 0.5 ? requesterPinId : opponentPinId;
      const match = manager.create(Match, {
        matchRequestId: null,
        requesterProfileId: request.sportsProfileId,
        opponentProfileId: candidate.sportsProfileId,
        pinId: representativePinId,
        requesterPinId,
        opponentPinId,
        sportType: request.sportType as any,
        status: 'PENDING_ACCEPT' as any,
        autoMatched: true,
        simultaneous,
      });
      const savedMatch = await manager.save(Match, match);
      matchId = savedMatch.id;

      // 순차: A 는 B 수락 후부터 응답 → 만료 넉넉히(OFFER+CONFIRM), B 는 짧게(OFFER).
      // 동시: 양쪽이 같은 시한(CONFIRM)으로 동시에 응답.
      const aExpiresAt = simultaneous
        ? new Date(Date.now() + AUTO_CONFIRM_TIMEOUT_MS)
        : new Date(Date.now() + AUTO_OFFER_TIMEOUT_MS + AUTO_CONFIRM_TIMEOUT_MS);
      const bExpiresAt = simultaneous
        ? new Date(Date.now() + AUTO_CONFIRM_TIMEOUT_MS)
        : new Date(Date.now() + AUTO_OFFER_TIMEOUT_MS);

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

    // 순차: B 에게만 제안 푸시 (A 는 B 수락 후 onCandidateAccepted 에서).
    // 동시: 양쪽에 동시 제안 푸시 — 각자 수락하면 둘 다 수락 시 바로 성사.
    const requester = await this.userRepo.findOne({
      where: { id: request.requesterId },
      select: { nickname: true } as any,
    });
    if (this.notificationService) {
      // 발송 실패가 아래 타임아웃 잡 등록을 막으면 안 된다 — 잡 없이 OFFERING 으로 남으면
      // 재시도 경로들이 조기 return 하는 좀비 오퍼가 된다 (앱 폴링 getPendingOffer 가 fallback).
      try {
        await this.notificationService.send({
          userId: candidate.userId,
          type: 'AUTO_MATCH_OFFER',
          title: '자동 매칭 제안이 도착했어요!',
          body: simultaneous
            ? `${(requester as any)?.nickname ?? '상대'}님과 매칭할까요? 수락하면 바로 성사됩니다.`
            : `${(requester as any)?.nickname ?? '상대'}님과 매칭할까요? 수락하면 상대가 최종 확인합니다.`,
          data: { matchId, deepLink: `/matches/${matchId}/accept` },
        });
        if (simultaneous) {
          await this.notificationService.send({
            userId: request.requesterId,
            type: 'AUTO_MATCH_OFFER',
            title: '자동 매칭 제안이 도착했어요!',
            body: `${(candidate as any)?.nickname ?? '상대'}님과 매칭할까요? 수락하면 바로 성사됩니다.`,
            data: { matchId, deepLink: `/matches/${matchId}/accept` },
          });
        }
      } catch (err) {
        console.error(`[AutoMatch] 제안 푸시 발송 실패 matchId=${matchId}:`, (err as Error).message);
      }
    }

    // 타임아웃 등록 — 순차: B 응답(OFFER). 동시: 양쪽 미수락 만료(CONFIRM).
    // handleOfferTimeout 은 offer 가 OFFERED 일 때만 매치를 취소(성사 시 affected=0)하므로 안전.
    await this.offerTimeoutQueue.add(
      'offer-timeout',
      { matchId, requestId: request.id, candidateUserId: candidate.userId },
      { delay: simultaneous ? AUTO_CONFIRM_TIMEOUT_MS : AUTO_OFFER_TIMEOUT_MS, jobId: `auto-offer-timeout-${matchId}` },
    );

    // B(후보) 수락 리마인더 — 만료 10분 전에 후보에게 재알림 (아직 OFFERED 일 때만 발송).
    // 남은 시한이 10분 이하(예: staging E2E 단축 env)면 예약하지 않는다.
    const offerReminderDelay =
      (simultaneous ? AUTO_CONFIRM_TIMEOUT_MS : AUTO_OFFER_TIMEOUT_MS) - 10 * 60 * 1000;
    if (offerReminderDelay > 0) {
      await this.offerTimeoutQueue.add(
        'offer-reminder',
        { matchId, candidateUserId: candidate.userId },
        { delay: offerReminderDelay, jobId: `auto-offer-reminder-${matchId}` },
      );
    }
  }

  // ─────────────────────────────────────
  // 후보(B) 미수신 폴링 fallback — B 의 userId 로 OFFERED 상태 offer 조회
  // 소켓/푸시 미전달 시 앱 폴링으로 매칭 수락 화면 진입을 보장한다.
  // ─────────────────────────────────────
  async getPendingOffer(userId: string): Promise<string | null> {
    // 해당 유저의 모든 활성 스포츠 프로필 id 수집
    const profiles = await this.sportsProfileRepo.find({
      where: { userId, isActive: true },
      select: ['id'],
    });
    if (profiles.length === 0) return null;

    const profileIds = profiles.map((p) => p.id);
    const offers = await this.offerRepo.find({
      where: profileIds.map((pid) => ({
        candidateProfileId: pid,
        status: AutoMatchOfferStatus.OFFERED,
      })) as any,
      order: { offeredAt: 'DESC' },
    });
    // OFFERED offer 중 연결된 match 가 살아있고(PENDING_ACCEPT) 본인이 당사자인 것만 반환한다.
    // (타임아웃 미처리/EC2 중단 등으로 OFFERED 가 잔재하거나 match 가 CANCELLED 된 죽은 offer 를
    //  그대로 주면 클라가 남의/만료 match 의 accept 로 이동해 403 이 난다 — 이를 방어.)
    for (const offer of offers) {
      if (!offer.matchId) continue;
      const match = await this.matchRepo.findOne({ where: { id: offer.matchId } });
      if (!match || (match.status as unknown as string) !== 'PENDING_ACCEPT') continue;
      if (!profileIds.includes(match.requesterProfileId) && !profileIds.includes(match.opponentProfileId)) continue;
      return offer.matchId;
    }
    return null;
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

    // 동시 모드(일반 요청 기반): 후보 먼저/요청자 나중으로 넘기지 않는다.
    // 양쪽이 동시에 제안받아 각자 독립 수락하고, 둘 다 수락하면 acceptMatch 가 바로 성사시킨다.
    const reqForMode = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });
    if (reqForMode && !reqForMode.isAuto) return;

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

    // A 최종확인 리마인더 — 중간+종료직전. 일반 매칭 리마인더와 동일한 안내.
    // 라벨("N분 남음")은 예약 시점의 남은시간에서 계산 — TIMEOUT 변경 시 자동 반영.
    const confirmHalfwayDelay = Math.floor(AUTO_CONFIRM_TIMEOUT_MS / 2);
    const confirmNearEndDelay = Math.floor(AUTO_CONFIRM_TIMEOUT_MS * 0.9);
    const confirmReminders = [
      { delay: confirmHalfwayDelay, label: `${Math.round((AUTO_CONFIRM_TIMEOUT_MS - confirmHalfwayDelay) / 60000)}분` },
      { delay: confirmNearEndDelay, label: `${Math.round((AUTO_CONFIRM_TIMEOUT_MS - confirmNearEndDelay) / 60000)}분` },
    ];
    for (const { delay, label } of confirmReminders) {
      await this.confirmTimeoutQueue.add(
        'confirm-reminder',
        { matchId, reminderLabel: label } as any,
        { delay, jobId: `auto-confirm-reminder-${matchId}-${label}` },
      );
    }

    const request = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });

    // A 최종확인 단계 진입 → A 의 acceptance 만료를 "지금부터 AUTO_CONFIRM_TIMEOUT_MS" 로 재설정.
    // 오퍼 생성 시 aExpiresAt 을 OFFER+CONFIRM 합으로 박아두는데(773행), B 수락 후에도 갱신하지
    // 않으면 A 수락화면 카운트다운(myAcceptance.expiresAt 기반)이 합산값으로 길게 표시되어
    // 실제 confirm-timeout 잡 마감(B 수락 시점 + CONFIRM)과 어긋난다. 표시·실제 마감을 일치시킨다.
    if (request) {
      await this.matchAcceptanceRepo.update(
        { matchId, userId: request.requesterId },
        { expiresAt: new Date(Date.now() + AUTO_CONFIRM_TIMEOUT_MS) },
      );
    }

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
    // 순차: B_ACCEPTED(A 최종확인) 후 호출. 동시: OFFERED 상태에서 양쪽 수락 완료 후 호출.
    const offer = await this.offerRepo.findOne({ where: { matchId } });
    if (
      !offer ||
      (offer.status !== AutoMatchOfferStatus.B_ACCEPTED &&
        offer.status !== AutoMatchOfferStatus.OFFERED)
    ) {
      return;
    }
    await this.offerRepo.update(offer.id, { status: AutoMatchOfferStatus.A_CONFIRMED });
    // EXPIRED/CANCELLED 된 요청을 되살려 유령 성사하지 않도록 WAITING 일 때만 MATCHED 로 마감.
    // (동시 모드 만료 후 좀비 Match 가 늦게 수락되는 케이스 방어)
    const upd = await this.matchRequestRepo.update(
      { id: offer.requestId, status: MatchRequestStatus.WAITING },
      { status: MatchRequestStatus.MATCHED, autoState: AutoMatchState.MATCHED },
    );
    if ((upd.affected ?? 0) === 0) {
      console.warn(`[AutoMatch] onConfirmed: 요청이 WAITING 아님 — 성사 마감 skip (matchId=${matchId})`);
      return;
    }

    // D6: 성사된 양쪽 유저가 다른 종목/핀으로 동시에 받았던 진행중 offer 를 철회한다.
    // 여러 조합을 켠 유저가 동시에 여러 제안을 받아도, 하나 성사되면 나머지를 무효화해
    // 유저당 진행 1건(D7)을 지킨다. docs/sport-hotspot-automatch-plan.md §5.4.
    const confirmed = await this.matchRepo.findOne({ where: { id: matchId } });
    if (confirmed) {
      const parties = await this.dataSource.query<Array<{ userId: string }>>(
        `SELECT DISTINCT user_id AS "userId" FROM sports_profiles WHERE id = ANY($1::uuid[])`,
        [[confirmed.requesterProfileId, confirmed.opponentProfileId]],
      );
      for (const { userId } of parties) {
        await this.voidOtherInFlightOffers(userId, matchId).catch((e) =>
          console.error('[AutoMatch] voidOtherInFlightOffers failed:', e?.message ?? e),
        );
      }
    }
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
      // 동시 모드: 요청자(A)가 거절했으면 원본 일반요청을 종결한다(WAITING 으로 남아 즉시 재매칭되는
      // 좀비/이중매칭 방지). 후보(B) 거절·타임아웃이면 autoState 만 비우고 다음 후보를 재타진.
      if (reason === AutoMatchOfferStatus.A_REJECTED) {
        await this.matchRequestRepo.update(request.id, {
          status: MatchRequestStatus.CANCELLED,
          autoState: null as any,
        });
        return;
      }
      await this.matchRequestRepo.update(request.id, { autoState: null as any });
      await this.offerWaitingRequestToCandidate(request.id);
      return;
    }

    // 백그라운드 페어(자동매칭)는 1회성 — 거절/타임아웃 시 다음 후보를 찾지 않고 종료한다.
    // 두 사람은 다음 페어링 사이클에서 다시 대기 풀에 들어가며, 방금 거절한 쌍은
    // auto_match_offers 기록으로 7일간(PAIR_COOLDOWN_DAYS) 다시 묶이지 않는다.
    await this.matchRequestRepo.update(request.id, {
      status: MatchRequestStatus.EXPIRED,
      autoState: AutoMatchState.EXPIRED,
    });
  }

  // ─────────────────────────────────────
  // A 최종확인 리마인더 (confirm-reminder 잡 → 워커가 호출)
  // offer 가 아직 B_ACCEPTED(A 미확인) 일 때만 발송
  // ─────────────────────────────────────
  async handleConfirmReminder(matchId: string, label: string): Promise<void> {
    const offer = await this.offerRepo.findOne({
      where: { matchId, status: AutoMatchOfferStatus.B_ACCEPTED },
    });
    if (!offer) return; // 이미 A 확인/취소됨
    const request = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });
    if (request && this.notificationService) {
      await this.notificationService.send({
        userId: request.requesterId,
        type: 'MATCH_ACCEPT_REMINDER',
        title: `매칭 최종확인 ${label} 남음`,
        body: '지금 확인하지 않으면 매칭이 취소됩니다.',
        data: { matchId, deepLink: `/matches/${matchId}/accept` },
      });
    }
  }

  // ─────────────────────────────────────
  // B(후보) 수락 리마인더 (offer-reminder 잡 → 워커가 호출)
  // offer 가 아직 OFFERED(B 미응답) 일 때만 발송
  // ─────────────────────────────────────
  async handleOfferReminder(matchId: string, candidateUserId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({
      where: { matchId, status: AutoMatchOfferStatus.OFFERED },
    });
    if (!offer) return; // 순차: 이미 B_ACCEPTED/거절/취소로 전이됨
    // 동시 모드는 B 가 먼저 수락해도 offer 가 OFFERED 로 남아 A 확인을 기다리므로,
    // 후보(B) 개인의 acceptance 응답 여부까지 확인해 이미 응답한 B 에겐 보내지 않는다.
    const bAcceptance = await this.matchAcceptanceRepo.findOne({
      where: { matchId, userId: candidateUserId },
    });
    if (!bAcceptance || bAcceptance.accepted !== null) return;
    if (this.notificationService) {
      await this.notificationService.send({
        userId: candidateUserId,
        type: 'MATCH_ACCEPT_REMINDER',
        title: '수락 대기 중인 매칭이 곧 만료돼요',
        body: '지금 수락하지 않으면 매칭이 취소됩니다.',
        data: { matchId, deepLink: `/matches/${matchId}/accept` },
      });
    }
  }

  // ─────────────────────────────────────
  // B 응답 타임아웃 처리 (타임아웃 워커가 호출)
  // ─────────────────────────────────────
  async handleOfferTimeout(matchId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({ where: { matchId } });
    if (!offer || offer.status !== AutoMatchOfferStatus.OFFERED) return; // 이미 응답함

    // 순차 vs 동시 모드 판정 — acceptance 재확인 가드는 순차 모드에만 적용한다.
    // 순차(isAuto=true): B 수락 트랜잭션은 acceptance 만 쓰고 offer 의 OFFERED→B_ACCEPTED 전이는
    //   커밋 이후(onCandidateAccepted)라, 단순 조건부 UPDATE 는 기한 직전의 유효 수락을 덮어 취소할 수
    //   있다 → matches FOR UPDATE 후 후보 수락 여부를 재확인해 B_ACCEPTED 될 케이스를 보호.
    // 동시(isAuto=false, 일반요청+자동후보): 양쪽이 독립 수락하고 둘 다 수락하면 acceptMatch 가 즉시
    //   CHAT 으로 성사시킨다(→ 아래 rows.length===0 에 걸림). 여기 PENDING_ACCEPT 로 남았다는 건
    //   최소 한쪽(요청자 A) 미수락이라는 뜻이므로, B 수락 여부와 무관하게 무조건 취소해야 한다.
    //   (재확인 가드를 동시 모드에도 적용하면 B수락+A무응답 매치가 영구 좀비가 됨)
    const reqForMode = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });
    const isSequential = reqForMode?.isAuto === true;

    const cancelled = await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query(
        `SELECT id FROM matches WHERE id = $1::uuid AND status = 'PENDING_ACCEPT' FOR UPDATE`,
        [matchId],
      );
      if (rows.length === 0) return false; // 이미 성사(CHAT)/취소
      if (isSequential) {
        const accepted = await manager.query(
          `SELECT 1 FROM match_acceptances ma
           JOIN sports_profiles sp ON sp.id = $2::uuid
           WHERE ma.match_id = $1::uuid AND ma.user_id = sp.user_id AND ma.accepted = true
           LIMIT 1`,
          [matchId, offer.candidateProfileId],
        );
        if (accepted.length > 0) return false; // B 가 기한 직전 수락 — 취소하지 않는다(onCandidateAccepted 가 진행)
      }
      await manager.query(`UPDATE matches SET status = 'CANCELLED' WHERE id = $1::uuid`, [matchId]);
      return true;
    });
    if (!cancelled) return;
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

    // 요청자 미확인 → 취소(PENDING_ACCEPT 조건부). affected=0 이면 A 가 막 최종수락해 CHAT 성사된
    // 레이스 → onOfferDeclined·취소알림 모두 skip(Match=CHAT인데 offer=A_REJECTED 불일치 방지).
    const res = await this.matchRepo.update(
      { id: matchId, status: 'PENDING_ACCEPT' as any },
      { status: 'CANCELLED' as any },
    );
    if ((res.affected ?? 0) === 0) return;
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
    // 미확인한 요청자(A)에게도 만료 안내 — 앱 재진입 전까지 인지 못 하던 문제 보완
    const reqForNotify = await this.matchRequestRepo.findOne({ where: { id: offer.requestId } });
    if (reqForNotify && this.notificationService) {
      await this.notificationService.send({
        userId: reqForNotify.requesterId,
        type: 'MATCH_CANCELLED',
        title: '매칭이 취소되었어요',
        body: '확인 시간이 지나 매칭이 취소되었습니다. 다시 시도해 주세요.',
        data: { deepLink: '/home' },
      });
    }
  }

  // 진행 중인 offer(OFFERED/B_ACCEPTED)와 그 Match(PENDING_ACCEPT)를 함께 종결한다.
  // 취소/만료 시 살아있는 Match 가 B 수락→A 확인으로 부활(오성사)하거나 B 가 헛걸음하는 것을 막는다.
  private async voidInFlightMatch(requestId: string): Promise<void> {
    const offer = await this.offerRepo.findOne({ where: { requestId } });
    if (!offer || !offer.matchId) return;
    if (
      offer.status !== AutoMatchOfferStatus.OFFERED &&
      offer.status !== AutoMatchOfferStatus.B_ACCEPTED
    ) {
      return;
    }
    const res = await this.matchRepo.update(
      { id: offer.matchId, status: 'PENDING_ACCEPT' as any },
      { status: 'CANCELLED' as any },
    );
    // Match 가 PENDING_ACCEPT 였을 때만 acceptance/offer 종결 — 이미 성사(CHAT)된 매치의
    // acceptance 를 false 로 덮지 않는다(Match 조건부와 비대칭 제거).
    if ((res.affected ?? 0) === 0) return;
    await this.matchAcceptanceRepo.update(
      { matchId: offer.matchId },
      { accepted: false, respondedAt: new Date() } as any,
    );
    await this.offerRepo.update(offer.id, {
      status: AutoMatchOfferStatus.A_REJECTED,
      respondedAt: new Date(),
    });
  }

  // D6: userId 가 방금 다른 매치(exceptMatchId)로 성사됐을 때, 그가 당사자인 다른 진행중
  // 자동매칭 offer(OFFERED/B_ACCEPTED) + Match(PENDING_ACCEPT)를 철회한다.
  // 여러 종목 동시 제안 중 하나 수락 시 나머지를 자동 취소 → 유저당 1건 보장.
  private async voidOtherInFlightOffers(userId: string, exceptMatchId: string): Promise<void> {
    const rows = await this.dataSource.query<
      Array<{ offerId: string; matchId: string; requestId: string }>
    >(
      `SELECT o.id AS "offerId", o.match_id AS "matchId", o.request_id AS "requestId"
       FROM auto_match_offers o
       JOIN matches m ON m.id = o.match_id
       JOIN sports_profiles sp
         ON (sp.id = m.requester_profile_id OR sp.id = m.opponent_profile_id)
       WHERE sp.user_id = $1::uuid
         AND o.match_id != $2::uuid
         AND o.status IN ('OFFERED', 'B_ACCEPTED')
         AND m.status = 'PENDING_ACCEPT'`,
      [userId, exceptMatchId],
    );
    for (const row of rows) {
      // Match 취소(PENDING_ACCEPT 조건부) — 이미 성사(CHAT)된 매치는 건드리지 않는다.
      const res = await this.matchRepo.update(
        { id: row.matchId, status: 'PENDING_ACCEPT' as any },
        { status: 'CANCELLED' as any },
      );
      if ((res.affected ?? 0) === 0) continue;
      await this.matchAcceptanceRepo.update(
        { matchId: row.matchId },
        { accepted: false, respondedAt: new Date() } as any,
      );
      await this.offerRepo.update(row.offerId, {
        status: AutoMatchOfferStatus.VOIDED,
        respondedAt: new Date(),
      });
      // 1회성 자동매칭 요청 종결 (WAITING 일 때만)
      await this.matchRequestRepo.update(
        { id: row.requestId, status: MatchRequestStatus.WAITING },
        { status: MatchRequestStatus.CANCELLED, autoState: AutoMatchState.EXPIRED },
      );
      // 무효화된 제안의 상대(헛걸음한 쪽)에게 취소 안내
      const others = await this.dataSource.query<Array<{ userId: string }>>(
        `SELECT DISTINCT sp.user_id AS "userId"
         FROM matches m
         JOIN sports_profiles sp
           ON (sp.id = m.requester_profile_id OR sp.id = m.opponent_profile_id)
         WHERE m.id = $1::uuid AND sp.user_id != $2::uuid`,
        [row.matchId, userId],
      );
      for (const o of others) {
        if (this.notificationService) {
          await this.notificationService.send({
            userId: o.userId,
            type: 'MATCH_CANCELLED',
            title: '매칭이 취소되었어요',
            body: '상대가 다른 매칭을 먼저 성사시켜 이 제안은 취소되었습니다.',
            data: { deepLink: '/home' },
          });
        }
      }
    }
  }

  // ─────────────────────────────────────
  // 요청 만료 — 후보 소진 또는 TTL 경과
  // ─────────────────────────────────────
  async expireRequest(requestId: string): Promise<void> {
    const request = await this.matchRequestRepo.findOne({ where: { id: requestId } });
    if (!request || request.status !== MatchRequestStatus.WAITING) return;

    // 진행 중인 Match/offer/acceptance 동반 종결
    await this.voidInFlightMatch(requestId);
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

  // ─────────────────────────────────────
  // 자동매칭 구독 대상 CRUD (auto_match_targets)
  // docs/sport-hotspot-automatch-plan.md §5.3·7.3 — 핀 ≤3 × 종목 ≤3
  // ─────────────────────────────────────
  static readonly MAX_PINS = 3;
  static readonly MAX_SPORTS = 3;

  /** 내 자동매칭 구독 조회 → { enabled(마스터 on/off), pins, sports } */
  async getTargets(
    userId: string,
  ): Promise<{ enabled: boolean; pins: string[]; sports: string[] }> {
    const ns = await this.dataSource.query<Array<{ enabled: boolean }>>(
      `SELECT auto_match_enabled AS enabled FROM notification_settings WHERE user_id = $1::uuid`,
      [userId],
    );
    const rows = await this.dataSource.query<Array<{ pinId: string; sportType: string }>>(
      `SELECT pin_id AS "pinId", sport_type::text AS "sportType"
       FROM auto_match_targets WHERE user_id = $1::uuid`,
      [userId],
    );
    return {
      enabled: ns[0]?.enabled ?? false,
      pins: [...new Set(rows.map((r) => r.pinId))],
      sports: [...new Set(rows.map((r) => r.sportType))],
    };
  }

  /**
   * 핀 집합 × 종목 집합을 곱집합으로 전개해 구독을 통째로 교체 저장.
   * 핀 ≤3·종목 ≤3 으로 제한하고, 알 수 없는 종목은 버린다. 저장 후 이 유저를 후보로 삼을 수
   * 있는 대기 요청을 재타진한다.
   */
  async setTargets(
    userId: string,
    pins: string[],
    sports: string[],
  ): Promise<{ pins: string[]; sports: string[] }> {
    const validSports = new Set<string>(Object.values(SportType));
    const uniquePins = [...new Set(pins)].slice(0, AutoMatchService.MAX_PINS);
    const uniqueSports = [...new Set(sports)]
      .filter((s) => validSports.has(s))
      .slice(0, AutoMatchService.MAX_SPORTS);

    await this.dataSource.transaction(async (manager) => {
      await manager.query(`DELETE FROM auto_match_targets WHERE user_id = $1::uuid`, [userId]);
      for (const pinId of uniquePins) {
        for (const sportType of uniqueSports) {
          await manager.query(
            `INSERT INTO auto_match_targets (user_id, pin_id, sport_type)
             VALUES ($1::uuid, $2::uuid, $3::"SportType")
             ON CONFLICT (user_id, pin_id, sport_type) DO NOTHING`,
            [userId, pinId, sportType],
          );
        }
      }
    });

    // 구독을 새로/넓혔으면, 이 유저를 후보로 쓸 수 있는 대기 요청을 즉시 재타진.
    if (uniquePins.length > 0 && uniqueSports.length > 0) {
      await this.onCandidateBecameAvailable(userId).catch((e) =>
        console.error('[AutoMatch] setTargets re-offer failed:', e?.message ?? e),
      );
    }
    return { pins: uniquePins, sports: uniqueSports };
  }

  /**
   * 자동매칭(마스터)을 켰는데 구독이 0건이면 홈그라운드(favorite_pin)+선호종목으로 기본 구독 1건을 만든다.
   * 구앱/구 설정화면/즉시앱처럼 auto_match_enabled 만 켜는 경로의 하위호환 — enabled=true & targets=0 으로
   * 조용히 매칭에서 누락되는 것을 방지한다.
   */
  async ensureDefaultTarget(userId: string): Promise<void> {
    const existing = await this.dataSource.query(
      `SELECT 1 FROM auto_match_targets WHERE user_id = $1::uuid LIMIT 1`,
      [userId],
    );
    if (existing.length > 0) return;
    await this.dataSource.query(
      `INSERT INTO auto_match_targets (user_id, pin_id, sport_type)
       SELECT u.id, u.favorite_pin_id, u.preferred_sport_type::"SportType"
       FROM users u
       WHERE u.id = $1::uuid
         AND u.favorite_pin_id IS NOT NULL
         AND u.preferred_sport_type IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM sports_profiles sp
           WHERE sp.user_id = u.id
             AND sp.sport_type::text = u.preferred_sport_type AND sp.is_active = true
         )
       ON CONFLICT (user_id, pin_id, sport_type) DO NOTHING`,
      [userId],
    );
  }
}
