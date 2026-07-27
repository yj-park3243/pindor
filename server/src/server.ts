import 'reflect-metadata';
import pg from 'pg';
import { Server as SocketServer } from 'socket.io';
import { Queue } from 'bullmq';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { AppDataSource } from './config/database.js';
import { redis, bullmqRedis } from './config/redis.js';
import { initFirebase } from './config/firebase.js';
import { setupSocketGateway } from './modules/chat/chat.gateway.js';
import { NotificationService } from './modules/notifications/notification.service.js';

async function start(): Promise<void> {
  // ─────────────────────────────────────
  // TypeORM synchronize 전 enum 사전 패치
  // TypeORM은 enum에 값 추가 시 _old 타입으로 교체 시도 → 의존 컬럼이 있으면 실패
  // ADD VALUE IF NOT EXISTS로 미리 추가하면 synchronize가 변경 불필요로 인식해 건너뜀
  // ─────────────────────────────────────
  {
    // RDS는 SSL 필수 — AppDataSource와 동일하게 sslmode 적용
    const isRds = env.DATABASE_URL.includes('rds.amazonaws.com');
    const client = new pg.Client({
      connectionString: env.DATABASE_URL.replace(/\?.*$/, ''),
      ssl: isRds ? { rejectUnauthorized: false } : undefined,
    });
    await client.connect();
    try {
      // GameResultStatus: DRAW_AUTO 추가
      await client.query(`DO $$ BEGIN ALTER TYPE "GameResultStatus" ADD VALUE IF NOT EXISTS 'DRAW_AUTO'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
      // RoomType: TEAM_MATCH, TEAM_INTERNAL, OPEN_ROOM 추가
      await client.query(`DO $$ BEGIN ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'TEAM_MATCH'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
      await client.query(`DO $$ BEGIN ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'TEAM_INTERNAL'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
      await client.query(`DO $$ BEGIN ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'OPEN_ROOM'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
      // SportType: POLICE_AND_THIEF 추가 (재미 종목, 매칭 룸 전용)
      await client.query(`DO $$ BEGIN ALTER TYPE "SportType" ADD VALUE IF NOT EXISTS 'POLICE_AND_THIEF'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    } finally {
      await client.end();
    }
  }

  // ─────────────────────────────────────
  // TypeORM 데이터베이스 연결
  // ─────────────────────────────────────
  await AppDataSource.initialize();
  console.info('[Server] Database connected via TypeORM');

  // VERIFICATION_CODE MessageType enum 값 추가 (없으면)
  await AppDataSource.query(
    `DO $$ BEGIN ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'VERIFICATION_CODE'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).catch((e: any) => console.warn('[Server] ALTER TYPE MessageType:', e.message));

  // EMAIL provider enum 값 추가 (없으면)
  await AppDataSource.query(
    `DO $$ BEGIN ALTER TYPE "SocialProvider" ADD VALUE IF NOT EXISTS 'EMAIL'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).catch((e: any) => console.warn('[Server] ALTER TYPE SocialProvider:', e.message));

  // sports_profiles 테이블에 match_message 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE sports_profiles ADD COLUMN IF NOT EXISTS match_message VARCHAR(100);`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE sports_profiles:', e.message));

  // sports_profiles 테이블에 캐주얼 모드 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE sports_profiles
      ADD COLUMN IF NOT EXISTS casual_score INT NOT NULL DEFAULT 1000,
      ADD COLUMN IF NOT EXISTS casual_win INT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS casual_loss INT NOT NULL DEFAULT 0;`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE sports_profiles (casual):', e.message));

  // matches 테이블에 인증번호 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE matches
      ADD COLUMN IF NOT EXISTS requester_verification_code VARCHAR(4),
      ADD COLUMN IF NOT EXISTS opponent_verification_code VARCHAR(4);`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE matches (verification_code):', e.message));

  // match_requests 테이블에 is_casual 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE match_requests ADD COLUMN IF NOT EXISTS is_casual BOOLEAN NOT NULL DEFAULT false;`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE match_requests (is_casual):', e.message));

  // users 테이블에 KCP 본인인증 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE users
      ADD COLUMN IF NOT EXISTS phone_number VARCHAR(30) NULL,
      ADD COLUMN IF NOT EXISTS ci           VARCHAR(100) NULL,
      ADD COLUMN IF NOT EXISTS di           VARCHAR(100) NULL,
      ADD COLUMN IF NOT EXISTS real_name    VARCHAR(50) NULL,
      ADD COLUMN IF NOT EXISTS carrier      VARCHAR(20) NULL,
      ADD COLUMN IF NOT EXISTS is_verified  BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS verified_at  TIMESTAMPTZ NULL;`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE users (kcp):', e.message));

  // CI partial unique index (NULL 제외)
  await AppDataSource.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uidx_users_ci ON users (ci) WHERE ci IS NOT NULL;`
  ).catch((e: any) => console.warn('[Server] CREATE INDEX uidx_users_ci:', e.message));

  // phone_number 인덱스 (NULL 제외)
  await AppDataSource.query(
    `CREATE INDEX IF NOT EXISTS idx_users_phone_number ON users (phone_number) WHERE phone_number IS NOT NULL;`
  ).catch((e: any) => console.warn('[Server] CREATE INDEX idx_users_phone_number:', e.message));

  // RequestType enum에 CASUAL 추가 (없으면)
  await AppDataSource.query(
    `DO $$ BEGIN ALTER TYPE "RequestType" ADD VALUE IF NOT EXISTS 'CASUAL'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).catch((e: any) => console.warn('[Server] ALTER TYPE RequestType (CASUAL):', e.message));

  // pins 테이블에 search_keywords 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE pins ADD COLUMN IF NOT EXISTS search_keywords TEXT[] NOT NULL DEFAULT '{}';`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE pins (search_keywords):', e.message));

  // pin_user_count_boost: 표시용 활동인구 가산값 (실제 user_count는 변경 X)
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS pin_user_count_boost (
      pin_id     UUID PRIMARY KEY REFERENCES pins(id) ON DELETE CASCADE,
      boost      INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE pin_user_count_boost:', e.message));

  // 신규/누락 핀에 20~40 랜덤 boost 시드 (이미 있는 행은 건드리지 않음)
  await AppDataSource.query(`
    INSERT INTO pin_user_count_boost (pin_id, boost)
    SELECT p.id, FLOOR(RANDOM() * 21 + 20)::int
      FROM pins p
      LEFT JOIN pin_user_count_boost b ON b.pin_id = p.id
     WHERE p.is_active = TRUE AND b.pin_id IS NULL
    ON CONFLICT (pin_id) DO NOTHING;
  `).catch((e: any) => console.warn('[Server] SEED pin_user_count_boost:', e.message));

  // pins.updated_at + 메타 변경 트리거 (핀 캐시 버전 계산용)
  // user_count는 랭킹 워커가 빈번히 갱신하므로 updated_at 갱신에서 제외
  await AppDataSource.query(
    `ALTER TABLE pins ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
     UPDATE pins SET updated_at = COALESCE(updated_at, created_at);
     ALTER TABLE pins ALTER COLUMN updated_at SET NOT NULL;
     ALTER TABLE pins ALTER COLUMN updated_at SET DEFAULT NOW();`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE pins (updated_at):', e.message));

  await AppDataSource.query(
    `CREATE OR REPLACE FUNCTION pins_bump_updated_at() RETURNS TRIGGER AS $$
     BEGIN
       IF (
         NEW.name IS DISTINCT FROM OLD.name OR
         NEW.slug IS DISTINCT FROM OLD.slug OR
         NEW.center IS DISTINCT FROM OLD.center OR
         NEW.boundary IS DISTINCT FROM OLD.boundary OR
         NEW.level IS DISTINCT FROM OLD.level OR
         NEW.parent_pin_id IS DISTINCT FROM OLD.parent_pin_id OR
         NEW.region_code IS DISTINCT FROM OLD.region_code OR
         NEW.is_active IS DISTINCT FROM OLD.is_active OR
         NEW.metadata IS DISTINCT FROM OLD.metadata OR
         NEW.search_keywords IS DISTINCT FROM OLD.search_keywords OR
         NEW.allowed_sports IS DISTINCT FROM OLD.allowed_sports OR
         NEW.min_age IS DISTINCT FROM OLD.min_age OR
         NEW.max_age IS DISTINCT FROM OLD.max_age
       ) THEN
         NEW.updated_at = NOW();
       END IF;
       RETURN NEW;
     END;
     $$ LANGUAGE plpgsql;
     DROP TRIGGER IF EXISTS pins_bump_updated_at_trigger ON pins;
     CREATE TRIGGER pins_bump_updated_at_trigger
       BEFORE UPDATE ON pins
       FOR EACH ROW EXECUTE FUNCTION pins_bump_updated_at();`
  ).catch((e: any) => console.warn('[Server] CREATE TRIGGER pins_bump_updated_at:', e.message));

  // pins.center 공간 인덱스(GIST) — getPinSportStats 등 ST_DWithin 반경 질의의 seq-scan 방지.
  await AppDataSource.query(
    `CREATE INDEX IF NOT EXISTS idx_pins_center_gist ON pins USING gist (center);`
  ).catch((e: any) => console.warn('[Server] CREATE INDEX idx_pins_center_gist:', e.message));

  // users: 디바이스 플랫폼(IOS/ANDROID) 기록 컬럼 추가 (없으면)
  // - X-Platform 헤더로 인증된 요청에서 set. NULL이면 옛 빌드 사용자 → iOS로 간주
  await AppDataSource.query(
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS device_platform VARCHAR(10) NULL;`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE users (device_platform):', e.message));

  // app_versions: 핸드폰 본인인증 강제 토글 컬럼 추가 (없으면)
  // - 신규 컬럼 추가 시점에만 platform별 기본값 시드: iOS=true, ANDROID=false (심사 대응)
  // - 컬럼이 이미 있으면 아무 동작 안 함 → 운영 중 변경한 값 보존
  await AppDataSource.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'app_versions' AND column_name = 'require_phone_verification'
      ) THEN
        ALTER TABLE app_versions ADD COLUMN require_phone_verification BOOLEAN;
        UPDATE app_versions
           SET require_phone_verification = CASE WHEN platform = 'ANDROID' THEN FALSE ELSE TRUE END;
        ALTER TABLE app_versions ALTER COLUMN require_phone_verification SET NOT NULL;
        ALTER TABLE app_versions ALTER COLUMN require_phone_verification SET DEFAULT TRUE;
      END IF;
    END $$;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE app_versions (require_phone_verification):', e.message));

  // app_versions: 종목 원격 제어 컬럼 추가 (없으면)
  await AppDataSource.query(
    `ALTER TABLE app_versions ADD COLUMN IF NOT EXISTS sport_config JSONB NULL;`
  ).catch((e: any) => console.warn('[Server] ALTER TABLE app_versions (sport_config):', e.message));

  // teams: 2:2 재포지셔닝 — 기존 클럽형(3~11) 행을 2~4 범위로 클램프 (docs/team-2v2-design.md §1)
  await AppDataSource.query(
    `UPDATE teams SET max_members = 4 WHERE max_members > 4;
     UPDATE teams SET min_members = 2 WHERE min_members > 2;`
  ).catch((e: any) => console.warn('[Server] UPDATE teams (2v2 clamp):', e.message));

  // ─── 캠페인 알림 마이그레이션 ───
  // notification_settings: 캠페인 토글 컬럼 추가
  await AppDataSource.query(`
    ALTER TABLE notification_settings
      ADD COLUMN IF NOT EXISTS inactive_nudge   BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS rank_drop_alert  BOOLEAN NOT NULL DEFAULT TRUE;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE notification_settings (campaign):', e.message));

  // notification_campaign_logs 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS notification_campaign_logs (
      id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id                   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      campaign_type             VARCHAR(40) NOT NULL,
      context                   JSONB NOT NULL DEFAULT '{}',
      sent_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      push_clicked_at           TIMESTAMPTZ,
      resulting_match_request_id UUID
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE notification_campaign_logs:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_ncl_user_type_sent
      ON notification_campaign_logs(user_id, campaign_type, sent_at DESC);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_ncl_user_type_sent:', e.message));

  // ─── 노쇼 신고 시스템 마이그레이션 ───
  // noshow_reports 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS noshow_reports (
      id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id            UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      reporter_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reported_user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reported_profile_id UUID NOT NULL REFERENCES sports_profiles(id) ON DELETE CASCADE,
      status              VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      evidence_urls       TEXT[] NOT NULL DEFAULT '{}',
      reporter_message    TEXT,
      admin_id            UUID REFERENCES admin_accounts(id),
      admin_decision_at   TIMESTAMPTZ,
      admin_memo          TEXT,
      applied_score_change INT,
      applied_ban_hours   INT,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE noshow_reports:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_noshow_status_created
      ON noshow_reports(status, created_at DESC);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_noshow_status_created:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_noshow_reported_user
      ON noshow_reports(reported_user_id, status);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_noshow_reported_user:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_noshow_reporter
      ON noshow_reports(reporter_id, created_at DESC);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_noshow_reporter:', e.message));

  // manner_ratings 테이블 신설
  // UNIQUE: (match_id, rater_id, rated_user_id, source) — USER + NOSHOW_AUTO 같은 매칭에서 둘 다 가능
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS manner_ratings (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      match_id          UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      rater_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rated_user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rated_profile_id  UUID NOT NULL REFERENCES sports_profiles(id) ON DELETE CASCADE,
      score             INT NOT NULL CHECK (score BETWEEN 1 AND 5),
      source            VARCHAR(20) NOT NULL DEFAULT 'USER',
      noshow_report_id  UUID REFERENCES noshow_reports(id) ON DELETE SET NULL,
      voided_at         TIMESTAMPTZ,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(match_id, rater_id, rated_user_id, source)
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE manner_ratings:', e.message));

  // 기존 환경에 UNIQUE(match_id, rater_id, rated_user_id)가 이미 있으면 source 포함으로 교체
  await AppDataSource.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'manner_ratings' AND c.contype = 'u'
          AND pg_get_constraintdef(c.oid) = 'UNIQUE (match_id, rater_id, rated_user_id)'
      ) THEN
        EXECUTE (
          SELECT 'ALTER TABLE manner_ratings DROP CONSTRAINT ' || quote_ident(c.conname)
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          WHERE t.relname = 'manner_ratings' AND c.contype = 'u'
            AND pg_get_constraintdef(c.oid) = 'UNIQUE (match_id, rater_id, rated_user_id)'
          LIMIT 1
        );
        ALTER TABLE manner_ratings
          ADD CONSTRAINT manner_ratings_match_rater_rated_source_uk
          UNIQUE (match_id, rater_id, rated_user_id, source);
      END IF;
    END$$;
  `).catch((e: any) => console.warn('[Server] manner_ratings UNIQUE migration:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_manner_ratings_rated_profile
      ON manner_ratings(rated_profile_id, voided_at);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_manner_ratings_rated_profile:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_manner_ratings_match_rater
      ON manner_ratings(match_id, rater_id);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_manner_ratings_match_rater:', e.message));

  // sports_profiles: noshow_confirmed_count, match_request_ban_until 컬럼 추가
  await AppDataSource.query(`
    ALTER TABLE sports_profiles
      ADD COLUMN IF NOT EXISTS noshow_confirmed_count INT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS match_request_ban_until TIMESTAMPTZ NULL;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE sports_profiles (noshow):', e.message));

  // users: noshow_report_ban_until + false_noshow_count 컬럼 추가
  await AppDataSource.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS noshow_report_ban_until TIMESTAMPTZ NULL,
      ADD COLUMN IF NOT EXISTS false_noshow_count INT NOT NULL DEFAULT 0;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE users (noshow_report_ban):', e.message));

  // pin_ranking_snapshots 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS pin_ranking_snapshots (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pin_id            UUID NOT NULL REFERENCES pins(id) ON DELETE CASCADE,
      sports_profile_id UUID NOT NULL REFERENCES sports_profiles(id) ON DELETE CASCADE,
      user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sport_type        "SportType" NOT NULL,
      rank              INT NOT NULL,
      score             INT NOT NULL,
      snapshot_date     DATE NOT NULL,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(pin_id, sports_profile_id, sport_type, snapshot_date)
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE pin_ranking_snapshots:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_prs_user_date
      ON pin_ranking_snapshots(user_id, snapshot_date DESC);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_prs_user_date:', e.message));

  // disputes: 경기당 1회 이의제기 제한 UNIQUE 인덱스
  await AppDataSource.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_disputes_match_reporter ON disputes(match_id, reporter_id);`
  ).catch((e: any) => console.warn('[Server] CREATE INDEX uq_disputes_match_reporter:', e.message));

  // UserStatus enum에 MERGED 추가 (없으면)
  await AppDataSource.query(
    `DO $$ BEGIN ALTER TYPE "UserStatus" ADD VALUE IF NOT EXISTS 'MERGED'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).catch((e: any) => console.warn('[Server] ALTER TYPE UserStatus (MERGED):', e.message));

  // users: Firebase UID + 계정 병합 컬럼 추가 (없으면)
  await AppDataSource.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS firebase_uid          VARCHAR(128) NULL,
      ADD COLUMN IF NOT EXISTS merged_into_user_id   UUID        NULL REFERENCES users(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS merged_at             TIMESTAMPTZ NULL;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE users (firebase/merge):', e.message));

  // firebase_uid unique index (NULL 제외)
  await AppDataSource.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uidx_users_firebase_uid ON users(firebase_uid) WHERE firebase_uid IS NOT NULL;`
  ).catch((e: any) => console.warn('[Server] CREATE INDEX uidx_users_firebase_uid:', e.message));

  // landing_visits 테이블 (synchronize 백업) + 인덱스
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS landing_visits (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      page        VARCHAR(32) NOT NULL,
      ip          INET,
      user_agent  TEXT,
      platform    VARCHAR(32),
      referrer    TEXT,
      session_id  VARCHAR(64),
      lang        VARCHAR(16),
      screen      VARCHAR(24),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE landing_visits:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_landing_visits_created_at ON landing_visits(created_at DESC);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_landing_visits_created_at:', e.message));

  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_landing_visits_page_created ON landing_visits(page, created_at DESC);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_landing_visits_page_created:', e.message));

  // ─── 매칭 룸(오픈 매칭) 마이그레이션 ───

  // 1. open_room_chat_rooms 테이블 신설 (open_rooms FK 참조 대상이므로 먼저 생성)
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS open_room_chat_rooms (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      open_room_id    UUID UNIQUE,
      status          "RoomStatus" NOT NULL DEFAULT 'ACTIVE',
      last_message_at TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE open_room_chat_rooms:', e.message));

  // 2. open_rooms 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS open_rooms (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      host_user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
      sport_type      "SportType" NOT NULL,
      title           VARCHAR(50),
      description     VARCHAR(200),
      venue_name      VARCHAR(255) NOT NULL,
      venue_location  GEOGRAPHY(Point, 4326) NOT NULL,
      scheduled_at    TIMESTAMPTZ NOT NULL,
      max_members     INT NOT NULL DEFAULT 4 CHECK (max_members BETWEEN 2 AND 40),
      current_members INT NOT NULL DEFAULT 1,
      status          VARCHAR(20) NOT NULL DEFAULT 'OPEN'
                        CHECK (status IN ('OPEN','CLOSED','ENDED','CANCELLED')),
      closed_reason   VARCHAR(20)
                        CHECK (closed_reason IS NULL OR closed_reason IN ('FULL','SCHEDULED')),
      ended_at        TIMESTAMPTZ,
      skip_manner_rating BOOLEAN NOT NULL DEFAULT FALSE,
      chat_room_id    UUID UNIQUE REFERENCES open_room_chat_rooms(id),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE open_rooms:', e.message));

  // open_rooms.skip_manner_rating: 이미 생성된 테이블 대상 보충 (AD-08)
  await AppDataSource.query(`
    ALTER TABLE open_rooms
      ADD COLUMN IF NOT EXISTS skip_manner_rating BOOLEAN NOT NULL DEFAULT FALSE;
  `).catch((e: any) => console.warn('[Server] ALTER open_rooms.skip_manner_rating:', e.message));

  // open_rooms: 내기/성별 컬럼 보충 (1.3.11 기획 추가)
  await AppDataSource.query(`
    ALTER TABLE open_rooms
      ADD COLUMN IF NOT EXISTS is_betting BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS gender_constraint VARCHAR(20) NOT NULL DEFAULT 'ANY';
  `).catch((e: any) => console.warn('[Server] ALTER open_rooms (is_betting, gender_constraint):', e.message));

  // open_room_chat_rooms.open_room_id FK 설정 (open_rooms 생성 후)
  await AppDataSource.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'open_room_chat_rooms'::regclass
           AND conname = 'open_room_chat_rooms_open_room_id_fkey'
      ) THEN
        ALTER TABLE open_room_chat_rooms
          ADD CONSTRAINT open_room_chat_rooms_open_room_id_fkey
          FOREIGN KEY (open_room_id) REFERENCES open_rooms(id) ON DELETE CASCADE;
      END IF;
    END$$;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE open_room_chat_rooms (FK):', e.message));

  // 3. open_room_members 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS open_room_members (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      open_room_id UUID NOT NULL REFERENCES open_rooms(id) ON DELETE CASCADE,
      user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      left_at      TIMESTAMPTZ,
      kicked_at    TIMESTAMPTZ,
      kick_reason  VARCHAR(30)
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE open_room_members:', e.message));

  // 4. open_room_chat_messages 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS open_room_chat_messages (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      chat_room_id UUID NOT NULL REFERENCES open_room_chat_rooms(id) ON DELETE CASCADE,
      sender_id    UUID REFERENCES users(id) ON DELETE SET NULL,
      message_type "MessageType" NOT NULL DEFAULT 'TEXT',
      content      TEXT,
      image_url    TEXT,
      extra_data   JSONB NOT NULL DEFAULT '{}',
      is_deleted   BOOLEAN NOT NULL DEFAULT false,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE open_room_chat_messages:', e.message));

  // 5. open_room_mute 테이블 신설
  await AppDataSource.query(`
    CREATE TABLE IF NOT EXISTS open_room_mute (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      open_room_id UUID NOT NULL REFERENCES open_rooms(id) ON DELETE CASCADE,
      muted_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (user_id, open_room_id)
    );
  `).catch((e: any) => console.warn('[Server] CREATE TABLE open_room_mute:', e.message));

  // 6. 테이블 인덱스
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_open_rooms_status_scheduled ON open_rooms(status, scheduled_at);`).catch((e: any) => console.warn('[Server] idx_open_rooms_status_scheduled:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_open_rooms_sport_status ON open_rooms(sport_type, status);`).catch((e: any) => console.warn('[Server] idx_open_rooms_sport_status:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_open_rooms_host ON open_rooms(host_user_id);`).catch((e: any) => console.warn('[Server] idx_open_rooms_host:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_open_room_members_room ON open_room_members(open_room_id);`).catch((e: any) => console.warn('[Server] idx_open_room_members_room:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_open_room_members_user ON open_room_members(user_id);`).catch((e: any) => console.warn('[Server] idx_open_room_members_user:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_orcm_room_created ON open_room_chat_messages(chat_room_id, created_at DESC);`).catch((e: any) => console.warn('[Server] idx_orcm_room_created:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_orcm_sender ON open_room_chat_messages(sender_id);`).catch((e: any) => console.warn('[Server] idx_orcm_sender:', e.message));
  await AppDataSource.query(`CREATE INDEX IF NOT EXISTS idx_open_room_mute_user ON open_room_mute(user_id);`).catch((e: any) => console.warn('[Server] idx_open_room_mute_user:', e.message));

  // RoomType enum에 OPEN_ROOM 추가 (이미 pg 사전 패치에서 처리됨, 여기서는 no-op)
  await AppDataSource.query(
    `DO $$ BEGIN ALTER TYPE "RoomType" ADD VALUE IF NOT EXISTS 'OPEN_ROOM'; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
  ).catch((e: any) => console.warn('[Server] ALTER TYPE RoomType (OPEN_ROOM):', e.message));

  // notification_settings: open_room 컬럼 추가
  await AppDataSource.query(`
    ALTER TABLE notification_settings
      ADD COLUMN IF NOT EXISTS open_room BOOLEAN NOT NULL DEFAULT TRUE;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE notification_settings (open_room):', e.message));

  // manner_ratings: match_id nullable 전환 + open_room_id 컬럼 추가
  await AppDataSource.query(`
    ALTER TABLE manner_ratings
      ALTER COLUMN match_id DROP NOT NULL;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE manner_ratings (match_id nullable):', e.message));

  await AppDataSource.query(`
    ALTER TABLE manner_ratings
      ADD COLUMN IF NOT EXISTS open_room_id UUID REFERENCES open_rooms(id) ON DELETE SET NULL;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE manner_ratings (open_room_id):', e.message));

  // manner_ratings: 기존 전체 UNIQUE 제약 → 부분 인덱스로 교체
  // 기존 UNIQUE(match_id, rater_id, rated_user_id, source) 제약 이름은 환경마다 다를 수 있으므로 이름으로 탐색 후 제거
  await AppDataSource.query(`
    DO $$
    DECLARE v_conname TEXT;
    BEGIN
      SELECT c.conname INTO v_conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname = 'manner_ratings'
         AND c.contype = 'u'
       LIMIT 1;
      IF v_conname IS NOT NULL THEN
        EXECUTE 'ALTER TABLE manner_ratings DROP CONSTRAINT ' || quote_ident(v_conname);
      END IF;
    END$$;
  `).catch((e: any) => console.warn('[Server] DROP CONSTRAINT manner_ratings unique:', e.message));

  // manner_ratings: source 컬럼에 OPEN_ROOM 값이 오가능하도록 (VARCHAR 컬럼이므로 별도 ALTER 불필요)
  // CHECK 제약 — match_id/open_room_id 둘 중 하나만 NOT NULL
  await AppDataSource.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'manner_ratings'::regclass
           AND conname = 'chk_manner_rating_source_ref'
      ) THEN
        ALTER TABLE manner_ratings
          ADD CONSTRAINT chk_manner_rating_source_ref
            CHECK (
              (match_id IS NOT NULL AND open_room_id IS NULL) OR
              (match_id IS NULL AND open_room_id IS NOT NULL)
            );
      END IF;
    END$$;
  `).catch((e: any) => console.warn('[Server] ADD CONSTRAINT chk_manner_rating_source_ref:', e.message));

  // manner_ratings: 부분 UNIQUE 인덱스 (match 기준)
  await AppDataSource.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_manner_ratings_match
      ON manner_ratings(match_id, rater_id, rated_user_id, source)
      WHERE match_id IS NOT NULL;
  `).catch((e: any) => console.warn('[Server] CREATE INDEX uq_manner_ratings_match:', e.message));

  // manner_ratings: 부분 UNIQUE 인덱스 (open_room 기준)
  await AppDataSource.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_manner_ratings_open_room
      ON manner_ratings(open_room_id, rater_id, rated_user_id, source)
      WHERE open_room_id IS NOT NULL;
  `).catch((e: any) => console.warn('[Server] CREATE INDEX uq_manner_ratings_open_room:', e.message));

  // open_room_members: last_read_at 컬럼 추가 (읽음 확인 기능)
  await AppDataSource.query(`
    ALTER TABLE open_room_members ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMPTZ;
  `).catch((e: any) => console.warn('[Server] ALTER TABLE open_room_members (last_read_at):', e.message));

  // open_room_members: 활성 멤버 부분 UNIQUE 인덱스 (재참여 허용, 강퇴자만 차단)
  await AppDataSource.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_open_room_members_active
      ON open_room_members(open_room_id, user_id)
      WHERE left_at IS NULL AND kicked_at IS NULL;
  `).catch((e: any) => console.warn('[Server] CREATE INDEX uq_open_room_members_active:', e.message));

  // open_room_members: 강퇴자 부분 UNIQUE 인덱스 (동일 방 재참여 원천 차단)
  await AppDataSource.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_open_room_members_kicked
      ON open_room_members(open_room_id, user_id)
      WHERE kicked_at IS NOT NULL;
  `).catch((e: any) => console.warn('[Server] CREATE INDEX uq_open_room_members_kicked:', e.message));

  // open_room_members: 활성 멤버 조회 최적화 부분 인덱스
  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_open_room_members_active
      ON open_room_members(open_room_id)
      WHERE left_at IS NULL AND kicked_at IS NULL;
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_open_room_members_active:', e.message));

  // open_rooms: venue_location GiST 인덱스 (synchronize는 공간 인덱스 타입 미지원)
  await AppDataSource.query(`
    CREATE INDEX IF NOT EXISTS idx_open_rooms_venue_location
      ON open_rooms USING gist(venue_location);
  `).catch((e: any) => console.warn('[Server] CREATE INDEX idx_open_rooms_venue_location:', e.message));

  // 방장 탈퇴 시 OPEN/CLOSED 룸 → CANCELLED 전이 트리거
  await AppDataSource.query(`
    CREATE OR REPLACE FUNCTION fn_cancel_open_rooms_on_host_delete()
    RETURNS TRIGGER AS $$
    BEGIN
      UPDATE open_rooms
         SET status = 'CANCELLED', updated_at = now()
       WHERE host_user_id = OLD.id
         AND status IN ('OPEN', 'CLOSED');
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_cancel_open_rooms_on_host_delete ON users;
    CREATE TRIGGER trg_cancel_open_rooms_on_host_delete
      BEFORE DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION fn_cancel_open_rooms_on_host_delete();
  `).catch((e: any) => console.warn('[Server] CREATE TRIGGER trg_cancel_open_rooms_on_host_delete:', e.message));

  // ─────────────────────────────────────
  // Firebase 초기화
  // ─────────────────────────────────────
  initFirebase();

  // ─────────────────────────────────────
  // Fastify 앱 생성
  // ─────────────────────────────────────
  const fastify = await createApp();

  // ─────────────────────────────────────
  // Fastify 서버 시작 후 Socket.io 연결
  // ─────────────────────────────────────
  await fastify.listen({ port: env.PORT, host: '0.0.0.0' });

  console.info(`[Server] API running on port ${env.PORT}`);
  console.info(`[Server] Environment: ${env.NODE_ENV}`);
  if (env.NODE_ENV !== 'production') {
    console.info(`[Server] API Docs: http://localhost:${env.PORT}/docs`);
    console.info(`[Server] Health: http://localhost:${env.PORT}/health`);
  }

  // Socket.io를 Fastify의 내부 HTTP 서버에 직접 연결
  const io = new SocketServer(fastify.server, {
    path: '/ws',
    cors: {
      origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 30000,
    pingInterval: 15000,
  });

  // ─────────────────────────────────────
  // BullMQ 큐 초기화
  // ─────────────────────────────────────
  const pushQueue = new Queue('send-push', { connection: bullmqRedis });

  // ─────────────────────────────────────
  // NotificationService (Socket + Push 통합)
  // ─────────────────────────────────────
  const notificationService = new NotificationService(io, redis, pushQueue);

  // 전역으로 접근 가능하게 설정 (서비스 간 의존성 주입 대신 간단히 처리)
  (global as any).__notificationService = notificationService;
  (global as any).__io = io;

  // ─────────────────────────────────────
  // Socket.io 게이트웨이 설정
  // ─────────────────────────────────────
  setupSocketGateway(io, redis);

  // ─────────────────────────────────────
  // Redis pub/sub 구독 (워커→메인 서버 알림)
  // 주의: 수평 확장(멀티 인스턴스) 시 이 pub/sub 수신은 단일 인스턴스로 제한해야
  // 동일 이벤트 중복 emit을 막을 수 있다 (현재는 단일 프로세스 전제).
  // ─────────────────────────────────────
  const subClient = redis.duplicate();
  await subClient.subscribe('system_notification', 'push_notification', 'match_lifecycle', 'match_lifecycle_user', 'chat_room_message');

  subClient.on('message', async (channel, message) => {
    try {
      const payload = JSON.parse(message);

      if (channel === 'system_notification' || channel === 'push_notification') {
        await notificationService.send(payload);
      }

      // 매칭 라이프사이클 이벤트 → Socket.io 룸으로 직접 전달
      if (channel === 'match_lifecycle') {
        const { event, requestId, matchId, data } = payload;

        if (event === 'MATCH_FOUND' && requestId) {
          // 매칭 요청 룸에 매칭 성사 이벤트 전송
          io.to(`matchrequest:${requestId}`).emit('MATCH_FOUND', data);
        } else if (event === 'MATCH_STATUS_CHANGED' && matchId) {
          // 매칭 룸에 상태 변경 이벤트 전송
          io.to(`match:${matchId}`).emit('MATCH_STATUS_CHANGED', data);
        } else if (event === 'MATCH_MET_UPDATED' && matchId) {
          // 우리 만났어요 confirm 상태 변경 이벤트 전송
          io.to(`match:${matchId}`).emit('MATCH_MET_UPDATED', data);
        }
      }

      // 매칭 라이프사이클 — user 단위 발행 (매칭 룸 미참여자 보정)
      if (channel === 'match_lifecycle_user') {
        const { event, userId, data } = payload;
        if (event && userId) {
          io.to(`user:${userId}`).emit(event, data);
        }
      }

      // 채팅방 시스템 메시지 → 해당 채팅 룸으로 브로드캐스트
      if (channel === 'chat_room_message') {
        const { roomId, message: msgData } = payload;
        if (roomId && msgData) {
          io.to(`room:${roomId}`).emit('NEW_MESSAGE', msgData);
        }
      }
    } catch (err) {
      console.error('[Redis Sub] Message parse error:', err);
    }
  });

  // ─────────────────────────────────────
  // 캠페인 알림 워커 + Cron 등록
  // ─────────────────────────────────────
  {
    const { registerCampaignCronJobs } = await import('./workers/notification-campaign.worker.js');
    await registerCampaignCronJobs();
  }

  // ─────────────────────────────────────
  // 노쇼 신고 정리 워커 Cron 등록
  // ─────────────────────────────────────
  {
    const { registerNoshowCleanupCron } = await import('./workers/noshow-cleanup.worker.js');
    await registerNoshowCleanupCron();
  }

  // ─────────────────────────────────────
  // 푸시 발송 내역 7일 정리 워커 Cron 등록
  // ─────────────────────────────────────
  {
    const { registerPushLogCleanupCron } = await import('./workers/push-log-cleanup.worker.js');
    await registerPushLogCleanupCron();
  }

  // ─────────────────────────────────────
  // 유저 활동 로그 7일 정리 워커 Cron 등록
  // ─────────────────────────────────────
  {
    const { registerActivityLogCleanupCron } = await import('./workers/activity-log-cleanup.worker.js');
    await registerActivityLogCleanupCron();
  }

  // ─────────────────────────────────────
  // 핀 표시용 boost 일일 증가 워커 Cron 등록
  // ─────────────────────────────────────
  {
    const { registerPinBoostIncrementCron } = await import('./workers/pin-boost-increment.worker.js');
    await registerPinBoostIncrementCron();
  }

  // ─────────────────────────────────────
  // 서버 자원 사용량 5분 수집 + 30일 retention cleanup
  // ─────────────────────────────────────
  {
    const { registerServerMetricsCron } = await import('./workers/server-metrics.worker.js');
    registerServerMetricsCron();
  }

  // ─────────────────────────────────────
  // 매칭 수락 타임아웃 워커 (항상 활성화 — BullMQ delayed job 처리용)
  // ─────────────────────────────────────
  await import('./workers/match-accept-timeout.worker.js');

  // ─────────────────────────────────────
  // 경기 결과 자동 확정 워커 (항상 활성화 — 3분 delayed job 처리용)
  // ─────────────────────────────────────
  await import('./workers/game-auto-resolve.worker.js');

  // ─────────────────────────────────────
  // 오픈 매칭 룸 워커 (CLOSE/END/REMIND delayed job 처리)
  // ─────────────────────────────────────
  {
    const { registerOpenRoomWorker } = await import('./workers/open-room.worker.js');
    registerOpenRoomWorker();
  }

  // ─────────────────────────────────────
  // 주기적 작업 스케줄
  // ─────────────────────────────────────
  {
    const { processExpiredMatchRequests } = await import('./workers/match-expiry.worker.js');
    const { scheduleDeadlineWarnings } = await import('./workers/result-deadline.worker.js');
    const { rankingRefreshQueue } = await import('./workers/ranking-refresh.worker.js');
    const { processMatchingQueue } = await import('./workers/matching-queue.worker.js');
    const { processAutoResolveGames } = await import('./workers/auto-resolve.worker.js');

    // 5분마다 만료된 매칭 요청 처리
    setInterval(processExpiredMatchRequests, 5 * 60 * 1000);

    // 1시간마다 기한 임박 경기 알림
    setInterval(scheduleDeadlineWarnings, 60 * 60 * 1000);

    // 1시간마다 랭킹 갱신
    setInterval(async () => {
      await rankingRefreshQueue.add('refresh-all', {});
    }, 60 * 60 * 1000);

    // 매칭 큐 워커 (동적 폴링: WAITING 있으면 10초, 없으면 60초)
    let matchQueueInterval = 10000;
    const runMatchQueue = async () => {
      try {
        const hasWaiting = await processMatchingQueue();
        matchQueueInterval = hasWaiting ? 10000 : 60000;
      } catch (e) {
        console.error(e);
      }
      setTimeout(runMatchQueue, matchQueueInterval);
    };
    setTimeout(runMatchQueue, 10000);

    // 5분마다 경기 결과 자동 확정 백업 폴링 (3일 무입력 → 무승부, 3분 단측 → 채택)
    // BullMQ delayed job이 메인이지만, 누락 방지를 위한 백업
    setInterval(() => processAutoResolveGames().catch(console.error), 5 * 60 * 1000);

    // 5분마다 리그 라이프사이클 (SCHEDULED→ACTIVE→ENDED→ARCHIVED + 시작/마감/종료/수상 푸시)
    const { runLeagueLifecycle } = await import('./workers/league-lifecycle.worker.js');
    setInterval(() => runLeagueLifecycle().catch(console.error), 5 * 60 * 1000);

    // 1시간마다 팀 결과 확인 무응답 72h 자동 확정 (docs/team-2v2-design.md §4.4)
    const { TeamsService } = await import('./modules/teams/teams.service.js');
    const teamsSweep = new TeamsService(notificationService);
    setInterval(() => {
      teamsSweep.autoConfirmOverdueTeamResults().catch((e) => console.error('[team-result-autoconfirm]', e));
    }, 60 * 60 * 1000);
  }

  // ─────────────────────────────────────
  // Graceful Shutdown
  // ─────────────────────────────────────
  const shutdown = async (signal: string) => {
    console.info(`[Server] ${signal} received, shutting down...`);

    try {
      await fastify.close();
      await AppDataSource.destroy();
      await redis.quit();
      await subClient.quit();
      console.info('[Server] Gracefully shut down');
      process.exit(0);
    } catch {
      process.exit(1);
    }

    // 10초 후 강제 종료
    setTimeout(() => {
      console.error('[Server] Forced shutdown after timeout');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('uncaughtException', (err) => {
    console.error('[Server] Uncaught exception:', err);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[Server] Unhandled rejection:', reason);
    process.exit(1);
  });
}

start().catch((err) => {
  console.error('[Server] Failed to start:', err);
  process.exit(1);
});
