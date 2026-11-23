#!/usr/bin/env bash
# Start, stop and inspect the RadioSim dev server in a named tmux session.
# Stops go through the server's private control socket, never a process-group kill.
#
#   scripts/dev-server.sh start|stop|restart|status|logs        RadioSim
#   scripts/dev-server.sh web-start|web-stop|web-logs             Command web (Vite) on :5173
#   scripts/dev-server.sh remote-start|remote-stop [host]         RadioSim on another machine (the Mac
#       running the iOS Simulator), reached from here through an SSH local forward on 127.0.0.1:8787.
#       Needs Node 22.18+ at ~/.local/node on that host, the repo synced to ~/src/beacongrid, and
#       that host's sshd to permit the forward (AllowTcpForwarding, PermitOpen 127.0.0.1:8787).
#
# HOST=127.0.0.1,100.64.0.1 scripts/dev-server.sh start   # also on one private (VPN/mesh) address,
#                                                         # for the iOS Simulator on another machine
set -euo pipefail

APP="beacongrid-radiosim"
SESSION="$APP"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNDIR="${XDG_RUNTIME_DIR:-/tmp}/agentctl"
SOCK="$RUNDIR/$APP.sock"
PIDFILE="$RUNDIR/$APP.pid"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8787}"

ctl() { printf '%s\n' "$1" | socat -t 2 - "UNIX-CONNECT:$SOCK" 2>/dev/null; }
running() { tmux has-session -t "$SESSION" 2>/dev/null; }

start() {
  if running; then echo "$APP already running"; return 0; fi
  tmux new-session -d -s "$SESSION" -c "$ROOT" \
    "HOST='$HOST' PORT='$PORT' node tools/radiosim/src/server.ts 2>&1 | tee -a '$RUNDIR/$APP.log'"
  for _ in $(seq 1 40); do
    [ "$(ctl ping || true)" = "pong" ] && { echo "$APP up on http://$HOST:$PORT"; return 0; }
    sleep 0.1
  done
  echo "$APP did not answer on its control socket; see: $0 logs" >&2
  return 1
}

stop() {
  if [ -S "$SOCK" ] && ctl stop >/dev/null; then
    for _ in $(seq 1 30); do running || break; sleep 0.1; done
  fi
  if running; then tmux kill-session -t "$SESSION"; fi
  rm -f "$SOCK" "$PIDFILE"
  echo "$APP stopped"
}

WEB_SESSION="beacongrid-web"
web_start() {
  if tmux has-session -t "$WEB_SESSION" 2>/dev/null; then echo "command-web already running"; return 0; fi
  tmux new-session -d -s "$WEB_SESSION" -c "$ROOT/apps/command-web" \
    "npm run dev 2>&1 | tee -a '$RUNDIR/$WEB_SESSION.log'"
  for _ in $(seq 1 60); do
    curl -fsS -o /dev/null http://127.0.0.1:5173/ 2>/dev/null && { echo "command-web up on http://127.0.0.1:5173"; return 0; }
    sleep 0.25
  done
  echo "command-web did not start; see: $0 web-logs" >&2
  return 1
}
web_stop() {
  # Vite has no control socket; its tmux session is the unit we stop (never a process-group kill).
  if tmux has-session -t "$WEB_SESSION" 2>/dev/null; then tmux kill-session -t "$WEB_SESSION"; fi
  echo "command-web stopped"
}

REMOTE_NODE='~/.local/node/bin/node'
remote_start() {
  local host="${1:-macmini}"
  if running; then echo "local RadioSim is running; stop it first ($0 stop)" >&2; return 1; fi
  # screen on the remote host; stop goes through RadioSim's own control socket there.
  ssh "$host" "cd ~/src/beacongrid && (screen -ls | grep -q $SESSION || screen -dmS $SESSION sh -c '$REMOTE_NODE tools/radiosim/src/server.ts >> /tmp/$SESSION.log 2>&1')"
  sleep 1.5
  ssh -O forward -L "127.0.0.1:$PORT:127.0.0.1:$PORT" "$host" 2>/dev/null || true
  if curl -fsS -m 3 "http://127.0.0.1:$PORT/api/state" >/dev/null; then echo "RadioSim on $host, reachable here at http://127.0.0.1:$PORT"; else echo "RadioSim on $host not reachable" >&2; return 1; fi
}
remote_stop() {
  local host="${1:-macmini}"
  ssh -O cancel -L "127.0.0.1:$PORT:127.0.0.1:$PORT" "$host" 2>/dev/null || true
  ssh "$host" "printf 'stop\\n' | nc -U /tmp/agentctl/$APP.sock >/dev/null 2>&1; sleep 1; screen -S $SESSION -X quit >/dev/null 2>&1; true"
  echo "remote RadioSim on $host stopped"
}

mkdir -p "$RUNDIR" && chmod 700 "$RUNDIR"
case "${1:-}" in
  remote-start) remote_start "${2:-}" ;;
  remote-stop) remote_stop "${2:-}" ;;
  web-start) web_start ;;
  web-stop) web_stop ;;
  web-logs) tail -n "${2:-60}" "$RUNDIR/$WEB_SESSION.log" ;;
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if [ -S "$SOCK" ] && ctl status; then :; else echo "$APP not running"; exit 1; fi ;;
  logs) tail -n "${2:-60}" "$RUNDIR/$APP.log" ;;
  *) echo "usage: $0 start|stop|restart|status|logs|web-start|web-stop|web-logs|remote-start|remote-stop" >&2; exit 2 ;;
esac
