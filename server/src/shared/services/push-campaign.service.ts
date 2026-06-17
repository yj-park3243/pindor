import { AppDataSource } from '../../config/database.js';
import {
  PushCampaign,
  type CampaignMessage,
} from '../../entities/push-campaign.entity.js';

/**
 * push_campaigns 에서 캠페인 정의를 읽어오는 헬퍼.
 * 코드 하드코딩이던 문구/on-off 를 DB로 일원화하기 위한 연동 지점.
 */
export async function getCampaign(key: string): Promise<PushCampaign | null> {
  return AppDataSource.getRepository(PushCampaign).findOne({ where: { key } });
}

/**
 * rotation 방식에 따라 문구 풀에서 1건 선택.
 *  - SINGLE:       항상 첫 문구
 *  - RANDOM_NODUP: 직전 본문(lastBody) 제외 랜덤 (없으면 전체)
 *  - DAILY_INDEX:  epoch_day % N (날짜별 순환)
 * 문구가 없으면 null.
 */
export function pickCampaignMessage(
  campaign: PushCampaign,
  lastBody?: string | null,
): CampaignMessage | null {
  const msgs = campaign.messages ?? [];
  if (msgs.length === 0) return null;

  switch (campaign.rotation) {
    case 'SINGLE':
      return msgs[0];
    case 'RANDOM_NODUP': {
      const filtered = lastBody ? msgs.filter((m) => m.body !== lastBody) : msgs;
      const pool = filtered.length > 0 ? filtered : msgs;
      return pool[Math.floor(Math.random() * pool.length)];
    }
    case 'DAILY_INDEX':
    default:
      return msgs[Math.floor(Date.now() / 86_400_000) % msgs.length];
  }
}
