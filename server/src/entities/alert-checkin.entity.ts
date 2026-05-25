// ⚠️ WeekdayAlarm(이번주 알람) iOS 앱 전용 — 삭제 금지.
//    상세: docs/weekday-alarm-integration.md
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

/** 이번주 알람 앱 접속 기록 — 앱 시작 시 1건씩 적재. */
@Entity('alert_checkins')
@Index('idx_alert_checkins_created_at', ['createdAt'])
export class AlertCheckin {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'app_version', type: 'varchar', length: 20, nullable: true })
  appVersion!: string | null;

  @Column({ name: 'build_number', type: 'varchar', length: 20, nullable: true })
  buildNumber!: string | null;

  @Column({ name: 'ip_address', type: 'varchar', length: 64, nullable: true })
  ipAddress!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
