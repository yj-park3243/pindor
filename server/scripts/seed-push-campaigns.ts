/**
 * 현재 코드에 하드코딩돼 발송 중인 푸시 캠페인들을 push_campaigns 테이블로 적재(시드).
 * - 엔티티 glob + synchronize:true 라서 이 스크립트 실행 시 테이블이 자동 생성됨.
 * - idempotent: 같은 key 가 이미 있으면 건너뜀(운영자가 어드민에서 수정한 값 보존).
 *
 * 실행 (EC2):
 *   cd /home/ec2-user/spots-server && ./node_modules/.bin/tsx scripts/seed-push-campaigns.ts
 *
 * 출처(문구 원본):
 *   - DAILY_EVENING                : scripts/push-daily-evening.ts
 *   - INACTIVE_2D / NEW_USER_NUDGE / RANK_DROP : src/workers/notification-campaign.worker.ts
 *   - COLD_START                   : scripts/push-cold-start.ts (현재 비활성)
 */

import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { PushCampaign } from '../src/entities/push-campaign.entity.js';

type SeedCampaign = Partial<PushCampaign> & { key: string };

const CAMPAIGNS: SeedCampaign[] = [
  {
    key: 'DAILY_EVENING',
    name: '매일 저녁 발송 (전체)',
    enabled: true,
    triggerType: 'CRON',
    cronExpr: '55 8 * * *', // 17:55 KST
    targetType: 'ALL_ACTIVE',
    rotation: 'DAILY_INDEX',
    deepLink: '/home',
    description: 'cron(push-daily-evening.ts) 매일 17:55 전체 활성 유저 발송. 날짜별 문구 순환.',
    messages: [
      { title: '오늘 저녁, 한 판 어때요?', body: '지금 근처 매칭 신청하면 오늘 잡혀요.' },
      { title: '퇴근하고 가볍게 한 게임?', body: '근처에 같이 칠 사람, 지금 찾아드려요.' },
      { title: '저녁 운동 메이트 구해요', body: '지금 신청자가 모이는 시간이에요.' },
      { title: '오늘 하루 마무리는 운동으로', body: '근처 매칭 열려 있어요. 지금 신청!' },
      { title: '저녁 6시, 운동하기 딱 좋은 시간', body: '한 판 어때요? 바로 매칭돼요.' },
      { title: '오늘도 그냥 집?', body: '가볍게 한 판으로 하루 마무리해요.' },
      { title: '지금이 매칭 황금시간', body: '저녁엔 신청자가 가장 많아요. 지금 걸어보세요.' },
    ],
  },
  {
    key: 'INACTIVE_2D',
    name: '휴면 2일 리마인드',
    enabled: true,
    triggerType: 'CRON',
    cronExpr: '0 9 * * *', // 18:00 KST
    targetType: 'CODE', // 타겟 SQL은 notification-campaign.worker 에서 계산
    rotation: 'RANDOM_NODUP',
    deepLink: '/matches/create',
    description: '마지막 매칭 후 2일+ 경과한 활성 유저. 타겟 로직은 코드 유지, 문구만 DB.',
    messages: [
      { title: '오랜만이에요!', body: '마지막 경기 후 며칠이 지났어요. 오늘 한 판 어때요?' },
      { title: '상대가 기다려요', body: '새로 들어온 상대가 근처에 있어요. 지금 바로 찾아볼까요?' },
      { title: '요즘 뭐 해요?', body: '매칭을 안 한 지 꽤 됐네요. 한 판으로 다시 달려요!' },
      { title: '실력이 녹슬기 전에', body: '잠깐 쉬어가도 괜찮아요. 이제 슬슬 복귀할 때!' },
      { title: '근처 핀이 핫해요 🔥', body: '동네 핀에 새 상대들이 활동 중이에요. 오늘 도전해 보는 건 어때요?' },
    ],
  },
  {
    key: 'NEW_USER_NUDGE',
    name: '신규 유저 유도',
    enabled: true,
    triggerType: 'CRON',
    cronExpr: '0 9 * * *',
    targetType: 'CODE',
    rotation: 'RANDOM_NODUP',
    deepLink: '/matches/create',
    description: '가입 3~12일 + 매칭 신청 이력 없음 + 3회 미만 발송. 타겟 로직 코드 유지.',
    messages: [
      { title: '첫 매칭, 도전해 봐요!', body: '아직 첫 매칭 전이에요. 근처 상대를 찾아볼까요?' },
      { title: '근처 핀이 기다려요', body: '우리 동네 핀에 여러 명이 활동 중이에요. 지금 도전!' },
      { title: '시작이 반이에요', body: '처음이라 어색해도 괜찮아요. 캐주얼 매칭으로 가볍게 시작해 봐요.' },
      { title: '같이 해봐요!', body: '가입한 지 며칠 됐네요. 첫 매칭으로 첫 점수를 올려볼까요?' },
      { title: '지금이 딱이에요!', body: '주변에 매칭을 기다리는 상대가 있어요. 놓치기 전에 빠르게 도전해 봐요.' },
    ],
  },
  {
    key: 'RANK_DROP',
    name: '랭킹 하락 알림',
    enabled: true,
    triggerType: 'CRON',
    cronExpr: '0 9 * * *',
    targetType: 'CODE',
    rotation: 'RANDOM_NODUP',
    deepLink: '/matches/create', // 실제로는 ?sportType= 가 코드에서 붙음
    description: '어제 대비 5위+ 하락. 타겟/변수치환({sportType},{drop} 등) 코드 유지, 문구만 DB.',
    messages: [
      { title: '랭킹이 떨어졌어요', body: '핀 랭킹이 {drop}위 하락했어요. 한 판으로 바로 회복해요!' },
      { title: '순위 하락 알림', body: '{sportType} 랭킹이 {rankBefore}위에서 {rankAfter}위로 내려갔어요. 다시 올려볼까요? 🔥' },
      { title: '지금 반격할 때!', body: '랭킹이 잠깐 빠졌어요. 오늘 한 경기로 되찾아 봐요.' },
      { title: '순위를 지켜요!', body: '{sportType} 핀에서 {drop}단계 밀렸어요. 지금 바로 대결해 봐요.' },
      { title: '랭킹 회복 찬스!', body: '잠깐 밀렸지만 괜찮아요. 오늘 매칭으로 다시 치고 올라가요.' },
    ],
  },
  {
    key: 'COLD_START',
    name: '콜드스타트 1회성 캠페인',
    enabled: false, // 1회성 — 보낼 때만 켬
    triggerType: 'ONESHOT',
    cronExpr: null,
    targetType: 'ALL_ACTIVE',
    rotation: 'SINGLE',
    deepLink: '/home',
    description: 'scripts/push-cold-start.ts 1회성 발송용. 직전 캠페인 문구 보존.',
    messages: [
      { title: '주말 가기 전에 한 판!', body: '일요일 오후, 한 판 어때요? 지금 근처 매칭 신청해보세요.' },
    ],
  },
];

async function main(): Promise<void> {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize();
  const repo = AppDataSource.getRepository(PushCampaign);

  for (const c of CAMPAIGNS) {
    const exists = await repo.findOne({ where: { key: c.key } });
    if (exists) {
      console.info(`[seed] skip (이미 있음): ${c.key}`);
      continue;
    }
    await repo.save(repo.create(c));
    console.info(`[seed] inserted: ${c.key} (문구 ${c.messages?.length ?? 0}개)`);
  }

  const all = await repo.find({ order: { key: 'ASC' } });
  console.info(`\n[seed] push_campaigns 총 ${all.length}건:`);
  for (const c of all) {
    console.info(
      ` - ${c.key.padEnd(16)} enabled=${c.enabled} trigger=${c.triggerType} cron=${c.cronExpr ?? '-'} target=${c.targetType} msgs=${c.messages.length}`,
    );
  }

  await AppDataSource.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});
