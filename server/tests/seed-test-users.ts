/**
 * 테스트용 가짜 유저 100명 생성 스크립트
 * 실행: npx tsx tests/seed-test-users.ts
 *
 * (2026-07-09) Prisma 제거 후 방치돼 있던 것을 TypeORM(AppDataSource) raw SQL 로 재작성.
 * 출력: tests/test-users.json (id/email/nickname/score/tier/sportsProfileId/token)
 */

import 'reflect-metadata';
import 'dotenv/config';
import { SignJWT } from 'jose';
import { writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { AppDataSource } from '../src/config/database.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─────────────────────────────────────
// 컬러 출력 헬퍼
// ─────────────────────────────────────

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red:   (s: string) => `\x1b[31m${s}\x1b[0m`,
  blue:  (s: string) => `\x1b[34m${s}\x1b[0m`,
  yellow:(s: string) => `\x1b[33m${s}\x1b[0m`,
  bold:  (s: string) => `\x1b[1m${s}\x1b[0m`,
};

// ─────────────────────────────────────
// JWT 토큰 생성 (jwt.ts 동일 방식)
// ─────────────────────────────────────

async function signTestAccessToken(userId: string, email: string): Promise<string> {
  const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
  // 테스트 토큰은 30일 유효
  const expiresIn = 30 * 24 * 3600;

  return new SignJWT({ userId, email, type: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresIn)
    .setIssuer('sportsmatch')
    .sign(secret);
}

// ─────────────────────────────────────
// 티어 계산 (점수 기준)
// ─────────────────────────────────────

function calcTier(score: number): 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM' {
  if (score >= 1650) return 'PLATINUM';
  if (score >= 1350) return 'GOLD';
  if (score >= 1100) return 'SILVER';
  return 'BRONZE';
}

// ─────────────────────────────────────
// 랜덤 유틸
// ─────────────────────────────────────

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randFloat(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// 나이로 birthDate 계산 (만 나이 기준)
function ageToBirthDate(age: number): string {
  const now = new Date();
  const birthYear = now.getFullYear() - age;
  return `${birthYear}-07-01`;
}

// ─────────────────────────────────────
// 기존 테스트 유저 정리 (FK cascade 가 없어 자식부터 수동 삭제)
// ─────────────────────────────────────

async function cleanupExistingTestUsers(): Promise<void> {
  console.log(c.blue('[INFO] 기존 테스트 유저 정리 중...'));

  const users: Array<{ id: string }> = await AppDataSource.query(
    `SELECT id FROM users WHERE nickname LIKE 'test_user_%'`,
  );
  if (users.length === 0) {
    console.log(c.blue('[INFO] 기존 테스트 유저 없음'));
    return;
  }
  const ids = users.map((u) => u.id);
  const Z = ['00000000-0000-0000-0000-000000000000'];
  const idArr = ids.length ? ids : Z;

  const profs: Array<{ id: string }> = await AppDataSource.query(
    `SELECT id FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [idArr],
  );
  const pids = profs.map((p) => p.id);
  const pidArr = pids.length ? pids : Z;

  await AppDataSource.query(
    `DELETE FROM auto_match_offers WHERE candidate_profile_id = ANY($1::uuid[])
       OR request_id IN (SELECT id FROM match_requests WHERE requester_id = ANY($2::uuid[]))`,
    [pidArr, idArr],
  );

  const matches: Array<{ id: string; chat_room_id: string | null }> = await AppDataSource.query(
    `SELECT id, chat_room_id FROM matches
      WHERE requester_profile_id = ANY($1::uuid[]) OR opponent_profile_id = ANY($1::uuid[])`,
    [pidArr],
  );
  const mids = matches.map((m) => m.id);
  const crids = matches.map((m) => m.chat_room_id).filter(Boolean);
  if (mids.length) {
    await AppDataSource.query(`DELETE FROM result_confirmations WHERE game_id IN (SELECT id FROM games WHERE match_id = ANY($1::uuid[]))`, [mids]).catch(() => {});
    await AppDataSource.query(`DELETE FROM games WHERE match_id = ANY($1::uuid[])`, [mids]).catch(() => {});
    await AppDataSource.query(`DELETE FROM match_acceptances WHERE match_id = ANY($1::uuid[])`, [mids]);
    await AppDataSource.query(`DELETE FROM matches WHERE id = ANY($1::uuid[])`, [mids]);
  }
  if (crids.length) {
    await AppDataSource.query(`DELETE FROM messages WHERE chat_room_id = ANY($1::uuid[])`, [crids]);
    await AppDataSource.query(`DELETE FROM chat_rooms WHERE id = ANY($1::uuid[])`, [crids]);
  }

  // 게시판 (post 자식 → post 순서)
  const posts: Array<{ id: string }> = await AppDataSource.query(
    `SELECT id FROM posts WHERE author_id = ANY($1::uuid[])`, [idArr],
  ).catch(() => [] as Array<{ id: string }>);
  const postIds = posts.map((p) => p.id);
  if (postIds.length) {
    for (const [t, col] of [['comments', 'post_id'], ['post_likes', 'post_id'], ['post_images', 'post_id']] as const) {
      await AppDataSource.query(`DELETE FROM ${t} WHERE ${col} = ANY($1::uuid[])`, [postIds]).catch(() => {});
    }
  }
  for (const [t, col] of [['comments', 'author_id'], ['post_likes', 'user_id']] as const) {
    await AppDataSource.query(`DELETE FROM ${t} WHERE ${col} = ANY($1::uuid[])`, [idArr]).catch(() => {});
  }
  await AppDataSource.query(`DELETE FROM posts WHERE author_id = ANY($1::uuid[])`, [idArr]).catch(() => {});

  for (const [table, col] of [
    ['team_chat_room_members', 'user_id'],
    ['team_invites', 'invitee_user_id'],
    ['team_invites', 'inviter_user_id'],
    ['team_members', 'user_id'],
    ['match_requests', 'requester_id'],
    ['auto_match_targets', 'user_id'],
    ['device_tokens', 'user_id'],
    ['notification_settings', 'user_id'],
    ['notifications', 'user_id'],
    ['score_histories', 'user_id'],
    ['user_pins', 'user_id'],
    ['pin_activities', 'user_id'],
    ['user_locations', 'user_id'],
    ['social_accounts', 'user_id'],
  ] as const) {
    await AppDataSource.query(
      `DELETE FROM ${table} WHERE ${col} = ANY($1::uuid[])`, [idArr],
    ).catch(() => { /* 테이블/컬럼 없으면 무시 */ });
  }
  await AppDataSource.query(
    `DELETE FROM user_blocks WHERE blocker_id = ANY($1::uuid[]) OR blocked_id = ANY($1::uuid[])`, [idArr],
  ).catch(() => {});
  await AppDataSource.query(
    `DELETE FROM ranking_entries WHERE sports_profile_id = ANY($1::uuid[])`, [pidArr],
  ).catch(() => {});
  await AppDataSource.query(`DELETE FROM sports_profiles WHERE user_id = ANY($1::uuid[])`, [idArr]);
  await AppDataSource.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [idArr]);

  console.log(c.yellow(`[INFO] 기존 테스트 유저 ${users.length}명 삭제 완료`));
}

// ─────────────────────────────────────
// 유저 생성 메인 로직
// ─────────────────────────────────────

export interface TestUser {
  id: string;
  email: string;
  nickname: string;
  gender: 'MALE' | 'FEMALE';
  age: number;
  score: number;
  tier: 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM';
  sportsProfileId: string;
  token: string;
}

async function seedTestUsers(): Promise<TestUser[]> {
  console.log(c.bold(c.blue('\n=========================================')));
  console.log(c.bold(c.blue('   테스트 유저 시드 스크립트 시작')));
  console.log(c.bold(c.blue('=========================================\n')));

  if (!process.env.JWT_SECRET) {
    console.error(c.red('[ERROR] JWT_SECRET 환경변수가 설정되지 않았습니다.'));
    process.exit(1);
  }

  await cleanupExistingTestUsers();

  console.log(c.blue('[INFO] 100명의 테스트 유저 생성 시작...'));

  const testUsers: TestUser[] = [];

  // 강남구 역삼동 중심 좌표 (37.5009, 127.0363)
  const BASE_LAT = 37.5009;
  const BASE_LNG = 127.0363;
  const COORD_RANGE = 0.05;

  for (let i = 1; i <= 100; i++) {
    const num = String(i).padStart(3, '0');
    const nickname = `test_user_${num}`;
    const email = `test_user_${num}@sportsmatch.test`;
    const gender = (i <= 50 ? 'MALE' : 'FEMALE') as 'MALE' | 'FEMALE';
    const age = randInt(15, 55);
    const score = randInt(800, 1600);
    const tier = calcTier(score);
    const birthDate = ageToBirthDate(age);
    const lat = BASE_LAT + randFloat(-COORD_RANGE, COORD_RANGE);
    const lng = BASE_LNG + randFloat(-COORD_RANGE, COORD_RANGE);

    try {
      const { userId, profileId } = await AppDataSource.transaction(async (manager) => {
        // 1) User (매칭 필터 통과용 gender/birth_date/last_login_at 포함)
        const userRows = await manager.query(
          `INSERT INTO users (email, nickname, status, gender, birth_date, is_verified, setup_step, last_login_at)
           VALUES ($1, $2, 'ACTIVE', $3, $4::date, true, 4, now())
           RETURNING id`,
          [email, nickname, gender, birthDate],
        );
        const uid = userRows[0].id as string;

        // 2) SocialAccount (KAKAO 더미)
        await manager.query(
          `INSERT INTO social_accounts (user_id, provider, provider_id)
           VALUES ($1::uuid, 'KAKAO', $2)`,
          [uid, `test_kakao_${num}`],
        );

        // 3) UserLocation (PostGIS)
        await manager.query(
          `INSERT INTO user_locations (user_id, current_point, home_point, home_address, match_radius_km, updated_at)
           VALUES ($1::uuid, ST_GeogFromText($2), ST_GeogFromText($2), '서울 강남구 역삼동', 10.0, now())`,
          [uid, `POINT(${lng} ${lat})`],
        );

        // 4) 더미 디바이스 토큰 (매칭 요청의 MATCH_NO_DEVICE_TOKEN 가드 통과용)
        await manager.query(
          `INSERT INTO device_tokens (user_id, token, platform, is_active)
           VALUES ($1::uuid, $2, 'IOS'::"DevicePlatform", true)`,
          [uid, `seed_dummy_token_${num}`],
        );

        // 5) SportsProfile (GOLF)
        const profRows = await manager.query(
          `INSERT INTO sports_profiles (user_id, sport_type, display_name, initial_score, current_score, tier, is_active)
           VALUES ($1::uuid, 'GOLF'::"SportType", $2, $3, $4, $5::"Tier", true)
           RETURNING id`,
          [uid, nickname, score, score, tier],
        );

        return { userId: uid, profileId: profRows[0].id as string };
      });

      const token = await signTestAccessToken(userId, email);

      testUsers.push({
        id: userId,
        email,
        nickname,
        gender,
        age,
        score,
        tier,
        sportsProfileId: profileId,
        token,
      });

      if (i % 10 === 0) {
        console.log(c.green(`[PASS] ${i}명 생성 완료 (최근: ${nickname}, ${gender}, ${age}세, ${score}점 ${tier})`));
      }
    } catch (err) {
      console.error(c.red(`[FAIL] ${nickname} 생성 실패:`), err);
      throw err;
    }
  }

  // JSON 파일로 저장
  const outputPath = join(__dirname, 'test-users.json');
  writeFileSync(outputPath, JSON.stringify(testUsers, null, 2), 'utf-8');

  console.log(c.bold(c.green(`\n[DONE] 테스트 유저 ${testUsers.length}명 생성 완료`)));
  console.log(c.blue(`[INFO] 결과 저장: ${outputPath}`));

  // 통계 출력
  const males = testUsers.filter(u => u.gender === 'MALE').length;
  const females = testUsers.filter(u => u.gender === 'FEMALE').length;
  const tiers = {
    BRONZE: testUsers.filter(u => u.tier === 'BRONZE').length,
    SILVER: testUsers.filter(u => u.tier === 'SILVER').length,
    GOLD: testUsers.filter(u => u.tier === 'GOLD').length,
    PLATINUM: testUsers.filter(u => u.tier === 'PLATINUM').length,
  };
  const avgAge = Math.round(testUsers.reduce((s, u) => s + u.age, 0) / testUsers.length);
  const avgScore = Math.round(testUsers.reduce((s, u) => s + u.score, 0) / testUsers.length);

  console.log(c.bold('\n[통계]'));
  console.log(`  성별: MALE ${males}명 / FEMALE ${females}명`);
  console.log(`  평균 나이: ${avgAge}세`);
  console.log(`  평균 점수: ${avgScore}`);
  console.log(`  티어 분포: BRONZE ${tiers.BRONZE} / SILVER ${tiers.SILVER} / GOLD ${tiers.GOLD} / PLATINUM ${tiers.PLATINUM}`);

  return testUsers;
}

// ─────────────────────────────────────
// 엔트리 포인트
// ─────────────────────────────────────

async function main() {
  try {
    await AppDataSource.initialize();
    await seedTestUsers();
  } catch (err) {
    console.error(c.red('[ERROR] 시드 실패:'), err);
    process.exitCode = 1;
  } finally {
    await AppDataSource.destroy().catch(() => {});
  }
}

main();
