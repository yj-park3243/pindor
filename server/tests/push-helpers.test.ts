/**
 * push-helpers 순수 함수 단위 테스트 — DnD 예외 / Android 채널 / thread-id / DND 시간.
 *
 * 회귀 차단:
 *  - isDndExempt: 방해금지(DND) 시간에 매칭 수락 알림이 막혀 매칭을 놓치던 버그.
 *  - getAndroidChannel: 매칭 성사가 잘못된 채널로 가 알림이 안 뜨던 케이스.
 *
 * 순수 함수라 DB/Redis 불필요. 실행: npx tsx tests/push-helpers.test.ts
 */
import {
  isDndExempt,
  getAndroidChannel,
  getThreadId,
  isDndActiveAt,
} from '../src/workers/push-helpers.js';
import type { NotificationSettings } from '../src/entities/notification-settings.entity.js';
import type { NotificationType } from '../src/shared/types/index.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

let pass = 0;
let fail = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    pass++;
    console.log(c.green(`  ✓ ${name}`));
  } catch (e) {
    fail++;
    console.log(c.red(`  ✗ ${name}\n      ${(e as Error).message}`));
  }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

const settings = (over: Partial<NotificationSettings>): NotificationSettings =>
  over as NotificationSettings;

// ─── isDndExempt (이번 #2 버그 회귀 차단) ───
test('isDndExempt: 시간 제한 있는 매칭 수락 알림은 DND 예외(true)', () => {
  for (const t of [
    'MATCH_PENDING_ACCEPT',
    'MATCH_ACCEPT_REMINDER',
    'MATCH_ACCEPTED',
    'MATCH_BOTH_ACCEPTED',
  ] as NotificationType[]) {
    assert(isDndExempt(t), `${t} 는 DND 예외여야 함`);
  }
});

test('isDndExempt: 일반 알림은 예외 아님(false)', () => {
  for (const t of [
    'CHAT_MESSAGE',
    'MATCH_CANCELLED',
    'MATCH_ACCEPT_TIMEOUT',
    'SCORE_UPDATED',
    'COMMUNITY_REPLY',
  ] as NotificationType[]) {
    assert(!isDndExempt(t), `${t} 는 예외가 아니어야 함`);
  }
});

// ─── getAndroidChannel (서버 채널 = 앱 채널 동기화) ───
test('getAndroidChannel: 채팅 → chat_messages', () => {
  assert(getAndroidChannel('CHAT_MESSAGE' as NotificationType, null) === 'chat_messages', 'chat_messages');
  assert(getAndroidChannel('CHAT_IMAGE' as NotificationType, null) === 'chat_messages', 'chat_messages(image)');
});

test('getAndroidChannel: 매칭 수락 + 긴급토글 기본 → match_urgent', () => {
  assert(getAndroidChannel('MATCH_PENDING_ACCEPT' as NotificationType, null) === 'match_urgent', 'pending→urgent');
  assert(getAndroidChannel('MATCH_ACCEPT_REMINDER' as NotificationType, null) === 'match_urgent', 'reminder→urgent');
});

test('getAndroidChannel: 매칭 수락 + 긴급토글 OFF → match_alerts', () => {
  const s = settings({ urgentMatchAlert: false });
  assert(getAndroidChannel('MATCH_PENDING_ACCEPT' as NotificationType, s) === 'match_alerts', 'urgent off→alerts');
});

test('getAndroidChannel: 기타 매칭 → match_alerts, 그 외 → general', () => {
  assert(getAndroidChannel('MATCH_ACCEPTED' as NotificationType, null) === 'match_alerts', 'match→alerts');
  assert(getAndroidChannel('SCORE_UPDATED' as NotificationType, null) === 'general', 'score→general');
});

// ─── getThreadId ───
test('getThreadId: 채팅은 roomId, 매칭은 matchId, 그 외는 type', () => {
  assert(getThreadId('CHAT_MESSAGE' as NotificationType, { roomId: 'r1' }) === 'chat_r1', 'chat_r1');
  assert(getThreadId('MATCH_PENDING_ACCEPT' as NotificationType, { matchId: 'm1' }) === 'match_m1', 'match_m1');
  assert(getThreadId('SCORE_UPDATED' as NotificationType, {}) === 'SCORE_UPDATED', 'type fallback');
});

// ─── isDndActiveAt (순수 시각 주입) ───
test('isDndActiveAt: 미설정이면 항상 false', () => {
  assert(!isDndActiveAt(null, 720), 'null');
  assert(!isDndActiveAt(settings({}), 720), 'empty');
});

test('isDndActiveAt: 일반 범위(09:00~18:00)', () => {
  const s = settings({ doNotDisturbStart: '09:00', doNotDisturbEnd: '18:00' });
  assert(isDndActiveAt(s, 12 * 60), '12:00 DND여야');
  assert(!isDndActiveAt(s, 20 * 60), '20:00 비DND여야');
  assert(isDndActiveAt(s, 9 * 60), 'start(09:00) 포함');
  assert(!isDndActiveAt(s, 18 * 60), 'end(18:00) 미포함');
});

test('isDndActiveAt: 자정 넘김(23:00~08:00)', () => {
  const s = settings({ doNotDisturbStart: '23:00', doNotDisturbEnd: '08:00' });
  assert(isDndActiveAt(s, 2 * 60), '02:00 DND여야');
  assert(isDndActiveAt(s, 23 * 60 + 30), '23:30 DND여야');
  assert(!isDndActiveAt(s, 12 * 60), '12:00 비DND여야');
  assert(!isDndActiveAt(s, 8 * 60), 'end(08:00) 미포함');
});

console.log(c.bold(`\n총 ${pass + fail}개 케이스: ${pass} PASS / ${fail} FAIL`));
process.exit(fail > 0 ? 1 : 0);
