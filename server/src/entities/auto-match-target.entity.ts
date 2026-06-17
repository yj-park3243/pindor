import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Unique,
  Index,
} from 'typeorm';
import { SportType } from './enums.js';
import type { User } from './user.entity.js';
import type { Pin } from './pin.entity.js';

/**
 * 자동매칭 구독 대상 — 유저가 고른 (핀 × 종목) 조합. 핀 ≤3 × 종목 ≤3 = 유저당 최대 9행.
 * docs/sport-hotspot-automatch-plan.md §6. 마스터 on/off 는 notification_settings.auto_match_enabled.
 */
@Entity('auto_match_targets')
@Unique(['userId', 'pinId', 'sportType'])
@Index(['userId'])
@Index(['sportType', 'pinId']) // 종목 필터(pickCandidate/hotspots)·종목+핀 집계 커버
export class AutoMatchTarget {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'pin_id', type: 'uuid' })
  pinId!: string;

  @Column({ name: 'sport_type', type: 'enum', enum: SportType, enumName: 'SportType' })
  sportType!: SportType;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // Relations
  @ManyToOne('User')
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @ManyToOne('Pin')
  @JoinColumn({ name: 'pin_id' })
  pin!: Pin;
}
