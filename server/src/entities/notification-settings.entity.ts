import {
  Entity,
  PrimaryColumn,
  Column,
  UpdateDateColumn,
  OneToOne,
  JoinColumn,
} from 'typeorm';
import type { User } from './user.entity.js';

@Entity('notification_settings')
export class NotificationSettings {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'chat_message', type: 'boolean', default: true })
  chatMessage!: boolean;

  @Column({ name: 'match_found', type: 'boolean', default: true })
  matchFound!: boolean;

  @Column({ name: 'match_request', type: 'boolean', default: true })
  matchRequest!: boolean;

  @Column({ name: 'game_result', type: 'boolean', default: true })
  gameResult!: boolean;

  @Column({ name: 'score_change', type: 'boolean', default: true })
  scoreChange!: boolean;

  @Column({ name: 'community_reply', type: 'boolean', default: true })
  communityReply!: boolean;

  @Column({ name: 'do_not_disturb_start', type: 'time', nullable: true })
  doNotDisturbStart!: string | null;

  @Column({ name: 'do_not_disturb_end', type: 'time', nullable: true })
  doNotDisturbEnd!: string | null;

  // 캠페인 알림 설정 (기획서 섹션 6)
  @Column({ name: 'inactive_nudge', type: 'boolean', default: true })
  inactiveNudge!: boolean;

  @Column({ name: 'rank_drop_alert', type: 'boolean', default: true })
  rankDropAlert!: boolean;

  // 매칭 수락 요청 긴급 알람 (강한 진동 + 강조 알림음)
  @Column({ name: 'urgent_match_alert', type: 'boolean', default: true })
  urgentMatchAlert!: boolean;

  // 번개(오픈 매칭) 알림
  @Column({ name: 'open_room', type: 'boolean', default: true })
  openRoom!: boolean;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  // Relations
  @OneToOne('User', 'notificationSettings', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
