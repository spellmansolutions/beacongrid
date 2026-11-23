#!/usr/bin/env bash
# Start, stop and inspect the RadioSim dev server in a named tmux session.
# Stops go through the server's private control socket, never a process-group kill.
#
#   scripts/dev-server.sh start|stop|restart|status|logs
#
# HOST=0.0.0.0 scripts/dev-server.sh start   # reachable from the LAN (iOS Simulator on another machine)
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

mkdir -p "$RUNDIR" && chmod 700 "$RUNDIR"
case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if [ -S "$SOCK" ] && ctl status; then :; else echo "$APP not running"; exit 1; fi ;;
  logs) tail -n "${2:-60}" "$RUNDIR/$APP.log" ;;
  *) echo "usage: $0 start|stop|restart|status|logs" >&2; exit 2 ;;
esac
