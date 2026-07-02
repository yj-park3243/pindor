/**
 * push.worker 의 순수 헬퍼 — 부작용(Worker/DB/Firebase) 없이 단위 테스트 가능하도록 분리.
 * push.worker 는 이 모듈을 import 해서 사용한다.
 */
import type { NotificationSettings } from '../entities/notification-settings.entity.js';
import type { NotificationType } from '../shared/types/index.js';
import { getKSTHour, getKSTNow } from '../shared/utils/timezone.js';

/**
 * 시간 제한이 있는 매칭 수락 흐름 알림 — 방해금지(DND) 시간이어도 발송해야 한다.
 * (놓치면 매칭 수락 10분 타임아웃으로 매칭 실패)
 */
export function isDndExempt(type: NotificationType): boolean {
  return (
    type === 'MATCH_PENDING_ACCEPT' ||
    type === 'MATCH_ACCEPT_REMINDER' ||
    type === 'MATCH_ACCEPTED' ||
    type === 'MATCH_BOTH_ACCEPTED' ||
    // 자동매칭 제안도 하드 타임아웃(120s)이 있어 DND 로 드롭되면 페어가 깨진다 → DND 무시 발송.
    type === 'AUTO_MATCH_OFFER'
  );
}

/** 알림 타입 → Android 채널 id */
export function getAndroidChannel(
  type: NotificationType,
  settings: NotificationSettings | null,
): string {
  if (type.startsWith('CHAT_')) return 'chat_messages';
  // 매칭 수락 요청/리마인더 — 긴급 알람 토글이 켜져 있으면 강한 진동 채널 사용
  if (
    (type === 'MATCH_PENDING_ACCEPT' || type === 'MATCH_ACCEPT_REMINDER') &&
    settings?.urgentMatchAlert !== false
  ) {
    return 'match_urgent';
  }
  if (type.startsWith('MATCH_')) return 'match_alerts';
  return 'general';
}

/** 알림 그룹핑용 thread-id */
export function getThreadId(type: NotificationType, data?: Record<string, string>): string {
  if (type.startsWith('CHAT_') && data?.roomId) return `chat_${data.roomId}`;
  if (type.startsWith('MATCH_') && data?.matchId) return `match_${data.matchId}`;
  return type;
}

/**
 * 현재 시각(자정 기준 분)을 주입받는 순수 DND 판정 — 테스트 용이성을 위해 분리.
 * doNotDisturbStart/End 는 "HH:MM" 또는 "HH:MM:SS".
 */
export function isDndActiveAt(
  settings: NotificationSettings | null,
  currentMinutes: number,
): boolean {
  if (!settings?.doNotDisturbStart || !settings?.doNotDisturbEnd) return false;

  const parseTime = (t: string): number => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };

  const start = parseTime(settings.doNotDisturbStart);
  const end = parseTime(settings.doNotDisturbEnd);

  // 자정을 넘기는 경우 (예: 23:00 ~ 08:00)
  if (start > end) return currentMinutes >= start || currentMinutes < end;
  return currentMinutes >= start && currentMinutes < end;
}

/** 현재 KST 기준 DND 시간 여부 */
export function isDoNotDisturbTime(settings: NotificationSettings | null): boolean {
  return isDndActiveAt(settings, getKSTHour() * 60 + getKSTNow().getMinutes());
}
