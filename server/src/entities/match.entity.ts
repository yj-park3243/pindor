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
import { SportType, MatchStatus, TimeSlot } from './enums.js';
import type { SportsProfile } from './sports-profile.entity.js';
import type { Pin } from './pin.entity.js';

@Index(['status', 'createdAt'])
@Index(['requesterProfileId', 'status'])
@Index(['opponentProfileId', 'status'])
@Entity('matches')
export class Match {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'match_request_id', type: 'uuid', nullable: true, unique: true })
  matchRequestId!: string | null;

  @Column({ name: 'requester_profile_id', type: 'uuid' })
  requesterProfileId!: string;

  @Column({ name: 'opponent_profile_id', type: 'uuid' })
  opponentProfileId!: string;

  // 대표 핀 — 매칭 상세·채팅의 "장소" 표시용. 인접 핀 매칭 시 두 요청 핀 중 랜덤 선택.
  @Column({ name: 'pin_id', type: 'uuid', nullable: true })
  pinId!: string | null;

  // 각자 매칭을 올린 핀(자동매칭 백그라운드 페어는 각자 favorite_pin).
  // 점수/랭킹(ranking_entries)·핀 활동은 대표 pin_id 가 아니라 각자 자기 핀에 귀속된다.
  // 같은 핀 매칭이면 requester_pin_id = opponent_pin_id = pin_id (하위호환).
  // null 인 기존/구버전 행은 코드에서 pin_id 로 fallback 한다.
  @Column({ name: 'requester_pin_id', type: 'uuid', nullable: true })
  requesterPinId!: string | null;

  @Column({ name: 'opponent_pin_id', type: 'uuid', nullable: true })
  opponentPinId!: string | null;

  @Column({ name: 'sport_type', type: 'enum', enum: SportType, enumName: 'SportType' })
  sportType!: SportType;

  @Column({ name: 'desired_date', type: 'date', nullable: true })
  desiredDate!: Date | null;

  @Column({ name: 'desired_time_slot', type: 'enum', enum: TimeSlot, enumName: 'TimeSlot', nullable: true })
  desiredTimeSlot!: TimeSlot | null;

  @Column({ name: 'scheduled_date', type: 'date', nullable: true })
  scheduledDate!: Date | null;

  @Column({ name: 'scheduled_time', type: 'time', nullable: true })
  scheduledTime!: string | null;

  @Column({ name: 'venue_name', type: 'varchar', length: 255, nullable: true })
  venueName!: string | null;

  @Column({
    name: 'venue_location',
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  venueLocation!: object | null;

  @Column({ type: 'enum', enum: MatchStatus, enumName: 'MatchStatus', default: MatchStatus.CHAT })
  status!: MatchStatus;

  // 자동 추천 매칭 경로로 생성된 매칭 여부. 거절 시 점수 패널티 스킵에 사용.
  @Column({ name: 'auto_matched', type: 'boolean', default: false })
  autoMatched!: boolean;

  // 동시 모드(일반 매칭요청에 자동매칭 후보를 동시 제안) 여부. 순차(후보 먼저/요청자 나중)와 달리
  // 양쪽 동시 제안·동일 시한·둘 다 수락 시 즉시 성사. getActiveMatch 억제 해제·만료 정리·거절 복구가
  // 이 플래그로 분기한다.
  @Column({ name: 'simultaneous', type: 'boolean', default: false })
  simultaneous!: boolean;

  @Column({ name: 'chat_room_id', type: 'uuid', nullable: true, unique: true })
  chatRoomId!: string | null;

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt!: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ name: 'requester_met_confirmed_at', type: 'timestamptz', nullable: true })
  requesterMetConfirmedAt!: Date | null;

  @Column({ name: 'opponent_met_confirmed_at', type: 'timestamptz', nullable: true })
  opponentMetConfirmedAt!: Date | null;

  @Column({ name: 'requester_met_latitude', type: 'double precision', nullable: true })
  requesterMetLatitude!: number | null;

  @Column({ name: 'requester_met_longitude', type: 'double precision', nullable: true })
  requesterMetLongitude!: number | null;

  @Column({ name: 'opponent_met_latitude', type: 'double precision', nullable: true })
  opponentMetLatitude!: number | null;

  @Column({ name: 'opponent_met_longitude', type: 'double precision', nullable: true })
  opponentMetLongitude!: number | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy!: string | null;

  @Column({ name: 'cancel_reason', type: 'text', nullable: true })
  cancelReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  // Relations
  @ManyToOne('SportsProfile')
  @JoinColumn({ name: 'requester_profile_id' })
  requesterProfile!: SportsProfile;

  @ManyToOne('SportsProfile')
  @JoinColumn({ name: 'opponent_profile_id' })
  opponentProfile!: SportsProfile;

  @ManyToOne('Pin', { nullable: true })
  @JoinColumn({ name: 'pin_id' })
  pin!: Pin | null;
}
