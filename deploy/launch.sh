#!/bin/bash
set -eu
# Only the host port forward on the bridge gateway is a local peer.
while read -r iface dest gw rest; do
  if [[ "$dest" == 00000000 ]]; then
    printf -v peer '%d.%d.%d.%d' "0x${gw:6:2}" "0x${gw:4:2}" "0x${gw:2:2}" "0x${gw:0:2}"
    export STUDIO_LOCALPEER="$peer"
    break
  fi
done < /proc/net/route
exec java -jar /studio.jar
