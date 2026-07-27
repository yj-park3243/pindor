import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { TeamInviteStatus } from './enums.js';
import type { Team } from './team.entity.js';
import type { User } from './user.entity.js';

@Entity('team_invites')
@Index(['inviteeUserId', 'status'])
// 같은 팀→같은 유저의 PENDING 초대는 1건만 (동시 초대 경합 방지, 설계 §3)
@Index(['teamId', 'inviteeUserId'], { unique: true, where: `"status" = 'PENDING'` })
export class TeamInvite {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'team_id', type: 'uuid' })
  teamId!: string;

  @Column({ name: 'inviter_user_id', type: 'uuid' })
  inviterUserId!: string;

  @Column({ name: 'invitee_user_id', type: 'uuid' })
  inviteeUserId!: string;

  @Column({ type: 'enum', enum: TeamInviteStatus, enumName: 'TeamInviteStatus', default: TeamInviteStatus.PENDING })
  status!: TeamInviteStatus;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // Relations
  @ManyToOne('Team')
  @JoinColumn({ name: 'team_id' })
  team!: Team;

  @ManyToOne('User')
  @JoinColumn({ name: 'inviter_user_id' })
  inviter!: User;

  @ManyToOne('User')
  @JoinColumn({ name: 'invitee_user_id' })
  invitee!: User;
}
