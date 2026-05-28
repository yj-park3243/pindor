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
import { findNearbyPins } from '../../shared/utils/geo.js';
import type {
  NearbyPinsQuery,
  ListPostsQuery,
  CreatePostDto,
  UpdatePostDto,
  CreateCommentDto,
} from './pins.schema.js';

export class PinsService {
  constructor(private notificationService?: any) {}

  // ─────────────────────────────────────
  // 핀 데이터 버전 조회
  // ─────────────────────────────────────

  // 스키마 변경 시 이 값을 올려서 클라이언트 캐시를 강제 무효화
  // (v3: 버전 산식을 updated_at + count 기반으로 변경 — is_active 토글/메타 변경 감지)
  private static readonly SCHEMA_VERSION = 'v3';

  async getPinVersion(): Promise<string> {
    // 활성 DONG 핀의 MAX(updated_at) + COUNT(*) 조합 — 메타 변경/활성 토글 모두 반영
    const result = await AppDataSource.query<Array<{ version: string; count: string }>>(
      `SELECT COALESCE(
        TO_CHAR(MAX(updated_at), 'YYYYMMDDHH24MISSMS'),
        '0'
       ) AS version,
       COUNT(*)::text AS count
       FROM pins
       WHERE is_active = TRUE AND level = 'DONG'`
    );
    return `${result[0]?.version ?? '0'}-${result[0]?.count ?? '0'}-${PinsService.SCHEMA_VERSION}`;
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
    }>>(
      `SELECT p.id, p.name, p.slug, p.level,
              ST_Y(p.center::geometry) AS "centerLat",
              ST_X(p.center::geometry) AS "centerLng",
              (COUNT(pa.user_id) + COALESCE(MAX(b.boost), 0))::int AS "userCount",
              p.search_keywords AS "searchKeywords"
       FROM pins p
       LEFT JOIN pin_activities pa ON pa.pin_id = p.id
       LEFT JOIN pin_user_count_boost b ON b.pin_id = p.id
       WHERE p.is_active = TRUE AND p.level = 'DONG'
       GROUP BY p.id, p.name, p.slug, p.level, p.center, p.search_keywords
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

  async getPin(pinId: string) {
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

    return {
      id: pin.id,
      name: pin.name,
      slug: pin.slug,
      level: pin.level,
      userCount: (parseInt(String(liveUserCount), 10) || 0) + (parseInt(String(boost ?? '0'), 10) || 0),
      center: center ? { lat: center.lat, lng: center.lng } : null,
      postCount,
      rankingCount: parseInt(rankingCount, 10),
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
      .where('post.pinId = :pinId', { pinId })
      .andWhere('post.isDeleted = false');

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

    const post = await postRepo
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.author', 'author')
      .leftJoinAndSelect('post.images', 'images')
      .where('post.id = :postId', { postId })
      .andWhere('post.pinId = :pinId', { pinId })
      .andWhere('post.isDeleted = false')
      .orderBy('images.sortOrder', 'ASC')
      .getOne();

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
      where: { id: postId, pinId, isDeleted: false },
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
      where: { id: postId, pinId, isDeleted: false },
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
      where: { id: postId, pinId, isDeleted: false },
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
          pinId,
          postId,
          deepLink: `/pins/${pinId}/posts/${postId}`,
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
      where: { id: postId, pinId, isDeleted: false },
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
  // 홈그라운드 저장/조회
  // ─────────────────────────────────────

  /** 홈그라운드 설정 — 활동 기록 + 유저별 홈그라운드(단일) 갱신 */
  async setFavoritePin(userId: string, pinId: string): Promise<void> {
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
}
