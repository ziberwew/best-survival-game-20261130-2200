#!/bin/bash
# ASHEN ISLE — take the 4 entry screenshots with headless Chromium.
# Serves game/ locally, then screenshots each staged scene (?scene=...) at
# 1280x720 into screenshots/. Usage: bash shots.sh [port]
set -e
cd "$(dirname "$0")"
PORT="${1:-8123}"
CHROME="$HOME/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"
node serve.ts "$PORT" > /tmp/ashen-serve.log 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
sleep 1
shot() { # $1 = scene, $2 = file, $3 = autostart (0/1)
  local auto="&autostart=1"
  [ "$3" = "0" ] && auto=""
  # Fresh browser profile every shot: headless_shell otherwise reuses a
  # cached main.js across runs and the screenshot goes stale.
  local prof
  prof=$(mktemp -d)
  "$CHROME" --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
    --user-data-dir="$prof" \
    --window-size=1280,720 --virtual-time-budget=6000 \
    --screenshot="screenshots/$2" \
    "http://localhost:$PORT/?scene=$1$auto" 2>/dev/null
  rm -rf "$prof"
  echo "shot $2 <- scene $1"
}
shot title 1-title.png 0
shot storm 2-storm.png 1
shot night 3-night-wolves.png 1
shot win   4-pyre-win.png 1
# PNG renders are rich (often >256 KiB); the gate caps each screenshot at
# 256 KiB, so ship JPEG q85 instead — same pixels, well under the cap.
python3 -c "
from PIL import Image
import glob, os
for f in sorted(glob.glob('screenshots/*.png')):
    im = Image.open(f).convert('RGB')
    out = f[:-4] + '.jpg'
    im.save(out, 'JPEG', quality=85)
    os.remove(f)
    print(out, os.path.getsize(out), 'bytes')
"
ls -l screenshots/
