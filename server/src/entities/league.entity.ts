import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { SportType, LeagueStatus } from './enums.js';
import type { Pin } from './pin.entity.js';

/**
 * 리그(대회) — 핀 + 종목 + 기간 단위의 단기 대회 인스턴스.
 * design-league-system.md §5.1 참조. 기존 랭킹과 독립된 별도 점수판.
 */
@Entity('leagues')
@Index(['pinId', 'sportType', 'status']) // 경기 합의 핫패스에서 ACTIVE 리그 조회
export class League {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // 대회 정보 페이지 URL용 (예: seongnam-golf-2026-summer)
  @Column({ type: 'varchar', length: 100, unique: true })
  slug!: string;

  @Column({ type: 'varchar', length: 100 })
  name!: string;

  @Column({ name: 'pin_id', type: 'uuid' })
  pinId!: string;

  @Column({ name: 'sport_type', type: 'enum', enum: SportType, enumName: 'SportType' })
  sportType!: SportType;

  @Column({ type: 'enum', enum: LeagueStatus, enumName: 'LeagueStatus', default: LeagueStatus.DRAFT })
  status!: LeagueStatus;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  // 참가자 출발 점수 (전원 동일). D2
  @Column({ name: 'starting_score', type: 'int', default: 1000 })
  startingScore!: number;

  // 랭킹/수상 자격 최소 경기수
  @Column({ name: 'min_games_for_rank', type: 'int', default: 3 })
  minGamesForRank!: number;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'prize_description', type: 'text', nullable: true })
  prizeDescription!: string | null;

  @Column({ name: 'banner_image_url', type: 'text', nullable: true })
  bannerImageUrl!: string | null;

  // ENDED 시 확정되는 1등
  @Column({ name: 'winner_user_id', type: 'uuid', nullable: true })
  winnerUserId!: string | null;

  // 종료 24h 전 마감임박 푸시 1회성 발송 방지 플래그
  @Column({ name: 'deadline_notified_at', type: 'timestamptz', nullable: true })
  deadlineNotifiedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  // Relations
  @ManyToOne('Pin')
  @JoinColumn({ name: 'pin_id' })
  pin!: Pin;
}
