import { AppDataSource } from '../config/database.js';
import { League } from '../entities/index.js';
import { activateLeague, endLeague, archiveLeague } from './league-lifecycle.service.js';

/**
 * 리그 라이프사이클 워커 — 5분 주기 폴링으로 상태 전이 + 푸시.
 * design-league-system.md §8. 행 수가 적어 setInterval 폴링으로 충분.
 */

const ARCHIVE_AFTER_DAYS = 30;     // ENDED 후 보관 기간
const DEADLINE_WARN_HOURS = 24;    // 마감 임박 푸시 시점

function notifier(): any {
  return (global as any).__notificationService ?? null;
}

/** 다수 유저에게 푸시 (토글 무시 강제발송용 'ADMIN' 타입 재사용) */
async function pushToUsers(
  userIds: string[],
  title: string,
  body: string,
  data: Record<string, unknown>,
): Promise<void> {
  const svc = notifier();
  if (!svc || userIds.length === 0) return;
  const CHUNK = 100;
  for (let i = 0; i < userIds.length; i += CHUNK) {
    const chunk = userIds.slice(i, i + CHUNK);
    try {
      await svc.sendBulk(
        chunk.map((userId) => ({ userId, type: 'ADMIN' as any, title, body, data })),
      );
    } catch (e) {
      console.error('[league-lifecycle] push failed:', e instanceof Error ? e.message : e);
    }
  }
}

/** 핀 활동 유저 중 해당 종목 활성 프로필 보유자 */
async function pinSportUsers(pinId: string, sportType: string): Promise<string[]> {
  const rows = await AppDataSource.query<Array<{ userId: string }>>(
    `SELECT DISTINCT pa.user_id AS "userId"
       FROM pin_activities pa
       JOIN sports_profiles sp
         ON sp.user_id = pa.user_id AND sp.sport_type = $2::"SportType" AND sp.is_active = true
      WHERE pa.pin_id = $1::uuid`,
    [pinId, sportType],
  );
  return rows.map((r) => r.userId);
}

/** 리그 참가자 */
async function participantUsers(leagueId: string): Promise<string[]> {
  const rows = await AppDataSource.query<Array<{ userId: string }>>(
    `SELECT user_id AS "userId" FROM league_entries WHERE league_id = $1::uuid`,
    [leagueId],
  );
  return rows.map((r) => r.userId);
}

export async function runLeagueLifecycle(): Promise<void> {
  const repo = AppDataSource.getRepository(League);
  const now = new Date();

  // 1) SCHEDULED → ACTIVE (시작 푸시)
  const toActivate = await repo
    .createQueryBuilder('l')
    .where("l.status = 'SCHEDULED' AND l.startsAt <= :now", { now })
    .getMany();
  for (const league of toActivate) {
    await activateLeague(league.id);
    const userIds = await pinSportUsers(league.pinId, league.sportType);
    await pushToUsers(
      userIds,
      '🏆 리그 시작!',
      `${league.name}이(가) 시작됐어요. 지금 경기하고 1등에 도전하세요!`,
      { leagueSlug: league.slug, kind: 'LEAGUE_STARTED' },
    );
  }

  // 2) ACTIVE: 마감 임박(24h 1회) / 종료
  const active = await repo.createQueryBuilder('l').where("l.status = 'ACTIVE'").getMany();
  for (const league of active) {
    const msLeft = league.endsAt.getTime() - now.getTime();

    if (msLeft <= 0) {
      // 종료 + 순위/winner 확정
      const winnerUserId = await endLeague(league.id);
      const participants = await participantUsers(league.id);
      await pushToUsers(
        participants,
        '리그 종료',
        `${league.name} 최종 순위가 확정됐어요. 결과를 확인하세요!`,
        { leagueSlug: league.slug, kind: 'LEAGUE_ENDED' },
      );
      if (winnerUserId) {
        await pushToUsers(
          [winnerUserId],
          '🥇 축하합니다!',
          `${league.name} 1등! 상품 안내를 확인하세요.`,
          { leagueSlug: league.slug, kind: 'LEAGUE_WINNER' },
        );
      }
      continue;
    }

    // 마감 임박 24h 전 (deadlineNotifiedAt 플래그로 1회만)
    if (msLeft <= DEADLINE_WARN_HOURS * 60 * 60 * 1000 && !league.deadlineNotifiedAt) {
      await repo.update(league.id, { deadlineNotifiedAt: now });
      const participants = await participantUsers(league.id);
      await pushToUsers(
        participants,
        '⏰ 리그 마감 임박',
        `${league.name} 마감이 곧이에요. 막판 순위 굳히기!`,
        { leagueSlug: league.slug, kind: 'LEAGUE_DEADLINE' },
      );
    }
  }

  // 3) ENDED → ARCHIVED (보관 기간 경과)
  const archiveBefore = new Date(now.getTime() - ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000);
  const toArchive = await repo
    .createQueryBuilder('l')
    .where("l.status = 'ENDED' AND l.endsAt <= :before", { before: archiveBefore })
    .getMany();
  for (const league of toArchive) {
    await archiveLeague(league.id);
  }
}
