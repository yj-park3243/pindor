/**
 * 매일 저녁 푸시 — 활성 디바이스 전체에 FCM 멀티캐스트 1회 발송.
 *
 * 발송: cron 으로 매일 17:55 KST (= 08:55 UTC) 실행. 문구는 날짜 기반 로테이션(7종).
 * 대상: device_tokens.is_active = true (모든 유저)
 *
 * 등록 (EC2 crontab — 서버 UTC 기준):
 *   55 8 * * * cd /home/ec2-user/spots-server && ./node_modules/.bin/tsx scripts/push-daily-evening.ts >> logs/push-daily-evening.log 2>&1
 *
 * 즉시 테스트 발송:
 *   npx tsx scripts/push-daily-evening.ts
 *
 * 발송 없이 환경만 점검(대상 수/선택 문구 로그):
 *   PUSH_DRY_RUN=1 npx tsx scripts/push-daily-evening.ts
 */

import 'reflect-metadata';
import 'dotenv/config';
import * as admin from 'firebase-admin';
import { In } from 'typeorm';
import { AppDataSource } from '../src/config/database.js';
import { initFirebase, getMessaging } from '../src/config/firebase.js';
import { DeviceToken } from '../src/entities/device-token.entity.js';

// 저녁 5:55 발송용 문구 풀 — 날짜별 1개씩 순환
const MESSAGES: Array<{ title: string; body: string }> = [
  { title: '오늘 저녁, 한 판 어때요?', body: '지금 근처 매칭 신청하면 오늘 잡혀요.' },
  { title: '퇴근하고 가볍게 한 게임?', body: '근처에 같이 칠 사람, 지금 찾아드려요.' },
  { title: '저녁 운동 메이트 구해요', body: '지금 신청자가 모이는 시간이에요.' },
  { title: '오늘 하루 마무리는 운동으로', body: '근처 매칭 열려 있어요. 지금 신청!' },
  { title: '저녁 6시, 운동하기 딱 좋은 시간', body: '한 판 어때요? 바로 매칭돼요.' },
  { title: '오늘도 그냥 집?', body: '가볍게 한 판으로 하루 마무리해요.' },
  { title: '지금이 매칭 황금시간', body: '저녁엔 신청자가 가장 많아요. 지금 걸어보세요.' },
];

const DEEP_LINK = '/home';
const CAMPAIGN_ID = 'DAILY_EVENING';
const CHUNK = 500; // FCM sendEachForMulticast 한도

/** UTC epoch day 기준 순환 — 매일 1씩 증가하며 풀을 돈다 */
function pickMessage(): { title: string; body: string; index: number } {
  const index = Math.floor(Date.now() / 86_400_000) % MESSAGES.length;
  return { title: MESSAGES[index].title, body: MESSAGES[index].body, index };
}

async function fetchActiveTokens(): Promise<DeviceToken[]> {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  const tokens = await AppDataSource.getRepository(DeviceToken).find({
    where: { isActive: true },
  });
  console.info(`[DailyEvening] active device tokens: ${tokens.length}`);
  return tokens;
}

async function sendChunk(
  messaging: admin.messaging.Messaging,
  slice: DeviceToken[],
  index: number,
  title: string,
  body: string,
): Promise<{ success: number; failure: number; staleIds: string[] }> {
  const message: admin.messaging.MulticastMessage = {
    tokens: slice.map((t) => t.token),
    notification: { title, body },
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
    `[DailyEvening] chunk #${index} — ${resp.successCount}/${slice.length} ok, ${resp.failureCount} fail`,
  );
  return { success: resp.successCount, failure: resp.failureCount, staleIds };
}

async function main(): Promise<void> {
  const { title, body, index } = pickMessage();
  console.info(
    `[DailyEvening] start — msg#${index} "${title}", now=${new Date().toISOString()}`,
  );

  initFirebase();
  const messaging = getMessaging();
  if (!messaging) {
    console.error('[DailyEvening] Firebase messaging unavailable — aborting');
    process.exit(1);
  }

  const tokens = await fetchActiveTokens();
  if (tokens.length === 0) {
    console.warn('[DailyEvening] no active tokens — nothing to send');
    await AppDataSource.destroy();
    process.exit(0);
  }

  // 환경 점검용 — 실제 발송 없이 대상 수/선택 문구만 로그 (cron 등록 검증)
  if (process.env.PUSH_DRY_RUN === '1') {
    console.info(
      `[DailyEvening] DRY_RUN — msg#${index} "${title}" / "${body}" → ${tokens.length} tokens (발송 안 함)`,
    );
    await AppDataSource.destroy();
    process.exit(0);
  }

  let totalSuccess = 0;
  let totalFailure = 0;
  const allStaleIds: string[] = [];

  for (let i = 0; i < tokens.length; i += CHUNK) {
    const slice = tokens.slice(i, i + CHUNK);
    const r = await sendChunk(messaging, slice, i / CHUNK + 1, title, body);
    totalSuccess += r.success;
    totalFailure += r.failure;
    allStaleIds.push(...r.staleIds);
  }

  console.info(
    `[DailyEvening] DONE — msg#${index}, target=${tokens.length}, success=${totalSuccess}, failure=${totalFailure}`,
  );

  if (allStaleIds.length > 0) {
    await AppDataSource.getRepository(DeviceToken).update(
      { id: In(allStaleIds) },
      { isActive: false },
    );
    console.info(`[DailyEvening] deactivated ${allStaleIds.length} stale tokens`);
  }

  await AppDataSource.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error('[DailyEvening] failed:', err);
  process.exit(1);
});
