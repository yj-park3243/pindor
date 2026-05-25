// ⚠️ WeekdayAlarm(이번주 알람) iOS 앱 전용 — 삭제 금지.
//    상세: docs/weekday-alarm-integration.md
import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn } from 'typeorm';

/** 이번주 알람 앱 전역 설정 — 단일 행으로 운용한다. */
@Entity('alert_configs')
export class AlertConfig {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** 광고 노출 여부. 끄려면 DB에서 직접 false 로 변경한다. */
  @Column({ name: 'ads_enabled', type: 'boolean', default: true })
  adsEnabled!: boolean;

  /** 강제 업데이트 기준 버전. 앱 버전이 이보다 낮으면 업데이트를 강제한다. NULL이면 검사 안 함. */
  @Column({ name: 'latest_version', type: 'varchar', length: 20, nullable: true })
  latestVersion!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
