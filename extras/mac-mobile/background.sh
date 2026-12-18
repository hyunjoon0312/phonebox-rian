#!/bin/bash
# launchctl runs this independently of the agent which the installer replaces.
# Only remove our private staging directory, never an unpacked Finder download.
set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
cd "$(dirname "$0")"
folder="$HOME/Library/Application Support/PhoneBox/updates"
stage=$(dirname "$PWD")
[[ $stage == "$folder"/rian-stage-* && ${stage##*/} =~ ^rian-stage-[0-9a-f]{32}$ ]]
[[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -f "$folder/rian-$1.pending" ]]
if ! /bin/bash ./1-Mac.command --update "$1"; then
    # Also signal preflight failures where the old agent never stopped.
    touch "$folder/rian-$1.failed"
fi
cd "$folder"
rm -rf "$stage"
