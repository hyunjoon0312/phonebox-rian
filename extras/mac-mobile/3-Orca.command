#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
titles=""
case "${1:-}" in
    --recent-titles|--no-recent-titles) titles=$1; shift ;;
esac
source ./common.sh
find_agent
[[ -f "$base/config.json" ]] || fail "1-Mac.command를 먼저 실행하세요."
xcode-select -p >/dev/null 2>&1 || fail "터미널에서 xcode-select --install을 실행하세요."
py=""
for candidate in /opt/homebrew/bin/python3 /usr/local/bin/python3 /Library/Frameworks/Python.framework/Versions/Current/bin/python3 "$(command -v python3 || true)"; do
    if [[ -x $candidate ]] && "$candidate" -I -c 'import sys; sys.exit(sys.version_info < (3,10))'; then
        py="$candidate"
        break
    fi
done
[[ -n $py ]] || fail "Python 3.10 이상이 필요합니다. START-HERE.txt를 확인하세요."
echo "Orca 앱과 PhoneBox 연결을 확인합니다…"
"$py" -B "$kit/Orca/install.py" --port "$port" --check ${titles:+"$titles"} || fail "Orca와 PhoneBox가 실행 중인지 확인하세요."
if (( check )); then exit 0; fi
mkdir -p "$base/OrcaModules"
module=$(mktemp -d "$base/OrcaModules/module-XXXXXX")
while read -r hash file; do
    if [[ $file == Orca/* ]]; then cp "$kit/$file" "$module/"; fi
done < SHA256SUMS
cd "$module"
"$py" -B "$module/install.py" --port "$port" ${titles:+"$titles"}
echo "Orca 세션 바로가기를 설치했습니다. 휴대폰에서 세션 페이지를 여세요."
