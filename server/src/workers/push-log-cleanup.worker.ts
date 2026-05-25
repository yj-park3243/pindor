import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../config/database.js';

// ─────────────────────────────────────
// push_logs 보관 정리 워커
// 7일 초과 row DELETE — 매일 새벽 1회 실행
// noshow-cleanup.worker.ts 패턴 그대로 따름
// ─────────────────────────────────────

export async function runPushLogCleanup(): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const result = await AppDataSource.query(
    `DELETE FROM push_logs
     WHERE created_at < NOW() - INTERVAL '7 days'`,
  );

  // pg DELETE는 [rows, rowCount] 형태로 반환; rowCount만 별도 노출
  const deleted = Array.isArray(result) && result.length > 1 ? result[1] : 0;
  if (deleted > 0) {
    console.info(`[PushLogCleanup] Deleted ${deleted} push_logs older than 7 days`);
  }
}

// ─────────────────────────────────────
// server.ts에서 registerPushLogCleanupCron() 호출로 등록
// ─────────────────────────────────────

export async function registerPushLogCleanupCron(): Promise<void> {
  // 매일 새벽 2:30 KST 실행 (UTC 17:30) — noshow-cleanup(02:00)과 30분 간격
  const now = new Date();
  const nextRun = new Date(now);
  nextRun.setUTCHours(17, 30, 0, 0);
  if (nextRun <= now) {
    nextRun.setUTCDate(nextRun.getUTCDate() + 1);
  }

  const delayMs = nextRun.getTime() - now.getTime();

  const scheduleNext = async () => {
    try {
      await runPushLogCleanup();
    } catch (err) {
      console.error('[PushLogCleanup] Error during cleanup:', err instanceof Error ? err.message : err);
    }
    setTimeout(scheduleNext, 24 * 60 * 60 * 1000);
  };

  setTimeout(scheduleNext, delayMs);
  console.info(`[PushLogCleanup] Scheduled daily cleanup, next run in ${Math.round(delayMs / 1000 / 60)} minutes`);
}
