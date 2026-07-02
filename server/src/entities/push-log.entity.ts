import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

/**
 * 푸시 발송 내역.
 * push.worker.ts에서 처리된 모든 잡(성공/실패/스킵)마다 1건 기록.
 * 7일 retention — push-log-cleanup.worker.ts가 매일 새벽 정리.
 */
@Entity('push_logs')
@Index('idx_push_logs_user_created', ['userId', 'createdAt'])
@Index('idx_push_logs_created', ['createdAt'])
export class PushLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** 수신 유저. 전체발송(broadcast) 요약 행은 특정 유저가 없어 NULL. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'varchar', length: 50 })
  type!: string;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  body!: string;

  @Column({ type: 'jsonb', nullable: true })
  data!: Record<string, unknown> | null;

  /** 발송 시도한 활성 토큰 수 (스킵된 경우 0) */
  @Column({ name: 'target_count', type: 'int', default: 0 })
  targetCount!: number;

  @Column({ name: 'success_count', type: 'int', default: 0 })
  successCount!: number;

  @Column({ name: 'failure_count', type: 'int', default: 0 })
  failureCount!: number;

  /**
   * 발송 자체를 건너뛴 사유. 값 예시:
   *  - 'firebase_disabled' | 'messaging_unavailable'
   *  - 'dnd' (방해금지 시간)
   *  - 'active_room' (해당 채팅방 접속 중)
   *  - 'no_tokens'
   *  - 'error' (예외 발생)
   * NULL이면 실제 FCM 발송이 시도된 케이스.
   */
  @Column({ name: 'skip_reason', type: 'varchar', length: 50, nullable: true })
  skipReason!: string | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
