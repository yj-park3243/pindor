import { AppDataSource } from '../../config/database.js';
import {
  Pin,
  PinActivity,
  Post,
  PostImage,
  PostLike,
  Comment,
  User,
} from '../../entities/index.js';
import { AppError, ErrorCode } from '../../shared/errors/app-error.js';
import { findNearbyPins, MATCH_RADIUS_M } from '../../shared/utils/geo.js';
import { calculateAge } from '../../shared/utils/age.js';
import type {
  NearbyPinsQuery,
  ListPostsQuery,
  CreatePostDto,
  UpdatePostDto,
  CreateCommentDto,
} from './pins.schema.js';

/**
 * 게시판 분리 기준.
 * - false → 종목 단위로 통합 운영. 핀과 무관하게 같은 종목 글이 한 게시판에 모인다.
 * - true  → 핀별로 게시판을 분리(과거 동작). 글의 pinId는 작성 시 항상 저장되므로
 *           이 값만 true로 바꾸면 별도 마이그레이션 없이 핀별 분리가 복원된다.
 */
const SEPARATE_POSTS_BY_PIN = false;

export class PinsService {
  constructor(private notificationService?: any) {}

  // ─────────────────────────────────────
  // 핀 데이터 버전 조회
  // ─────────────────────────────────────

  // 스키마 변경 시 이 값을 올려서 클라이언트 캐시를 강제 무효화
  // (v4: 버전 산식을 '전체 DONG' 기준 + 활성 카운트로 변경 — 비활성화/삭제도 감지)
  private static readonly SCHEMA_VERSION = 'v5'; // v5: allPins 에 allowedSports 추가(지도 마커 종목 필터)

  async getPinVersion(): Promise<string> {
    // 전체 DONG 핀의 MAX(updated_at) + 전체 COUNT + 활성 COUNT 조합.
    // 과거(v3)엔 WHERE is_active=TRUE 로 필터해, 핀을 비활성화/삭제하면 count·MAX 가
    // 생성 전 값으로 되돌아가 버전이 동일해지고 → 클라 캐시가 갱신되지 않는 버그가 있었다.
    // 전체 기준 + 활성 카운트로 토글(활성↔비활성)·삭제·생성을 모두 감지한다.
    const result = await AppDataSource.query<
      Array<{ version: string; count: string; activeCount: string }>
    >(
      `SELECT COALESCE(
        TO_CHAR(MAX(updated_at), 'YYYYMMDDHH24MISSMS'),
        '0'
       ) AS version,
       COUNT(*)::text AS count,
       COUNT(*) FILTER (WHERE is_active)::text AS "activeCount"
       FROM pins
       WHERE level = 'DONG'`
    );
    const r = result[0];
    return `${r?.version ?? '0'}-${r?.count ?? '0'}-${r?.activeCount ?? '0'}-${PinsService.SCHEMA_VERSION}`;
  }

  // ─────────────────────────────────────
  // 전체 핀 + 버전 (조건부 응답)
  // clientVersion과 서버 버전이 같으면 null 반환
  // ─────────────────────────────────────

  async getAllPinsIfChanged(clientVersion?: string): Promise<{
    version: string;
    pins: ReturnType<typeof this.formatPins> | null;
    changed: boolean;
  }> {
    const serverVersion = await this.getPinVersion();

    if (clientVersion && clientVersion === serverVersion) {
      return { version: serverVersion, pins: null, changed: false };
    }

    const pins = await this.getAllPins();
    return { version: serverVersion, pins, changed: true };
  }

  private formatPins(pins: Array<{
    id: string; name: string; slug: string; level: string;
    centerLat: number; centerLng: number; userCount: number;
  }>) {
    return pins.map((pin) => ({
      id: pin.id,
      name: pin.name,
      slug: pin.slug,
      level: pin.level,
      center: { lat: pin.centerLat, lng: pin.centerLng },
      userCount: pin.userCount,
    }));
  }

  // ─────────────────────────────────────
  // 핀 배치 조회
  // ─────────────────────────────────────

  async getPinsByIds(ids: string[]) {
    if (ids.length === 0) return [];

    const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
    const pins = await AppDataSource.query<Array<{
      id: string; name: string; slug: string; level: string;
      centerLat: number; centerLng: number; userCount: number;
    }>>(
      `SELECT p.id, p.name, p.slug, p.level,
              ST_Y(p.center::geometry) AS "centerLat",
              ST_X(p.center::geometry) AS "centerLng",
              (COUNT(pa.user_id) + COALESCE(MAX(b.boost), 0))::int AS "userCount"
       FROM pins p
       LEFT JOIN pin_activities pa ON pa.pin_id = p.id
       LEFT JOIN pin_user_count_boost b ON b.pin_id = p.id
       WHERE p.id IN (${placeholders}) AND p.is_active = TRUE
       GROUP BY p.id, p.name, p.slug, p.level, p.center`,
      ids,
    );

    return pins.map((pin) => ({
      id: pin.id,
      name: pin.name,
      slug: pin.slug,
      level: pin.level,
      center: { lat: pin.centerLat, lng: pin.centerLng },
      userCount: pin.userCount,
    }));
  }

  // ─────────────────────────────────────
  // 전체 핀 목록 (DONG 레벨만, 이름순)
  // ─────────────────────────────────────

  async getAllPins() {
    const pins = await AppDataSource.query<Array<{
      id: string; name: string; slug: string; level: string;
      centerLat: number; centerLng: number; userCount: number;
      searchKeywords: string[] | null;
      allowedSports: string[] | null;
    }>>(
      `SELECT p.id, p.name, p.slug, p.level,
              ST_Y(p.center::geometry) AS "centerLat",
              ST_X(p.center::geometry) AS "centerLng",
              (COUNT(pa.user_id) + COALESCE(MAX(b.boost), 0))::int AS "userCount",
              p.search_keywords AS "searchKeywords",
              p.allowed_sports AS "allowedSports"
       FROM pins p
       LEFT JOIN pin_activities pa ON pa.pin_id = p.id
       LEFT JOIN pin_user_count_boost b ON b.pin_id = p.id
       WHERE p.is_active = TRUE AND p.level = 'DONG'
       GROUP BY p.id, p.name, p.slug, p.level, p.center, p.search_keywords, p.allowed_sports
       ORDER BY p.name ASC`
    );

    return pins.map((pin) => ({
      id: pin.id,
      name: pin.name,
      slug: pin.slug,
      level: pin.level,
      center: { lat: pin.centerLat, lng: pin.centerLng },
      userCount: pin.userCount,
      searchKeywords: pin.searchKeywords ?? [],
      allowedSports: pin.allowedSports ?? null, // 지도 마커 종목 필터용 (null=전종목 허용)
    }));
  }

  // ─────────────────────────────────────
  // 주변 핀 탐색
  // ─────────────────────────────────────

  async getNearbyPins(query: NearbyPinsQuery) {
    const pins = await findNearbyPins(query.latitude, query.longitude, query.radius);

    return pins.map((pin) => ({
      id: pin.id,
      name: pin.name,
      slug: pin.slug,
      level: pin.level,
      center: { lat: pin.centerLat, lng: pin.centerLng },
      userCount: pin.userCount,
      distanceKm: Math.round(pin.distanceMeters / 100) / 10,
    }));
  }

  // ─────────────────────────────────────
  // 핀 상세 조회
  // ─────────────────────────────────────

  async getPin(pinId: string, viewerId?: string) {
    const pinRepo = AppDataSource.getRepository(Pin);
    const postRepo = AppDataSource.getRepository(Post);

    const pin = await pinRepo.findOne({ where: { id: pinId } });

    if (!pin) {
      throw AppError.notFound(ErrorCode.PIN_NOT_FOUND);
    }

    if (!pin.isActive) {
      throw AppError.badRequest(ErrorCode.PIN_NOT_ACTIVE);
    }

    // 핀 중심 좌표 조회 (PostGIS)
    const centerRows = await AppDataSource.query<Array<{ lat: number; lng: number }>>(
      `
      SELECT
        ST_Y(center::geometry) AS lat,
        ST_X(center::geometry) AS lng
      FROM pins
      WHERE id = $1::uuid
      LIMIT 1
      `,
      [pinId],
    );

    const center = centerRows[0] ?? null;

    // 게시글 수 조회
    const postCount = await postRepo.count({ where: { pinId, isDeleted: false } });

    // 랭킹 엔트리 수 조회
    const [{ rankingCount }] = await AppDataSource.query<Array<{ rankingCount: string }>>(
      `SELECT COUNT(*) AS "rankingCount" FROM ranking_entries WHERE pin_id = $1::uuid`,
      [pinId],
    );

    // 활동 인구는 pin_activities 실시간 COUNT + 표시용 boost 가산
    const [{ liveUserCount, boost }] = await AppDataSource.query<Array<{ liveUserCount: string; boost: string | null }>>(
      `SELECT
         (SELECT COUNT(*)::int FROM pin_activities WHERE pin_id = $1::uuid) AS "liveUserCount",
         (SELECT boost FROM pin_user_count_boost WHERE pin_id = $1::uuid) AS "boost"`,
      [pinId],
    );

    // 핀 접근 제약 자격 (viewer 있을 때만 계산) — design-pin-access-control.md §5
    const eligibility = viewerId ? await this.checkPinEligibility(viewerId, pinId) : null;

    return {
      id: pin.id,
      name: pin.name,
      slug: pin.slug,
      level: pin.level,
      userCount: (parseInt(String(liveUserCount), 10) || 0) + (parseInt(String(boost ?? '0'), 10) || 0),
      center: center ? { lat: center.lat, lng: center.lng } : null,
      postCount,
      rankingCount: parseInt(rankingCount, 10),
      allowedSports: pin.allowedSports ?? null,
      minAge: pin.minAge ?? null,
      maxAge: pin.maxAge ?? null,
      eligibility: eligibility ? { ok: eligibility.ok, reason: eligibility.reason ?? null } : null,
      createdAt: pin.createdAt,
    };
  }

  // ─────────────────────────────────────
  // 게시글 목록
  // ─────────────────────────────────────

  async getPosts(pinId: string, query: ListPostsQuery, viewerId?: string) {
    const pinRepo = AppDataSource.getRepository(Pin);
    const postRepo = AppDataSource.getRepository(Post);

    const pin = await pinRepo.findOne({ where: { id: pinId } });
    if (!pin) throw AppError.notFound(ErrorCode.PIN_NOT_FOUND);

    // 차단된 작성자의 게시글 제외
    const blockedIds = viewerId ? await this.getBlockedUserIds(viewerId) : [];

    const qb = postRepo
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.author', 'author')
      .leftJoinAndSelect('post.images', 'images', 'images.sortOrder = 0')
      .where('post.isDeleted = false');

    if (SEPARATE_POSTS_BY_PIN) {
      qb.andWhere('post.pinId = :pinId', { pinId });
    }

    if (blockedIds.length > 0) {
      qb.andWhere('post.authorId NOT IN (:...blockedIds)', { blockedIds });
    }

    if (query.sportType) {
      qb.andWhere('post.sportType = :sportType', { sportType: query.sportType });
    }
    if (query.category) {
      qb.andWhere('post.category = :category', { category: query.category });
    }
    if (query.search) {
      const like = `%${query.search}%`;
      qb.andWhere(
        '(post.title ILIKE :search OR post.content ILIKE :search OR author.nickname ILIKE :search)',
        { search: like },
      );
    }
    if (query.cursor) {
      qb.andWhere('post.createdAt < :cursor', { cursor: new Date(query.cursor) });
    }

    qb.orderBy('post.createdAt', 'DESC').take(query.limit + 1);

    const posts = await qb.getMany();

    // 댓글 수 조회 (isDeleted = false 조건)
    const postIds = posts.map((p) => p.id);
    const commentCounts: Record<string, number> = {};
    if (postIds.length > 0) {
      const rows = await AppDataSource.query<Array<{ postId: string; count: string }>>(
        `SELECT post_id AS "postId", COUNT(*) AS count
         FROM comments
         WHERE post_id = ANY($1::uuid[]) AND is_deleted = false
         GROUP BY post_id`,
        [postIds],
      );
      for (const row of rows) {
        commentCounts[row.postId] = parseInt(row.count, 10);
      }
    }

    // 작성자의 해당 종목 tier 조회
    const authorIds = [...new Set(posts.map((p) => (p.author as any)?.id).filter(Boolean))];
    const tierMap = new Map<string, string>();
    if (authorIds.length > 0) {
      const tierRows = await AppDataSource.query<Array<{ userId: string; tier: string }>>(
        `SELECT DISTINCT ON (user_id) user_id AS "userId", tier FROM sports_profiles
         WHERE user_id = ANY($1::uuid[]) AND is_active = true
         ORDER BY user_id, current_score DESC`,
        [authorIds],
      );
      for (const row of tierRows) {
        tierMap.set(row.userId, row.tier);
      }
    }

    const hasMore = posts.length > query.limit;
    const items = hasMore ? posts.slice(0, query.limit) : posts;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    const result = items.map((p) => {
      const authorId = (p.author as any)?.id;
      const authorTier = authorId ? tierMap.get(authorId) ?? null : null;
      return {
        ...p,
        commentCount: commentCounts[p.id] ?? 0,
        author: { ...(p.author as any), tier: authorTier },
      };
    });

    return { items: result, nextCursor, hasMore };
  }

  // ─────────────────────────────────────
  // 게시글 상세
  // ─────────────────────────────────────

  async getPost(pinId: string, postId: string, userId?: string, sportType?: string) {
    const postRepo = AppDataSource.getRepository(Post);
    const postLikeRepo = AppDataSource.getRepository(PostLike);

    const qb = postRepo
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.author', 'author')
      .leftJoinAndSelect('post.images', 'images')
      .where('post.id = :postId', { postId })
      .andWhere('post.isDeleted = false');

    if (SEPARATE_POSTS_BY_PIN) {
      qb.andWhere('post.pinId = :pinId', { pinId });
    }

    const post = await qb.orderBy('images.sortOrder', 'ASC').getOne();

    if (!post) throw AppError.notFound(ErrorCode.POST_NOT_FOUND);

    // 차단된 작성자의 게시글이면 안 보이게 (404 동일 처리)
    if (userId) {
      const blockedIds = await this.getBlockedUserIds(userId);
      if (blockedIds.includes(post.authorId)) {
        throw AppError.notFound(ErrorCode.POST_NOT_FOUND);
      }
    }

    // 조회수 증가
    await postRepo
      .createQueryBuilder()
      .update(Post)
      .set({ viewCount: () => 'view_count + 1' })
      .where('id = :postId', { postId })
      .execute();

    // 댓글 수 조회 (isDeleted = false)
    const [{ commentCount }] = await AppDataSource.query<Array<{ commentCount: string }>>(
      `SELECT COUNT(*) AS "commentCount" FROM comments WHERE post_id = $1::uuid AND is_deleted = false`,
      [postId],
    );

    // 좋아요 수 조회
    const likeCount = await postLikeRepo.count({ where: { postId } });

    // 내가 좋아요 눌렀는지 확인
    let isLiked = false;
    if (userId) {
      const like = await postLikeRepo.findOne({
        where: { postId, userId },
      });
      isLiked = !!like;
    }

    // 작성자의 해당 종목 tier 조회
    let authorTier: string | null = null;
    const authorId = (post.author as any)?.id;
    if (authorId) {
      const tierRows = await AppDataSource.query<Array<{ tier: string }>>(
        `SELECT tier FROM sports_profiles WHERE user_id = $1::uuid AND is_active = true ORDER BY current_score DESC LIMIT 1`,
        [authorId],
      );
      authorTier = tierRows[0]?.tier ?? null;
    }

    return {
      ...post,
      isLiked,
      commentCount: parseInt(commentCount, 10),
      likeCount,
      author: { ...(post.author as any), tier: authorTier },
    };
  }

  // ─────────────────────────────────────
  // 게시글 작성
  // ─────────────────────────────────────

  async createPost(pinId: string, userId: string, dto: CreatePostDto) {
    const pinRepo = AppDataSource.getRepository(Pin);
    const postRepo = AppDataSource.getRepository(Post);
    const postImageRepo = AppDataSource.getRepository(PostImage);

    const pin = await pinRepo.findOne({ where: { id: pinId } });
    if (!pin || !pin.isActive) throw AppError.notFound(ErrorCode.PIN_NOT_FOUND);

    const post = postRepo.create({
      pinId,
      authorId: userId,
      title: dto.title,
      content: dto.content,
      category: dto.category,
      sportType: dto.sportType ?? 'GOLF',
    });

    const savedPost = await postRepo.save(post);

    // 이미지 저장
    if (dto.imageUrls && dto.imageUrls.length > 0) {
      const images = dto.imageUrls.map((url, idx) =>
        postImageRepo.create({
          postId: savedPost.id,
          imageUrl: url,
          sortOrder: idx,
        }),
      );
      await postImageRepo.save(images);
    }

    // 관계 포함하여 재조회
    const result = await postRepo.findOne({
      where: { id: savedPost.id },
      relations: ['author', 'images'],
    });

    return result;
  }

  // ─────────────────────────────────────
  // 게시글 수정
  // ─────────────────────────────────────

  async updatePost(
    pinId: string,
    postId: string,
    userId: string,
    dto: UpdatePostDto,
  ) {
    const postRepo = AppDataSource.getRepository(Post);

    const post = await postRepo.findOne({
      where: { id: postId, isDeleted: false, ...(SEPARATE_POSTS_BY_PIN ? { pinId } : {}) },
    });

    if (!post) throw AppError.notFound(ErrorCode.POST_NOT_FOUND);
    if (post.authorId !== userId) throw AppError.forbidden(ErrorCode.POST_NOT_AUTHOR);

    const updateData: Partial<Post> = {};
    if (dto.title) updateData.title = dto.title;
    if (dto.content) updateData.content = dto.content;
    if (dto.category) updateData.category = dto.category;

    await postRepo.update(postId, updateData);

    return postRepo.findOne({ where: { id: postId } });
  }

  // ─────────────────────────────────────
  // 게시글 삭제 (소프트 삭제)
  // ─────────────────────────────────────

  async deletePost(pinId: string, postId: string, userId: string) {
    const postRepo = AppDataSource.getRepository(Post);

    const post = await postRepo.findOne({
      where: { id: postId, isDeleted: false, ...(SEPARATE_POSTS_BY_PIN ? { pinId } : {}) },
    });

    if (!post) throw AppError.notFound(ErrorCode.POST_NOT_FOUND);
    if (post.authorId !== userId) throw AppError.forbidden(ErrorCode.POST_NOT_AUTHOR);

    await postRepo.update(postId, { isDeleted: true });
  }

  // ─────────────────────────────────────
  // 댓글 작성
  // ─────────────────────────────────────

  async createComment(
    pinId: string,
    postId: string,
    userId: string,
    dto: CreateCommentDto,
  ) {
    const postRepo = AppDataSource.getRepository(Post);
    const commentRepo = AppDataSource.getRepository(Comment);

    const post = await postRepo.findOne({
      where: { id: postId, isDeleted: false, ...(SEPARATE_POSTS_BY_PIN ? { pinId } : {}) },
    });

    if (!post) throw AppError.notFound(ErrorCode.POST_NOT_FOUND);

    // 대댓글 깊이 제한 (2depth)
    if (dto.parentId) {
      const parent = await commentRepo.findOne({ where: { id: dto.parentId } });

      if (!parent) throw AppError.notFound(ErrorCode.COMMENT_NOT_FOUND);

      if (parent.parentId) {
        throw AppError.badRequest(
          ErrorCode.COMMENT_DEPTH_EXCEEDED,
          '대댓글에는 답글을 달 수 없습니다.',
        );
      }
    }

    const comment = commentRepo.create({
      postId,
      authorId: userId,
      content: dto.content,
      parentId: dto.parentId,
    });

    const [savedComment] = await Promise.all([
      commentRepo.save(comment),
      // 댓글 수 증가
      postRepo
        .createQueryBuilder()
        .update(Post)
        .set({ commentCount: () => 'comment_count + 1' })
        .where('id = :postId', { postId })
        .execute(),
    ]);

    // 관계 포함하여 재조회
    const result = await commentRepo.findOne({
      where: { id: savedComment.id },
      relations: ['author'],
    });

    // 게시글 작성자에게 알림 (자신의 글이 아닐 경우)
    if (post.authorId !== userId && this.notificationService) {
      const commenterName = (result?.author as any)?.nickname ?? '누군가';
      await this.notificationService.send({
        userId: post.authorId,
        type: 'COMMUNITY_REPLY',
        title: `${commenterName}님이 댓글을 남겼습니다`,
        body: dto.content.substring(0, 100),
        data: {
          pinId: post.pinId,
          postId,
          deepLink: `/pins/${post.pinId}/posts/${postId}`,
        },
      });
    }

    return result;
  }

  // ─────────────────────────────────────
  // 댓글 목록
  // ─────────────────────────────────────

  async getComments(
    postId: string,
    opts: { cursor?: string; limit?: number; viewerId?: string } = {},
  ) {
    const { cursor, viewerId } = opts;
    const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 100);
    const commentRepo = AppDataSource.getRepository(Comment);

    // 차단 양방향 ID 수집 (viewer가 차단했거나 viewer를 차단한 유저)
    const blockedIds = viewerId ? await this.getBlockedUserIds(viewerId) : [];

    const qb = commentRepo
      .createQueryBuilder('comment')
      .leftJoinAndSelect('comment.author', 'author')
      .leftJoinAndSelect('comment.replies', 'replies')
      .leftJoinAndSelect('replies.author', 'repliesAuthor')
      .where('comment.postId = :postId', { postId })
      .andWhere('comment.parentId IS NULL')
      .orderBy('comment.createdAt', 'ASC')
      .addOrderBy('replies.createdAt', 'ASC')
      .take(limit + 1);

    if (cursor) {
      qb.andWhere('comment.createdAt > :cursor', { cursor: new Date(cursor) });
    }

    if (blockedIds.length > 0) {
      qb.andWhere('comment.authorId NOT IN (:...blockedIds)', { blockedIds });
    }

    const comments = await qb.getMany();

    // 대댓글도 차단된 작성자 제외
    if (blockedIds.length > 0) {
      for (const c of comments) {
        if (c.replies) {
          c.replies = c.replies.filter((r) => !blockedIds.includes(r.authorId));
        }
      }
    }

    const hasMore = comments.length > limit;
    const items = hasMore ? comments.slice(0, limit) : comments;
    const nextCursor = hasMore ? items[items.length - 1].createdAt.toISOString() : null;

    return { items, nextCursor, hasMore };
  }

  /// 차단 양방향 유저 ID 조회 (viewer가 차단했거나 viewer를 차단한 유저)
  private async getBlockedUserIds(viewerId: string): Promise<string[]> {
    const rows = await AppDataSource.query<Array<{ id: string }>>(
      `SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = $1::uuid
       UNION
       SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = $1::uuid`,
      [viewerId],
    );
    return rows.map((r) => r.id);
  }

  // ─────────────────────────────────────
  // 댓글 삭제 (소프트 삭제: 내용을 "삭제된 댓글입니다"로 변경)
  // ─────────────────────────────────────

  async softDeleteComment(
    pinId: string,
    postId: string,
    commentId: string,
    userId: string,
  ) {
    const commentRepo = AppDataSource.getRepository(Comment);

    const comment = await commentRepo.findOne({
      where: { id: commentId, postId, isDeleted: false },
    });

    if (!comment) throw AppError.notFound(ErrorCode.COMMENT_NOT_FOUND);
    if (comment.authorId !== userId) throw AppError.forbidden(ErrorCode.COMMENT_NOT_AUTHOR);

    await commentRepo.update(commentId, {
      content: '삭제된 댓글입니다.',
      isDeleted: true,
    });
  }

  // ─────────────────────────────────────
  // 게시글 좋아요 토글
  // ─────────────────────────────────────

  async toggleLike(pinId: string, postId: string, userId: string) {
    const postRepo = AppDataSource.getRepository(Post);
    const postLikeRepo = AppDataSource.getRepository(PostLike);

    const post = await postRepo.findOne({
      where: { id: postId, isDeleted: false, ...(SEPARATE_POSTS_BY_PIN ? { pinId } : {}) },
    });

    if (!post) throw AppError.notFound(ErrorCode.POST_NOT_FOUND);

    const existing = await postLikeRepo.findOne({ where: { postId, userId } });

    const liked = !existing;
    await AppDataSource.transaction(async (manager) => {
      if (existing) {
        await manager.delete(PostLike, { postId, userId });
        await manager
          .createQueryBuilder()
          .update(Post)
          .set({ likeCount: () => 'like_count - 1' })
          .where('id = :postId', { postId })
          .execute();
      } else {
        await manager.save(PostLike, manager.create(PostLike, { postId, userId }));
        await manager
          .createQueryBuilder()
          .update(Post)
          .set({ likeCount: () => 'like_count + 1' })
          .where('id = :postId', { postId })
          .execute();
      }
    });

    const updated = await postRepo.findOne({ where: { id: postId }, select: ['likeCount'] });
    return { liked, likeCount: updated?.likeCount ?? 0 };
  }

  // ─────────────────────────────────────
  // 핀 활동 기록 & 활동 인원 갱신
  // ─────────────────────────────────────

  /** 핀 활동 UPSERT + userCount 갱신 */
  async recordActivity(pinId: string, userId: string): Promise<void> {
    const repo = AppDataSource.getRepository(PinActivity);

    await repo
      .createQueryBuilder()
      .insert()
      .into(PinActivity)
      .values({ pinId, userId })
      .orIgnore() // UNIQUE 충돌 시 무시
      .execute();

    await this.refreshUserCount(pinId);
  }

  /** 핀 활동 다건 UPSERT (매칭 성사 시 양측) */
  async recordActivities(pinId: string, userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;

    const repo = AppDataSource.getRepository(PinActivity);

    await repo
      .createQueryBuilder()
      .insert()
      .into(PinActivity)
      .values(userIds.map((userId) => ({ pinId, userId })))
      .orIgnore()
      .execute();

    await this.refreshUserCount(pinId);
  }

  /** pins.user_count를 pin_activities 기준으로 갱신 */
  private async refreshUserCount(pinId: string): Promise<void> {
    await AppDataSource.query(
      `UPDATE pins SET user_count = (
        SELECT COUNT(*) FROM pin_activities WHERE pin_id = $1
      ) WHERE id = $1`,
      [pinId],
    );
  }

  // ─────────────────────────────────────
  // 핀 접근 제약 검증 (종목/연령)
  // ─────────────────────────────────────

  /**
   * 핀 접근 자격 검증. design-pin-access-control.md §5.
   * - 종목: sportType 주어지고 allowed_sports 비어있지 않으면 포함 여부 검사
   * - 연령: min_age/max_age 있으면 birthDate 필요(없으면 VERIFY_REQUIRED) 후 범위 검사
   * throw 하지 않고 결과를 반환 → 호출부가 맥락에 맞는 에러로 변환한다.
   */
  async checkPinEligibility(
    userId: string,
    pinId: string,
    sportType?: string,
  ): Promise<{
    ok: boolean;
    reason?: 'SPORT_NOT_ALLOWED' | 'AGE_NOT_ALLOWED' | 'VERIFY_REQUIRED';
    minAge?: number | null;
    maxAge?: number | null;
    allowedSports?: string[] | null;
  }> {
    const rows = await AppDataSource.query<Array<{
      allowedSports: string[] | null;
      minAge: number | null;
      maxAge: number | null;
      birthDate: string | null;
    }>>(
      `SELECT p.allowed_sports AS "allowedSports", p.min_age AS "minAge", p.max_age AS "maxAge",
              u.birth_date AS "birthDate"
         FROM pins p, users u
        WHERE p.id = $1::uuid AND u.id = $2::uuid`,
      [pinId, userId],
    );
    const row = rows[0];
    // 핀/유저가 없으면 여기서 막지 않음 — 호출부의 다른 검증(PIN_NOT_FOUND 등)에 위임
    if (!row) return { ok: true };

    // 종목 제약 (allowed_sports 비어있으면 전체 허용)
    if (sportType && Array.isArray(row.allowedSports) && row.allowedSports.length > 0) {
      if (!row.allowedSports.includes(sportType)) {
        return {
          ok: false,
          reason: 'SPORT_NOT_ALLOWED',
          allowedSports: row.allowedSports,
          minAge: row.minAge,
          maxAge: row.maxAge,
        };
      }
    }

    // 연령 제약 (min/max 없으면 제한 없음)
    if (row.minAge != null || row.maxAge != null) {
      if (!row.birthDate) {
        return { ok: false, reason: 'VERIFY_REQUIRED', minAge: row.minAge, maxAge: row.maxAge };
      }
      const age = calculateAge(new Date(row.birthDate));
      if ((row.minAge != null && age < row.minAge) || (row.maxAge != null && age > row.maxAge)) {
        return { ok: false, reason: 'AGE_NOT_ALLOWED', minAge: row.minAge, maxAge: row.maxAge };
      }
    }

    return { ok: true, minAge: row.minAge, maxAge: row.maxAge, allowedSports: row.allowedSports };
  }

  // ─────────────────────────────────────
  // 홈그라운드 저장/조회
  // ─────────────────────────────────────

  /** 홈그라운드 설정 — 활동 기록 + 유저별 홈그라운드(단일) 갱신 */
  async setFavoritePin(userId: string, pinId: string): Promise<void> {
    // 핀 연령 제약 검증 (홈그라운드는 연령만 — 종목 무관)
    const eligibility = await this.checkPinEligibility(userId, pinId);
    if (!eligibility.ok) {
      if (eligibility.reason === 'VERIFY_REQUIRED') {
        throw AppError.badRequest(
          ErrorCode.VERIFICATION_REQUIRED,
          '본인인증 후 이용할 수 있어요.',
          { reason: 'VERIFY_REQUIRED', pinId },
        );
      }
      throw AppError.badRequest(
        ErrorCode.VALIDATION_ERROR,
        '이 핀의 연령 제한에 해당하지 않습니다.',
        { reason: eligibility.reason, minAge: eligibility.minAge, maxAge: eligibility.maxAge },
      );
    }
    // 활동 기록 (UPSERT) — 핀 활동 인구 집계용
    await this.recordActivity(pinId, userId);
    // 홈그라운드(유저당 1개) 저장 — 핀 매칭 푸시 알림 대상 판단용
    await AppDataSource.getRepository(User).update(userId, {
      favoritePinId: pinId,
    });
  }

  /** 유저의 홈그라운드 조회 (pin_activities 기준) */
  async getFavoritePins(userId: string): Promise<Pin[]> {
    const activities = await AppDataSource.getRepository(PinActivity).find({
      where: { userId },
      relations: { pin: true },
      order: { createdAt: 'DESC' },
    });
    return activities.map((a) => a.pin).filter(Boolean);
  }

  // ─────────────────────────────────────
  // 종목 핫스팟 집계 (지도 시각화) — docs/sport-hotspot-automatch-plan.md §5.1·7
  // ─────────────────────────────────────

  /** (A) 인구 밀집 임계 — 이 이상이면 '사람 많은 핀'(DENSE). D2 절대수 기준, 운영 데이터로 튜닝. */
  private static readonly HOTSPOT_DENSE_MIN = 5;

  /**
   * 선택 종목 기준 핀별 핫스팟 신호 (지도 마커 3단계용). 핀 직접 귀속으로 전체 핀을 한 번에 집계.
   * - active: 대기중 매칭요청(일반+자동, status=WAITING) — (B)
   * - autoWaiters: 자동매칭 대기자 — auto_match_targets(활성·auto_match_enabled, 진행중 매치 보유 유저 제외) 기준
   * - population: 홈그라운드 등록(pin_activities) ∩ 해당 종목 활성 프로필 — (A), D8
   * tier: HOT(active+auto≥1) / DENSE(인구≥임계) / FAINT(인구≥1). 신호 없는 핀은 제외.
   */
  async getSportHotspots(sportType: string): Promise<{
    sport: string;
    pins: Array<{ pinId: string; active: number; autoWaiters: number; population: number; tier: 'HOT' | 'DENSE' | 'FAINT' }>;
  }> {
    const activeRows = await AppDataSource.query<Array<{ pinId: string; cnt: number }>>(
      `SELECT pin_id AS "pinId", COUNT(*)::int AS cnt
         FROM match_requests
        WHERE status = 'WAITING' AND expires_at > NOW()
          AND sport_type::text = $1 AND pin_id IS NOT NULL
          AND is_auto = false
        GROUP BY pin_id`,
      [sportType],
    );
    const autoRows = await AppDataSource.query<Array<{ pinId: string; cnt: number }>>(
      `SELECT amt.pin_id AS "pinId", COUNT(DISTINCT amt.user_id)::int AS cnt
         FROM auto_match_targets amt
         JOIN users u ON u.id = amt.user_id AND u.status = 'ACTIVE'
         JOIN notification_settings ns ON ns.user_id = amt.user_id AND ns.auto_match_enabled = true
        WHERE amt.sport_type::text = $1
          AND NOT EXISTS (
            SELECT 1 FROM matches m
            JOIN sports_profiles msp ON (msp.id = m.requester_profile_id OR msp.id = m.opponent_profile_id)
            WHERE msp.user_id = amt.user_id
              AND m.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
          )
        GROUP BY amt.pin_id`,
      [sportType],
    );
    const popRows = await AppDataSource.query<Array<{ pinId: string; cnt: number }>>(
      `SELECT pa.pin_id AS "pinId", COUNT(DISTINCT pa.user_id)::int AS cnt
         FROM pin_activities pa
         JOIN sports_profiles sp ON sp.user_id = pa.user_id
              AND sp.is_active = true AND sp.sport_type::text = $1
        GROUP BY pa.pin_id`,
      [sportType],
    );

    const acc = new Map<string, { active: number; autoWaiters: number; population: number }>();
    const bump = (pinId: string, key: 'active' | 'autoWaiters' | 'population', cnt: number) => {
      const e = acc.get(pinId) ?? { active: 0, autoWaiters: 0, population: 0 };
      e[key] = cnt;
      acc.set(pinId, e);
    };
    for (const r of activeRows) bump(r.pinId, 'active', r.cnt);
    for (const r of autoRows) bump(r.pinId, 'autoWaiters', r.cnt);
    for (const r of popRows) bump(r.pinId, 'population', r.cnt);

    const pins: Array<{ pinId: string; active: number; autoWaiters: number; population: number; tier: 'HOT' | 'DENSE' | 'FAINT' }> = [];
    for (const [pinId, e] of acc) {
      let tier: 'HOT' | 'DENSE' | 'FAINT';
      if (e.active + e.autoWaiters >= 1) tier = 'HOT';
      else if (e.population >= PinsService.HOTSPOT_DENSE_MIN) tier = 'DENSE';
      else continue; // FAINT 제거 — 인구 DENSE_MIN 미만 핀은 핫스팟 강조 없이 기본 말풍선
      pins.push({ pinId, active: e.active, autoWaiters: e.autoWaiters, population: e.population, tier });
    }
    return { sport: sportType, pins };
  }

  /**
   * 핀 상세용 종목별 현황. 핀 반경 7km 합산(인접핀 정책과 일치).
   * 신호(active/autoWaiters/population 중 하나라도 >0)가 있는 종목만, 활성도 내림차순으로 반환.
   */
  async getPinSportStats(pinId: string): Promise<{
    pinId: string;
    stats: Array<{ sportType: string; active: number; autoWaiters: number; population: number }>;
  }> {
    const activeRows = await AppDataSource.query<Array<{ sportType: string; cnt: number }>>(
      `SELECT mr.sport_type::text AS "sportType", COUNT(*)::int AS cnt
         FROM match_requests mr
         JOIN pins mp ON mp.id = mr.pin_id
        WHERE mr.status = 'WAITING' AND mr.expires_at > NOW()
          AND mr.is_auto = false
          AND ST_DWithin(mp.center, (SELECT center FROM pins WHERE id = $1::uuid), $2)
        GROUP BY mr.sport_type`,
      [pinId, MATCH_RADIUS_M],
    );
    const autoRows = await AppDataSource.query<Array<{ sportType: string; cnt: number }>>(
      `SELECT amt.sport_type::text AS "sportType", COUNT(DISTINCT amt.user_id)::int AS cnt
         FROM auto_match_targets amt
         JOIN users u ON u.id = amt.user_id AND u.status = 'ACTIVE'
         JOIN notification_settings ns ON ns.user_id = amt.user_id AND ns.auto_match_enabled = true
         JOIN pins tp ON tp.id = amt.pin_id
        WHERE ST_DWithin(tp.center, (SELECT center FROM pins WHERE id = $1::uuid), $2)
          AND NOT EXISTS (
            SELECT 1 FROM matches m
            JOIN sports_profiles msp ON (msp.id = m.requester_profile_id OR msp.id = m.opponent_profile_id)
            WHERE msp.user_id = amt.user_id
              AND m.status IN ('PENDING_ACCEPT', 'CHAT', 'CONFIRMED')
          )
        GROUP BY amt.sport_type`,
      [pinId, MATCH_RADIUS_M],
    );
    const popRows = await AppDataSource.query<Array<{ sportType: string; cnt: number }>>(
      `SELECT sp.sport_type::text AS "sportType", COUNT(DISTINCT pa.user_id)::int AS cnt
         FROM pin_activities pa
         JOIN pins pp ON pp.id = pa.pin_id
         JOIN sports_profiles sp ON sp.user_id = pa.user_id AND sp.is_active = true
        WHERE ST_DWithin(pp.center, (SELECT center FROM pins WHERE id = $1::uuid), $2)
        GROUP BY sp.sport_type`,
      [pinId, MATCH_RADIUS_M],
    );

    const acc = new Map<string, { active: number; autoWaiters: number; population: number }>();
    const bump = (st: string, key: 'active' | 'autoWaiters' | 'population', cnt: number) => {
      const e = acc.get(st) ?? { active: 0, autoWaiters: 0, population: 0 };
      e[key] = cnt;
      acc.set(st, e);
    };
    for (const r of activeRows) bump(r.sportType, 'active', r.cnt);
    for (const r of autoRows) bump(r.sportType, 'autoWaiters', r.cnt);
    for (const r of popRows) bump(r.sportType, 'population', r.cnt);

    const stats = [...acc.entries()]
      .map(([sportType, e]) => ({ sportType, ...e }))
      .filter((s) => s.active + s.autoWaiters + s.population > 0)
      .sort(
        (a, b) =>
          b.active + b.autoWaiters - (a.active + a.autoWaiters) || b.population - a.population,
      );
    return { pinId, stats };
  }
}
