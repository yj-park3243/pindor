import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('screen_view_logs')
@Index('idx_screen_view_logs_created', ['createdAt'])
@Index('idx_screen_view_logs_screen_created', ['screenName', 'createdAt'])
@Index('idx_screen_view_logs_user_created', ['userId', 'createdAt'])
export class ScreenViewLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  // 정규화된 화면 식별자 (예: 'home', 'match_request_create', 'team_match_request_create')
  @Column({ name: 'screen_name', type: 'varchar', length: 64 })
  screenName!: string;

  // 실제 라우트 경로 (예: '/teams/abc-123/match/request')
  @Column({ name: 'route_path', type: 'varchar', length: 255 })
  routePath!: string;

  // 직전 화면 (있을 때만)
  @Column({ name: 'referrer_screen', type: 'varchar', length: 64, nullable: true })
  referrerScreen!: string | null;

  @Column({ name: 'session_id', type: 'varchar', length: 64, nullable: true })
  sessionId!: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  platform!: string | null; // 'ios' | 'android'

  @Column({ name: 'app_version', type: 'varchar', length: 32, nullable: true })
  appVersion!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
