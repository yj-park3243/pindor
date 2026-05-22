import { z } from 'zod';

export const updateUserSchema = z.object({
  nickname: z
    .string()
    .min(2, '닉네임은 최소 2자입니다.')
    .max(20, '닉네임은 최대 20자입니다.')
    .regex(/^[가-힣a-zA-Z0-9_]+$/, '닉네임은 한글, 영문, 숫자, 밑줄만 사용 가능합니다.')
    .optional(),
  profileImageUrl: z.string().url('올바른 URL 형식이 아닙니다.').optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
  birthDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, '생년월일 형식은 YYYY-MM-DD 입니다.')
    .optional(),
  preferredSportType: z
    .string()
    .max(50)
    .nullable()
    .optional(),
});

export const updateLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  address: z.string().max(255).optional(),
  matchRadiusKm: z.number().min(1).max(50).default(10),
});

export const deleteUserSchema = z.object({
  reason: z.string().max(500).optional(),
});

// 가입 온보딩 단계 (0=시작전 ~ 4=완료)
export const updateSetupStepSchema = z.object({
  step: z.number().int().min(0).max(4),
});

export type UpdateUserDto = z.infer<typeof updateUserSchema>;
export type UpdateLocationDto = z.infer<typeof updateLocationSchema>;
export type DeleteUserDto = z.infer<typeof deleteUserSchema>;
export type UpdateSetupStepDto = z.infer<typeof updateSetupStepSchema>;
