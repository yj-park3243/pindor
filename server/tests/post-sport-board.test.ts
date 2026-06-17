/**
 * 게시판 종목 통합(핀 무관) — PinsService 실코드 통합 테스트
 *
 * 변경 검증: 게시판을 "핀별 분리"에서 "종목 단위 통합"으로 바꾼 뒤,
 *   1) 같은 종목 글이 핀과 무관하게 한 목록에 모이고 (종목 전역),
 *   2) 다른 핀의 글도 진입핀 경로로 상세/좋아요/댓글이 정상 동작하며 (404 없음),
 *   3) 종목 필터 자체는 여전히 작동하는지 (다른 종목 글은 섞이지 않음)
 *   를 PinsService 본체로 검증한다.
 *
 * SEPARATE_POSTS_BY_PIN=false(현재) 기준. true로 되돌리면 검증 1·2가 핀별로 갈려 실패한다.
 *
 * 격리: 닉네임 prefix 'psb_' 유저 + slug 'psb-test-pin-a/b' 전용 핀. 마지막에 일괄 정리.
 *
 * 실행(로컬 개발 DB + Redis):
 *   npx tsx tests/post-sport-board.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { PinsService } from '../src/modules/pins/pins.service.js';
import { User } from '../src/entities/index.js';
import { PostCategory } from '../src/entities/enums.js';
import { AppError } from '../src/shared/errors/app-error.js';
import type { INotificationService, NotificationPayload } from '../src/shared/types/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const NICK_PREFIX = 'psb_';
const PIN_SLUG_A = 'psb-test-pin-a';
const PIN_SLUG_B = 'psb-test-pin-b';

const query = (sql: string, params?: any[]) => AppDataSource.query(sql, params);

class MockNotif implements INotificationService {
  sent: NotificationPayload[] = [];
  async send(p: NotificationPayload): Promise<void> { this.sent.push(p); }
  async sendBulk(ps: NotificationPayload[]): Promise<void> { this.sent.push(...ps); }
}

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(c.green(`  ✓ ${name}`)); }
  else { failed++; console.log(c.red(`  ✗ ${name} ${detail}`)); }
}

async function ensureTestPin(slug: string): Promise<string> {
  const rows = await query(
    `INSERT INTO pins (name, slug, center, level)
     SELECT $1, $2, center, level FROM pins LIMIT 1
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [slug, slug],
  );
  if (!rows[0]) throw new Error('pins 테이블에 최소 1개 핀이 필요합니다(level/center 참조용).');
  return rows[0].id;
}

let idxCounter = 0;
async function createTestUser(pinId: string): Promise<string> {
  const userRepo = AppDataSource.getRepository(User);
  const nickname = `${NICK_PREFIX}${idxCounter++}`;
  const user = await userRepo.save(
    userRepo.create({
      nickname,
      status: 'ACTIVE' as any,
      isVerified: true,
      favoritePinId: pinId,
      preferredSportType: 'GOLF',
    }) as any,
  );
  return (user as any).id;
}

async function cleanup(): Promise<void> {
  // 테스트 유저가 만든 글/댓글/좋아요 → 글 → 유저 → 핀 순으로 정리
  const users = await query(`SELECT id FROM users WHERE nickname LIKE $1`, [NICK_PREFIX + '%']);
  const ids: string[] = users.map((u: any) => u.id);
  if (ids.length > 0) {
    await query(`DELETE FROM comments WHERE author_id = ANY($1::uuid[])`, [ids]).catch(() => {});
    await query(`DELETE FROM post_likes WHERE user_id = ANY($1::uuid[])`, [ids]).catch(() => {});
    await query(`DELETE FROM posts WHERE author_id = ANY($1::uuid[])`, [ids]).catch(() => {});
    await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [ids]).catch(() => {});
  }
  for (const slug of [PIN_SLUG_A, PIN_SLUG_B]) {
    await query(`DELETE FROM pins WHERE slug = $1`, [slug]).catch(() => {});
  }
}

async function main() {
  await AppDataSource.initialize();
  await cleanup();

  const notif = new MockNotif();
  const service = new PinsService(notif);

  try {
    const pinA = await ensureTestPin(PIN_SLUG_A);
    const pinB = await ensureTestPin(PIN_SLUG_B);
    const author = await createTestUser(pinA);
    const viewer = await createTestUser(pinA);

    // pinA-GOLF, pinB-GOLF, pinA-SOCCER 작성
    const postAGolf = await service.createPost(pinA, author, {
      title: 'A-GOLF', content: 'golf at A', category: PostCategory.GENERAL, sportType: 'GOLF',
    } as any);
    const postBGolf = await service.createPost(pinB, author, {
      title: 'B-GOLF', content: 'golf at B', category: PostCategory.GENERAL, sportType: 'GOLF',
    } as any);
    const postASoccer = await service.createPost(pinA, author, {
      title: 'A-SOCCER', content: 'soccer at A', category: PostCategory.GENERAL, sportType: 'SOCCER',
    } as any);

    console.log(c.bold('\n[1] 종목 전역 목록 — pinA 경로로 GOLF 조회 시 pinB 글도 포함'));
    const golfList = await service.getPosts(pinA, { sportType: 'GOLF', limit: 20 } as any, viewer);
    const golfIds = golfList.items.map((p: any) => p.id);
    check('pinA의 GOLF 글 포함', golfIds.includes(postAGolf!.id));
    check('pinB의 GOLF 글도 포함(핀 무관 통합)', golfIds.includes(postBGolf!.id));
    check('A-SOCCER 글은 GOLF 목록에서 제외', !golfIds.includes(postASoccer!.id));

    console.log(c.bold('\n[2] 다른 핀 글 상세 — 진입핀(pinA) 경로로 pinB 글 조회 시 404 없음'));
    let detailOk = false;
    try {
      const detail = await service.getPost(pinA, postBGolf!.id, viewer, 'GOLF');
      detailOk = detail?.id === postBGolf!.id;
    } catch (e) {
      detailOk = false;
    }
    check('pinA 경로로 pinB 글 상세 정상 조회', detailOk);

    console.log(c.bold('\n[3] 다른 핀 글 좋아요 — 진입핀(pinA) 경로로 pinB 글 좋아요'));
    let likeOk = false;
    try {
      const r = await service.toggleLike(pinA, postBGolf!.id, viewer);
      likeOk = r.liked === true && r.likeCount === 1;
    } catch (e) {
      likeOk = false;
    }
    check('pinA 경로로 pinB 글 좋아요 정상', likeOk);

    console.log(c.bold('\n[4] 다른 핀 글 댓글 — 진입핀(pinA) 경로로 pinB 글에 댓글'));
    let commentOk = false;
    try {
      const cmt = await service.createComment(pinA, postBGolf!.id, viewer, { content: 'hi from A' } as any);
      commentOk = !!cmt?.id;
    } catch (e) {
      commentOk = false;
    }
    check('pinA 경로로 pinB 글 댓글 정상', commentOk);
    // 댓글 알림 deepLink는 글의 실제 pinId(pinB)를 가리켜야 한다
    const replyNotif = notif.sent.find((n) => n.type === 'COMMUNITY_REPLY');
    check('댓글 알림 deepLink가 글의 실제 핀(pinB) 기준', !!replyNotif && (replyNotif.data as any)?.pinId === pinB,
      replyNotif ? `got pinId=${(replyNotif.data as any)?.pinId}` : '(알림 없음)');

    console.log(c.bold('\n[5] 종목 필터 유지 — SOCCER 조회 시 GOLF 글 안 섞임'));
    const soccerList = await service.getPosts(pinA, { sportType: 'SOCCER', limit: 20 } as any, viewer);
    const soccerIds = soccerList.items.map((p: any) => p.id);
    check('A-SOCCER 글 포함', soccerIds.includes(postASoccer!.id));
    check('GOLF 글은 SOCCER 목록에서 제외', !soccerIds.includes(postAGolf!.id) && !soccerIds.includes(postBGolf!.id));
  } finally {
    await cleanup();
    await AppDataSource.destroy();
  }

  console.log(c.bold(`\n결과: ${c.green(String(passed) + ' passed')}${failed ? ', ' + c.red(String(failed) + ' failed') : ''}`));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
