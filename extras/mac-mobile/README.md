# Rian transfer kit

For installation, follow [the Korean guide](guide.md) in the kit. The build runs on a Mac with Python 3.10+, .NET 10, Xcode command line tools, XcodeGen, a JDK and Android SDK Build Tools. Supply a signed release APK built with the same panel sources and the same private key as previous installs. Keep that key outside the repository and the ZIP. Compare the generated Android-cert.sha256 with the last trusted kit before offering an update.

For each new Rian release, run `python3 tools/bump-rian-version.py X.Y.Z --note "Release summary"` once at the repository root. The command updates the Mac, Android, and iOS versions, increments the mobile build numbers and adds a dated changelog entry. Export `RIAN_RELEASE_TAG=rian-vX.Y.Z` with the same version before packaging and run `python3 tools/check-release.py`. Build fresh binaries after the version change. Verify the installed Mac agent version and both mobile versions before publishing the matching tag.

From the repository root, set APK to the absolute path of the signed APK and TOOLS to the directory containing apksigner and aapt. Run the following in Bash. Use a new output filename for each build.

~~~bash
set -euo pipefail
: "${APK:?Provide signed APK}" "${TOOLS:?Provide Android build-tools directory}"
work=$(mktemp -d /tmp/PhoneBox.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
for src in agent/PhoneBox.Agent android/app/src/main/assets/www; do
  mkdir -p "$work/src/$src"
  rsync -a --exclude=bin --exclude=obj --exclude=.DS_Store "$src/" "$work/src/$src/"
done
for rid in osx-arm64 osx-x64; do
  dotnet publish "$work/src/agent/PhoneBox.Agent" -c Release -f net10.0 -r "$rid" \
    --self-contained true -p:PublishSingleFile=true -o "$work/$rid"
done
python3 extras/mac-mobile/test_kit.py
python3 extras/mac-mobile/build.py --arm64 "$work/osx-arm64/PhoneBoxAgent" \
  --intel "$work/osx-x64/PhoneBoxAgent" --apk "$APK" --tools "$TOOLS" \
  --output "$PWD/dist/PhoneBox-Rian-Mac-Mobile.zip"
~~~

Only tracked iOS and shared panel files are selected, using their working-tree contents. Add new assets to Git before building. The Mac defaults come from the public configuration plus the Rian layout. The build never needs an installed PhoneBox profile. The archive contains a generated Xcode project and local Swift package. Xcode signing is up to the recipient.

Unpack the ZIP and run each numbered command with --check before installing. The Orca check needs both services running. The installer tests use disposable home directories and simulated launchctl, HTTP responses and Android devices. They exercise preservation, rollback, checksum failure and USB conflicts. Checksums detect transfer errors. Verify the ZIP digest via a trusted channel before running any scripts.

### Signed automatic updates

Beginning with 0.13.0, publish a stable GitHub release tagged `rian-vX.Y.Z`. Use the exact kit name above.
Put the corresponding `PhoneBox-Rian-X.Y.Z.apk` and `PhoneBox-Rian-X.Y.Z-iPhone-Xcode.zip` (the kit's
`iPhone-Xcode.zip`) next to it. With `RIAN_RELEASE_TAG` still set, run
`python3 extras/mac-mobile/sign-release.py dist`. The script checks the kit contents and verifies the
signature against the public key embedded in the agent. Upload these three assets, `SHA256SUMS.txt`
and `SHA256SUMS.sig` to a draft. Compare all five downloads with the originals before marking it latest.
Never replace a published version in place. Keep the matching RSA release key separate from the Android
keystore and back it up securely. Changing the pinned public key requires a transition release signed by the
old key or a manual installation. Never upload the private key.

A separate launchd job runs the verified kit's installer. The previous app and configuration are backed
up before swapping. A pending marker blocks automatic retries of that version after rollback. Inspect
`~/Library/Application Support/PhoneBox/updates/rian-X.Y.Z.log` before retrying with **Update now**.
