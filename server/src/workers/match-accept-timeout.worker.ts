import { Worker, Queue, Job } from 'bullmq';
import { AppDataSource } from '../config/database.js';
import { redis, bullmqRedis } from '../config/redis.js';
import type { MatchAcceptTimeoutJobData, NotificationPayload } from '../shared/types/index.js';
import {
  Match,
  MatchRequest,
  MatchAcceptance,
  SportsProfile,
  ScoreHistory,
} from '../entities/index.js';
import { MatchRequestStatus, ScoreChangeType } from '../entities/index.js';
import { NotificationService } from '../modules/notifications/notification.service.js';

// ─────────────────────────────────────
// 매칭 수락 타임아웃 Worker
// ─────────────────────────────────────
//
// 역할:
//   1. accept-timeout: 30분 내 미응답 처리 (수락 시간 만료)
//   2. delayed-match: 점수 차이가 50~150 또는 150+ 인 경우 3분/5분 대기 후 매칭 성사

// 수락 타임아웃 — 기본 60분. staging E2E 에서만 짧게 (ACCEPT_TIMEOUT_MS env)
const ACCEPT_TIMEOUT_MS = parseInt(
  process.env.ACCEPT_TIMEOUT_MS ?? `${60 * 60 * 1000}`,
  10,
);
const ACCEPT_REMINDER_HALFWAY_MS = Math.floor(ACCEPT_TIMEOUT_MS / 2);
const ACCEPT_REMINDER_NEAR_END_MS = Math.floor(ACCEPT_TIMEOUT_MS * 0.9);
// 리마인더 라벨("N분 남음")은 예약 시점의 남은시간에서 계산 — TIMEOUT 변경 시 자동 반영.
const ACCEPT_REMINDER_HALFWAY_LABEL = `${Math.round((ACCEPT_TIMEOUT_MS - ACCEPT_REMINDER_HALFWAY_MS) / 60000)}분`;
const ACCEPT_REMINDER_NEAR_END_LABEL = `${Math.round((ACCEPT_TIMEOUT_MS - ACCEPT_REMINDER_NEAR_END_MS) / 60000)}분`;

export const matchAcceptTimeoutQueue = new Queue<MatchAcceptTimeoutJobData>(
  'match-accept-timeout',
  {
    connection: bullmqRedis,
    // 핸들러 일시 오류(DB deadlock/커넥션 부족/워커 재시작)로 잡이 fail→유실되어 Match 가
    // PENDING_ACCEPT 좀비로 고착되는 것을 방어 — auto-match 큐와 동일 옵션.
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential' as const, delay: 30000 },
      removeOnComplete: 100,
      removeOnFail: 50,
    },
  },
);

// 리마인더를 워커가 직접 영속 발송(DB+FCM)하기 위한 NotificationService — io 없음(워커)
let notificationService: NotificationService | null = null;
function getNotificationService(): NotificationService {
  if (!notificationService) {
    const pushQueue = new Queue('send-push', { connection: bullmqRedis });
    notificationService = new NotificationService(null, redis, pushQueue);
  }
  return notificationService;
}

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

export const matchAcceptTimeoutWorker = new Worker<MatchAcceptTimeoutJobData>(
  'match-accept-timeout',
  async (job: Job<MatchAcceptTimeoutJobData>) => {
    const { matchId, requesterUserId, opponentUserId, requesterRequestId, opponentRequestId } =
      job.data;

    // ──────────────────────────────────
    // [accept-reminder] 수락 리마인더 알림 처리
    // ──────────────────────────────────
    if (job.name === 'accept-reminder') {
      const { reminderUserId, reminderLabel } = job.data as any;
      await handleAcceptReminder(matchId, reminderUserId, reminderLabel);
      return;
    }

    // ──────────────────────────────────
    // [delayed-match] 지연 매칭 처리
    // ──────────────────────────────────
    if (job.name === 'delayed-match') {
      await handleDelayedMatch(
        requesterRequestId,
        requesterUserId,
        opponentUserId,
        opponentRequestId,
      );
      return;
    }

    // ──────────────────────────────────
    // [accept-timeout] 30분 수락 타임아웃 처리
    // ──────────────────────────────────
    if (job.name === 'accept-timeout') {
      await handleAcceptTimeout(
        matchId,
        requesterUserId,
        opponentUserId,
        requesterRequestId,
        opponentRequestId,
      );
      return;
    }
  },
  { connection: bullmqRedis, concurrency: 5 },
);

// ─────────────────────────────────────
// 수락 리마인더 처리 (accept-reminder)
// ─────────────────────────────────────

async function handleAcceptReminder(
  matchId: string,
  userId: string,
  label: string,
): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const matchRepo = AppDataSource.getRepository(Match);

  // 매칭이 아직 PENDING_ACCEPT 상태인지 확인 — 이미 수락/취소된 경우 스킵
  const match = await matchRepo.findOne({ where: { id: matchId } });
  if (!match || (match.status as string) !== 'PENDING_ACCEPT') {
    console.info(
      `[AcceptReminder] Skipping reminder (${label}) — match not in PENDING_ACCEPT: ${matchId}`,
    );
    return;
  }

  // 이 유저가 이미 응답했으면 스킵 — 한쪽 수락 후 +5분 연장된 경우 수락자에겐 리마인더 안 보냄
  const acceptance = await AppDataSource.getRepository(MatchAcceptance).findOne({
    where: { matchId, userId },
  });
  if (!acceptance || acceptance.accepted !== null) {
    console.info(
      `[AcceptReminder] Skipping reminder (${label}) — user already responded: ${matchId}/${userId}`,
    );
    return;
  }

  // 워커가 직접 영속 발송(DB 저장 + FCM) — pub/sub 구독자(match-api) 재시작 시 유실 방지
  await getNotificationService().send({
    userId,
    type: 'MATCH_ACCEPT_REMINDER',
    title: `매칭 수락 ${label} 남음`,
    body: '지금 수락하지 않으면 매칭이 취소됩니다.',
    data: { matchId, deepLink: `/matches/${matchId}/accept` },
  });

  console.info(`[AcceptReminder] Sent reminder (${label}) to user ${userId} for match ${matchId}`);
}

// ─────────────────────────────────────
// 지연 매칭 처리 (delayed-match)
// ─────────────────────────────────────

async function handleDelayedMatch(
  requesterRequestId: string,
  requesterUserId: string,
  opponentUserId: string,
  opponentRequestId: string,
): Promise<void> {
  const matchRequestRepo = AppDataSource.getRepository(MatchRequest);
  const sportsProfileRepo = AppDataSource.getRepository(SportsProfile);
  const matchRepo = AppDataSource.getRepository(Match);
  const matchAcceptanceRepo = AppDataSource.getRepository(MatchAcceptance);

  // 양측 매칭 요청이 아직 WAITING인지 확인
  const [requesterReq, opponentReq] = await Promise.all([
    matchRequestRepo.findOne({ where: { id: requesterRequestId } }),
    matchRequestRepo.findOne({ where: { id: opponentRequestId } }),
  ]);

  if (!requesterReq || requesterReq.status !== MatchRequestStatus.WAITING) {
    console.info(
      `[DelayedMatch] Requester request no longer WAITING: ${requesterRequestId}`,
    );
    return;
  }

  if (!opponentReq || opponentReq.status !== MatchRequestStatus.WAITING) {
    console.info(
      `[DelayedMatch] Opponent request no longer WAITING: ${opponentRequestId}`,
    );
    return;
  }

  // 상대 스포츠 프로필 정보 조회
  const opponentProfile = await sportsProfileRepo.findOne({
    where: {
      userId: opponentUserId,
      sportType: requesterReq.sportType,
      isActive: true,
    },
    relations: { user: true },
  });

  if (!opponentProfile) {
    console.info(`[DelayedMatch] Opponent profile not found: ${opponentUserId}`);
    return;
  }

  const requesterProfile = await sportsProfileRepo.findOne({
    where: {
      userId: requesterUserId,
      sportType: requesterReq.sportType,
      isActive: true,
    },
    relations: { user: true },
  });

  if (!requesterProfile) {
    console.info(`[DelayedMatch] Requester profile not found: ${requesterUserId}`);
    return;
  }

  const expiresAt = new Date(Date.now() + ACCEPT_TIMEOUT_MS);

  // 커밋 후 발송할 알림 — 트랜잭션 안에서 send 하면 실패 시 매치 생성 전체가 롤백되고,
  // 커밋 전에 나간 푸시는 롤백 시 유령 푸시가 된다 ("커밋 후 발송" 원칙, matching.service 참조).
  const pendingNotifs: NotificationPayload[] = [];
  await AppDataSource.transaction(async (manager) => {
    // 동시 생성 더블부킹 방지: 양측 요청을 락하고 둘 다 WAITING 인지 재확인한다.
    // (트랜잭션 밖 사전확인만으로는 워커끼리/즉시매칭과 경쟁 시 같은 페어로 2매치가 날 수 있음)
    const lockedReqs = await manager
      .createQueryBuilder(MatchRequest, 'mr')
      .setLock('pessimistic_write')
      .where('mr.id IN (:...ids)', { ids: [requesterRequestId, opponentRequestId] })
      .getMany();
    if (lockedReqs.length !== 2 || lockedReqs.some((r) => r.status !== MatchRequestStatus.WAITING)) {
      console.info('[DelayedMatch] 락 후 한쪽이 WAITING 아님 — 생성 중단');
      return;
    }

    // 매칭 생성 (PENDING_ACCEPT)
    const match = manager.create(Match, {
      matchRequestId: requesterRequestId,
      requesterProfileId: requesterProfile.id,
      opponentProfileId: opponentProfile.id,
      sportType: requesterReq.sportType as any,
      status: 'PENDING_ACCEPT' as any,
    });
    const savedMatch = await manager.save(Match, match);

    // MatchAcceptance 레코드 2개 생성
    await manager.save(MatchAcceptance, [
      manager.create(MatchAcceptance, {
        matchId: savedMatch.id,
        userId: requesterUserId,
        accepted: null,
        expiresAt,
      }),
      manager.create(MatchAcceptance, {
        matchId: savedMatch.id,
        userId: opponentUserId,
        accepted: null,
        expiresAt,
      }),
    ]);

    // 양측 매칭 요청 상태를 MATCHED로
    await manager
      .createQueryBuilder()
      .update(MatchRequest)
      .set({ status: MatchRequestStatus.MATCHED })
      .where('id IN (:...ids)', { ids: [requesterRequestId, opponentRequestId] })
      .execute();

    // 60분 타임아웃 job 등록
    await matchAcceptTimeoutQueue.add(
      'accept-timeout',
      {
        matchId: savedMatch.id,
        requesterUserId,
        opponentUserId,
        requesterRequestId,
        opponentRequestId,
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
      for (const userId of [requesterUserId, opponentUserId]) {
        await matchAcceptTimeoutQueue.add(
          'accept-reminder',
          {
            matchId: savedMatch.id,
            requesterUserId,
            opponentUserId,
            requesterRequestId,
            opponentRequestId,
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

    // 알림 발송
    const requesterAge = (requesterProfile.user as any)?.birthDate
      ? calculateAge(new Date((requesterProfile.user as any).birthDate))
      : null;
    const opponentAge = (opponentProfile.user as any)?.birthDate
      ? calculateAge(new Date((opponentProfile.user as any).birthDate))
      : null;

    // 양쪽 "수락하세요" 알림 — NotificationService 로 직접 영속(DB+FCM). pub/sub 은 비영속이라
    // match-api 재시작 중 publish 시 유실되어 두 사람이 MATCHED 로 묶인 채 방치되다 -5점까지 받는다.
    pendingNotifs.push(
      {
        userId: requesterUserId,
        type: 'MATCH_PENDING_ACCEPT',
        title: '매칭 상대를 찾았습니다!',
        body: `상대: ${(opponentProfile.user as any).nickname}. 수락하시겠습니까?`,
        data: {
          matchId: savedMatch.id,
          opponentNickname: (opponentProfile.user as any).nickname,
          deepLink: `/matches/${savedMatch.id}/accept`,
        },
      },
      {
        userId: opponentUserId,
        type: 'MATCH_PENDING_ACCEPT',
        title: '매칭 상대를 찾았습니다!',
        body: `상대: ${(requesterProfile.user as any).nickname}. 수락하시겠습니까?`,
        data: {
          matchId: savedMatch.id,
          opponentNickname: (requesterProfile.user as any).nickname,
          deepLink: `/matches/${savedMatch.id}/accept`,
        },
      },
    );
  });

  // 커밋 후 발송 — 실패해도 매치는 이미 생성됨 (타임아웃/리마인더 잡도 등록 완료)
  for (const p of pendingNotifs) {
    try {
      await getNotificationService().send(p);
    } catch (err) {
      console.error(`[DelayedMatch] 알림 발송 실패 user=${p.userId}:`, (err as Error).message);
    }
  }

  console.info(
    `[DelayedMatch] Match created: requester=${requesterUserId}, opponent=${opponentUserId}`,
  );
}

// ─────────────────────────────────────
// 수락 타임아웃 처리 (accept-timeout)
// ─────────────────────────────────────

async function handleAcceptTimeout(
  matchId: string,
  requesterUserId: string,
  opponentUserId: string,
  requesterRequestId: string,
  opponentRequestId: string,
): Promise<void> {
  const matchRepo = AppDataSource.getRepository(Match);
  const matchRequestRepo = AppDataSource.getRepository(MatchRequest);
  const matchAcceptanceRepo = AppDataSource.getRepository(MatchAcceptance);

  // 매칭이 아직 PENDING_ACCEPT인지 확인
  const match = await matchRepo.findOne({
    where: { id: matchId },
  });

  if (!match || (match.status as string) !== 'PENDING_ACCEPT') {
    console.info(`[AcceptTimeout] Match is not in PENDING_ACCEPT state: ${matchId}`);
    return;
  }

  // acceptances 별도 조회 (Match 엔티티에 relation 없음)
  const acceptances = await matchAcceptanceRepo.find({
    where: { matchId },
  });

  // expiresAt이 지난 MatchAcceptance 중 accepted=null인 것 찾기
  const now = new Date();
  const expiredPendingAcceptances = acceptances.filter(
    (a: any) => a.accepted === null && a.expiresAt <= now,
  );

  if (expiredPendingAcceptances.length === 0) {
    console.info(`[AcceptTimeout] No expired pending acceptances for match: ${matchId}`);
    return;
  }

  // 미응답자가 있고, 수락한 사람이 있는 경우에만 패널티 적용
  // (양측 모두 미응답이면 패널티 없음)
  const acceptedAcceptances = acceptances.filter((a: any) => a.accepted === true);
  const hasPenalty = expiredPendingAcceptances.length > 0 && acceptedAcceptances.length > 0;

  let alreadyResolved = false;
  // 커밋 후 발송할 알림 — 트랜잭션 안에서 send 하면 실패 시 패널티/요청복구가 통째로 롤백되고,
  // 커밋 전에 나간 푸시는 롤백 시 유령 푸시가 된다 ("커밋 후 발송" 원칙).
  const pendingNotifs: NotificationPayload[] = [];
  await AppDataSource.transaction(async (manager) => {
    // PENDING_ACCEPT 일 때만 CANCEL(조건부). affected===0이면 그 사이 양측수락으로 CHAT 성사된(또는
    // 이미 취소된) 매치 → 패널티·요청복구·알림을 모두 건너뛴다(성사 매치 강제취소·오패널티 방지).
    const res = await manager.update(
      Match,
      { id: matchId, status: 'PENDING_ACCEPT' as any },
      { status: 'CANCELLED' as any },
    );
    if ((res.affected ?? 0) === 0) {
      alreadyResolved = true;
      return;
    }

    for (const acc of expiredPendingAcceptances) {
      // MatchAcceptance 레코드에 만료 기록
      await manager.update(MatchAcceptance, acc.id, { respondedAt: now });

      // 미응답 유저의 matchRequest를 WAITING으로 복구
      const pendingMatchRequest = await manager
        .createQueryBuilder(MatchRequest, 'mr')
        .leftJoin('mr.sportsProfile', 'sp')
        .where('sp.userId = :userId AND mr.status = :status', {
          userId: acc.userId,
          status: MatchRequestStatus.MATCHED,
        })
        .orderBy('mr.updatedAt', 'DESC')
        .getOne();

      if (pendingMatchRequest) {
        // 수락하지 않은 쪽은 매칭 요청을 취소 처리 — 대기열로 되돌리지 않는다.
        // (수락한 쪽만 아래에서 WAITING 으로 복구되어 다시 매칭을 기다린다)
        await manager.update(MatchRequest, pendingMatchRequest.id, {
          status: MatchRequestStatus.CANCELLED,
        });
      }

      // 미응답자 패널티: 수락한 상대방이 있는 경우에만 -5 displayScore 적용
      // glickoRating은 변경하지 않음 (순수 MMR 보존)
      const PENALTY_POINTS = 5; // 기존 -15에서 1/3로 축소
      if (hasPenalty) {
        const sportType = match.sportType as string;
        const noResponderProfile = await manager
          .createQueryBuilder(SportsProfile, 'sp')
          .where('sp.userId = :userId AND sp.sportType = :sportType AND sp.isActive = true', {
            userId: acc.userId,
            sportType,
          })
          .getOne();

        if (noResponderProfile) {
          const scoreBefore = noResponderProfile.displayScore ?? noResponderProfile.currentScore;
          const newScore = Math.max(100, scoreBefore - PENALTY_POINTS);

          await manager
            .createQueryBuilder()
            .update(SportsProfile)
            .set({
              displayScore: newScore,
              currentScore: newScore,
            })
            .where('id = :id', { id: noResponderProfile.id })
            .execute();

          await manager.save(ScoreHistory, manager.create(ScoreHistory, {
            sportsProfileId: noResponderProfile.id,
            gameId: null,
            changeType: ScoreChangeType.NO_SHOW_PENALTY,
            scoreBefore,
            scoreChange: -PENALTY_POINTS,
            scoreAfter: newScore,
          }));
        }

        // 미응답 유저에게 패널티 알림 — 영속 send(DB+FCM). pub/sub 은 재시작 중 유실.
        pendingNotifs.push({
          userId: acc.userId,
          type: 'MATCH_ACCEPT_TIMEOUT',
          title: '매칭 수락 시간 만료 (패널티)',
          body: `수락 시간이 만료되어 매칭이 취소되었습니다. -${PENALTY_POINTS}점 패널티가 적용되었습니다.`,
          data: { matchId, deepLink: '/matches/requests' },
        });
      } else {
        // 양측 모두 미응답: 패널티 없이 안내만 — 영속 send(DB+FCM).
        pendingNotifs.push({
          userId: acc.userId,
          type: 'MATCH_ACCEPT_TIMEOUT',
          title: '매칭 수락 시간 만료',
          body: '수락 시간이 만료되어 매칭이 취소되었습니다.',
          data: { matchId, deepLink: '/matches/requests' },
        });
      }
    }

    // 수락한 유저는 재매칭 가능 상태로 복구 + displayScore +5 보상
    for (const acc of acceptedAcceptances) {
      const acceptedMatchRequest = await manager
        .createQueryBuilder(MatchRequest, 'mr')
        .leftJoin('mr.sportsProfile', 'sp')
        .where('sp.userId = :userId AND mr.status = :status', {
          userId: acc.userId,
          status: MatchRequestStatus.MATCHED,
        })
        .orderBy('mr.updatedAt', 'DESC')
        .getOne();

      if (acceptedMatchRequest) {
        await manager.update(MatchRequest, acceptedMatchRequest.id, {
          status: MatchRequestStatus.WAITING,
        });
      }

      // 수락자 보상: displayScore +5 (glickoRating 불변)
      const sportType = match.sportType as string;
      const acceptorProfile = await manager
        .createQueryBuilder(SportsProfile, 'sp')
        .where('sp.userId = :userId AND sp.sportType = :sportType AND sp.isActive = true', {
          userId: acc.userId,
          sportType,
        })
        .getOne();

      if (acceptorProfile) {
        const acceptorScoreBefore = acceptorProfile.displayScore ?? acceptorProfile.currentScore;
        const acceptorNewScore = acceptorScoreBefore + 5;

        await manager
          .createQueryBuilder()
          .update(SportsProfile)
          .set({
            displayScore: acceptorNewScore,
            currentScore: acceptorNewScore,
          })
          .where('id = :id', { id: acceptorProfile.id })
          .execute();

        await manager.save(ScoreHistory, manager.create(ScoreHistory, {
          sportsProfileId: acceptorProfile.id,
          gameId: null,
          changeType: ScoreChangeType.NO_SHOW_COMPENSATION,
          scoreBefore: acceptorScoreBefore,
          scoreChange: 5,
          scoreAfter: acceptorNewScore,
        }));
      }

      // 수락한 유저에게 알림 — 영속 send(DB+FCM).
      pendingNotifs.push({
        userId: acc.userId,
        type: 'MATCH_ACCEPT_TIMEOUT',
        title: '매칭이 취소되었습니다',
        body: '상대방이 시간 내에 응답하지 않아 매칭이 취소되었습니다. 다시 매칭을 시도할 수 있습니다.',
        data: { matchId, deepLink: '/matches/requests' },
      });
    }
  });

  // 커밋 후 발송 — 실패해도 취소/패널티는 이미 확정됨 (alreadyResolved 면 배열이 비어 no-op)
  for (const p of pendingNotifs) {
    try {
      await getNotificationService().send(p);
    } catch (err) {
      console.error(`[AcceptTimeout] 알림 발송 실패 user=${p.userId}:`, (err as Error).message);
    }
  }

  if (alreadyResolved) return; // 이미 성사(CHAT)/취소된 매치 — 취소 알림 발행 안 함

  // 타임아웃 취소 → CANCELLED 상태 실시간 전달
  try {
    await redis.publish('match_lifecycle', JSON.stringify({
      event: 'MATCH_STATUS_CHANGED',
      matchId,
      data: { matchId, status: 'CANCELLED', reason: 'ACCEPT_TIMEOUT' },
    }));
  } catch (pubErr) {
    console.warn('[AcceptTimeout] match_lifecycle publish failed:', pubErr);
  }

  console.info(`[AcceptTimeout] Match cancelled due to timeout: ${matchId}`);
}

matchAcceptTimeoutWorker.on('completed', (job) => {
  console.info(`[MatchAcceptTimeoutWorker] Job ${job.id} (${job.name}) completed`);
});

matchAcceptTimeoutWorker.on('failed', (job, err) => {
  console.error(
    `[MatchAcceptTimeoutWorker] Job ${job?.id} (${job?.name}) failed:`,
    err.message,
  );
});
