# For agents working on the Lab Tracker

This repo is the **Lab Tracker module** of the Dental Office Suite (phase 6, Ryan, 2026-12-05). Read the shared plan first: **MULLET156/TDC-Office-Plan** (README, PLAN, CONTRACT, DESIGN, STATUS) and your kickoff `prompts/10-lab-tracker.md`.

## The module (top of the repo)

- Module id `lab`, port 3105, image `ghcr.io/mullet156/lab-tracker`. Node.js 20+ built-ins only; no npm dependencies.
- Follow CONTRACT.md exactly (propose changes as a `Contract change: ...` issue in TDC-Office-Plan; Ryan's OK first) and DESIGN.md (`/shared/tdc.css` and `shell.js` from the Dashboard; `public/lab.css` is layout only; no inline scripts; no outside fonts). Design changes go to the Shared Design agent.
- Open Dental only through the gateway with this module's key and the shared `vendor/opendental-core` (never edited; `node scripts/sync-core.js <version>`). Missing report or action → issue in opendental-claude.
- Every new write to Open Dental: a confirm step, a read-back, and a test on PatNum 8133 before merging. **Never create test appointments on 8133.**
- The tracker's own data lives in `data/` (`/config/data` on TrueNAS), keyed by LabCaseNum: no patient names or other patient details there, nor in logs, URLs or tests (invented data only).
- `npm test` and the Dashboard's `scripts/check-module.js` before each merge. A new version in `package.json` makes a release that the office installs at night.

## The old PHP app (`hostinger/`)

- Staff use it at https://mediumspringgreen-wallaby-123036.hostingersite.com until the switch (clinic Mon–Wed 8–5, Thu 8–2): keep it working.
- Hostinger deploys the **`hostinger` branch**, which `.github/workflows/hostinger-deploy.yml` builds from `hostinger/` on every merge to `main`. Never push to that branch by hand. After a merge that touches `hostinger/`, open the live site and revert at once if something broke.
- All database access through `hostinger/data.php`; **no new patient fields**; `tdc-shared.css`, `tdc-shared.js` and `fonts/` are copies from TDC-Office-Plan `brand/` (never edit them here). Test locally with `config.sample.php` → `config.php`, `DB_DRIVER` sqlite, `php -S 127.0.0.1:8000` in `hostinger/`, made-up data only.

## Working here

- Short branch, pull request, and **merge it yourself** when CI is green and your checks pass (Ryan, 2026-11-16). Never push to `main`.
- No patient data, passwords or keys in code, commits, issues, PRs or screenshots; `.env` and `data/` are git-ignored.
- Plain language for Ryan, with a "How to test" section in each PR. Update only the Lab Tracker row in TDC-Office-Plan/STATUS.md.
