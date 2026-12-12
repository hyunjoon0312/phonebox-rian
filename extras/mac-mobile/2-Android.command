#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
source ./common.sh
sdk="$HOME/Library/Android/sdk"
adb=""
for candidate in "$sdk/platform-tools/adb" "$HOME/Android/Sdk/platform-tools/adb" "$(command -v adb || true)"; do
    if [[ -x $candidate && -f $candidate ]]; then adb="$candidate"; break; fi
done
if [[ -z $adb ]]; then
    echo "USB 설치에는 Google Android SDK Platform-Tools가 필요합니다."
    echo "https://developer.android.com/studio/releases/platform-tools#downloads"
    if (( check )); then exit 1; fi
    [[ ! -e "$sdk/platform-tools" ]] || fail "기존 Platform-Tools 설치를 확인하세요."
    read -r -p "Google의 이용약관에 동의하고 도구를 내려받을까요? [y/N] " answer
    [[ $answer == y || $answer == Y ]] || fail "설치를 취소했습니다. Wi-Fi 연결은 START-HERE.txt를 확인하세요."
    curl --proto '=https' --proto-redir '=https' -fsSL \
        https://dl.google.com/android/repository/platform-tools-latest-darwin.zip -o "$tmp/tools.zip"
    ditto -x -k "$tmp/tools.zip" "$tmp/tools"
    [[ -x "$tmp/tools/platform-tools/adb" ]] || fail "Platform-Tools 파일을 확인하세요."
    mkdir -p "$sdk"
    mv "$tmp/tools/platform-tools" "$sdk/platform-tools"
    adb="$sdk/platform-tools/adb"
fi
"$adb" version
if (( check )); then exit 0; fi
echo "설치할 Android폰 한 대만 USB로 연결하고 휴대폰에서 USB 디버깅을 허용하세요."
serial=$("$adb" -d get-serialno) || fail "USB 연결 및 디버깅 허용을 확인한 뒤 다시 실행하세요."
[[ -n $serial && $serial != unknown && $serial != emulator-* && $serial != *:* ]] || fail "USB 연결을 확인하세요."
[[ $("$adb" -s "$serial" get-state) == device ]] || fail "휴대폰에서 디버깅을 허용하고 다시 실행하세요."
if ! "$adb" -s "$serial" install -r --no-streaming "$kit/PhoneBox-Rian.apk"; then
    fail "설치 실패. 기존 앱은 삭제하지 않았습니다. 서명 충돌 또는 버전 오류는 START-HERE.txt를 확인하세요."
fi
echo "Android 설치 완료. 휴대폰에서 PhoneBox를 열고 Mac 설정에서 연결을 확인하세요."
"$adb" -s "$serial" shell am start -W -n net.oxog.phonebox.deskpanel/.MainActivity || echo "휴대폰에서 직접 PhoneBox를 여세요."
