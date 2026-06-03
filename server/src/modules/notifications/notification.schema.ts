import { z } from 'zod';

export const listNotificationsQuerySchema = z.object({
  isRead: z
    .string()
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
  cursor: z.string().optional(),
  limit: z.coerce.number().min(1).max(50).default(20),
});

export const registerPushTokenSchema = z.object({
  token: z.string().min(1, '푸시 토큰이 필요합니다.').max(512),
  platform: z.enum(['ANDROID', 'IOS']),
});

export const deletePushTokenSchema = z.object({
  token: z.string().min(1, '푸시 토큰이 필요합니다.'),
});

export const updateNotificationSettingsSchema = z.object({
  chatMessage: z.boolean().optional(),
  matchFound: z.boolean().optional(),
  matchRequest: z.boolean().optional(),
  gameResult: z.boolean().optional(),
  scoreChange: z.boolean().optional(),
  communityReply: z.boolean().optional(),
  doNotDisturbStart: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'HH:MM 형식이어야 합니다.')
    .optional()
    .nullable(),
  doNotDisturbEnd: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'HH:MM 형식이어야 합니다.')
    .optional()
    .nullable(),
  // 캠페인 알림 설정
  inactiveNudge: z.boolean().optional(),
  rankDropAlert: z.boolean().optional(),
  // 매칭 수락 요청 긴급 알람
  urgentMatchAlert: z.boolean().optional(),
  // 자동 추천 매칭 — 제안 대기 on/off + 요일별 시간대(jsonb)
  autoMatchEnabled: z.boolean().optional(),
  autoMatchSchedule: z.any().optional().nullable(),
  // 하루에 받을 제안 수 상한 (0 = 무제한)
  autoMatchDailyLimit: z.number().int().min(0).max(50).optional(),
});

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
export type RegisterPushTokenDto = z.infer<typeof registerPushTokenSchema>;
export type DeletePushTokenDto = z.infer<typeof deletePushTokenSchema>;
export type UpdateNotificationSettingsDto = z.infer<typeof updateNotificationSettingsSchema>;
