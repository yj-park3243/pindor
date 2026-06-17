/**
 * 콜드 스타트 — 앱 설치 전체 디바이스에 FCM 멀티캐스트 푸시 1회 발송.
 *
 * 발송 시각: 2026-06-07 15:10 KST (= 06:10 UTC)
 * 대상: device_tokens.is_active = true (모든 유저)
 *
 * 실행 (EC2):
 *   pm2 start scripts/push-cold-start.ts \
 *     --name push-cold-start --interpreter ./node_modules/.bin/tsx --no-autorestart
 *
 * 즉시 발송 (대기 스킵, 디버그/재발송용):
 *   PUSH_SEND_NOW=1 npx tsx scripts/push-cold-start.ts
 */

import 'reflect-metadata';
import 'dotenv/config';
import * as admin from 'firebase-admin';
import { In } from 'typeorm';
import { AppDataSource } from '../src/config/database.js';
import { initFirebase, getMessaging } from '../src/config/firebase.js';
import { DeviceToken } from '../src/entities/device-token.entity.js';

const TARGET_UTC = new Date('2026-06-07T06:10:00Z'); // 15:10 KST
const TITLE = '주말 가기 전에 한 판!';
const BODY = '일요일 오후, 한 판 어때요? 지금 근처 매칭 신청해보세요.';
const DEEP_LINK = '/home';
const CAMPAIGN_ID = 'COLD_START_4';
const CHUNK = 500; // FCM sendEachForMulticast 한도

async function sleepUntilTarget(): Promise<void> {
  if (process.env.PUSH_SEND_NOW === '1') {
    console.warn('[ColdStart] PUSH_SEND_NOW=1 — skipping wait');
    return;
  }
  const delay = TARGET_UTC.getTime() - Date.now();
  if (delay <= 0) {
    // TARGET 이 1시간 이상 지났으면 = pm2 재기동 등으로 실수로 다시 뜬 stale 프로세스.
    // 옛 캠페인을 통째로 재발송하는 사고를 막기 위해 발송하지 않고 종료. (PUSH_SEND_NOW=1 로 우회)
    if (-delay > 60 * 60 * 1000) {
      console.warn(
        `[ColdStart] target ${TARGET_UTC.toISOString()} passed ${(-delay / 3600000).toFixed(1)}h ago — aborting to avoid stale resend (PUSH_SEND_NOW=1 로 우회 가능)`,
      );
      process.exit(0);
    }
    console.warn(
      `[ColdStart] target ${TARGET_UTC.toISOString()} already passed (delta=${(-delay / 1000).toFixed(0)}s) — sending immediately`,
    );
    return;
  }
  console.info(
    `[ColdStart] target ${TARGET_UTC.toISOString()} — sleeping ${(delay / 60000).toFixed(1)} min`,
  );
  await new Promise((r) => setTimeout(r, delay));
}

async function fetchActiveTokens(): Promise<DeviceToken[]> {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  const tokens = await AppDataSource.getRepository(DeviceToken).find({
    where: { isActive: true },
    order: { updatedAt: 'DESC' },
  });
  // 한 유저가 재설치/기기변경/테스트로 active 토큰을 여러 개 가지면 같은 사람에게 중복 발송됨.
  // → user_id별 가장 최근(updatedAt DESC) 토큰 1개만 남겨 1인 1회 수신 보장.
  const seen = new Set<string>();
  const unique = tokens.filter((t) => {
    if (seen.has(t.userId)) return false;
    seen.add(t.userId);
    return true;
  });
  console.info(
    `[ColdStart] active tokens: ${tokens.length} → unique users: ${unique.length}`,
  );
  return unique;
}

async function sendChunk(
  messaging: admin.messaging.Messaging,
  slice: DeviceToken[],
  index: number,
): Promise<{ success: number; failure: number; staleIds: string[] }> {
  const message: admin.messaging.MulticastMessage = {
    tokens: slice.map((t) => t.token),
    notification: { title: TITLE, body: BODY },
    data: { type: CAMPAIGN_ID, deepLink: DEEP_LINK },
    android: {
      priority: 'high',
      notification: {
        channelId: 'general',
        sound: 'default',
        clickAction: 'FLUTTER_NOTIFICATION_CLICK',
      },
    },
    apns: {
      payload: {
        aps: { sound: 'default', 'mutable-content': 1 } as any,
      },
    },
  };
  const resp = await messaging.sendEachForMulticast(message);
  const staleIds: string[] = [];
  resp.responses.forEach((r, i) => {
    if (
      !r.success &&
      r.error?.code === 'messaging/registration-token-not-registered'
    ) {
      staleIds.push(slice[i].id);
    }
  });
  console.info(
    `[ColdStart] chunk #${index} — ${resp.successCount}/${slice.length} ok, ${resp.failureCount} fail`,
  );
  return { success: resp.successCount, failure: resp.failureCount, staleIds };
}

async function main(): Promise<void> {
  console.info(`[ColdStart] start — target=${TARGET_UTC.toISOString()}, now=${new Date().toISOString()}`);

  await sleepUntilTarget();

  initFirebase();
  const messaging = getMessaging();
  if (!messaging) {
    console.error('[ColdStart] Firebase messaging unavailable — aborting');
    process.exit(1);
  }

  const tokens = await fetchActiveTokens();
  if (tokens.length === 0) {
    console.warn('[ColdStart] no active tokens — nothing to send');
    await AppDataSource.destroy();
    process.exit(0);
  }

  let totalSuccess = 0;
  let totalFailure = 0;
  const allStaleIds: string[] = [];

  for (let i = 0; i < tokens.length; i += CHUNK) {
    const slice = tokens.slice(i, i + CHUNK);
    const r = await sendChunk(messaging, slice, i / CHUNK + 1);
    totalSuccess += r.success;
    totalFailure += r.failure;
    allStaleIds.push(...r.staleIds);
  }

  console.info(
    `[ColdStart] DONE — target=${tokens.length}, success=${totalSuccess}, failure=${totalFailure}`,
  );

  if (allStaleIds.length > 0) {
    await AppDataSource.getRepository(DeviceToken).update(
      { id: In(allStaleIds) },
      { isActive: false },
    );
    console.info(`[ColdStart] deactivated ${allStaleIds.length} stale tokens`);
  }

  await AppDataSource.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error('[ColdStart] failed:', err);
  process.exit(1);
});
