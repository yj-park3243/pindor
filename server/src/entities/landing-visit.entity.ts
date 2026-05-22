import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('landing_visits')
@Index('idx_landing_visits_created_at', ['createdAt'])
@Index('idx_landing_visits_page_created', ['page', 'createdAt'])
export class LandingVisit {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 32 })
  page!: string;

  @Column({ type: 'inet', nullable: true })
  ip!: string | null;

  @Column({ name: 'user_agent', type: 'text', nullable: true })
  userAgent!: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  platform!: string | null; // 'ios' | 'android' | 'desktop' | 'bot' | 'unknown'

  @Column({ type: 'text', nullable: true })
  referrer!: string | null;

  @Column({ name: 'session_id', type: 'varchar', length: 64, nullable: true })
  sessionId!: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  lang!: string | null;

  @Column({ type: 'varchar', length: 24, nullable: true })
  screen!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
