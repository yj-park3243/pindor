import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { KickReason } from './enums.js';
import { User } from './user.entity.js';
import { OpenRoom } from './open-room.entity.js';

@Entity('open_room_members')
// 일반 인덱스 (부분 UNIQUE 인덱스 2개 + 활성 멤버 조회 인덱스는 init SQL에서 WHERE 절 포함해 등록)
@Index('idx_open_room_members_room', ['openRoomId'])
@Index('idx_open_room_members_user', ['userId'])
export class OpenRoomMember {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'open_room_id', type: 'uuid' })
  openRoomId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'joined_at', type: 'timestamptz' })
  joinedAt!: Date;

  @Column({ name: 'left_at', type: 'timestamptz', nullable: true })
  leftAt!: Date | null;

  @Column({ name: 'kicked_at', type: 'timestamptz', nullable: true })
  kickedAt!: Date | null;

  @Column({ name: 'kick_reason', type: 'varchar', length: 30, nullable: true })
  kickReason!: KickReason | null;

  @Column({ name: 'last_read_at', type: 'timestamptz', nullable: true, default: null })
  lastReadAt!: Date | null;

  // Relations
  @ManyToOne(() => OpenRoom, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'open_room_id' })
  openRoom!: OpenRoom;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
