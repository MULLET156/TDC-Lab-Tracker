<p><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MULLET156/TDC-Office-Plan/main/brand/suite/logo-horizontal-dark.svg"><img src="https://raw.githubusercontent.com/MULLET156/TDC-Office-Plan/main/brand/suite/logo-horizontal.svg" alt="Dental Office Suite" height="56"></picture></p>

# Lab Tracker

> **Installing the whole suite for a practice?** Use the one install guide: [TDC-Office-Installer INSTALL.md](https://github.com/MULLET156/TDC-Office-Installer/blob/main/INSTALL.md). This README is for running and developing the Lab Tracker on its own.

Lab cases for the office, inside the Dental Dashboard with one login: every lab case comes straight from Open Dental (through the gateway), with the tracker's own checklist, notes, photos, labels and lab slips on top. It replaces the old Lab Tracker website on Hostinger (kept in [`hostinger/`](hostinger/README.md) until the switch; staff use it until then).

- Module id `lab`, port `3105`, image `ghcr.io/mullet156/lab-tracker`.
- Node.js 20+ built-ins only. Open Dental only through the gateway, with this module's own key (`lab` preset), using the shared `vendor/opendental-core`.
- Follows [CONTRACT.md](https://github.com/MULLET156/TDC-Office-Plan/blob/main/CONTRACT.md) and [DESIGN.md](https://github.com/MULLET156/TDC-Office-Plan/blob/main/DESIGN.md).

## What it does (0.24.0)

0.24.0: **case types switch on and off** in Settings → Case types (one at a time, or a whole group). An off type isn't offered for new cases or in Case details; cases that already have it keep it.


It works like the Hostinger app (0.23.0): the same board groups, one checklist per case that saves when you tick it, and the case page in the same order.


- **Cases made here (in-house)** work like the Hostinger app's: no "sent", their case type's steps are the progress, the date is "Ready by", and they're ready when every step is done (then **Mark it ready in Open Dental** records sent, received and checked at once, with the seat appointment's note). Which Open Dental labs are made here is set in **Settings → Labs made here** (at first: any lab named In-House, CEREC or starting with TDC). Cases made here that were received in Open Dental and made before a cut-off date (1 Oct 2026, changeable in Settings → Clean up) count as delivered.
- **Status tiles** as in the Hostinger app: Active (being made here) · Sent out · Overdue (with the 911 count) · Ready to deliver · On hold. Tapping one filters the list; on phones they are the bottom tab bar.
- **Cases:** every lab case in Open Dental that isn't delivered, grouped as in the Hostinger app: 911 (not finished, patient in within 2 days), Needs new delivery date, Overdue, Ready to deliver, Next 7 days, Later, No due date; rush cases first. A case leaves the board when its delivery (seat) appointment is set Complete in Open Dental, or when you mark it delivered. Each row: case type, teeth, lab, where an outside case is (Not sent · Sent · At lab · Back), Rush, Tight, "Next: … · Last: …", the due and delivery dates and "2/5 steps". **Search as you type**, a lab filter, and **Group by** Due date · Case type · Lab (remembered on the device).
- **Case page,** in the Hostinger app's order: the delivery appointment (with 911, Needs new delivery date or Tight), **Mark delivered · Put on hold · Cancel case**, then **Steps**: one checklist with a progress bar that saves when you tick a box. Cases made here have their case type's steps; when the last one is ticked it asks to mark the case ready in Open Dental (sent, received and checked at once, plus the delivery appointment's note). Outside labs have the Hostinger app's list: Rx & scans sent, **Shipped / uploaded**, Lab confirmed received, **Back in office**, **Checked & ready to deliver**. The three in bold are kept in Open Dental: ticking one asks to confirm, saves it with the office time and reads it back (ticking a later one records the missing ones before it). "Add a check" adds a step to one case. Then Print label, Lab slip (PDF), New case for this patient, Linked cases, the lab (phone, instructions from Open Dental), Lab communication, Case details (saved when you leave a field), History and Photos.
- **Dashboard tiles:** Due back this week, Late, Received not checked.
- **New case:** find the patient, choose who makes it (in-house first) and the doctor, the due date, the seat appointment (one of the patient's scheduled ones) and the lab instructions, plus the case type, teeth and Rush. After a confirm step the case is made **in Open Dental** (so it shows there and on the Daysheet) and read back; the tracker's fields are saved here.
- **The tracker's own fields** on each case, kept in the module (not Open Dental): case type, teeth, shade, material and the type's other details, rush, on hold, remake, lab case #, tracking #, notes, lab messages and history. In-house cases get their case type's steps as a checklist (who checked each step and when); outside labs get the steps Open Dental doesn't keep. Each row on the board shows the case type, teeth, lab, Rush / Remake / On hold, "Next: … · Last: …", and the checklist progress ("2/6 steps").
- **Settings → Import from the Hostinger app** (owners and admins): choose the Hostinger app's *Full backup (.json)*. Each tracker case is matched to its Open Dental lab case: cases the old Open Dental sync made are looked up by their key through the gateway (when the gateway has `LAB_SYNC_SECRET`), the rest by patient number, lab and dates. You see the matches, the open cases with no match and what stays behind **before** anything is saved; then **Import** copies the tracker's own fields and the office's case types, steps and lists. Names, chart numbers, birth dates and lab website logins are not copied. Delete the backup file from your computer afterwards: it has patient names and the labs' website passwords.
- **Settings** (owners and admins): edit the case types (name, group, steps, details asked for), add or remove one, the outside-lab steps, materials, shades and the default doctor for New case. Each list can go back to the standard one.
- **Photos** on each case: add (JPEG, PNG or WebP, up to 12 MB, 30 per case), view, delete (asks first). They're kept in `data/photos/` on the office server, never on Hostinger.
- **Photos from the Hostinger app:** after the cases, Settings → Photos from the Hostinger app takes the Hostinger app's *Photos for the new Lab Tracker (.json)* files (about 20 MB each) and puts each photo on its imported case. Importing a file twice adds nothing.
- **Case label** for the box or bin, as in the Hostinger app: the same label printers and sizes (DYMO, Brother, Zebra / Rollo, remembered on the device), with a QR code that opens the case. `public/qr.js` is the Dashboard's QR maker, for the browser.
- **Cancel this case** (asks first, with an optional reason): Open Dental never deletes lab cases, so "CANCELLED – <reason> (date, who)" goes at the top of its instructions in Open Dental, read back, and the case leaves the board. A case whose instructions already start with CANCELLED (cancelled in Open Dental itself) shows as cancelled and is off the board too.
- **Mark delivered** (or **Already delivered** on an older open case) takes it off the board now, for a case with no seat appointment to complete; **Put it back on the board** undoes it. **Settings → Clean up** finds every case made more than 3, 6 or 12 months ago that is still on the board and marks them delivered at once, after showing the list. None of this changes Open Dental. Delivered cases from the Hostinger app come over delivered.
- **Labs page:** every lab in Open Dental with its phone, fax, email and address, its turnarounds, how it did in the last 12 months (cases back, average and longest days, late returns), and its open cases. Contacts are kept in Open Dental (Lists → Laboratories); the labs' website logins stay behind on Hostinger.
- **Linked cases**, as in the Hostinger app: link a case to another of the same patient's lab cases (a crown and its abutment, upper and lower), both ways, with a Linked chip on the board. The import brings links over when both cases matched.
- **Lab slip (PDF)** on every case, the same slip as the Hostinger app (US Letter, built with built-ins): patient and Pt #, case type, teeth, lab, details, dates, doctor, lab case #, tracking #, rush, remake, instructions, notes and the steps. The office name at the top is set in Settings. No birth date.

## Try it on a Windows laptop with the demo Open Dental

1. In **opendental-claude**, double-click `start-demo.cmd` (or `npm run demo`). It starts the demo Open Dental and the gateway, and prints test keys. Note the `lab` one.
2. In the Dashboard: **Settings → Modules → Add a module**: id `lab`, address `http://127.0.0.1:3105`. Copy the secret it shows.
3. In this folder, copy `.env.example` to `.env`. Paste the secret after `MODULE_SECRET=` and the lab test key after `GATEWAY_KEY=`.
4. Double-click `start.cmd`, then open the Lab Tracker in the Dashboard.

Before every merge: `npm test` here, and from the Dashboard folder `node scripts\check-module.js http://127.0.0.1:3105 --env <path to this .env>`.

## In the office (TrueNAS)

It comes with the one-file install (`tdc-office.yaml`, see TDC-Office-Installer's INSTALL.md) as the part `lab`, added switched off: turn it on in **Dashboard → Settings → Modules**. Keys come from **Dashboard → Settings → Modules**; nobody edits a file. `truenas/compose.yaml` runs it on its own. It updates itself at night from this repo's releases.

## Open Dental check

The module asks the gateway whether it reaches the demo or a real Open Dental (CONTRACT §1): every 5 seconds for the first 2 minutes after it starts or after a failed check, then every 5 minutes. When the whole suite restarts at once, patient pages work within seconds of the gateway coming up, and a failure is logged only once it has lasted 2 minutes.

## What it stores

Nothing from Open Dental is written to disk: lab cases are asked for when a page needs them and kept in memory for a minute. The tracker's own fields are in one file, `data/lab.json` (`/config/data/lab.json` on TrueNAS), keyed by Open Dental's LabCaseNum: case type, teeth, details, checklist with staff names, notes, lab messages and history. No patient names or other patient details are copied there. Photos are in `data/photos/<case number>/`. Each save keeps the previous copy as `lab.json.bak`; the office's TrueNAS snapshots back up the folder.

## The old Hostinger app

The PHP app in [`hostinger/`](hostinger/README.md) is the Lab Tracker staff use today. Hostinger publishes only the `hostinger` branch, which a workflow (`.github/workflows/hostinger-deploy.yml`) keeps in step with that folder on every merge, so the module never reaches the website. After the switch it gets two exports for the module's Import and is then retired.

## License

Private to Toledo Dental Care.
