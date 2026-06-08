/**
 * 생년월일로 만 나이 계산.
 * (matching.service / auto-match.service / match-accept-timeout.worker 의 동일 로직과 같으나,
 *  핀 접근 제약 검증(checkPinEligibility)에서 재사용하기 위한 공통 구현)
 */
export function calculateAge(birthDate: Date): number {
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const m = today.getMonth() - birthDate.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
    age--;
  }
  return age;
}
