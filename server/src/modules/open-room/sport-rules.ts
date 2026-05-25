import { SportType } from '../../entities/enums.js';

export type MemberRule =
  | { kind: 'range'; min: number; max: number }
  | { kind: 'enum'; allowed: number[] };

/**
 * 종목별 번개 최대 인원 규칙 (기획서 §6.10)
 * ROCK_PAPER_SCISSORS / ARM_WRESTLING 은 1:1 미니게임이므로 번개 미지원
 */
export const SPORT_ROOM_MEMBER_RULES: Record<string, MemberRule> = {
  [SportType.GOLF]:                { kind: 'range', min: 2, max: 4 },
  [SportType.BILLIARDS]:           { kind: 'range', min: 2, max: 4 },
  [SportType.BILLIARDS_4BALL]:     { kind: 'range', min: 2, max: 4 },
  [SportType.BILLIARDS_3CUSHION]:  { kind: 'range', min: 2, max: 4 },
  [SportType.TENNIS]:              { kind: 'enum',  allowed: [2, 4] },
  [SportType.BADMINTON]:           { kind: 'enum',  allowed: [2, 4] },
  [SportType.TABLE_TENNIS]:        { kind: 'enum',  allowed: [2, 4] },
  [SportType.BOWLING]:             { kind: 'range', min: 2, max: 8 },
  [SportType.SOCCER]:              { kind: 'range', min: 4, max: 22 },
  [SportType.BASKETBALL]:          { kind: 'range', min: 2, max: 10 },
  [SportType.BASEBALL]:            { kind: 'range', min: 4, max: 18 },
  [SportType.POLICE_AND_THIEF]:    { kind: 'range', min: 4, max: 40 },
};

/** 내기가 강제로 비활성화되는 종목 (재미/예능 종목) */
export const NO_BETTING_SPORTS = new Set<string>([SportType.POLICE_AND_THIEF]);

/** 번개 생성 허용 종목 화이트리스트 */
export const OPEN_ROOM_SPORTS = Object.keys(SPORT_ROOM_MEMBER_RULES);

/**
 * maxMembers 값이 해당 종목 MemberRule을 만족하는지 검증
 * @returns true = 유효, false = 위반
 */
export function validateMemberCount(sport: string, maxMembers: number): boolean {
  const rule = SPORT_ROOM_MEMBER_RULES[sport];
  if (!rule) return false;

  if (rule.kind === 'range') {
    return maxMembers >= rule.min && maxMembers <= rule.max;
  }
  return rule.allowed.includes(maxMembers);
}
