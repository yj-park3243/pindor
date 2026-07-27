export enum UserStatus {
  ACTIVE = 'ACTIVE',
  SUSPENDED = 'SUSPENDED',
  WITHDRAWN = 'WITHDRAWN',
  MERGED = 'MERGED',
}

export enum SocialProvider {
  KAKAO = 'KAKAO',
  GOOGLE = 'GOOGLE',
  APPLE = 'APPLE',
  NAVER = 'NAVER',
  EMAIL = 'EMAIL',
}

export enum SportType {
  GOLF = 'GOLF',
  BILLIARDS = 'BILLIARDS',
  BILLIARDS_4BALL = 'BILLIARDS_4BALL',
  BILLIARDS_3CUSHION = 'BILLIARDS_3CUSHION',
  TENNIS = 'TENNIS',
  TABLE_TENNIS = 'TABLE_TENNIS',
  BADMINTON = 'BADMINTON',
  BOWLING = 'BOWLING',
  SOCCER = 'SOCCER',
  BASKETBALL = 'BASKETBALL',
  BASEBALL = 'BASEBALL',
  ROCK_PAPER_SCISSORS = 'ROCK_PAPER_SCISSORS',
  ARM_WRESTLING = 'ARM_WRESTLING',
  POLICE_AND_THIEF = 'POLICE_AND_THIEF',
}

export enum Tier {
  IRON = 'IRON',
  BRONZE = 'BRONZE',
  SILVER = 'SILVER',
  GOLD = 'GOLD',
  PLATINUM = 'PLATINUM',
  MASTER = 'MASTER',
  GRANDMASTER = 'GRANDMASTER',
}

export enum RequestType {
  SCHEDULED = 'SCHEDULED',
  INSTANT = 'INSTANT',
  CASUAL = 'CASUAL',
}

export enum TimeSlot {
  DAWN = 'DAWN',           // 00~03
  EARLY_MORNING = 'EARLY_MORNING', // 03~06
  MORNING = 'MORNING',     // 06~09
  LATE_MORNING = 'LATE_MORNING',   // 09~12
  AFTERNOON = 'AFTERNOON', // 12~15
  LATE_AFTERNOON = 'LATE_AFTERNOON', // 15~18
  EVENING = 'EVENING',     // 18~21
  NIGHT = 'NIGHT',         // 21~24
  ANY = 'ANY',
}

export enum MatchRequestStatus {
  WAITING = 'WAITING',
  MATCHED = 'MATCHED',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
}

export enum MatchStatus {
  PENDING_ACCEPT = 'PENDING_ACCEPT',
  CHAT = 'CHAT',
  CONFIRMED = 'CONFIRMED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  DISPUTED = 'DISPUTED',
}

export enum GameResultStatus {
  PENDING = 'PENDING',
  PROOF_UPLOADED = 'PROOF_UPLOADED',
  VERIFIED = 'VERIFIED',
  DISPUTED = 'DISPUTED',
  VOIDED = 'VOIDED',
  // 양측 결과 불일치(WIN+WIN, LOSS+LOSS, 한쪽 DRAW 등) 시 자동 무승부.
  // ELO 무승부로 즉시 반영하되 72시간 이내 이의제기 가능 (PRD §2.4).
  DRAW_AUTO = 'DRAW_AUTO',
}

export enum ScoreChangeType {
  GAME_WIN = 'GAME_WIN',
  GAME_LOSS = 'GAME_LOSS',
  GAME_DRAW = 'GAME_DRAW',
  INITIAL = 'INITIAL',
  ADJUSTMENT = 'ADJUSTMENT',
  SEASON_RESET = 'SEASON_RESET',
  NO_SHOW_PENALTY = 'NO_SHOW_PENALTY',
  NO_SHOW_COMPENSATION = 'NO_SHOW_COMPENSATION',
}

export enum PinLevel {
  DONG = 'DONG',
  GU = 'GU',
  CITY = 'CITY',
  PROVINCE = 'PROVINCE',
}

export enum MessageType {
  TEXT = 'TEXT',
  IMAGE = 'IMAGE',
  SYSTEM = 'SYSTEM',
  SCHEDULE_PROPOSAL = 'SCHEDULE_PROPOSAL',
  LOCATION = 'LOCATION',
  VERIFICATION_CODE = 'VERIFICATION_CODE',
}

export enum RoomType {
  MATCH = 'MATCH',
  SUPPORT = 'SUPPORT',
  TEAM_MATCH = 'TEAM_MATCH',
  TEAM_INTERNAL = 'TEAM_INTERNAL',
  OPEN_ROOM = 'OPEN_ROOM',
}

export enum OpenRoomStatus {
  OPEN = 'OPEN',
  CLOSED = 'CLOSED',
  ENDED = 'ENDED',
  CANCELLED = 'CANCELLED',
}

export enum KickReason {
  RULE_VIOLATION = 'RULE_VIOLATION',
  NO_SHOW_INTENT = 'NO_SHOW_INTENT',
  OTHER = 'OTHER',
}

export enum ClosedReason {
  FULL = 'FULL',
  SCHEDULED = 'SCHEDULED',
}

export enum MannerRatingSource {
  USER = 'USER',
  NOSHOW_AUTO = 'NOSHOW_AUTO',
  OPEN_ROOM = 'OPEN_ROOM',
}

export enum RoomStatus {
  ACTIVE = 'ACTIVE',
  ARCHIVED = 'ARCHIVED',
  BLOCKED = 'BLOCKED',
}

export enum PostCategory {
  GENERAL = 'GENERAL',
  MATCH_SEEK = 'MATCH_SEEK',
  REVIEW = 'REVIEW',
  NOTICE = 'NOTICE',
}

export enum ReportTargetType {
  USER = 'USER',
  POST = 'POST',
  COMMENT = 'COMMENT',
  GAME_RESULT = 'GAME_RESULT',
  CHAT = 'CHAT',
}

export enum ReportStatus {
  PENDING = 'PENDING',
  REVIEWED = 'REVIEWED',
  RESOLVED = 'RESOLVED',
  DISMISSED = 'DISMISSED',
}

export enum DevicePlatform {
  ANDROID = 'ANDROID',
  IOS = 'IOS',
}

export enum ImageType {
  SCORECARD = 'SCORECARD',
  RECEIPT = 'RECEIPT',
  OTHER = 'OTHER',
}

export enum AdminRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ADMIN = 'ADMIN',
  MODERATOR = 'MODERATOR',
}

export enum TeamRole {
  CAPTAIN = 'CAPTAIN',
  VICE_CAPTAIN = 'VICE_CAPTAIN',
  MEMBER = 'MEMBER',
}

export enum TeamStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  DISBANDED = 'DISBANDED',
}

export enum TeamMemberStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  BANNED = 'BANNED',
}

export enum TeamPostCategory {
  NOTICE = 'NOTICE',
  SCHEDULE = 'SCHEDULE',
  FREE = 'FREE',
}

export enum TeamInviteStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  DECLINED = 'DECLINED',
  EXPIRED = 'EXPIRED',
}

// 번개 성별 제약
export enum GenderConstraint {
  ANY = 'ANY',
  MALE_ONLY = 'MALE_ONLY',
  FEMALE_ONLY = 'FEMALE_ONLY',
}

// 자동 추천 매칭 — 요청자(A)의 진행 상태
export enum AutoMatchState {
  SEARCHING = 'SEARCHING',                 // 후보 타진 중
  OFFERING = 'OFFERING',                   // 특정 후보에게 제안 후 응답 대기
  REQUESTER_CONFIRM = 'REQUESTER_CONFIRM', // 후보 수락 → 요청자 최종확인 대기
  MATCHED = 'MATCHED',                     // 성사
  EXPIRED = 'EXPIRED',                     // 후보 소진/만료
}

// 자동 추천 매칭 — 개별 제안(offer) 상태
export enum AutoMatchOfferStatus {
  OFFERED = 'OFFERED',         // 후보에게 제안 전송, 응답 대기
  B_ACCEPTED = 'B_ACCEPTED',   // 후보 수락 → 요청자 확인 대기
  B_REJECTED = 'B_REJECTED',   // 후보 거절
  B_TIMEOUT = 'B_TIMEOUT',     // 후보 무응답 타임아웃
  A_CONFIRMED = 'A_CONFIRMED', // 요청자 최종 수락 → 성사
  A_REJECTED = 'A_REJECTED',   // 요청자 최종 거절
  VOIDED = 'VOIDED',           // 후보가 그새 다른 매칭 성사 등으로 무효
}

// 리그(대회) 상태 — design-league-system.md §4.1
export enum LeagueStatus {
  DRAFT = 'DRAFT',         // 어드민 작성 중, 미공개
  SCHEDULED = 'SCHEDULED', // 공개됨, 시작 대기
  ACTIVE = 'ACTIVE',       // 진행 중 (리그 점수 집계)
  ENDED = 'ENDED',         // 종료, 순위/수상자 확정
  ARCHIVED = 'ARCHIVED',   // 보관 기간 경과, 앱 노출 제거
}
