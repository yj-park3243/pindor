import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

// 유저 funnel 이탈 분석용 활동 로그. 7일만 보관 (activity-log-cleanup worker).
// 익명(로그인 전) 디바이스도 device_id 로 추적되며, 로그인 후엔 같은 device_id 의
// row 에 user_id 가 함께 채워진다.
@Entity('user_activity_logs')
@Index(['deviceId', 'createdAt'])
@Index(['eventType', 'createdAt'])
@Index(['createdAt'])
export class UserActivityLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'device_id', type: 'varchar', length: 64 })
  deviceId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'event_type', type: 'varchar', length: 50 })
  eventType!: string;

  @Column({ name: 'metadata', type: 'jsonb', nullable: true })
  metadata!: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
