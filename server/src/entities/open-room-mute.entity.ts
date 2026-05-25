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

@Entity('open_room_mute')
@Unique(['userId', 'openRoomId'])
@Index('idx_open_room_mute_user', ['userId'])
export class OpenRoomMute {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'open_room_id', type: 'uuid' })
  openRoomId!: string;

  @CreateDateColumn({ name: 'muted_at', type: 'timestamptz' })
  mutedAt!: Date;

  // Relations
  @ManyToOne('User', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: any;

  @ManyToOne('OpenRoom', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'open_room_id' })
  openRoom!: any;
}
