import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { MessageType } from './enums.js';
import { User } from './user.entity.js';
import { OpenRoomChatRoom } from './open-room-chat-room.entity.js';

@Entity('open_room_chat_messages')
@Index('idx_orcm_room_created', ['chatRoomId', 'createdAt'])
@Index('idx_orcm_sender', ['senderId'])
export class OpenRoomChatMessage {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'chat_room_id', type: 'uuid' })
  chatRoomId!: string;

  // sender_id ON DELETE SET NULL: 탈퇴 시 NULL (메시지 본문 보존)
  @Column({ name: 'sender_id', type: 'uuid', nullable: true })
  senderId!: string | null;

  @Column({ name: 'message_type', type: 'enum', enum: MessageType, enumName: 'MessageType', default: MessageType.TEXT })
  messageType!: MessageType;

  @Column({ type: 'text', nullable: true })
  content!: string | null;

  @Column({ name: 'image_url', type: 'text', nullable: true })
  imageUrl!: string | null;

  @Column({ name: 'extra_data', type: 'jsonb', default: {} })
  extraData!: Record<string, unknown>;

  @Column({ name: 'is_deleted', type: 'boolean', default: false })
  isDeleted!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // Relations
  @ManyToOne(() => OpenRoomChatRoom, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chat_room_id' })
  chatRoom!: OpenRoomChatRoom;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'sender_id' })
  sender!: User | null;
}
