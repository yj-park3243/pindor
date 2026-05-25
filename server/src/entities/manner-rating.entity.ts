import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { MannerRatingSource } from './enums.js';

@Entity('manner_ratings')
export class MannerRating {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // match_id와 open_room_id 중 정확히 하나가 NOT NULL이어야 함 (chk_manner_rating_source_ref 제약, init SQL에서 등록)
  @Column({ name: 'match_id', type: 'uuid', nullable: true })
  matchId!: string | null;

  @Column({ name: 'open_room_id', type: 'uuid', nullable: true })
  openRoomId!: string | null;

  @Column({ name: 'rater_id', type: 'uuid' })
  raterId!: string;

  @Column({ name: 'rated_user_id', type: 'uuid' })
  ratedUserId!: string;

  @Column({ name: 'rated_profile_id', type: 'uuid' })
  ratedProfileId!: string;

  @Column({ type: 'int' })
  score!: number;

  @Column({ type: 'varchar', length: 20, default: MannerRatingSource.USER })
  source!: MannerRatingSource;

  @Column({ name: 'noshow_report_id', type: 'uuid', nullable: true })
  noshowReportId!: string | null;

  @Column({ name: 'voided_at', type: 'timestamptz', nullable: true })
  voidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // Relations
  @ManyToOne('User', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rater_id' })
  rater!: any;

  @ManyToOne('User', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rated_user_id' })
  ratedUser!: any;

  @ManyToOne('SportsProfile', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rated_profile_id' })
  ratedProfile!: any;

  @ManyToOne('Match', { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'match_id' })
  match!: any;

  @ManyToOne('OpenRoom', { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'open_room_id' })
  openRoom!: any;

  @ManyToOne('NoshowReport', { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'noshow_report_id' })
  noshowReport!: any;
}
