/**
 * 자동 매칭 프로모 — 앱 설치 전체 디바이스에 FCM 멀티캐스트 푸시 1회 발송.
 *
 * 발송 시각: 2026-06-05 17:55 KST (= 08:55 UTC)
 * 대상: device_tokens.is_active = true (모든 유저)
 * 목적: 자동 매칭 업데이트 안내 → 토글 ON 유도 + 매칭 직접 등록 유도
 *
 * 실행 (EC2):
 *   pm2 start scripts/push-auto-match-promo.ts \
 *     --name push-auto-match-promo --interpreter ./node_modules/.bin/tsx --no-autorestart
 *
 * 즉시 발송 (대기 스킵, 디버그/재발송용):
 *   PUSH_SEND_NOW=1 npx tsx scripts/push-auto-match-promo.ts
 */

import 'reflect-metadata';
import 'dotenv/config';
import * as admin from 'firebase-admin';
import { In } from 'typeorm';
import { AppDataSource } from '../src/config/database.js';
import { initFirebase, getMessaging } from '../src/config/firebase.js';
import { DeviceToken } from '../src/entities/device-token.entity.js';

const TARGET_UTC = new Date('2026-06-05T08:55:00Z'); // 17:55 KST
const TITLE = '🔔 자동 매칭, 지금 켜보세요';
const BODY =
  '업데이트된 자동 매칭을 켜면 상대를 알아서 찾아드려요. 그리고 직접 매칭도 올려 더 빨리 경기를 잡아보세요!';
const DEEP_LINK = '/profile/settings/auto-match-schedule';
const CAMPAIGN_ID = 'AUTO_MATCH_PROMO';
const CHUNK = 500; // FCM sendEachForMulticast 한도

async function sleepUntilTarget(): Promise<void> {
  if (process.env.PUSH_SEND_NOW === '1') {
    console.warn('[AutoMatchPromo] PUSH_SEND_NOW=1 — skipping wait');
    return;
  }
  const delay = TARGET_UTC.getTime() - Date.now();
  if (delay <= 0) {
    console.warn(
      `[AutoMatchPromo] target ${TARGET_UTC.toISOString()} already passed (delta=${(-delay / 1000).toFixed(0)}s) — sending immediately`,
    );
    return;
  }
  console.info(
    `[AutoMatchPromo] target ${TARGET_UTC.toISOString()} — sleeping ${(delay / 60000).toFixed(1)} min`,
  );
  await new Promise((r) => setTimeout(r, delay));
}

async function fetchActiveTokens(): Promise<DeviceToken[]> {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  const tokens = await AppDataSource.getRepository(DeviceToken).find({
    where: { isActive: true },
  });
  console.info(`[AutoMatchPromo] active device tokens: ${tokens.length}`);
  return tokens;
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
    `[AutoMatchPromo] chunk #${index} — ${resp.successCount}/${slice.length} ok, ${resp.failureCount} fail`,
  );
  return { success: resp.successCount, failure: resp.failureCount, staleIds };
}

async function main(): Promise<void> {
  console.info(`[AutoMatchPromo] start — target=${TARGET_UTC.toISOString()}, now=${new Date().toISOString()}`);

  await sleepUntilTarget();

  initFirebase();
  const messaging = getMessaging();
  if (!messaging) {
    console.error('[AutoMatchPromo] Firebase messaging unavailable — aborting');
    process.exit(1);
  }

  const tokens = await fetchActiveTokens();
  if (tokens.length === 0) {
    console.warn('[AutoMatchPromo] no active tokens — nothing to send');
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
    `[AutoMatchPromo] DONE — target=${tokens.length}, success=${totalSuccess}, failure=${totalFailure}`,
  );

  if (allStaleIds.length > 0) {
    await AppDataSource.getRepository(DeviceToken).update(
      { id: In(allStaleIds) },
      { isActive: false },
    );
    console.info(`[AutoMatchPromo] deactivated ${allStaleIds.length} stale tokens`);
  }

  await AppDataSource.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error('[AutoMatchPromo] failed:', err);
  process.exit(1);
});
