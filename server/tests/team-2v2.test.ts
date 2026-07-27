/**
 * 2:2 팀 매칭 — "실코드" 통합 테스트 (docs/team-2v2-design.md)
 *
 * TeamsService를 직접 호출해 다음을 검증한다:
 *  1) 팀 생성 (2~4명) + 상시 팀 채팅방 자동 개설
 *  2) 비허용 종목(가위바위보/팔씨름) 팀 생성 차단
 *  3) 종목당 1팀 제한 (같은 종목 중복 소속 차단, 다른 종목은 허용)
 *  4) 초대 발송/중복 차단/수락 → 멤버·채팅방 동기화
 *  5) 매치 신청 (2명 미만 차단) + 주변 신청 목록
 *  6) 신청 수락 → TeamMatch(CHAT) + 매치 채팅방(양팀 전원)
 *  7) 동시 수락 → 한 팀만 성사 (row lock)
 *  8) 양팀 멤버 겹침(셀프매치) 차단
 *  9) 결과 맞대조: 제출(점수 미반영) → 상대 확인 → COMPLETED + 팀 점수 반영
 * 10) 결과 이의 → DISPUTED (점수 미반영)
 *
 * 격리: 닉네임/팀명 prefix 't2v2_'. 실행: npx tsx tests/team-2v2.test.ts (로컬 개발 DB)
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { TeamsService } from '../src/modules/teams/teams.service.js';
import { UsersService } from '../src/modules/users/users.service.js';
import { User } from '../src/entities/index.js';
import { AppError } from '../src/shared/errors/app-error.js';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  blue: (s: string) => `\x1b[36m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

const PREFIX = 't2v2_';
const svc = new TeamsService();

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  ${c.green('✓')} ${name}`);
  } else {
    failed++;
    console.log(`  ${c.red('✗')} ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function expectError(name: string, fn: () => Promise<unknown>, code: string) {
  try {
    await fn();
    check(name, false, '에러가 발생하지 않음');
  } catch (e) {
    if (e instanceof AppError) {
      check(name, e.code === code, `기대 ${code}, 실제 ${e.code}: ${e.message}`);
    } else {
      check(name, false, `AppError 아님: ${(e as Error).message}`);
    }
  }
}

async function createUser(idx: number): Promise<string> {
  const userRepo = AppDataSource.getRepository(User);
  const user = await userRepo.save(
    userRepo.create({
      nickname: `${PREFIX}u${idx}`,
      status: 'ACTIVE' as any,
      isVerified: true,
      lastLoginAt: new Date(),
    } as any),
  );
  return (user as any).id;
}

async function teamRow(teamId: string) {
  const rows = await AppDataSource.query(
    `SELECT * FROM teams WHERE id = $1::uuid`, [teamId],
  );
  return rows[0];
}

async function cleanup(): Promise<void> {
  const users = await AppDataSource.query(
    `SELECT id FROM users WHERE nickname LIKE $1`, [PREFIX + '%'],
  );
  const uids = users.map((u: any) => u.id);
  const teams = await AppDataSource.query(
    `SELECT id FROM teams WHERE name LIKE $1`, [PREFIX + '%'],
  );
  const tids = teams.map((t: any) => t.id);
  const Z = ['00000000-0000-0000-0000-000000000000'];

  await AppDataSource.query(
    `DELETE FROM team_chat_messages WHERE team_chat_room_id IN (
       SELECT id FROM team_chat_rooms WHERE team_id = ANY($1::uuid[])
          OR team_match_id IN (SELECT id FROM team_matches WHERE home_team_id = ANY($1::uuid[]) OR away_team_id = ANY($1::uuid[])))`,
    [tids.length ? tids : Z],
  );
  await AppDataSource.query(
    `DELETE FROM team_chat_room_members WHERE team_id = ANY($1::uuid[]) OR user_id = ANY($2::uuid[])`,
    [tids.length ? tids : Z, uids.length ? uids : Z],
  );
  await AppDataSource.query(
    `DELETE FROM team_chat_rooms WHERE team_id = ANY($1::uuid[])
        OR team_match_id IN (SELECT id FROM team_matches WHERE home_team_id = ANY($1::uuid[]) OR away_team_id = ANY($1::uuid[]))`,
    [tids.length ? tids : Z],
  );
  await AppDataSource.query(
    `DELETE FROM team_matches WHERE home_team_id = ANY($1::uuid[]) OR away_team_id = ANY($1::uuid[])`,
    [tids.length ? tids : Z],
  );
  await AppDataSource.query(
    `DELETE FROM team_match_requests WHERE requester_team_id = ANY($1::uuid[])`,
    [tids.length ? tids : Z],
  );
  await AppDataSource.query(
    `DELETE FROM team_invites WHERE team_id = ANY($1::uuid[]) OR invitee_user_id = ANY($2::uuid[]) OR inviter_user_id = ANY($2::uuid[])`,
    [tids.length ? tids : Z, uids.length ? uids : Z],
  );
  await AppDataSource.query(
    `DELETE FROM team_members WHERE team_id = ANY($1::uuid[]) OR user_id = ANY($2::uuid[])`,
    [tids.length ? tids : Z, uids.length ? uids : Z],
  );
  await AppDataSource.query(`DELETE FROM teams WHERE id = ANY($1::uuid[])`, [tids.length ? tids : Z]);
  if (uids.length) {
    await AppDataSource.query(`DELETE FROM notification_settings WHERE user_id = ANY($1::uuid[])`, [uids]);
    await AppDataSource.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [uids]);
    await AppDataSource.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [uids]);
  }
}

async function main() {
  await AppDataSource.initialize();
  await cleanup();

  console.log(c.bold('\n[1] 팀 생성 + 상시 채팅방'));
  const u1 = await createUser(1);
  const u2 = await createUser(2);
  const teamA: any = await svc.createTeam(u1, {
    name: `${PREFIX}A`, sportType: 'BOWLING' as any,
    latitude: 37.5, longitude: 127.0, minMembers: 2, maxMembers: 4,
  } as any);
  check('팀 A 생성 (min 2 / max 4)', teamA.minMembers === 2 && teamA.maxMembers === 4);
  const roomsA = await AppDataSource.query(
    `SELECT r.id, (SELECT COUNT(*) FROM team_chat_room_members m WHERE m.team_chat_room_id = r.id)::int AS cnt
       FROM team_chat_rooms r WHERE r.team_id = $1::uuid AND r.room_type = 'TEAM_INTERNAL'`,
    [teamA.id],
  );
  check('상시 팀 채팅방 자동 개설 + 캡틴 입장', roomsA.length === 1 && roomsA[0].cnt === 1);

  console.log(c.bold('\n[2] 비허용 종목 차단'));
  await expectError('가위바위보 팀 생성 → TEAM_017', () =>
    svc.createTeam(u1, { name: `${PREFIX}rps`, sportType: 'ROCK_PAPER_SCISSORS' as any, minMembers: 2, maxMembers: 4 } as any), 'TEAM_017');

  console.log(c.bold('\n[3] 종목당 1팀 제한'));
  await expectError('같은 종목 두 번째 팀 생성 → TEAM_018', () =>
    svc.createTeam(u1, { name: `${PREFIX}A2`, sportType: 'BOWLING' as any, minMembers: 2, maxMembers: 4 } as any), 'TEAM_018');
  const teamT: any = await svc.createTeam(u1, {
    name: `${PREFIX}tennis`, sportType: 'TENNIS' as any, minMembers: 2, maxMembers: 4,
  } as any);
  check('다른 종목 팀 생성은 허용', !!teamT?.id);
  await svc.disbandTeam(u1, teamT.id);

  console.log(c.bold('\n[4] 초대 플로우'));
  await svc.createTeamInvite(u1, teamA.id, `${PREFIX}u2`);
  await expectError('중복 PENDING 초대 → TEAM_020', () =>
    svc.createTeamInvite(u1, teamA.id, `${PREFIX}u2`), 'TEAM_020');
  const invites = await svc.getMyTeamInvites(u2);
  check('받은 초대함에 1건', invites.length === 1);
  await svc.acceptTeamInvite(u2, invites[0].id);
  const rowA = await teamRow(teamA.id);
  const roomCntA = await AppDataSource.query(
    `SELECT COUNT(*)::int AS cnt FROM team_chat_room_members WHERE team_chat_room_id = $1::uuid`,
    [roomsA[0].id],
  );
  check('수락 → 멤버 2명 + 채팅방 2명', rowA.current_members === 2 && roomCntA[0].cnt === 2);

  console.log(c.bold('\n[5] 매치 신청'));
  const u5 = await createUser(5);
  const u6 = await createUser(6);
  const teamC: any = await svc.createTeam(u5, {
    name: `${PREFIX}C`, sportType: 'BOWLING' as any, latitude: 37.52, longitude: 127.02, minMembers: 2, maxMembers: 4,
  } as any);
  await expectError('멤버 1명 팀의 신청 → 차단', () =>
    svc.createTeamMatchRequest(u5, teamC.id, { radiusKm: 20 } as any), 'MATCH_004');
  await svc.createTeamInvite(u5, teamC.id, `${PREFIX}u6`);
  const inv6 = await svc.getMyTeamInvites(u6);
  await svc.acceptTeamInvite(u6, inv6[0].id);
  const reqA: any = await svc.createTeamMatchRequest(u1, teamA.id, {
    latitude: 37.5, longitude: 127.0, radiusKm: 20, message: '2:2 볼링 한 판!',
  } as any);
  check('팀 A 매치 신청 생성 (WAITING)', reqA.status === 'WAITING');

  console.log(c.bold('\n[6] 주변 신청 목록 + 수락 파이프라인'));
  const u3 = await createUser(3);
  const u4 = await createUser(4);
  const teamB: any = await svc.createTeam(u3, {
    name: `${PREFIX}B`, sportType: 'BOWLING' as any, latitude: 37.51, longitude: 127.01, minMembers: 2, maxMembers: 4,
  } as any);
  await svc.createTeamInvite(u3, teamB.id, `${PREFIX}u4`);
  const inv4 = await svc.getMyTeamInvites(u4);
  await svc.acceptTeamInvite(u4, inv4[0].id);

  const nearby = await svc.getNearbyTeamMatchRequests(u3, teamB.id);
  check('팀 B의 주변 신청 목록에 A 신청 노출', nearby.some((r: any) => r.id === reqA.id));

  const matchAB: any = await svc.acceptTeamMatchRequest(u3, reqA.id, teamB.id);
  check('수락 → TeamMatch(CHAT) 생성', matchAB.status === 'CHAT' && matchAB.homeTeamId === teamA.id && matchAB.awayTeamId === teamB.id);
  const reqAAfter = await AppDataSource.query(`SELECT status FROM team_match_requests WHERE id = $1::uuid`, [reqA.id]);
  check('신청 상태 MATCHED 전환', reqAAfter[0].status === 'MATCHED');
  const matchRoom = await AppDataSource.query(
    `SELECT r.id, (SELECT COUNT(*) FROM team_chat_room_members m WHERE m.team_chat_room_id = r.id)::int AS cnt
       FROM team_chat_rooms r WHERE r.team_match_id = $1::uuid`,
    [matchAB.id],
  );
  check('매치 채팅방 + 양팀 전원(4명) 입장', matchRoom.length === 1 && matchRoom[0].cnt === 4);

  console.log(c.bold('\n[7] 동시 수락 — 한 팀만 성사'));
  const u7 = await createUser(7);
  const u8 = await createUser(8);
  const teamD: any = await svc.createTeam(u7, {
    name: `${PREFIX}D`, sportType: 'BOWLING' as any, latitude: 37.49, longitude: 126.99, minMembers: 2, maxMembers: 4,
  } as any);
  await svc.createTeamInvite(u7, teamD.id, `${PREFIX}u8`);
  const inv8 = await svc.getMyTeamInvites(u8);
  await svc.acceptTeamInvite(u8, inv8[0].id);

  const reqC: any = await svc.createTeamMatchRequest(u5, teamC.id, {
    latitude: 37.52, longitude: 127.02, radiusKm: 20,
  } as any);
  const results = await Promise.allSettled([
    svc.acceptTeamMatchRequest(u3, reqC.id, teamB.id),
    svc.acceptTeamMatchRequest(u7, reqC.id, teamD.id),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const ko = results.filter((r) => r.status === 'rejected');
  check('동시 수락 → 정확히 1팀 성사 + 1팀 거부', ok.length === 1 && ko.length === 1,
    `fulfilled=${ok.length} rejected=${ko.length}`);

  console.log(c.bold('\n[8] 멤버 겹침(셀프매치) 차단'));
  const reqA2: any = await svc.createTeamMatchRequest(u1, teamA.id, {
    latitude: 37.5, longitude: 127.0, radiusKm: 20,
  } as any);
  // 가드 우회 삽입: 팀 A 멤버(u2)를 팀 D에 강제 소속시켜 겹침 상황 구성
  await AppDataSource.query(
    `INSERT INTO team_members (team_id, user_id, role, status, joined_at) VALUES ($1::uuid, $2::uuid, 'MEMBER', 'ACTIVE', NOW())`,
    [teamD.id, u2],
  );
  await expectError('겹치는 멤버 존재 시 수락 → TEAM_022', () =>
    svc.acceptTeamMatchRequest(u7, reqA2.id, teamD.id), 'TEAM_022');
  await AppDataSource.query(`DELETE FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid`, [teamD.id, u2]);
  await svc.cancelTeamMatchRequest(u1, reqA2.id);

  console.log(c.bold('\n[9] 결과 맞대조 (A vs B)'));
  await svc.confirmTeamMatch(u1, matchAB.id);
  const submitted: any = await svc.submitTeamResult(u1, matchAB.id, { homeScore: 3, awayScore: 1 } as any);
  check('제출 → PROOF_UPLOADED (COMPLETED 아님)', submitted.resultStatus === 'PROOF_UPLOADED' && submitted.status === 'CONFIRMED');
  const scoreAfterSubmit = await teamRow(teamA.id);
  check('제출만으로는 점수 미반영 (1000 유지)', scoreAfterSubmit.team_score === 1000);
  await expectError('중복 제출 → 차단', () =>
    svc.submitTeamResult(u3, matchAB.id, { homeScore: 1, awayScore: 3 } as any), 'MATCH_004');
  await expectError('제출한 팀이 스스로 확인 → 차단', () =>
    svc.confirmTeamResult(u1, matchAB.id, true), 'TEAM_016');
  const confirmed: any = await svc.confirmTeamResult(u3, matchAB.id, true);
  const rowA2 = await teamRow(teamA.id);
  const rowB2 = await teamRow(teamB.id);
  check('상대 확인 → COMPLETED + VERIFIED', confirmed.status === 'COMPLETED' && confirmed.resultStatus === 'VERIFIED');
  check('승팀 A: +25 / 1승', rowA2.team_score === 1025 && rowA2.wins === 1, `score=${rowA2.team_score} wins=${rowA2.wins}`);
  check('패팀 B: -15 / 1패', rowB2.team_score === 985 && rowB2.losses === 1, `score=${rowB2.team_score} losses=${rowB2.losses}`);

  console.log(c.bold('\n[10] 결과 이의 → DISPUTED'));
  const matchC: any = (ok[0] as PromiseFulfilledResult<any>).value;
  const cLeader = u5; // 팀 C 캡틴 (home)
  const otherLeader = matchC.awayTeamId === teamB.id ? u3 : u7;
  await svc.confirmTeamMatch(cLeader, matchC.id);
  await svc.submitTeamResult(cLeader, matchC.id, { homeScore: 0, awayScore: 5 } as any);
  const disputed: any = await svc.confirmTeamResult(otherLeader, matchC.id, false);
  const rowC = await teamRow(teamC.id);
  check('이의 → DISPUTED', disputed.status === 'DISPUTED' && disputed.resultStatus === 'DISPUTED');
  check('이의 시 점수 미반영', rowC.team_score === 1000 && rowC.losses === 0);

  console.log(c.bold('\n[11] 동시성 가드 (레이스 수정 회귀)'));
  const u20 = await createUser(20);
  const u21 = await createUser(21);
  const u22 = await createUser(22);
  const teamE: any = await svc.createTeam(u20, {
    name: `${PREFIX}E`, sportType: 'TENNIS' as any, minMembers: 2, maxMembers: 2,
  } as any);

  // (a) 정원 1자리에 동시 가입 2건 → 1명만
  const joins = await Promise.allSettled([
    svc.joinTeam(u21, teamE.id),
    svc.joinTeam(u22, teamE.id),
  ]);
  const jOk = joins.filter((r) => r.status === 'fulfilled').length;
  const rowE = await teamRow(teamE.id);
  check('동시 가입 → 1명만 성공 + 정원(2) 유지', jOk === 1 && rowE.current_members === 2,
    `ok=${jOk} count=${rowE.current_members}`);

  // (b) 탈퇴 후 동시 재가입 더블탭 → 카운트 이중 증가 없음
  const joinedUser = joins[0].status === 'fulfilled' ? u21 : u22;
  await svc.leaveTeam(joinedUser, teamE.id);
  const rejoins = await Promise.allSettled([
    svc.joinTeam(joinedUser, teamE.id),
    svc.joinTeam(joinedUser, teamE.id),
  ]);
  const rjOk = rejoins.filter((r) => r.status === 'fulfilled').length;
  const rowE2 = await teamRow(teamE.id);
  check('동시 재가입 → 1건만 성공 + 카운트 2', rjOk === 1 && rowE2.current_members === 2,
    `ok=${rjOk} count=${rowE2.current_members}`);

  // (c) 동시 탈퇴 더블탭 → 카운트 이중 감소 없음
  const leaves = await Promise.allSettled([
    svc.leaveTeam(joinedUser, teamE.id),
    svc.leaveTeam(joinedUser, teamE.id),
  ]);
  const lvOk = leaves.filter((r) => r.status === 'fulfilled').length;
  const rowE3 = await teamRow(teamE.id);
  check('동시 탈퇴 → 1건만 성공 + 카운트 1', lvOk === 1 && rowE3.current_members === 1,
    `ok=${lvOk} count=${rowE3.current_members}`);

  // (d) 같은 종목 두 팀의 초대를 동시 수락 → 종목당 1팀 유지
  const u23 = await createUser(23);
  const u24 = await createUser(24);
  const u25 = await createUser(25);
  const teamF: any = await svc.createTeam(u23, {
    name: `${PREFIX}F`, sportType: 'BADMINTON' as any, minMembers: 2, maxMembers: 4,
  } as any);
  const teamG: any = await svc.createTeam(u24, {
    name: `${PREFIX}G`, sportType: 'BADMINTON' as any, minMembers: 2, maxMembers: 4,
  } as any);
  await svc.createTeamInvite(u23, teamF.id, `${PREFIX}u25`);
  await svc.createTeamInvite(u24, teamG.id, `${PREFIX}u25`);
  const myInv = await svc.getMyTeamInvites(u25);
  const accepts = await Promise.allSettled(
    myInv.map((iv: any) => svc.acceptTeamInvite(u25, iv.id)),
  );
  const acOk = accepts.filter((r) => r.status === 'fulfilled').length;
  const sportMemberships = await AppDataSource.query(
    `SELECT COUNT(*)::int AS c FROM team_members tm JOIN teams t ON t.id = tm.team_id
      WHERE tm.user_id = $1::uuid AND tm.status = 'ACTIVE' AND t.sport_type = 'BADMINTON'`,
    [u25],
  );
  check('같은 종목 두 초대 동시 수락 → 1팀만 소속', acOk === 1 && sportMemberships[0].c === 1,
    `ok=${acOk} memberships=${sportMemberships[0].c}`);

  console.log(c.bold('\n[12] 주장 탈퇴 승계 (§7-5)'));
  const joinedRows = await AppDataSource.query(
    `SELECT team_id FROM team_members WHERE user_id = $1::uuid AND status = 'ACTIVE'`,
    [u25],
  );
  const succTeamId = joinedRows[0].team_id;
  const succCaptain = succTeamId === teamF.id ? u23 : u24;
  await svc.leaveTeam(succCaptain, succTeamId);
  const heir = await AppDataSource.query(
    `SELECT role FROM team_members WHERE team_id = $1::uuid AND user_id = $2::uuid`,
    [succTeamId, u25],
  );
  check('주장 탈퇴 → 남은 멤버가 CAPTAIN 승계', heir[0]?.role === 'CAPTAIN');

  await svc.leaveTeam(u20, teamE.id); // teamE 마지막 ACTIVE 멤버
  const rowE4 = await teamRow(teamE.id);
  check('마지막 멤버(주장) 탈퇴 → 팀 자동 해산', rowE4.status === 'DISBANDED');

  console.log(c.bold('\n[13] 결과 확인 무응답 72h 자동 확정 (§4.4)'));
  const u26 = await createUser(26);
  const u27 = await createUser(27);
  const u28 = await createUser(28);
  const u29 = await createUser(29);
  const teamH: any = await svc.createTeam(u26, {
    name: `${PREFIX}H`, sportType: 'BOWLING' as any, latitude: 37.5, longitude: 127.0, minMembers: 2, maxMembers: 4,
  } as any);
  await svc.createTeamInvite(u26, teamH.id, `${PREFIX}u27`);
  const inv27 = await svc.getMyTeamInvites(u27);
  await svc.acceptTeamInvite(u27, inv27[0].id);
  const teamI: any = await svc.createTeam(u28, {
    name: `${PREFIX}I`, sportType: 'BOWLING' as any, latitude: 37.51, longitude: 127.01, minMembers: 2, maxMembers: 4,
  } as any);
  await svc.createTeamInvite(u28, teamI.id, `${PREFIX}u29`);
  const inv29 = await svc.getMyTeamInvites(u29);
  await svc.acceptTeamInvite(u29, inv29[0].id);
  const reqH: any = await svc.createTeamMatchRequest(u26, teamH.id, {
    latitude: 37.5, longitude: 127.0, radiusKm: 20,
  } as any);
  const matchHI: any = await svc.acceptTeamMatchRequest(u28, reqH.id, teamI.id);
  await svc.submitTeamResult(u26, matchHI.id, { homeScore: 2, awayScore: 0 } as any);

  // 아직 72h 안 지남 → 스윕이 건드리지 않아야 함
  await svc.autoConfirmOverdueTeamResults();
  const freshRow = await AppDataSource.query(
    `SELECT result_status FROM team_matches WHERE id = $1::uuid`, [matchHI.id]);
  check('72h 이전에는 자동 확정 안 됨', freshRow[0].result_status === 'PROOF_UPLOADED');

  // 제출 시각을 73h 전으로 백데이트 → 자동 확정 대상
  await AppDataSource.query(
    `UPDATE team_matches SET result_submitted_at = NOW() - INTERVAL '73 hours' WHERE id = $1::uuid`,
    [matchHI.id],
  );
  const swept = await svc.autoConfirmOverdueTeamResults();
  const hiRow = await AppDataSource.query(
    `SELECT status, result_status FROM team_matches WHERE id = $1::uuid`, [matchHI.id]);
  const rowH = await teamRow(teamH.id);
  const rowI = await teamRow(teamI.id);
  check('72h 경과 → COMPLETED + VERIFIED 자동 확정',
    swept >= 1 && hiRow[0].status === 'COMPLETED' && hiRow[0].result_status === 'VERIFIED');
  check('자동 확정 점수 반영 (H +25 / I -15)', rowH.team_score === 1025 && rowI.team_score === 985,
    `H=${rowH.team_score} I=${rowI.team_score}`);

  // 멱등성: 재실행해도 이미 확정된 매치는 더 안 건드림
  await svc.autoConfirmOverdueTeamResults();
  const rowH2 = await teamRow(teamH.id);
  check('재실행 멱등 (점수 이중 반영 없음)', rowH2.team_score === 1025);

  // 구버전 행(result_submitted_at NULL) → updated_at 폴백 판정
  await AppDataSource.query(
    `UPDATE team_matches SET result_submitted_at = NULL, status = 'CONFIRMED',
       result_status = 'PROOF_UPLOADED', updated_at = NOW() - INTERVAL '73 hours'
     WHERE id = $1::uuid`,
    [matchHI.id],
  );
  const sweptLegacy = await svc.autoConfirmOverdueTeamResults();
  const legacyRow = await AppDataSource.query(
    `SELECT result_status FROM team_matches WHERE id = $1::uuid`, [matchHI.id]);
  check('구버전 행(submitted_at NULL) updated_at 폴백 확정',
    sweptLegacy >= 1 && legacyRow[0].result_status === 'VERIFIED');

  console.log(c.bold('\n[14] 회원탈퇴(deleteMe) 팀 정리'));
  const usersSvc = new UsersService(AppDataSource);
  const u30 = await createUser(30);
  const u31 = await createUser(31);
  const u32 = await createUser(32);
  const teamJ: any = await svc.createTeam(u30, {
    name: `${PREFIX}J`, sportType: 'TENNIS' as any, minMembers: 2, maxMembers: 4,
  } as any);
  await svc.createTeamInvite(u30, teamJ.id, `${PREFIX}u31`);
  const inv31 = await svc.getMyTeamInvites(u31);
  await svc.acceptTeamInvite(u31, inv31[0].id);
  await svc.createTeamInvite(u30, teamJ.id, `${PREFIX}u32`); // u32는 PENDING 초대만 보유

  // (a) 주장 탈퇴 → 멤버십 정리 + 승계
  await usersSvc.deleteMe(u30);
  const j1 = await teamRow(teamJ.id);
  const jMembers = await AppDataSource.query(
    `SELECT user_id, role, status FROM team_members WHERE team_id = $1::uuid`, [teamJ.id]);
  const u30Row = jMembers.find((r: any) => r.user_id === u30);
  const u31Row = jMembers.find((r: any) => r.user_id === u31);
  check('탈퇴 → 멤버십 INACTIVE + 카운터 감소', u30Row?.status === 'INACTIVE' && j1.current_members === 1,
    `status=${u30Row?.status} count=${j1.current_members}`);
  check('탈퇴 주장 → 남은 멤버 CAPTAIN 승계', u31Row?.role === 'CAPTAIN');

  // (b) 초대 받은 유저 탈퇴 → PENDING 초대 EXPIRED
  await usersSvc.deleteMe(u32);
  const inv32 = await AppDataSource.query(
    `SELECT status FROM team_invites WHERE team_id = $1::uuid AND invitee_user_id = $2::uuid`,
    [teamJ.id, u32]);
  check('탈퇴 → 받은 PENDING 초대 EXPIRED', inv32[0]?.status === 'EXPIRED');

  // (c) 마지막 멤버 탈퇴 → 팀 해산
  await usersSvc.deleteMe(u31);
  const j2 = await teamRow(teamJ.id);
  check('마지막 멤버 탈퇴 → 팀 자동 해산', j2.status === 'DISBANDED');

  // deleteMe가 닉네임을 마스킹하므로 cleanup의 prefix 검색용으로 원복
  for (const [uid, idx] of [[u30, 30], [u31, 31], [u32, 32]] as Array<[string, number]>) {
    await AppDataSource.query(
      `UPDATE users SET nickname = $2 WHERE id = $1::uuid`, [uid, `${PREFIX}u${idx}`]);
  }

  await cleanup();
  await AppDataSource.destroy();

  console.log(c.bold(`\n결과: ${c.green(`${passed} passed`)}${failed ? ` / ${c.red(`${failed} failed`)}` : ''}`));
  process.exit(failed ? 1 : 0);
}

main().catch(async (e) => {
  console.error(c.red('테스트 러너 오류:'), e);
  try { await cleanup(); await AppDataSource.destroy(); } catch { /* noop */ }
  process.exit(1);
});
