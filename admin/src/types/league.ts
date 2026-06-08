import type { SportType } from '@/types/user';

export type LeagueStatus = 'DRAFT' | 'SCHEDULED' | 'ACTIVE' | 'ENDED' | 'ARCHIVED';

export interface League {
  id: string;
  slug: string;
  name: string;
  pinId: string;
  pinName: string;
  sportType: SportType;
  status: LeagueStatus;
  startsAt: string;
  endsAt: string;
  prizeDescription: string | null;
  winnerUserId: string | null;
  participantCount: number;
  createdAt: string;
}

export interface LeagueRankingRow {
  id: string;
  userId: string;
  score: number;
  rank: number;
  gamesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  nickname: string;
  profileImageUrl: string | null;
}

export interface LeagueDetail extends League {
  startingScore: number;
  minGamesForRank: number;
  description: string | null;
  bannerImageUrl: string | null;
  rankings: LeagueRankingRow[];
}

export interface LeagueCreateRequest {
  name: string;
  pinId: string;
  sportType: SportType;
  startsAt: string;
  endsAt: string;
  startingScore?: number;
  minGamesForRank?: number;
  description?: string;
  prizeDescription?: string;
  bannerImageUrl?: string;
}

export interface LeagueUpdateRequest {
  name?: string;
  startsAt?: string;
  endsAt?: string;
  startingScore?: number;
  minGamesForRank?: number;
  description?: string;
  prizeDescription?: string;
  bannerImageUrl?: string;
}

export interface LeagueListParams {
  status?: LeagueStatus;
  page?: number;
  pageSize?: number;
}
