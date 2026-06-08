export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN' | 'MERGED';
export type SportType = 'GOLF' | 'BILLIARDS' | 'BILLIARDS_4BALL' | 'BILLIARDS_3CUSHION' | 'TENNIS' | 'TABLE_TENNIS' | 'BADMINTON' | 'BOWLING' | 'ROCK_PAPER_SCISSORS' | 'ARM_WRESTLING';
export type Tier = 'GRANDMASTER' | 'MASTER' | 'PLATINUM' | 'GOLD' | 'SILVER' | 'BRONZE' | 'IRON';
export type SocialProvider = 'KAKAO' | 'APPLE' | 'GOOGLE';

export interface User {
  id: string;
  email: string | null;
  nickname: string;
  profileImageUrl: string | null;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  // 생년월일/성별
  birthDate: string | null;
  gender: 'MALE' | 'FEMALE' | null;
  // KCP 본인인증
  phoneNumber: string | null;
  realName: string | null;
  carrier: string | null;
  isVerified: boolean;
  verifiedAt: string | null;
  // 디바이스 플랫폼 (X-Platform 헤더로 마지막 인증 요청 시점 기록)
  devicePlatform: 'IOS' | 'ANDROID' | null;
  // 로그인 방식 — 서버에서 socialAccounts + firebaseUid 로 추정
  loginProvider?: 'EMAIL' | 'KAKAO' | 'APPLE' | 'GOOGLE' | null;
  // 자동매칭 토글 (notification_settings.auto_match_enabled)
  autoMatchEnabled?: boolean;
  // 홈그라운드(즐겨찾기 핀) 이름 — 서버에서 favoritePinId 로 조회
  homeGround?: string | null;
  // 홈그라운드 핀 (users.favorite_pin_id) — 사용자가 설정한 대표 핀
  favoritePinId?: string | null;
  favoritePin?: { id: string; name: string } | null;
  sportsProfiles?: SportsProfile[];
  socialAccounts?: SocialAccount[];
  pinActivities?: PinActivity[];
}

export interface PinActivity {
  id: string;
  pinId: string;
  createdAt: string;
  pin?: { id: string; name: string };
}

export interface SocialAccount {
  id: string;
  userId: string;
  provider: SocialProvider;
  providerId: string;
  createdAt: string;
}

export interface SportsProfile {
  id: string;
  userId: string;
  sportType: SportType;
  displayName: string;
  initialScore: number;
  currentScore: number;
  tier: Tier;
  gHandicap: number | null;
  extraData: Record<string, unknown>;
  isVerified: boolean;
  gamesPlayed: number;
  wins: number;
  losses: number;
  createdAt: string;
}

export interface ScoreHistory {
  id: string;
  sportsProfileId: string;
  previousScore: number;
  newScore: number;
  change: number;
  reason: string;
  gameId: string | null;
  adminId: string | null;
  adminNote: string | null;
  createdAt: string;
}

export interface UserListFilter {
  search?: string;
  status?: UserStatus;
  sportType?: SportType;
  tier?: Tier;
  dateRange?: [string, string];
  isVerified?: boolean;
  gender?: string;
  devicePlatform?: string;
  loginProvider?: string;
  favoritePinId?: string;
  dateFrom?: string;
  dateTo?: string;
}
