import * as admin from 'firebase-admin';
import { In } from 'typeorm';
import { AppDataSource } from '../../config/database.js';
import { getMessaging } from '../../config/firebase.js';
import { redis } from '../../config/redis.js';
import { DeviceToken } from '../../entities/device-token.entity.js';
import { PushLog } from '../../entities/push-log.entity.js';
import { getCampaign, pickCampaignMessage } from './push-campaign.service.js';

/** 전체발송이 나간 날짜 키 — CODE 캠페인의 1일 1푸시 가드가 공유한다. */
export function broadcastSentKey(date = new Date()): string {
  return `campaign:broadcast_sent:${date.toISOString().slice(0, 10)}`;
}

const CHUNK = 500; // FCM sendEachForMulticast 한도

export interface BroadcastResult {
  campaignKey: string;
  skipped?: string; // not_found | disabled | no_message | no_tokens | messaging_unavailable | dry_run
  title?: string;
  target?: number;
  success?: number;
  failure?: number;
  deactivated?: number;
}

/**
 * 전체 활성 유저(ALL_ACTIVE) 대상 캠페인 1회 발송.
 * DB push_campaigns(key)에서 문구/enabled/딥링크를 읽고, user별 1토큰 dedup 후 FCM 멀티캐스트.
 * cron(BullMQ broadcast job) 과 수동 스크립트(push-daily-evening.ts)가 공유.
 */
export async function broadcastCampaign(
  campaignKey: string,
  opts: { dryRun?: boolean } = {},
): Promise<BroadcastResult> {
  const campaign = await getCampaign(campaignKey);
  if (!campaign) return { campaignKey, skipped: 'not_found' };
  if (!campaign.enabled) return { campaignKey, skipped: 'disabled' };

  const picked = pickCampaignMessage(campaign);
  if (!picked) return { campaignKey, skipped: 'no_message' };
  const { title, body } = picked;
  const deepLink = campaign.deepLink ?? '/home';

  // 활성 토큰 → user별 가장 최근 1개만 (중복 수신 방지)
  const all = await AppDataSource.getRepository(DeviceToken).find({
    where: { isActive: true },
    order: { updatedAt: 'DESC' },
  });
  const seen = new Set<string>();
  const tokens = all.filter((t) => {
    if (seen.has(t.userId)) return false;
    seen.add(t.userId);
    return true;
  });
  if (tokens.length === 0) return { campaignKey, skipped: 'no_tokens', title };

  if (opts.dryRun) {
    return { campaignKey, skipped: 'dry_run', title, target: tokens.length };
  }

  const messaging = getMessaging();
  if (!messaging) return { campaignKey, skipped: 'messaging_unavailable', title };

  let success = 0;
  let failure = 0;
  const staleIds: string[] = [];

  for (let i = 0; i < tokens.length; i += CHUNK) {
    const slice = tokens.slice(i, i + CHUNK);
    const message: admin.messaging.MulticastMessage = {
      tokens: slice.map((t) => t.token),
      notification: { title, body },
      data: { type: campaign.key, deepLink },
      android: {
        priority: 'high',
        notification: {
          channelId: 'general',
          sound: 'default',
          clickAction: 'FLUTTER_NOTIFICATION_CLICK',
        },
      },
      apns: { payload: { aps: { sound: 'default', 'mutable-content': 1 } as any } },
    };
    const resp = await messaging.sendEachForMulticast(message);
    success += resp.successCount;
    failure += resp.failureCount;
    resp.responses.forEach((r, idx) => {
      if (
        !r.success &&
        r.error?.code === 'messaging/registration-token-not-registered'
      ) {
        staleIds.push(slice[idx].id);
      }
    });
  }

  let deactivated = 0;
  if (staleIds.length > 0) {
    await AppDataSource.getRepository(DeviceToken).update(
      { id: In(staleIds) },
      { isActive: false },
    );
    deactivated = staleIds.length;
  }

  // 전체발송이 나간 날 표시 — CODE 캠페인(notification-campaign.worker)이 같은 유저에게
  // 추가로 발송하지 않도록(1일 1푸시). 26h TTL.
  await redis.set(broadcastSentKey(), '1', 'EX', 93600);

  // 발송 결과를 push_logs 에 요약 1행 기록 — 전체발송 이력이 콘솔 로그에만 남던 공백 보완.
  // (userId=NULL 이 broadcast 요약 행 표식. 보관 주기는 push-log-cleanup 의 7일 정책을 따름)
  try {
    await AppDataSource.getRepository(PushLog).insert({
      userId: null,
      type: campaign.key,
      title,
      body,
      data: { deepLink, broadcast: true },
      targetCount: tokens.length,
      successCount: success,
      failureCount: failure,
    });
  } catch (err) {
    console.error('[Broadcast] push_log 기록 실패:', (err as Error).message);
  }

  return { campaignKey, title, target: tokens.length, success, failure, deactivated };
}
