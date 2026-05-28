import os from 'node:os';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { AppDataSource } from '../config/database.js';
import { ServerMetric } from '../entities/server-metric.entity.js';
import { redis } from '../config/redis.js';

const execAsync = promisify(exec);

// EC2 사양 업그레이드 시점 판단용 — 5분 간격으로 시스템 자원 사용량을 수집해 server_metrics 에 적재.
// 30일 보관, retention 은 매일 cleanup.

const COLLECT_INTERVAL_MS = 5 * 60 * 1000;
const RETENTION_DAYS = 30;

// ─── CPU 사용률 (% 0~100) ─────────────────────────────────────────────
// os.cpus() 는 누적 시간만 반환 — 두 시점 차이를 나눠야 실제 사용률이 나온다.
async function measureCpuPct(sampleMs = 1000): Promise<number> {
  const sample = () => {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      for (const [k, v] of Object.entries(c.times)) {
        total += v;
        if (k === 'idle') idle += v;
      }
    }
    return { idle, total };
  };

  const a = sample();
  await new Promise((r) => setTimeout(r, sampleMs));
  const b = sample();

  const idleDelta = b.idle - a.idle;
  const totalDelta = b.total - a.total;
  if (totalDelta <= 0) return 0;
  return Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100));
}

// ─── Disk (/) 사용량 — df -k 한 줄 파싱 ──────────────────────────────────
async function measureDisk(): Promise<{
  usedGb: number;
  totalGb: number;
  pct: number;
} | null> {
  try {
    const { stdout } = await execAsync('df -k /', { timeout: 3000 });
    // 출력 예시 (Linux):
    //   Filesystem     1K-blocks     Used Available Use% Mounted on
    //   /dev/root       16433360  8421152   8011824  52% /
    const lines = stdout.trim().split('\n');
    if (lines.length < 2) return null;
    const cols = lines[lines.length - 1].split(/\s+/);
    // cols[1]=total(KB), cols[2]=used(KB)
    const totalKb = Number(cols[1]);
    const usedKb = Number(cols[2]);
    if (!Number.isFinite(totalKb) || !Number.isFinite(usedKb) || totalKb <= 0) {
      return null;
    }
    const totalGb = totalKb / 1024 / 1024;
    const usedGb = usedKb / 1024 / 1024;
    return {
      usedGb,
      totalGb,
      pct: (usedGb / totalGb) * 100,
    };
  } catch {
    return null;
  }
}

// ─── DB 연결 수 / 활성 쿼리 수 ────────────────────────────────────────
async function measureDbStats(): Promise<{ connections: number; active: number } | null> {
  try {
    const rows = await AppDataSource.query(
      `SELECT
         count(*) FILTER (WHERE datname = current_database())                              AS connections,
         count(*) FILTER (WHERE datname = current_database() AND state = 'active')         AS active
       FROM pg_stat_activity`,
    );
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return {
      connections: Number(rows[0].connections),
      active: Number(rows[0].active),
    };
  } catch {
    return null;
  }
}

// ─── Redis 메모리 사용량 (MB) ─────────────────────────────────────────
async function measureRedisMb(): Promise<number | null> {
  try {
    const info = await redis.info('memory');
    const match = info.match(/^used_memory:(\d+)/m);
    if (!match) return null;
    return Number(match[1]) / 1024 / 1024;
  } catch {
    return null;
  }
}

// ─── PM2 프로세스별 메트릭 — pm2 jlist 호출 ──────────────────────────
async function measurePm2(): Promise<Array<Record<string, unknown>> | null> {
  try {
    const { stdout } = await execAsync('pm2 jlist', { timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
    const list = JSON.parse(stdout);
    if (!Array.isArray(list)) return null;
    return list.map((p: any) => ({
      name: p.name,
      status: p.pm2_env?.status,
      mem_mb: p.monit?.memory ? p.monit.memory / 1024 / 1024 : null,
      cpu_pct: p.monit?.cpu ?? null,
      restarts: p.pm2_env?.restart_time ?? null,
      uptime_sec: p.pm2_env?.pm_uptime
        ? Math.floor((Date.now() - p.pm2_env.pm_uptime) / 1000)
        : null,
    }));
  } catch {
    return null;
  }
}

// ─── 한 번 수집 ───────────────────────────────────────────────────────
export async function collectServerMetrics(): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }

  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const usedMemBytes = totalMemBytes - freeMemBytes;
  const memTotalMb = Math.round(totalMemBytes / 1024 / 1024);
  const memUsedMb = Math.round(usedMemBytes / 1024 / 1024);
  const memPct = (usedMemBytes / totalMemBytes) * 100;

  const loadavg = os.loadavg(); // [1m, 5m, 15m]
  const uptimeSec = Math.floor(os.uptime());

  // 외부 명령 / 네트워크 호출은 병렬로 — 한 곳이 막혀도 다른 메트릭은 채워짐
  const [cpuPct, disk, dbStats, redisMb, pm2List] = await Promise.all([
    measureCpuPct().catch(() => 0),
    measureDisk(),
    measureDbStats(),
    measureRedisMb(),
    measurePm2(),
  ]);

  const repo = AppDataSource.getRepository(ServerMetric);
  const row = repo.create({
    cpuPct: cpuPct.toFixed(2),
    memUsedMb,
    memTotalMb,
    memPct: memPct.toFixed(2),
    load1m: (loadavg[0] ?? 0).toFixed(2),
    load5m: (loadavg[1] ?? 0).toFixed(2),
    load15m: (loadavg[2] ?? 0).toFixed(2),
    diskUsedGb: disk ? disk.usedGb.toFixed(2) : null,
    diskTotalGb: disk ? disk.totalGb.toFixed(2) : null,
    diskPct: disk ? disk.pct.toFixed(2) : null,
    uptimeSec: String(uptimeSec),
    dbConnections: dbStats?.connections ?? null,
    dbActiveQueries: dbStats?.active ?? null,
    redisUsedMb: redisMb != null ? redisMb.toFixed(2) : null,
    pm2Processes: pm2List,
  });
  await repo.save(row);
}

// ─── 30일 초과 row 삭제 ───────────────────────────────────────────────
export async function runServerMetricsCleanup(): Promise<void> {
  if (!AppDataSource.isInitialized) {
    await AppDataSource.initialize();
  }
  const result = await AppDataSource.query(
    `DELETE FROM server_metrics WHERE created_at < NOW() - INTERVAL '${RETENTION_DAYS} days'`,
  );
  const deleted = Array.isArray(result) && result.length > 1 ? result[1] : 0;
  if (deleted > 0) {
    console.info(`[ServerMetrics] Deleted ${deleted} rows older than ${RETENTION_DAYS} days`);
  }
}

// ─── 등록: server.ts 에서 호출 ────────────────────────────────────────
export function registerServerMetricsCron(): void {
  // 5분 간격 수집 — 시작 직후 1회 + 5분마다 반복
  const tick = async () => {
    try {
      await collectServerMetrics();
    } catch (err) {
      console.error(
        '[ServerMetrics] collect failed:',
        err instanceof Error ? err.message : err,
      );
    }
  };
  // 첫 수집은 부팅 직후 부하 피해서 30초 뒤
  setTimeout(tick, 30 * 1000);
  setInterval(tick, COLLECT_INTERVAL_MS);

  // 30일 retention cleanup — 매일 새벽 3:30 KST (UTC 18:30)
  const now = new Date();
  const nextRun = new Date(now);
  nextRun.setUTCHours(18, 30, 0, 0);
  if (nextRun <= now) nextRun.setUTCDate(nextRun.getUTCDate() + 1);

  const cleanupLoop = async () => {
    try {
      await runServerMetricsCleanup();
    } catch (err) {
      console.error(
        '[ServerMetrics] cleanup failed:',
        err instanceof Error ? err.message : err,
      );
    }
    setTimeout(cleanupLoop, 24 * 60 * 60 * 1000);
  };
  setTimeout(cleanupLoop, nextRun.getTime() - now.getTime());

  console.info(
    `[ServerMetrics] Scheduled 5min collection + daily cleanup (retention ${RETENTION_DAYS}d)`,
  );
}
