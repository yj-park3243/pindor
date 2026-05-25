import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from 'typeorm';
import { RoomStatus } from './enums.js';

@Entity('open_room_chat_rooms')
export class OpenRoomChatRoom {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // open_rooms.chat_room_id 역방향 참조를 위한 FK — open_rooms 생성 후 채워짐
  // open_rooms → open_room_chat_rooms (UNIQUE FK)이므로 역방향은 Column으로만 보유
  @Column({ name: 'open_room_id', type: 'uuid', nullable: true, unique: true })
  openRoomId!: string | null;

  @Column({ type: 'enum', enum: RoomStatus, enumName: 'RoomStatus', default: RoomStatus.ACTIVE })
  status!: RoomStatus;

  @Column({ name: 'last_message_at', type: 'timestamptz', nullable: true })
  lastMessageAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
