# Rian PhoneBox development

This is a personal MIT-licensed fork of `ersinkoc/phonebox`. Keep the upstream copyright and license.
Read `CONTRIBUTING.md` for the base project's architecture, privacy, platform and testing conventions.

The first fork feature lives in `extras/orca-sessions/`. Its canonical installation and operational guide is
`extras/orca-sessions/README.md`; the widget uses Korean UI text. The fork also customizes the shared panel, desktop settings and native apps.
Keep fork-specific work in this module where practical so upstream changes remain easy to merge.

For changes to the Orca module, run:

```sh
python3 -m unittest discover -s extras/orca-sessions -v
python3 tools/check-release.py
cd tools/ui-tests
npm ci
npx playwright install chromium
npx playwright test --config playwright.orca.config.js
```

The tests use fake metadata and temporary state. Do not import live session titles, transcripts, pairing keys,
personal configuration, backups or completion history into fixtures or commits. Run `install.py --check` or
`--dry-run` for read-only checks against a real installation. A normal install changes the running user's widget,
shortcuts and launchd service, so use it for an actual installation task, not as a unit test.

The adapter reuses the locally installed Orca runtime client without copying its source. Keep its RPC and returned
metadata allowlists narrow. Do not replay ambiguous focus requests. Keep configuration, sockets and state private.
Report separately what passed in isolated tests and what was checked on real devices; previous timing samples do
not prove a new build's latency. Use the upstream checks when changing native agent or Android sources.
