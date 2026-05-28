import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../config/database.js';

// user_activity_logs 보관 정리 워커 — 7일 초과 row DELETE.
// push-log-cleanup.worker.ts 패턴 그대로.

export async function runActivityLogCleanup(): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const result = await AppDataSource.query(
    `DELETE FROM user_activity_logs
     WHERE created_at < NOW() - INTERVAL '7 days'`,
  );

  const deleted = Array.isArray(result) && result.length > 1 ? result[1] : 0;
  if (deleted > 0) {
    console.info(`[ActivityLogCleanup] Deleted ${deleted} user_activity_logs older than 7 days`);
  }
}

export async function registerActivityLogCleanupCron(): Promise<void> {
  // 매일 새벽 3:00 KST (UTC 18:00) — push-log-cleanup(02:30) 과 30분 간격
  const now = new Date();
  const nextRun = new Date(now);
  nextRun.setUTCHours(18, 0, 0, 0);
  if (nextRun <= now) {
    nextRun.setUTCDate(nextRun.getUTCDate() + 1);
  }

  const delayMs = nextRun.getTime() - now.getTime();

  const scheduleNext = async () => {
    try {
      await runActivityLogCleanup();
    } catch (err) {
      console.error(
        '[ActivityLogCleanup] Error during cleanup:',
        err instanceof Error ? err.message : err,
      );
    }
    setTimeout(scheduleNext, 24 * 60 * 60 * 1000);
  };

  setTimeout(scheduleNext, delayMs);
  console.info(
    `[ActivityLogCleanup] Scheduled daily cleanup, next run in ${Math.round(delayMs / 1000 / 60)} minutes`,
  );
}
