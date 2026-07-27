/**
 * 2:2 팀 매칭 — HTTP API 레벨 E2E (라우트 배선·zod·인증·인가까지 실서버 경유 검증)
 *
 * TeamsService 직접 호출(team-2v2.test.ts)과 달리, 실제 Fastify 서버(localhost:3000)에
 * Bearer 토큰으로 요청해 전체 스택(라우트 → zod → 서비스 → DB)을 검증한다.
 *
 * 전제: 로컬 서버 실행 중 (npx tsx src/server.ts), 로컬 개발 DB.
 * 격리: 닉네임/팀명 prefix 't2api_'. 실행: npx tsx tests/team-2v2-api.test.ts
 */
import 'reflect-metadata';
import 'dotenv/config';
import { AppDataSource } from '../src/config/database.js';
import { User } from '../src/entities/index.js';
import { signAccessToken } from '../src/shared/utils/jwt.js';

const API_BASE = 'http://localhost:3000/v1';
const PREFIX = 't2api_';

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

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

async function api<T = any>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    data = {} as T;
  }
  return { status: res.status, data };
}

interface TU {
  id: string;
  nickname: string;
  token: string;
}

async function createUser(idx: number): Promise<TU> {
  const userRepo = AppDataSource.getRepository(User);
  const nickname = `${PREFIX}u${idx}`;
  const user = await userRepo.save(
    userRepo.create({
      nickname,
      status: 'ACTIVE' as any,
      isVerified: true,
      lastLoginAt: new Date(),
    } as any),
  );
  const token = await signAccessToken({ userId: (user as any).id });
  return { id: (user as any).id, nickname, token };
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
    await AppDataSource.query(`DELETE FROM device_tokens WHERE user_id = ANY($1::uuid[])`, [uids]);
    await AppDataSource.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [uids]);
  }
}

async function main() {
  await AppDataSource.initialize();

  // 서버 살아있는지 확인
  try {
    const health = await fetch('http://localhost:3000/health');
    if (!health.ok) throw new Error(`status ${health.status}`);
  } catch (e) {
    console.error(c.red('로컬 서버(3000)가 실행 중이 아닙니다. npx tsx src/server.ts 먼저 실행하세요.'));
    process.exit(1);
  }

  await cleanup();

  console.log(c.bold('\n[1] 인증 가드'));
  const noAuth = await api('GET', '/teams/my');
  check('토큰 없이 /teams/my → 401', noAuth.status === 401);

  console.log(c.bold('\n[2] 팀 생성 + 내 팀 목록'));
  const u1 = await createUser(1);
  const u2 = await createUser(2);
  const u3 = await createUser(3);
  const u4 = await createUser(4);
  const outsider = await createUser(9);

  const teamARes = await api('POST', '/teams', u1.token, {
    name: `${PREFIX}A`, sportType: 'BOWLING', latitude: 37.5, longitude: 127.0,
  });
  check('POST /teams → 201', teamARes.status === 201, `status=${teamARes.status} ${JSON.stringify(teamARes.data).slice(0, 200)}`);
  const teamA = teamARes.data?.data;
  check('생성된 팀 min/max = 2/4 (zod 기본값)', teamA?.minMembers === 2 && teamA?.maxMembers === 4);

  const myTeams = await api('GET', '/teams/my', u1.token);
  check('GET /teams/my → 팀 A 포함 + myRole=CAPTAIN',
    myTeams.status === 200 &&
    (myTeams.data?.data ?? []).some((t: any) => t.id === teamA?.id && t.myRole === 'CAPTAIN'));

  const rpsRes = await api('POST', '/teams', u2.token, { name: `${PREFIX}rps`, sportType: 'ROCK_PAPER_SCISSORS' });
  check('가위바위보 팀 생성 → 400 (TEAM_017)', rpsRes.status === 400);

  console.log(c.bold('\n[3] 초대 플로우 (HTTP)'));
  const inviteRes = await api('POST', `/teams/${teamA.id}/invites`, u1.token, { nickname: u2.nickname });
  check('POST /teams/:id/invites → 201', inviteRes.status === 201, `status=${inviteRes.status}`);
  const nonLeaderInvite = await api('POST', `/teams/${teamA.id}/invites`, u2.token, { nickname: u3.nickname });
  check('비멤버가 초대 발송 → 403', nonLeaderInvite.status === 403);

  const invites = await api('GET', '/me/team-invites', u2.token);
  check('GET /me/team-invites → 1건 (team/inviter 포함)',
    invites.status === 200 && invites.data?.data?.length === 1 &&
    !!invites.data.data[0].team?.name && !!invites.data.data[0].inviter?.nickname,
    JSON.stringify(invites.data).slice(0, 200));
  const inviteId = invites.data?.data?.[0]?.id;

  const otherAccept = await api('POST', `/me/team-invites/${inviteId}/accept`, u3.token);
  check('남의 초대 수락 시도 → 404', otherAccept.status === 404);
  const acceptRes = await api('POST', `/me/team-invites/${inviteId}/accept`, u2.token);
  check('초대 수락 → 200 + 멤버 2명', acceptRes.status === 200 && acceptRes.data?.data?.currentMembers === 2,
    JSON.stringify(acceptRes.data).slice(0, 200));

  console.log(c.bold('\n[4] 팀 B + 매치 신청/조회/수락 (HTTP)'));
  const teamBRes = await api('POST', '/teams', u3.token, {
    name: `${PREFIX}B`, sportType: 'BOWLING', latitude: 37.51, longitude: 127.01,
  });
  const teamB = teamBRes.data?.data;
  await api('POST', `/teams/${teamB.id}/invites`, u3.token, { nickname: u4.nickname });
  const inv4 = await api('GET', '/me/team-invites', u4.token);
  await api('POST', `/me/team-invites/${inv4.data.data[0].id}/accept`, u4.token);

  const reqRes = await api('POST', '/team-matches/requests', u1.token, {
    teamId: teamA.id, latitude: 37.5, longitude: 127.0, radiusKm: 20, message: 'API E2E',
  });
  check('POST /team-matches/requests → 201 WAITING', reqRes.status === 201 && reqRes.data?.data?.status === 'WAITING');
  const requestId = reqRes.data?.data?.id;

  const myReqs = await api('GET', `/team-matches/requests?teamId=${teamA.id}`, u1.token);
  check('GET /team-matches/requests → 내 신청 노출', myReqs.status === 200 &&
    (myReqs.data?.data ?? []).some((r: any) => r.id === requestId));
  const outsiderReqs = await api('GET', `/team-matches/requests?teamId=${teamA.id}`, outsider.token);
  check('비멤버의 신청 목록 조회 → 403', outsiderReqs.status === 403);

  const nearby = await api('GET', `/team-matches/requests/nearby?teamId=${teamB.id}`, u3.token);
  const nearbyItem = (nearby.data?.data ?? []).find((r: any) => r.id === requestId);
  check('GET nearby → A 신청 노출 + requesterTeam 요약 포함',
    nearby.status === 200 && !!nearbyItem && nearbyItem.requesterTeam?.name === `${PREFIX}A`,
    JSON.stringify(nearby.data).slice(0, 300));

  const memberAccept = await api('POST', `/team-matches/requests/${requestId}/accept`, u4.token, { teamId: teamB.id });
  check('일반 멤버(비리더)의 수락 → 403', memberAccept.status === 403);
  const acceptMatch = await api('POST', `/team-matches/requests/${requestId}/accept`, u3.token, { teamId: teamB.id });
  const match = acceptMatch.data?.data;
  check('리더 수락 → 201 + CHAT + chatRoomId + 양팀 정보',
    acceptMatch.status === 201 && match?.status === 'CHAT' && !!match?.chatRoomId &&
    match?.homeTeam?.name === `${PREFIX}A` && match?.awayTeam?.name === `${PREFIX}B`,
    JSON.stringify(acceptMatch.data).slice(0, 300));

  console.log(c.bold('\n[5] 채팅방 접근 (HTTP)'));
  const rooms1 = await api('GET', '/team-chat-rooms', u1.token);
  const roomList = rooms1.data?.data ?? [];
  check('GET /team-chat-rooms → 팀방+매치방 (2개 이상)', rooms1.status === 200 && roomList.length >= 2,
    `count=${roomList.length}`);
  const msgs = await api('GET', `/team-chat-rooms/${match.chatRoomId}/messages`, u2.token);
  check('매치방 메시지 조회 (멤버 u2) → 200', msgs.status === 200);
  const outsiderMsgs = await api('GET', `/team-chat-rooms/${match.chatRoomId}/messages`, outsider.token);
  check('매치방 메시지 조회 (외부인) → 403', outsiderMsgs.status === 403);

  console.log(c.bold('\n[6] 확정 → 결과 맞대조 (HTTP)'));
  const confirm = await api('PATCH', `/team-matches/${match.id}/confirm`, u1.token);
  check('PATCH confirm → CONFIRMED', confirm.status === 200 && confirm.data?.data?.status === 'CONFIRMED');
  const submit = await api('POST', `/team-matches/${match.id}/result`, u1.token, { homeScore: 3, awayScore: 1 });
  check('결과 제출 → PROOF_UPLOADED (미확정)', submit.status === 200 &&
    submit.data?.data?.resultStatus === 'PROOF_UPLOADED' && submit.data?.data?.status === 'CONFIRMED');
  const selfConfirm = await api('POST', `/team-matches/${match.id}/result/confirm`, u1.token, { accept: true });
  check('제출 팀 스스로 확인 → 403', selfConfirm.status === 403);
  const oppConfirm = await api('POST', `/team-matches/${match.id}/result/confirm`, u3.token, { accept: true });
  check('상대 리더 승인 → COMPLETED + VERIFIED', oppConfirm.status === 200 &&
    oppConfirm.data?.data?.status === 'COMPLETED' && oppConfirm.data?.data?.resultStatus === 'VERIFIED');
  const teamAAfter = await api('GET', `/teams/${teamA.id}`, u1.token);
  const teamBAfter = await api('GET', `/teams/${teamB.id}`, u3.token);
  check('점수 반영: A 1025 / B 985',
    teamAAfter.data?.data?.teamScore === 1025 && teamBAfter.data?.data?.teamScore === 985,
    `A=${teamAAfter.data?.data?.teamScore} B=${teamBAfter.data?.data?.teamScore}`);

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
