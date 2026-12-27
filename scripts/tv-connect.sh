#!/usr/bin/env bash
# (Re)attach the inspector of Lampa on the TV to localhost:${TV_PORT:-7011}.
# Usage: TV_IP=<tv address> bash scripts/tv-connect.sh   (or put TV_IP in the environment)
# A running Lampa first answers "closed" to `debug` (it gets closed); the next call launches it with a debug port.
S=${SDB:-~/tizen-studio/tools/sdb}; IP=${TV_IP:?set TV_IP to the TV address}; APP=${TV_APP:-0SG81L944v.Lampa}; PORT=${TV_PORT:-7011}
$S kill-server >/dev/null 2>&1; sleep 2
$S connect "$IP" >/dev/null 2>&1 || { sleep 3; $S connect "$IP"; }
DEV="$IP:26101"
# start it normally first: `debug` relaunches only an app that is running
timeout 30 $S -s "$DEV" shell 0 was_execute "$APP" >/dev/null 2>&1; sleep 12
# `debug APP 300` prints "unrecognized option '--timeout=300'" but then launches with a port; it can take
# well over a minute, so give it time
for a in "" 300 "" 300; do
  OUT=$(timeout 240 $S -s "$DEV" shell 0 debug "$APP" $a 2>&1)
  P=$(echo "$OUT" | grep -o "port: [0-9]*" | grep -o "[0-9]*")
  [ -n "$P" ] && break; sleep 4
done
[ -n "$P" ] || { echo "no debug port: $OUT"; exit 1; }
$S -s "$DEV" forward tcp:$PORT tcp:$P >/dev/null && echo "inspector on localhost:$PORT (tv port $P)"
