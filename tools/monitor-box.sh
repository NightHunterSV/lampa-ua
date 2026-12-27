#!/bin/bash
# Live monitor for a TorrServer Android box. Usage: tools/monitor-box.sh <ip>
IP=${1:?usage: tools/monitor-box.sh <box ip>}
S=$IP:5555
T=http://$IP:8090
adb connect $S >/dev/null 2>&1
while true; do
  NOW=$(date +%H:%M:%S)
  if ! curl -s -m3 $T/echo >/tmp/ts_echo 2>/dev/null; then
    ping -c1 -t2 $IP >/dev/null 2>&1 && NET="up" || NET="DOWN"
    printf "%s  box:%s  TorrServer: НЕ ВІДПОВІДАЄ\n" "$NOW" "$NET"
    adb connect $S >/dev/null 2>&1
    sleep 5; continue
  fi
  W=$(timeout 6 adb -s $S shell 'dumpsys wifi | grep -m1 mWifiInfo; grep -E "MemAvailable" /proc/meminfo; cut -d" " -f1-3 /proc/loadavg' 2>/dev/null)
  RSSI=$(echo "$W" | grep -oE 'RSSI: -?[0-9]+' | cut -d' ' -f2)
  LINK=$(echo "$W" | grep -oE 'Link speed: [0-9]+' | cut -d' ' -f3)
  MEM=$(echo "$W" | awk '/MemAvailable/{printf "%d", $2/1024}')
  LOAD=$(echo "$W" | tail -1 | tr -d '\r')
  TOR=$(curl -s -m4 -X POST $T/torrents -d '{"action":"list"}' | python3 -c '
import json,sys
try: l=json.load(sys.stdin)
except Exception: l=[]
print(" | ".join("%s %.0fKB/s peers %s/%s" % ((t.get("title") or t.get("name",""))[:28], (t.get("download_speed") or 0)/1024, t.get("active_peers",0), t.get("total_peers",0)) for t in l) or "-")')
  printf "%s  RSSI:%sdBm link:%sMbps  RAM:%sMB load:%s  TS:%s  | %s\n" "$NOW" "${RSSI:-?}" "${LINK:-?}" "${MEM:-?}" "${LOAD:-?}" "$(cat /tmp/ts_echo)" "$TOR"
  sleep 5
done
