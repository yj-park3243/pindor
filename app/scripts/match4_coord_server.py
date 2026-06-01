#!/usr/bin/env python3
"""
match4 코디네이션 + 스크린샷 서버 (127.0.0.1:9998)

4개 iOS 시뮬레이터에서 도는 범용 remote-control 플로우와
호스트 오케스트레이터(run_match4_scenarios.sh) 사이의 명령 채널.

엔드포인트:
  POST /set?role=A&cmd=REQUEST&label=s2_01   호스트→ 명령 발행. {"seq":N} 반환
  GET  /cmd?role=A                           디바이스→ 현재 명령 폴링. {"seq","cmd","label"}
  POST /ack?role=A&seq=N&status=ok           디바이스→ 명령 완료 보고
  GET  /ackstatus?role=A                     호스트→ 완료 여부 폴링. {"acked","status"}
  GET  /status                               호스트→ 디바이스 접속(빌드완료) 여부. {"connected":{...}}
  GET  /shot?role=A&name=label               디바이스→ 호스트가 simctl 스크린샷 캡처
  POST /reset                                호스트→ 전체 명령/ack 상태 초기화 (시나리오 사이)

환경변수: UDID_A, UDID_B, UDID_C, UDID_D, SHOT_DIR
"""
import http.server
import socketserver
import subprocess
import os
import json
import threading
from urllib.parse import urlparse, parse_qs

ROLES = ["A", "B", "C", "D"]
UDIDS = {r: os.environ.get(f"UDID_{r}", "") for r in ROLES}
SHOT_DIR = os.environ.get("SHOT_DIR", "/tmp/match4_shots")
os.makedirs(SHOT_DIR, exist_ok=True)

_lock = threading.Lock()
# 명령 상태
cmd_seq = {r: 0 for r in ROLES}
cmd_val = {r: "WAIT" for r in ROLES}
cmd_label = {r: "" for r in ROLES}
# ack 상태
ack_seq = {r: 0 for r in ROLES}
ack_status = {r: "" for r in ROLES}
# 접속(빌드완료) 여부
connected = {r: False for r in ROLES}
# 런타임 역할/인증 (flutter dart-define 캐시 버그 회피 — 디바이스가 부팅 시 받아감)
#   orchestrator 가 디바이스 실행 직전에 /nextrole 로 다음 역할을 지정하고,
#   디바이스는 /nextrole 로 자기 역할을 읽은 뒤 /auth 로 토큰을 받는다.
pending_role = {"v": ""}
auth = {r: {} for r in ROLES}


class H(http.server.BaseHTTPRequestHandler):
    def _send(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _q(self):
        return {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}

    def _path(self):
        return urlparse(self.path).path.rstrip("/")

    def do_POST(self):
        p = self._path()
        q = self._q()
        if p == "/set":
            role = q.get("role", "")
            if role not in ROLES:
                return self._send({"error": "bad role"}, 400)
            with _lock:
                cmd_seq[role] += 1
                cmd_val[role] = q.get("cmd", "WAIT")
                cmd_label[role] = q.get("label", "")
                seq = cmd_seq[role]
            return self._send({"seq": seq})
        if p == "/ack":
            role = q.get("role", "")
            if role not in ROLES:
                return self._send({"error": "bad role"}, 400)
            with _lock:
                ack_seq[role] = int(q.get("seq", "0"))
                ack_status[role] = q.get("status", "ok")
            return self._send({"ok": True})
        if p == "/reset":
            with _lock:
                for r in ROLES:
                    cmd_seq[r] = 0
                    cmd_val[r] = "WAIT"
                    cmd_label[r] = ""
                    ack_seq[r] = 0
                    ack_status[r] = ""
            return self._send({"ok": True})
        if p == "/nextrole":
            with _lock:
                pending_role["v"] = q.get("role", "")
            return self._send({"ok": True})
        if p == "/auth":
            role = q.get("role", "")
            if role not in ROLES:
                return self._send({"error": "bad role"}, 400)
            with _lock:
                auth[role] = {
                    "token": q.get("token", ""),
                    "refresh": q.get("refresh", ""),
                    "userId": q.get("userId", ""),
                    "sportLabel": q.get("sportLabel", ""),
                    "pinName": q.get("pinName", ""),
                }
            return self._send({"ok": True})
        return self._send({"error": "not found"}, 404)

    def do_GET(self):
        p = self._path()
        q = self._q()
        if p == "/cmd":
            role = q.get("role", "")
            if role not in ROLES:
                return self._send({"error": "bad role"}, 400)
            with _lock:
                if not connected[role]:
                    connected[role] = True
                    print(f"[coord] device {role} connected", flush=True)
                return self._send({
                    "seq": cmd_seq[role],
                    "cmd": cmd_val[role],
                    "label": cmd_label[role],
                })
        if p == "/ackstatus":
            role = q.get("role", "")
            if role not in ROLES:
                return self._send({"error": "bad role"}, 400)
            with _lock:
                return self._send({"acked": ack_seq[role], "status": ack_status[role]})
        if p == "/status":
            with _lock:
                return self._send({"connected": dict(connected)})
        if p == "/nextrole":
            # 읽으면 소비(clear): 직렬 실행과 결합 시 한 역할을 한 디바이스만 가져간다.
            # (flutter 캐시 빌드로 디바이스 시작이 겹쳐도 역할 중복 할당 방지)
            with _lock:
                v = pending_role["v"]
                pending_role["v"] = ""
                return self._send({"role": v})
        if p == "/auth":
            role = q.get("role", "")
            with _lock:
                return self._send(auth.get(role, {}))
        if p == "/shot":
            role = q.get("role", "")
            name = q.get("name", "shot")
            udid = UDIDS.get(role, "")
            if udid and name:
                out = os.path.join(SHOT_DIR, f"{name}.png")
                try:
                    subprocess.run(
                        ["xcrun", "simctl", "io", udid, "screenshot", out],
                        check=False, timeout=8,
                    )
                    print(f"[coord] 📸 {name}.png ({role})", flush=True)
                except Exception as e:  # noqa: BLE001
                    print(f"[coord] 📸-FAIL {name}: {e}", flush=True)
            return self._send({"ok": True})
        return self._send({"error": "not found"}, 404)

    def log_message(self, *a):  # 기본 액세스 로그 억제
        pass


def main():
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(("127.0.0.1", 9998), H) as s:
        print(f"[coord] listening on 127.0.0.1:9998  SHOT_DIR={SHOT_DIR}", flush=True)
        print(f"[coord] UDIDs: {UDIDS}", flush=True)
        s.serve_forever()


if __name__ == "__main__":
    main()
