import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Unique,
} from 'typeorm';
import type { League } from './league.entity.js';
import type { SportsProfile } from './sports-profile.entity.js';

/**
 * 리그 참가자별 리그 전용 점수/전적. design-league-system.md §5.2.
 * 리그 기간 중 해당 핀+종목 경기는 여기에만 반영되고 RankingEntry/SportsProfile은 동결.
 */
@Entity('league_entries')
@Unique(['leagueId', 'userId'])
export class LeagueEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'league_id', type: 'uuid' })
  leagueId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  // 닉네임/티어 표시용 참조
  @Column({ name: 'sports_profile_id', type: 'uuid' })
  sportsProfileId!: string;

  @Column({ type: 'int', default: 1000 })
  score!: number;

  @Column({ type: 'int', nullable: true })
  rank!: number | null;

  @Column({ name: 'games_played', type: 'int', default: 0 })
  gamesPlayed!: number;

  @Column({ type: 'int', default: 0 })
  wins!: number;

  @Column({ type: 'int', default: 0 })
  losses!: number;

  @Column({ type: 'int', default: 0 })
  draws!: number;

  // 첫 리그 경기 시점 (applyLeagueElo가 명시 세팅 — CreateDateColumn 아님)
  @Column({ name: 'joined_at', type: 'timestamptz' })
  joinedAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  // Relations
  @ManyToOne('League')
  @JoinColumn({ name: 'league_id' })
  league!: League;

  @ManyToOne('SportsProfile')
  @JoinColumn({ name: 'sports_profile_id' })
  sportsProfile!: SportsProfile;
}
