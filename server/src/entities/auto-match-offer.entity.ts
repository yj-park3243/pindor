import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { AutoMatchOfferStatus } from './enums.js';
import type { MatchRequest } from './match-request.entity.js';
import type { SportsProfile } from './sports-profile.entity.js';

/**
 * 자동 추천 매칭의 개별 제안 이력.
 * A의 자동매칭 요청(request_id)이 후보(candidate_profile_id)에게 보낸 제안 1건을 추적한다.
 * - 재노출 방지: 한 요청에서 이미 제안/거절한 후보를 다시 안 띄움
 * - 동시성/디버깅/분석용 단일 진실 소스
 */
@Index(['requestId', 'status'])
@Index(['candidateProfileId', 'status'])
@Entity('auto_match_offers')
export class AutoMatchOffer {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'request_id', type: 'uuid' })
  requestId!: string;

  @Column({ name: 'candidate_profile_id', type: 'uuid' })
  candidateProfileId!: string;

  // 후보 수락 시 생성된 최종확인용 Match
  @Column({ name: 'match_id', type: 'uuid', nullable: true })
  matchId!: string | null;

  @Column({
    type: 'enum',
    enum: AutoMatchOfferStatus,
    enumName: 'AutoMatchOfferStatus',
    default: AutoMatchOfferStatus.OFFERED,
  })
  status!: AutoMatchOfferStatus;

  @Column({ name: 'offered_at', type: 'timestamptz', nullable: true })
  offeredAt!: Date | null;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // Relations
  @ManyToOne('MatchRequest')
  @JoinColumn({ name: 'request_id' })
  request!: MatchRequest;

  @ManyToOne('SportsProfile')
  @JoinColumn({ name: 'candidate_profile_id' })
  candidate!: SportsProfile;
}
