#!/bin/bash
# Export every launcher size directly from the opaque iOS marketing artwork on macOS.
set -euo pipefail
cd "$(dirname "$0")/.."
icons=ios/PhoneBox/PhoneBox/Assets.xcassets/AppIcon.appiconset
master="$icons/AppIcon-1024.png"
res=android/app/src/main/res
sips -g hasAlpha "$master" | grep -q 'hasAlpha: no'
resize() {
    mkdir -p "$(dirname "$2")"
    sips -z "$1" "$1" "$master" --out "$2" >/dev/null
}
for size in 20 29 40 58 60 76 80 87 120 152 167 180; do
    resize "$size" "$icons/AppIcon-$size.png"
done
# Legacy launchers on API 21–25, and the central 72dp of the adaptive foreground.
for pair in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
    resize "${pair#*:}" "$res/mipmap-${pair%:*}/ic_launcher.png"
done
resize 288 "$res/drawable-xxxhdpi/ic_rian_panel.png"
