import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  Check,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { SportType, OpenRoomStatus, ClosedReason, GenderConstraint } from './enums.js';
import { User } from './user.entity.js';
import { OpenRoomChatRoom } from './open-room-chat-room.entity.js';

@Entity('open_rooms')
@Check('chk_open_rooms_max_members', 'max_members BETWEEN 2 AND 40')
@Index('idx_open_rooms_status_scheduled', ['status', 'scheduledAt'])
@Index('idx_open_rooms_sport_status', ['sportType', 'status'])
@Index('idx_open_rooms_host', ['hostUserId'])
export class OpenRoom {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'host_user_id', type: 'uuid', nullable: true })
  hostUserId!: string | null;

  @Column({ name: 'sport_type', type: 'enum', enum: SportType, enumName: 'SportType' })
  sportType!: SportType;

  @Column({ type: 'varchar', length: 50, nullable: true })
  title!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  description!: string | null;

  @Column({ name: 'venue_name', type: 'varchar', length: 255 })
  venueName!: string;

  // PostGIS GEOGRAPHY(Point, 4326) — NOT NULL (v2.1 D-01 확정)
  @Column({
    name: 'venue_location',
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
  })
  venueLocation!: object;

  @Column({ name: 'scheduled_at', type: 'timestamptz' })
  scheduledAt!: Date;

  @Column({ name: 'max_members', type: 'int', default: 4 })
  maxMembers!: number;

  @Column({ name: 'current_members', type: 'int', default: 1 })
  currentMembers!: number;

  @Column({ type: 'varchar', length: 20, default: OpenRoomStatus.OPEN })
  status!: OpenRoomStatus;

  @Column({ name: 'closed_reason', type: 'varchar', length: 20, nullable: true })
  closedReason!: ClosedReason | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  // 매너 평가 푸시 스킵 (어드민 강제 종료 케이스, AD-08)
  @Column({ name: 'skip_manner_rating', type: 'boolean', default: false })
  skipMannerRating!: boolean;

  // 내기 여부 (방장이 토글로 설정)
  @Column({ name: 'is_betting', type: 'boolean', default: false })
  isBetting!: boolean;

  // 성별 제약 — ANY / MALE_ONLY / FEMALE_ONLY
  @Column({ name: 'gender_constraint', type: 'varchar', length: 20, default: GenderConstraint.ANY })
  genderConstraint!: GenderConstraint;

  // UNIQUE FK → open_room_chat_rooms.id
  @Column({ name: 'chat_room_id', type: 'uuid', nullable: true, unique: true })
  chatRoomId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  // Relations
  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'host_user_id' })
  host!: User | null;

  @ManyToOne(() => OpenRoomChatRoom, { nullable: true })
  @JoinColumn({ name: 'chat_room_id' })
  chatRoom!: OpenRoomChatRoom | null;
}
