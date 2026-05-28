import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

// 서버 자원 사용량 스냅샷. 5분 간격 수집, 30일 보관 (server-metrics worker).
// EC2 사양 업그레이드 시점 판단 근거로 사용.
@Entity('server_metrics')
@Index(['createdAt'])
export class ServerMetric {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // ─── 시스템 ───
  @Column({ name: 'cpu_pct', type: 'numeric', precision: 5, scale: 2 })
  cpuPct!: string;

  @Column({ name: 'mem_used_mb', type: 'int' })
  memUsedMb!: number;

  @Column({ name: 'mem_total_mb', type: 'int' })
  memTotalMb!: number;

  @Column({ name: 'mem_pct', type: 'numeric', precision: 5, scale: 2 })
  memPct!: string;

  @Column({ name: 'load_1m', type: 'numeric', precision: 6, scale: 2 })
  load1m!: string;

  @Column({ name: 'load_5m', type: 'numeric', precision: 6, scale: 2 })
  load5m!: string;

  @Column({ name: 'load_15m', type: 'numeric', precision: 6, scale: 2 })
  load15m!: string;

  @Column({ name: 'disk_used_gb', type: 'numeric', precision: 7, scale: 2, nullable: true })
  diskUsedGb!: string | null;

  @Column({ name: 'disk_total_gb', type: 'numeric', precision: 7, scale: 2, nullable: true })
  diskTotalGb!: string | null;

  @Column({ name: 'disk_pct', type: 'numeric', precision: 5, scale: 2, nullable: true })
  diskPct!: string | null;

  @Column({ name: 'uptime_sec', type: 'bigint' })
  uptimeSec!: string;

  // ─── DB ───
  @Column({ name: 'db_connections', type: 'int', nullable: true })
  dbConnections!: number | null;

  @Column({ name: 'db_active_queries', type: 'int', nullable: true })
  dbActiveQueries!: number | null;

  // ─── Redis ───
  @Column({ name: 'redis_used_mb', type: 'numeric', precision: 7, scale: 2, nullable: true })
  redisUsedMb!: string | null;

  // ─── PM2 (프로세스별 메모리/CPU/재시작 수) ───
  // [{ name, mem_mb, cpu_pct, restarts, uptime_sec, status }, ...]
  @Column({ name: 'pm2_processes', type: 'jsonb', nullable: true })
  pm2Processes!: Array<Record<string, unknown>> | null;
}
