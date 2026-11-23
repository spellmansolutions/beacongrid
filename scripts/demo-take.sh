#!/usr/bin/env bash
# Director for the three-minute demo video: runs the field side of each beat the same way every
# take, so a person only has to drive Command web and talk. Each beat prints what to show, then
# waits for Enter (or, with AUTO=seconds, waits that long: for unattended rehearsals).
#
#   scripts/demo-take.sh            # interactive: Enter advances each beat
#   AUTO=20 scripts/demo-take.sh    # rehearsal: 20 s between beats
#
# Needs: RadioSim running (scripts/dev-server.sh start), Command web open in desktop Chrome with
# the on-device model ready, the Android field app on an emulator (adb), and optionally the iOS
# field app in a Simulator on another Mac (IOS_HOST, default macmini; IOS_SIM, default "iPhone Duo").
#
# Environment: RADIOSIM (http://127.0.0.1:8787), ANDROID_SERIAL (emulator-5554),
# RADIOSIM_FROM_EMULATOR (ws://10.0.2.2:8787), RADIOSIM_FROM_IOS (ws://<LAN address>:8787).
set -euo pipefail

RADIOSIM="${RADIOSIM:-http://127.0.0.1:8787}"
ANDROID_SERIAL="${ANDROID_SERIAL:-emulator-5554}"
RADIOSIM_FROM_EMULATOR="${RADIOSIM_FROM_EMULATOR:-ws://10.0.2.2:8787}"
IOS_HOST="${IOS_HOST:-macmini}"
IOS_SIM="${IOS_SIM:-iPhone Duo}"
RADIOSIM_FROM_IOS="${RADIOSIM_FROM_IOS:-}"
AUTO="${AUTO:-}"
APP_ID=org.beacongrid.field

beat() {
  printf '\n\033[1m== %s\033[0m\n' "$1"
  shift
  for line in "$@"; do printf '   %s\n' "$line"; done
}

next() {
  if [ -n "$AUTO" ]; then sleep "$AUTO"; else read -r -p "   [Enter] next beat " _; fi
}

api() { curl -fsS -X POST -H 'content-type: application/json' -d "$2" "$RADIOSIM/api/$1" >/dev/null; }

# Device ids by platform, from RadioSim.
device() {
  curl -fsS "$RADIOSIM/api/state" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const n = JSON.parse(s).nodes.find((n) => n.platform === process.argv[1]);
      process.stdout.write(n ? n.id : "");
    });' "$1"
}

run_id() {
  curl -fsS "$RADIOSIM/api/state" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).incidentId ?? "none"))'
}

# Take locations: both new reports sit on the north road, next to the seed note about it, so the
# cloud correlation has a real cluster to find.
NORTH_ROAD_MUD="37.77818 -122.41838"
NORTH_ROAD_BRIDGE="37.77852 -122.41815"

android_report() { # note, photo file under the app's files/ (optional), "lat lon" (optional)
  adb -s "$ANDROID_SERIAL" shell am force-stop "$APP_ID"
  local extra=()
  [ -n "${1:-}" ] && extra+=(--es autoreport "'$1'")
  [ -n "${2:-}" ] && extra+=(--es autoreport_photo "files/$2")
  if [ -n "${3:-}" ]; then read -r lat lon <<<"$3"; extra+=(--es autoreport_lat "$lat" --es autoreport_lon "$lon"); fi
  adb -s "$ANDROID_SERIAL" shell am start -n "$APP_ID/.MainActivity" --es radiosim "$RADIOSIM_FROM_EMULATOR" \
    --ez autoack true "${extra[@]}" >/dev/null
}

ios_launch() { # optional note to file at launch, "lat lon" (optional)
  [ -n "$RADIOSIM_FROM_IOS" ] || return 0
  local env="SIMCTL_CHILD_BEACONGRID_RADIOSIM_URL=$RADIOSIM_FROM_IOS SIMCTL_CHILD_BEACONGRID_AUTOACK=1"
  [ -n "${1:-}" ] && env="$env SIMCTL_CHILD_BEACONGRID_AUTOREPORT='$1'"
  if [ -n "${2:-}" ]; then read -r lat lon <<<"$2"; env="$env SIMCTL_CHILD_BEACONGRID_AUTOREPORT_LAT=$lat SIMCTL_CHILD_BEACONGRID_AUTOREPORT_LON=$lon"; fi
  ssh "$IOS_HOST" "xcrun simctl terminate '$IOS_SIM' $APP_ID 2>/dev/null; $env xcrun simctl launch '$IOS_SIM' $APP_ID >/dev/null"
}

wait_for() { # platform, seconds
  for _ in $(seq 1 "$2"); do [ -n "$(device "$1")" ] && return 0; sleep 1; done
  echo "   ($1 device not on air after $2 s)" >&2
  return 1
}

# ---- preflight -----------------------------------------------------------------------------
curl -fsS "$RADIOSIM/api/state" >/dev/null || { echo "RadioSim is not running: scripts/dev-server.sh start" >&2; exit 1; }
WEB=$(device web)
[ -n "$WEB" ] || { echo "Command web is not connected to RadioSim: open it in Chrome first" >&2; exit 1; }

beat "0  Reset" \
  "In Command: New demo run, then Start new run. Wait for the three seed reports and their tags." \
  "Current run: $(run_id)"
next
android_report "" ""   # bring the Android app on air in the new run (no report yet)
ios_launch ""
wait_for android 30 || true
[ -z "$RADIOSIM_FROM_IOS" ] || wait_for ios 30 || true
ANDROID=$(device android)
IOS=$(device ios)
echo "   run $(run_id): command $WEB, android ${ANDROID:-absent}, ios ${IOS:-absent}"

# A line: Android hears only the iPhone (or nobody, without one); the iPhone hears Command.
api range '{"rangeM":120}'
api move "{\"id\":\"$WEB\",\"x\":0,\"y\":0}"
[ -n "$IOS" ] && api move "{\"id\":\"$IOS\",\"x\":100,\"y\":0}"
[ -n "$ANDROID" ] && api move "{\"id\":\"$ANDROID\",\"x\":$([ -n "$IOS" ] && echo 200 || echo 100),\"y\":0}"

beat "1  The network is down (0:20)" \
  "Cutting Command's uplink. Show the Uplink pill turn red and the topology view." \
  "Field devices never had one."
api internet "{\"id\":\"$WEB\",\"on\":false}"
next

if [ -n "$IOS" ]; then
  beat "2  iPhone: a typed note, structured on the phone (0:35)" \
    "Apple's on-device model turns the note into the shared schema. Show the iPhone."
  ios_launch "Bridge on North Road: deck cracked near the east end, one lane still passable" "$NORTH_ROAD_BRIDGE"
  next
fi

beat "3  Android: a photo with no model and no network (0:55)" \
  "The record hops ${IOS:+through the iPhone }to Command first; the photo follows." \
  "Chrome tags it on-device and the suggestion comes back to the phone. Show the On-device badge," \
  "then the phone's 'suggested' card. Evidence panel: Photo route shows the hop count."
android_report "Mudslide over the north road, rocks and logs across both lanes" "road.jpg" "$NORTH_ROAD_MUD"
next

beat "4  Briefing with the network down (1:25)" \
  "Command: Briefing tab, Brief me. On-device, every point cites its reports."
next

beat "5  Uplink back: the cloud catches up (1:45)" \
  "Restoring Command's uplink. Show Cloud: in sync, then a report's Cloud second opinion."
api internet "{\"id\":\"$WEB\",\"on\":true}"
next

beat "6  Leads and a task (2:10)" \
  "Leads tab: Find related reports (cloud). Accept the lead that cites the mudslide and the north" \
  "road, approve its task for ${ANDROID:-the Android phone}. The task crosses the mesh and the phone acknowledges it."
next

beat "7  Done" "Run $(run_id). Close on the architecture slide (2:40)."
