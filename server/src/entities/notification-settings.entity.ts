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

  // 자동 추천 매칭 — 제안 대기 (기본 OFF, opt-in)
  // ON 이면 다른 사용자의 자동매칭 후보 풀에 노출되고 제안 푸시를 받는다.
  @Column({ name: 'auto_match_enabled', type: 'boolean', default: false })
  autoMatchEnabled!: boolean;

  // 요일별 활성 시간대. null 이면 enabled 인 동안 항상 활성.
  // 예: { "mon": [["19:00","22:00"]], "sat": [["09:00","12:00"]] }
  @Column({ name: 'auto_match_schedule', type: 'jsonb', nullable: true })
  autoMatchSchedule!: Record<string, [string, string][]> | null;

  // 하루에 받을 자동매칭 제안 수 상한 (KST 자정 리셋). 0 이면 무제한.
  @Column({ name: 'auto_match_daily_limit', type: 'int', default: 3 })
  autoMatchDailyLimit!: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  // Relations
  @OneToOne('User', 'notificationSettings', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
