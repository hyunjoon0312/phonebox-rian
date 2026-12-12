# Shared by the three Finder commands. Compatible with macOS Bash 3.2.
umask 077
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:$PATH"
kit="$PWD"
base="$HOME/Library/Application Support/PhoneBox"
fail() { echo "PhoneBox · $*" >&2; exit 1; }
[[ $(uname -s) == Darwin && $UID != 0 ]] || fail "Mac에서 일반 사용자로 실행하세요."
check=0
case "$*" in
    --check) check=1 ;;
    "") ;;
    *) fail "지원하는 옵션은 --check입니다." ;;
esac
echo "설치 파일을 확인합니다…"
shasum -a 256 -c SHA256SUMS >/dev/null || fail "파일이 누락되었거나 변경되었습니다. 원본 ZIP을 다시 확인하세요."
tmp=$(mktemp -d)
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT

find_agent() {
    arch=x86_64
    if [[ $(sysctl -n hw.optional.arm64 2>/dev/null || true) == 1 ]]; then arch=arm64; fi
    agent="$kit/Mac/$arch/PhoneBoxAgent"
    codesign --verify --strict "$agent" || fail "Mac 실행 파일의 서명을 확인할 수 없습니다."
    local target
    target=$("$agent" --print-install-dir --write-port "$tmp/port") || fail "실행 파일을 열 수 없습니다. START-HERE.txt를 확인하세요."
    [[ $target == "$base/app" ]] || fail "설치 위치가 다릅니다. 기존 설치를 먼저 확인하세요."
    port=$(sed -n 's/^port=//p' "$tmp/port")
    [[ $port =~ ^[0-9]+$ ]] && (( port > 0 && port < 65536 )) || fail "설정 포트를 확인하세요."
    url="http://127.0.0.1:$port"
}
