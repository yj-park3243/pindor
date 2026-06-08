import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
} from 'typeorm';
import { PinLevel, SportType } from './enums.js';

@Entity('pins')
export class Pin {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 100 })
  name!: string;

  @Column({ type: 'varchar', length: 100, unique: true })
  slug!: string;

  @Column({
    name: 'center',
    type: 'geography',
    spatialFeatureType: 'Point',
    srid: 4326,
  })
  center!: object;

  @Column({
    name: 'boundary',
    type: 'geography',
    spatialFeatureType: 'Polygon',
    srid: 4326,
    nullable: true,
  })
  boundary!: object | null;

  @Column({ type: 'enum', enum: PinLevel, enumName: 'PinLevel' })
  level!: PinLevel;

  @Column({ name: 'parent_pin_id', type: 'uuid', nullable: true })
  parentPinId!: string | null;

  @Column({ name: 'region_code', type: 'varchar', length: 10, nullable: true })
  regionCode!: string | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @Column({ name: 'user_count', type: 'int', default: 0 })
  userCount!: number;

  @Column({ type: 'jsonb', default: {} })
  metadata!: Record<string, unknown>;

  // 검색용 키워드 (도/시 등): 예) 성남시청 → ['성남', '경기', '경기도']
  @Column({ name: 'search_keywords', type: 'text', array: true, default: () => "'{}'::text[]" })
  searchKeywords!: string[];

  // 핀 접근 제약 (null = 제한 없음 = 전체 허용). design-pin-access-control.md 참조.
  // 허용 종목: null/빈배열 = 전체 허용. 값이 있으면 해당 종목만 매칭/리그 가능.
  @Column({ name: 'allowed_sports', type: 'text', array: true, nullable: true })
  allowedSports!: SportType[] | null;

  // 연령 제약 (생일 기반, 본인인증 birthDate로 검증). null = 제한 없음.
  @Column({ name: 'min_age', type: 'int', nullable: true })
  minAge!: number | null;

  @Column({ name: 'max_age', type: 'int', nullable: true })
  maxAge!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  // DB 트리거(pins_bump_updated_at)가 메타 변경 시에만 갱신 — ORM 자동 갱신 비사용
  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'NOW()' })
  updatedAt!: Date;

  // Self-referencing relations
  @ManyToOne('Pin', 'childPins', { nullable: true })
  @JoinColumn({ name: 'parent_pin_id' })
  parentPin!: Pin | null;

  @OneToMany('Pin', 'parentPin')
  childPins!: Pin[];
}
