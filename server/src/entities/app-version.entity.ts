import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

/** 광고 네트워크 원격 설정 (app_versions.ad_config) */
export interface AdConfig {
  /** 노출 우선순위. 예: ["cauly", "admob"] — 앞에서부터 시도, 실패 시 다음으로 폴백 */
  order: string[];
  cauly?: { code: string };
  admob?: { nativeId: string };
}

/** 종목별 원격 설정 항목 (app_versions.sport_config 배열의 원소) */
export interface SportConfigItem {
  /** 종목 식별값 — 변경 불가 (예: "GOLF", "BOWLING") */
  value: string;
  /** 앱에 표시할 종목명 (커스텀 가능) */
  label: string;
  /** 노출 여부 — false면 앱 종목 목록에서 숨김 */
  visible: boolean;
}

@Entity('app_versions')
export class AppVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 10 })
  platform!: string; // IOS, ANDROID

  @Column({ name: 'min_version', type: 'varchar', length: 20 })
  minVersion!: string; // 최소 필수 버전 (예: 1.0.0)

  @Column({ name: 'latest_version', type: 'varchar', length: 20 })
  latestVersion!: string; // 최신 버전

  @Column({ name: 'latest_build', type: 'int', default: 1 })
  latestBuild!: number;

  @Column({ name: 'force_update', type: 'boolean', default: false })
  forceUpdate!: boolean; // 강제 업데이트 여부

  @Column({ name: 'update_message', type: 'text', nullable: true })
  updateMessage!: string | null;

  @Column({ name: 'store_url', type: 'text', nullable: true })
  storeUrl!: string | null;

  @Column({ name: 'show_ad', type: 'boolean', default: false })
  showAd!: boolean; // 광고 표시 여부 (원격 토글)

  @Column({ name: 'require_phone_verification', type: 'boolean', default: true })
  requirePhoneVerification!: boolean; // 핸드폰(KCP) 본인인증 강제 여부 (원격 토글)

  @Column({ name: 'ad_config', type: 'jsonb', nullable: true })
  adConfig!: AdConfig | null; // 광고 네트워크 우선순위 + 키 (원격 제어). null이면 앱 기본 동작

  @Column({ name: 'sport_config', type: 'jsonb', nullable: true })
  sportConfig!: SportConfigItem[] | null; // 종목 순서·노출·표시명 원격 제어. null이면 앱 하드코딩 기본값

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
