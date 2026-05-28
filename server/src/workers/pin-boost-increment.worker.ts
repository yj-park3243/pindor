import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../config/database.js';

// 핀 표시용 활동인구 boost 일일 증가 워커 — 각 핀에 +1~+2 랜덤 가산.
// activity-log-cleanup.worker.ts 패턴 그대로.

export async function runPinBoostIncrement(): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const result = await AppDataSource.query(
    `UPDATE pin_user_count_boost
        SET boost = boost + (FLOOR(RANDOM() * 2 + 1))::int,
            updated_at = NOW()`,
  );

  const updated = Array.isArray(result) && result.length > 1 ? result[1] : 0;
  console.info(`[PinBoostIncrement] Incremented boost for ${updated} pins (+1~+2 each)`);
}

export async function registerPinBoostIncrementCron(): Promise<void> {
  // 매일 새벽 4:30 KST (UTC 19:30) — activity-log-cleanup(03:00)와 분리
  const now = new Date();
  const nextRun = new Date(now);
  nextRun.setUTCHours(19, 30, 0, 0);
  if (nextRun <= now) {
    nextRun.setUTCDate(nextRun.getUTCDate() + 1);
  }

  const delayMs = nextRun.getTime() - now.getTime();

  const scheduleNext = async () => {
    try {
      await runPinBoostIncrement();
    } catch (err) {
      console.error(
        '[PinBoostIncrement] Error during increment:',
        err instanceof Error ? err.message : err,
      );
    }
    setTimeout(scheduleNext, 24 * 60 * 60 * 1000);
  };

  setTimeout(scheduleNext, delayMs);
  console.info(
    `[PinBoostIncrement] Scheduled daily increment, next run in ${Math.round(delayMs / 1000 / 60)} minutes`,
  );
}
