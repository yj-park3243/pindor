/**
 * ELO 점수 변동 + 티어 계산 — 순수 함수 단위 테스트
 *
 * 매칭 이후 경기 결과로 점수가 어떻게 변하고(calculateElo/calculateBothElo/getKFactor),
 * 점수가 어떤 티어로 매핑되는지(calculateTierFallback/getTierInfo/calculateTierByRank/
 * calculateTierWithBuffer)를 경계값 위주로 검증한다. DB·Redis 불필요.
 *
 * 실행: npx tsx tests/elo.test.ts
 */
import {
  calculateElo,
  calculateBothElo,
  getKFactor,
  calculateTier,
  calculateTierFallback,
  getTierInfo,
  calculateTierByRank,
  calculateTierWithBuffer,
  determineGolfWinner,
  gHandicapToInitialScore,
} from '../src/shared/utils/elo.js';
import { Tier } from '../src/entities/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

let pass = 0, fail = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(c.green('✅ PASS'), ' ' + name);
    pass++;
  } catch (e: any) {
    console.log(c.red('❌ FAIL'), ' ' + name + '\n    →', e?.message ?? e);
    fail++;
  }
}
function eq(actual: any, expected: any, label = ''): void {
  if (actual !== expected) throw new Error(`${label} 기대 ${expected}, 실제 ${actual}`);
}

console.log(c.bold('\n===== ELO 점수 변동 + 티어 단위 테스트 =====\n'));

// ───────────── 점수 변동: calculateElo ─────────────
test('1. 동점수(1000v1000) — WIN +12 / LOSS -12 / DRAW 0 (K24)', () => {
  eq(calculateElo({ ratingA: 1000, ratingB: 1000, kFactor: 24, result: 'WIN' }).change, 12, 'WIN');
  eq(calculateElo({ ratingA: 1000, ratingB: 1000, kFactor: 24, result: 'LOSS' }).change, -12, 'LOSS');
  eq(calculateElo({ ratingA: 1000, ratingB: 1000, kFactor: 24, result: 'DRAW' }).change, 0, 'DRAW');
});

test('2. 언더독 승리(900 vs 1100) — 큰 폭 상승(+18)', () => {
  const r = calculateElo({ ratingA: 900, ratingB: 1100, kFactor: 24, result: 'WIN' });
  eq(r.change, 18, 'change');
  eq(r.newRatingA, 918, 'newRating');
});

test('3. 강자 승리(1100 vs 900) — 작은 폭 상승(+6)', () => {
  const r = calculateElo({ ratingA: 1100, ratingB: 900, kFactor: 24, result: 'WIN' });
  eq(r.change, 6, 'change');
  eq(r.newRatingA, 1106, 'newRating');
});

test('4. 최소 100점 보장 — 110점 패배해도 100 미만으로 안 떨어짐', () => {
  const r = calculateElo({ ratingA: 110, ratingB: 110, kFactor: 24, result: 'LOSS' });
  eq(r.change, -12, 'change');
  eq(r.newRatingA, 100, 'newRating(클램프)');
});

test('5. calculateBothElo — A승/B패 대칭(K동일 시 |changeA|=|changeB|)', () => {
  const r = calculateBothElo(1000, 1000, 24, 24, 'WIN');
  eq(r.changeA, 12, 'changeA');
  eq(r.changeB, -12, 'changeB');
  eq(r.newScoreA, 1012, 'newA');
  eq(r.newScoreB, 988, 'newB');
});

test('6. calculateBothElo DRAW — 동점수면 양측 변동 0', () => {
  const r = calculateBothElo(1000, 1000, 24, 24, 'DRAW');
  eq(r.changeA, 0, 'changeA');
  eq(r.changeB, 0, 'changeB');
});

// ───────────── K 팩터: getKFactor ─────────────
test('7. getKFactor — 게임수 구간(≤10:24 / ≤30:18 / 31+:12)', () => {
  eq(getKFactor(5, Tier.BRONZE), 24, '5게임');
  eq(getKFactor(10, Tier.BRONZE), 24, '10게임');
  eq(getKFactor(11, Tier.BRONZE), 18, '11게임');
  eq(getKFactor(30, Tier.BRONZE), 18, '30게임');
  eq(getKFactor(31, Tier.SILVER), 12, '31게임');
});

test('8. getKFactor — 플래티넘+ 티어는 게임수 무관 10', () => {
  eq(getKFactor(5, Tier.PLATINUM), 10, 'PLATINUM 5게임');
  eq(getKFactor(100, Tier.MASTER), 10, 'MASTER');
  eq(getKFactor(100, Tier.GRANDMASTER), 10, 'GRANDMASTER');
  eq(getKFactor(100, Tier.GOLD), 12, 'GOLD(비대상)');
});

// ───────────── 티어 폴백(절대점수): calculateTierFallback ─────────────
test('9. calculateTierFallback — 티어 경계(899/900, 1099/1100, ...)', () => {
  eq(calculateTierFallback(0), Tier.IRON, '0');
  eq(calculateTierFallback(899), Tier.IRON, '899');
  eq(calculateTierFallback(900), Tier.BRONZE, '900');
  eq(calculateTierFallback(1099), Tier.BRONZE, '1099');
  eq(calculateTierFallback(1100), Tier.SILVER, '1100');
  eq(calculateTierFallback(1299), Tier.SILVER, '1299');
  eq(calculateTierFallback(1300), Tier.GOLD, '1300');
  eq(calculateTierFallback(1499), Tier.GOLD, '1499');
  eq(calculateTierFallback(1500), Tier.PLATINUM, '1500');
  eq(calculateTierFallback(1649), Tier.PLATINUM, '1649');
  eq(calculateTierFallback(1650), Tier.MASTER, '1650');
  eq(calculateTierFallback(1799), Tier.MASTER, '1799');
  eq(calculateTierFallback(1800), Tier.GRANDMASTER, '1800');
});

test('10. calculateTier(폴백 위임) — calculateTierFallback 과 동일', () => {
  for (const s of [0, 950, 1150, 1350, 1550, 1700, 1900]) {
    eq(calculateTier(s), calculateTierFallback(s), `score ${s}`);
  }
});

// ───────────── 티어 프로그레스: getTierInfo (서브티어) ─────────────
test('11. getTierInfo — BRONZE 서브티어 경계(900→I, 960→II, 1030→III)', () => {
  const a = getTierInfo(900);
  eq(a.tier, 'BRONZE', '900.tier'); eq(a.subTier, 1, '900.sub');
  eq(a.pointsToNext, 60, '900.pointsToNext'); eq(a.progress, 0, '900.progress');
  eq(getTierInfo(959).subTier, 1, '959');
  eq(getTierInfo(960).subTier, 2, '960');
  eq(getTierInfo(1030).subTier, 3, '1030');
  eq(getTierInfo(1100).tier, 'SILVER', '1100');
});

test('12. getTierInfo — GRANDMASTER III(1900+) nextThreshold/pointsToNext null', () => {
  const g = getTierInfo(1900);
  eq(g.tier, 'GRANDMASTER', 'tier'); eq(g.subTier, 3, 'sub');
  eq(g.nextThreshold, null, 'nextThreshold'); eq(g.pointsToNext, null, 'pointsToNext');
  const g2 = getTierInfo(2500);
  eq(g2.tier, 'GRANDMASTER', '2500.tier');
  eq(g2.progress, 1.0, '2500.progress(상한 cap)');
});

test('13. getTierInfo — 음수/0 점수는 IRON I, progress 0~1 범위', () => {
  const z = getTierInfo(-100);
  eq(z.tier, 'IRON', 'tier'); eq(z.subTier, 1, 'sub');
  if (z.progress < 0 || z.progress > 1) throw new Error(`progress 범위 이탈: ${z.progress}`);
});

// ───────────── 등수 기반 티어: calculateTierByRank ─────────────
test('14. calculateTierByRank — 퍼센타일 경계(상위 3/7/15/30/55/80%)', () => {
  eq(calculateTierByRank(1, 100), Tier.GRANDMASTER, '1%');
  eq(calculateTierByRank(3, 100), Tier.GRANDMASTER, '3%');
  eq(calculateTierByRank(7, 100), Tier.MASTER, '7%');
  eq(calculateTierByRank(15, 100), Tier.PLATINUM, '15%');
  eq(calculateTierByRank(30, 100), Tier.GOLD, '30%');
  eq(calculateTierByRank(55, 100), Tier.SILVER, '55%');
  eq(calculateTierByRank(80, 100), Tier.BRONZE, '80%');
  eq(calculateTierByRank(100, 100), Tier.IRON, '100%');
});

test('15. calculateTierByRank — 빈 풀(totalPlayers 0) / 잘못된 rank → IRON', () => {
  eq(calculateTierByRank(1, 0), Tier.IRON, 'total 0');
  eq(calculateTierByRank(0, 100), Tier.IRON, 'rank 0');
});

// ───────────── 강등 유예: calculateTierWithBuffer ─────────────
test('16. calculateTierWithBuffer — 강등 시 3게임 유예(미만 유지/이상 강등)', () => {
  // GOLD 유저가 SILVER 점수(1150)로 떨어짐
  eq(calculateTierWithBuffer(1150, Tier.GOLD, 2), Tier.GOLD, '2게임 유예');
  eq(calculateTierWithBuffer(1150, Tier.GOLD, 3), Tier.SILVER, '3게임 강등');
});

test('17. calculateTierWithBuffer — 승급은 즉시(유예 없음)', () => {
  // SILVER 유저가 GOLD 점수(1350)로 상승
  eq(calculateTierWithBuffer(1350, Tier.SILVER, 0), Tier.GOLD, '즉시 승급');
});

// ───────────── 골프 승자 판정 + 초기점수 ─────────────
test('18. determineGolfWinner — 핸디캡 적용 순타수로 승자(낮을수록 승)', () => {
  eq(determineGolfWinner(90, 85, 18, 10), 'REQUESTER', 'net72<net75');
  eq(determineGolfWinner(85, 90, 10, 18), 'OPPONENT', 'net75>net72');
  eq(determineGolfWinner(80, 75, 10, 5), 'DRAW', 'net70=net70');
});

test('19. gHandicapToInitialScore — hcp0→1050 / hcp54→950 / hcp27→1000(선형)', () => {
  eq(gHandicapToInitialScore(0), 1050, 'hcp0');
  eq(gHandicapToInitialScore(54), 950, 'hcp54');
  eq(gHandicapToInitialScore(27), 1000, 'hcp27');
  eq(gHandicapToInitialScore(100), 950, 'hcp100(클램프)');
});

console.log(c.bold(`\n총 ${pass + fail}개 케이스: ${pass} PASS / ${fail} FAIL`));
process.exit(fail > 0 ? 1 : 0);
