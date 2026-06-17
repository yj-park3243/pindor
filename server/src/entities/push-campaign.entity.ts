import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

// 발송 방식
//  - CRON:        cron_expr 스케줄로 정기 발송 (매일 저녁 / 자동 캠페인)
//  - ONESHOT:     1회성 캠페인 (콜드스타트 등)
//  - EVENT_BATCH: 이벤트성 배치 (현재는 예약용, 미사용)
export type CampaignTrigger = 'CRON' | 'ONESHOT' | 'EVENT_BATCH';

// 대상 선정 방식
//  - ALL_ACTIVE: 전체 활성 유저(디바이스 토큰 보유) — user별 1토큰 dedup
//  - CODE:       key별 타겟 로직을 코드(notification-campaign.worker)에서 계산
//                (휴면/신규/랭킹하락처럼 복잡한 SQL 타겟은 코드 유지, 문구만 DB)
export type CampaignTarget = 'ALL_ACTIVE' | 'CODE';

// 문구 풀에서 1건 선택하는 방식
//  - DAILY_INDEX:  epoch_day % N (날짜별 순환)
//  - RANDOM_NODUP: 직전 발송 본문 제외 랜덤
//  - SINGLE:       항상 첫 문구
export type CampaignRotation = 'DAILY_INDEX' | 'RANDOM_NODUP' | 'SINGLE';

export interface CampaignMessage {
  title: string;
  body: string; // {sportType}, {drop} 등 변수 치환은 발송 코드에서 처리
}

/**
 * 푸시 캠페인 "정의" — 무엇을/언제/누구에게 보낼지.
 * 기존엔 코드에 하드코딩돼 있던 캠페인(자동 캠페인 + 전체발송 cron + 1회성)을 DB로 일원화.
 * 발송 "이력"은 별도: push_logs(전체), notification_campaign_logs(자동 캠페인 쿨다운/KPI).
 */
@Entity('push_campaigns')
export class PushCampaign {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** 코드 연동용 고유 키 — 'DAILY_EVENING', 'INACTIVE_2D', 'COLD_START' 등 */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 50, unique: true })
  key!: string;

  /** 사람이 읽는 이름 */
  @Column({ type: 'varchar', length: 100 })
  name!: string;

  /** 발송 on/off */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  @Column({ name: 'trigger_type', type: 'varchar', length: 20 })
  triggerType!: CampaignTrigger;

  /** cron 표현식(UTC). triggerType=CRON 일 때. 예: '55 8 * * *' = 17:55 KST */
  @Column({ name: 'cron_expr', type: 'varchar', length: 50, nullable: true })
  cronExpr!: string | null;

  @Column({ name: 'target_type', type: 'varchar', length: 20, default: 'ALL_ACTIVE' })
  targetType!: CampaignTarget;

  /** 문구 풀 [{title, body}] */
  @Column({ type: 'jsonb', default: [] })
  messages!: CampaignMessage[];

  @Column({ type: 'varchar', length: 20, default: 'DAILY_INDEX' })
  rotation!: CampaignRotation;

  /** 딥링크 (탭 시 이동). RANK_DROP처럼 sportType이 붙는 경우 prefix만 저장 */
  @Column({ name: 'deep_link', type: 'varchar', length: 200, nullable: true })
  deepLink!: string | null;

  /** 운영 메모 */
  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
