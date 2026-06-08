import { AppDataSource } from '../config/database.js';
import { League, LeagueEntry } from '../entities/index.js';
import { LeagueStatus } from '../entities/enums.js';

/**
 * 리그 상태전이 로직 (어드민 수동 트리거 + 라이프사이클 워커가 공유하는 1벌).
 * design-league-system.md §8. 푸시는 호출부(워커)가 담당, 여기선 상태 전이만.
 */

/** SCHEDULED → ACTIVE */
export async function activateLeague(leagueId: string): Promise<void> {
  await AppDataSource.getRepository(League).update(leagueId, {
    status: LeagueStatus.ACTIVE,
  });
}

/**
 * ACTIVE → ENDED: 최종 순위 확정 + 1등(winner) 기록.
 * 1등은 min_games_for_rank 이상 채운 최상위 점수자.
 */
export async function endLeague(leagueId: string): Promise<string | null> {
  return AppDataSource.transaction(async (manager) => {
    const leagueRepo = manager.getRepository(League);
    const entryRepo = manager.getRepository(LeagueEntry);
    const league = await leagueRepo.findOne({ where: { id: leagueId } });
    if (!league) return null;

    // 최종 순위 재정렬 (score DESC)
    const entries = await entryRepo.find({ where: { leagueId }, order: { score: 'DESC' } });
    for (let i = 0; i < entries.length; i++) {
      const rank = i + 1;
      if (entries[i].rank !== rank) {
        await entryRepo.update(entries[i].id, { rank });
      }
    }

    // 1등: 최소 경기수 충족한 최상위
    const winner = entries.find((e) => e.gamesPlayed >= league.minGamesForRank);
    await leagueRepo.update(leagueId, {
      status: LeagueStatus.ENDED,
      winnerUserId: winner?.userId ?? null,
    });
    return winner?.userId ?? null;
  });
}

/** ENDED → ARCHIVED */
export async function archiveLeague(leagueId: string): Promise<void> {
  await AppDataSource.getRepository(League).update(leagueId, {
    status: LeagueStatus.ARCHIVED,
  });
}
