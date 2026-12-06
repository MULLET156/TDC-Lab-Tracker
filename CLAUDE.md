# For agents working on the TDC Lab Tracker

This app is part of Toledo Dental Care's office apps and shares one look with the Lab Tracker, Supply Room, Maintenance Tracker and the TDC Office suite.

## Design rules (read first)

- **Follow the shared design:** https://github.com/MULLET156/TDC-Office-Plan/blob/main/DESIGN.md, and compare your pages with the pictures in https://github.com/MULLET156/TDC-Office-Plan/tree/main/brand/reference
- This app's accent colour is **#4E5833 olive**. It is the only colour that differs from the other two apps. Base colours, status colours, fonts, header layout, status tiles, rows (solid status stripe, progress bars), search, Group by and the phone layout (bottom tab bar with More) must stay the same as in the other two apps.
- Don't restyle on your own. A design change goes through the **Shared Design** agent or Ryan, and is then made in all three apps together.
- `tdc-shared.css`, `tdc-shared.js` and `fonts/` are copies from TDC-Office-Plan `brand/` (DESIGN.md §9). **Never edit them here**; the Design check on each PR fails if they differ. Group headings use `tdc-gh`, toasts `tdc-toast`, dialogs `tdc-scrim`/`tdc-dialog`. Never load fonts from an outside site.
- Design for iPhones, iPads, Android phones and Android tablets (DESIGN.md §10): 44px targets on touch screens, 16px text fields, nothing under the notch or home bar. Also check 820 and 1180px wide with touch on.
- New screens reuse the existing pieces in this file (tiles, banner, search bar, Group by, rows, chips, progress bars, header buttons colour-coded by kind). Check them at 1400, 1100, 1000, 768 and 390px wide, in light and dark.

## Working on this repo

- The real site is https://mediumspringgreen-wallaby-123036.hostingersite.com. **Merging to `main` deploys it live**, and staff use it during clinic hours (Mon–Wed 8–5, Thu 8–2).
- Work on a branch and open a pull request. Pull the latest `main` and check open PRs first so newer work isn't overwritten.
- **Merge as you go** (Ryan, 2026-11-16): merge your own PR once your checks pass, then open the live site right away and check what you changed; if anything broke, revert the PR at once. Contract changes still need Ryan's OK first.
- Test locally before a PR: copy `config.sample.php` to `config.php`, set `DB_DRIVER` to `sqlite`, run `php -S 127.0.0.1:8000` in this folder, and use made-up data only.
- No patient data, passwords or keys in code, commits, issues, PRs or screenshots.
- **Phase 6 started (Ryan, 2026-12-05):** the Lab Tracker is becoming a TDC Office module, built in `module/` (kickoff: TDC-Office-Plan `prompts/10-lab-tracker.md`). The PHP app stays live and in daily use until the switch: keep it working.
- **`module/`** follows TDC-Office-Plan CONTRACT.md and DESIGN.md: Node.js built-ins only, Open Dental only through the gateway with the shared `vendor/opendental-core` (never edited; `node scripts/sync-core.js <version>`). `npm test` in `module/` and the Dashboard's `scripts/check-module.js` before each merge. Every new write to Open Dental is tested on PatNum 8133 first; never create test appointments on 8133. `.htaccess` must keep `module/` off the Hostinger site (CI checks it). A new version in `module/package.json` makes a release that the office installs at night.
- **All database access goes through `data.php`.** No SQL or `new PDO` in `api.php`, `od-sync.php`, `tdc-tiles.php` or new files. Keep README › "What this app stores, and why" up to date when anything stored changes.
- **No new patient fields** (no birthdates, phone numbers, insurance). Show the minimum, and never put patient details in logs, emails or URLs.
- Write for Ryan: plain language, with a short "How to test" section in each PR.
