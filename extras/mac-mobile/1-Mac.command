#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
# A signed update is a separate launchd job. It must not open a browser,
# or keep retrying a package that rolled back after a failed health check.
expected=""
if [[ $# == 2 && $1 == --update && $2 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    expected=$2
    shift 2
fi
source ./common.sh
find_agent
label=net.oxog.phonebox.agent
domain="gui/$UID"
service="$domain/$label"
agents="$HOME/Library/LaunchAgents"
plist="$agents/$label.plist"
app="$base/app"
running() { launchctl print "$service" >/dev/null 2>&1; }

# launchd can briefly return EIO while the previous instance is being removed.
bootstrap_agent() {
    local delay result
    for delay in 0 1 2 3 4; do
        if (( delay )); then sleep "$delay"; fi
        if launchctl bootstrap "$domain" "$plist" 2>"$tmp/bootstrap-error"; then
            return 0
        else
            result=$?
        fi
        if (( result != 5 )) || running; then break; fi
    done
    cat "$tmp/bootstrap-error" >&2
    return "$result"
}

for p in "$base" "$app" "$plist" "$base/config.json" "$base/Backups"; do
    [[ ! -L $p ]] || fail "심볼릭 링크를 확인하세요. $p"
done
[[ ! -e "$agents/net.oxog.phonebox.app.plist" ]] || fail "기존 PhoneBox 앱에서 로그인 시 실행을 끄고 앱을 종료하세요."
[[ ! -e $app || -f "$app/PhoneBoxAgent" ]] || fail "기존 app 폴더를 확인하세요."
if [[ -e $plist ]]; then
    [[ $(plutil -extract ProgramArguments.0 raw "$plist") == "$app/PhoneBoxAgent" ]] || fail "기존 로그인 서비스의 경로가 다릅니다."
fi
active=0
if running; then
    [[ -f $plist ]] || fail "기존 서비스를 확인하세요."
    active=1
elif grep -q '^problem=in-use' "$tmp/port"; then
    fail "$port 포트를 사용하는 앱을 종료하고 다시 실행하세요."
fi
if [[ -n $expected ]]; then
    (( active )) && [[ -f "$base/config.json" ]] || fail "기존 서비스와 설정을 확인하세요."
fi
echo "Mac $arch · 설정 $url"
if (( check )); then exit 0; fi

mkdir -p "$agents" "$base/Backups"
mkdir "$base/.installing" || fail "이미 설치 중입니다. 진행 중인 설치를 확인하세요."
trap 'rmdir "$base/.installing"; cleanup' EXIT
backup=$(mktemp -d "$base/Backups/pre-mobile-$(date +%Y%m%d-%H%M%S)-XXXXXX")
echo "백업 위치  $backup"
mkdir "$backup/new"
install -m 700 "$agent" "$backup/new/PhoneBoxAgent"
cp LICENSE THIRD-PARTY-NOTICES.txt "$backup/new/"
new="$backup/new.plist"
plutil -create xml1 "$new"
plutil -insert Label -string "$label" "$new"
plutil -insert ProgramArguments -array "$new"
plutil -insert ProgramArguments.0 -string "$app/PhoneBoxAgent" "$new"
plutil -insert EnvironmentVariables -dictionary "$new"
plutil -insert EnvironmentVariables.PATH -string '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' "$new"
plutil -insert RunAtLoad -bool YES "$new"
plutil -insert KeepAlive -dictionary "$new"
plutil -insert KeepAlive.SuccessfulExit -bool NO "$new"
plutil -lint "$new" >/dev/null
if [[ -f $plist ]]; then cp -p "$plist" "$backup/agent.plist"; fi

stopped=0
swapped=0
started=0
finish() {
    local code=$?
    set +e
    if (( code != 0 )); then
        echo "설치에 실패했습니다. 이전 설치를 복원합니다." >&2
        if (( started )); then launchctl bootout "$service"; fi
        if (( swapped )); then
            if [[ -d $app ]]; then mv "$app" "$backup/failed"; fi
            if [[ -f "$backup/agent.plist" ]]; then
                cp -p "$backup/agent.plist" "$plist"
            else
                rm -f "$plist"
            fi
            for f in config.json config.json.bak lan-cert.pfx; do
                if [[ -f "$backup/$f" ]]; then cp -p "$backup/$f" "$base/$f"; fi
            done
        fi
        if [[ -d "$backup/app" && ! -e $app ]]; then mv "$backup/app" "$app"; fi
        if (( stopped )); then bootstrap_agent || echo "서비스 복원을 확인하세요. $backup" >&2; fi
    fi
    rmdir "$base/.installing"
    cleanup
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP
if (( active )); then
    launchctl bootout "$service"
    stopped=1
    for i in {1..40}; do if ! running; then break; fi; sleep 0.25; done
    if running; then fail "기존 서비스가 종료되지 않았습니다."; fi
fi
for f in config.json config.json.bak lan-cert.pfx; do
    if [[ -f "$base/$f" ]]; then cp -p "$base/$f" "$backup/$f"; fi
done
if [[ -d $app ]]; then mv "$app" "$backup/app"; fi
swapped=1
mv "$backup/new" "$app"
mv "$new" "$plist"
if [[ ! -e "$base/config.json" ]]; then install -m 600 Mac/default.json "$base/config.json"; fi
bootstrap_agent
started=1
fetch() { curl --noproxy '*' -fs --max-time 2 "$url/$1" -o "$tmp/$2"; }
for i in {1..40}; do
    if fetch api/info info; then break; fi
    sleep 0.5
done
[[ -s "$tmp/info" ]] && running || fail "서비스를 시작할 수 없습니다."
if [[ -n $expected ]]; then
    fetch api/update status.json
    [[ $(plutil -extract status.agentVersion raw "$tmp/status.json") == "$expected" ]] || fail "예상한 버전과 다릅니다."
fi
for file in main.js style.css i18n.js locale-ko.js; do fetch "panel/$file" "$file"; done
(cd "$tmp" && shasum -a 256 -c "$kit/Mac/panel.sha256" >/dev/null) || fail "실행 중인 패널 버전이 다릅니다."
echo "설치 완료 · $url"
if [[ -n $expected ]]; then
    rm -f "$base/updates/rian-$expected.pending"
else
    open "$url" || true
fi
