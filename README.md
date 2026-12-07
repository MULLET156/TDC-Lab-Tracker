# TDC Lab Tracker

> **The old Lab Tracker.** The new one is the module at the top of this repo ([README](../README.md)): cases straight from Open Dental, one login with the Dental Dashboard. Staff keep using this Hostinger app until the switch. Hostinger publishes the `hostinger` branch, which `.github/workflows/hostinger-deploy.yml` makes from this folder on every merge to `main`.

Lab case tracking for Toledo Dental Care: in-house and outside-lab cases, step checklists, due dates, labs and materials. Staff sign in with one office password; cases, labs and settings are stored in a MySQL database on Hostinger.

No patient data, passwords or database logins belong in this repository. They live only in the Hostinger database and in `config.php` on the server.

## Files

| File | What it is |
|---|---|
| `index.html` | The tracker itself (the page staff open). |
| `api.php` | Saves and loads data for the page, and handles the office password. |
| `data.php` | **All database access**: connecting, creating the tables on first use, reading and writing. Blocked from the web. |
| `config.sample.php` | Template for `config.php`, which holds the office password and database login. `config.php` is never committed. |
| `od-sync.php` | Optional link to Open Dental. Only the office's Open Dental gateway can use it (every request is signed with `OD_SYNC_SECRET`). |
| `tdc-tiles.php` | Optional tiles for the Dental Dashboard (`/tdc/tiles/due-week`, `late`, `to-check`). Only the Dashboard's server can read them, with `TILE_TOKEN`. Counts, case types and dates only, never patient names. |
| `.htaccess` | Forces HTTPS and keeps `config.php`, `data.php` and the `.git` folder private. |

Requirements: Hostinger web hosting with PHP 8.1 or newer and MySQL.

## What this app stores, and why

**All data access is in one file, `data.php`.** `api.php` (the page), `od-sync.php` (Open Dental sync) and `tdc-tiles.php` (Dashboard tiles) only call its functions, so when the tracker becomes a TDC Office module (TDC-Office-Plan PLAN.md, phase 6) that's the one file to replace. On the page, `index.html` reads and writes only through its `TDC` data adapter.

Cases, labs, settings and photos are JSON documents in one table (`tdc_docs`):

| Collection | What's in it | Why |
|---|---|---|
| `cases` | Patient as first initial and last name, optional chart number and Open Dental patient number, case type, teeth, shade, material, lab, doctor, dates (sent, due back, delivery), step checklist with who checked each step, notes, lab messages, history | Following each case from scan to delivery |
| `photos` | Case photos | Sending to the lab and comparing at delivery |
| `labs` | Outside labs: contact details, website login, turnaround | Sending cases and checking status |
| `settings` | Case types, steps, materials, doctors, shades, team initials, logo | Setup choices |

Other tables, none with patient information:

| Table | What's in it | Why |
|---|---|---|
| `tdc_meta` | A change counter | Open pages know when to refresh |
| `tdc_tokens` | Hashes of sign-in cookies, with their expiry | Staying signed in |
| `tdc_fails` | IP address and time of wrong passwords, kept 15 minutes | Slowing down password guessing |
| `tdc_secrets` | The Dashboard tile code | Dashboard tiles |
| `tdc_sync_seen` | Signatures of Open Dental sync requests, kept 10 minutes | Each request is accepted once |
| `tdc_tile_hits` | Times of tile requests, kept 1 minute | Rate limit |

**Patient information is kept to the minimum.** No phone, address, insurance or email is stored. Date of birth is no longer entered and isn't imported; older cases may still have one from before (shown only on that case and its lab slip). This app runs on Hostinger, which has no BAA, so **no new patient fields are added**. It stays live on Hostinger until the switch to the Lab Tracker module (this repo's top folder, phase 6), whose cases come from Open Dental through the gateway.

## Set up on Hostinger

1. **Site and SSL.** Pick the website or subdomain in hPanel and make sure SSL is active. The tracker always redirects to `https://`.
2. **Database.** Under **Databases → Management**, create a MySQL database and note the full name, username and password.
3. **Connect this repository.** Under **Websites → Manage → Advanced → GIT**, use `https://github.com/MULLET156/TDC-Lab-Tracker.git`, branch `main`, then **Deploy**. Turn on **Auto Deployment** so every push to `main` updates the site.
4. **Create `config.php`.** In **Files → File Manager**, copy `config.sample.php` to `config.php` in the site folder and fill in the office password and database details. Use `localhost` for `DB_HOST`. Pick an office password of at least 12 characters; changing it later signs every device out.
5. **Sign in and bring over your data.** On the claude.ai version, go to **Setup → Backup, import & export → Full backup (.json)**. On the hosted site, sign in, go to the same section, choose that file under **Import** and confirm the preview.

## Dental Dashboard tiles (optional)

The Dental Dashboard can show three Lab Tracker tiles: **Due back this week**, **Late** and **Received, not checked**.

1. In the Lab Tracker, go to **Setup › Dashboard tiles** and tap **Turn on**. A tile code is made and copied.
2. In the Dental Dashboard, go to **Settings › Other apps › Lab Tracker** and paste it.

**Copy code** copies it again, **New code** replaces it (paste the new one into the Dashboard), and **Turn off** stops the tiles. The code is kept on the server, in a table the page can't read. If `TILE_TOKEN` is set in `config.php`, that one is used instead and can only be changed there.

Without `TILE_TOKEN` the tile addresses answer "not found". A wrong token gets "unauthorized". Tiles show counts, case types and due dates only, never a patient's name. Each item links to the case here, and staff still sign in to see who it is.

## Open Dental sync (optional)

The office's Open Dental gateway (from [opendental-claude](https://github.com/MULLET156/opendental-claude), running on an office computer) keeps this tracker in step with Open Dental:

- **Create the lab case in Open Dental.** Within a few minutes it appears here with the patient as first initial and last name, the lab, doctor, due date and delivery appointment. It arrives without a case type: open it, pick the case type under Case details, and its steps fill in.
- **Log the steps here** as usual.
- **When every step is checked off** (or the case is marked delivered), the gateway marks the lab case **checked** in Open Dental and adds "Lab case ready to deliver" to the delivery appointment's note.
- **Outside-lab cases:** setting the sent date here also marks the case sent in Open Dental.
- If Open Dental changes the patient, lab, doctor, sent, due or delivery date, the change shows up here and is written to the case's history. Edits made here stay until Open Dental changes that same field.

What's sent here from the office: first initial and last name, and Open Dental's patient number (PatNum) when the gateway's `sendPatNum` setting is on. Never date of birth, chart number or other Open Dental record numbers. Cases are matched by a code that only the gateway can link back to Open Dental. Nothing on this site can reach into the office; the gateway starts every exchange.

To turn it on:

1. On the office gateway, run `node gateway/cli.js new-secret` and put the value in the gateway's `.env` as `LAB_SYNC_SECRET`.
2. Add the same value to `config.php` here: `define('OD_SYNC_SECRET', '…');`
3. In the gateway's `gateway.config.json`, add the `labSync` section with this site's address (`https://<your site>/od-sync.php`) and the first date to sync. See the gateway's `docs/lab-tracker-sync.md`.

## Updating

Edit the files and push to `main`. `config.php` and the database are never touched by a deploy.

## Backups

Use **Setup → Backup, import & export → Full backup** regularly and keep the file somewhere safe. It contains patient details and lab website passwords, so store it securely. Hostinger's own backups also cover the database.

**Moving to the new Lab Tracker (module).** Two exports feed the module's **Settings → Import**: *Full backup (.json)* for the cases' own fields, then *Photos for the new Lab Tracker (.json)* for their photos (several files of about 20 MB if there are many; each photo carries only its case id, not its file name). Delete these files once they're imported.

## License

Copyright © 2026 Ryan A. Millet. **All rights reserved.** The code is public so it can be read, but it may not be copied, changed, sold or used without written permission. See [LICENSE](LICENSE).
