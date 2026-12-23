# Station and period reporting update

Backend **1.3.0**, frontend **1.2.0**, local release dated 2026-12-20.

## What changed

The existing green-and-cream React app is extended, not replaced. Overview adds
cascading **Station → Cycle → Period** reporting: one, multiple or all stations
and cycles; daily, a user-chosen inclusive seven-day week, monthly, or all dates.
Selected filters apply to the aggregate dashboard and its cycle breakdown.
Operational workflows still require one explicit working cycle; report filters
do not select a hidden mutation target.

### Staffing

New-cycle UI defaults to **VOLUME**, a 70-shipment maximum, and rescue ratio 4.
The API also defaults an explicitly VOLUME config's omitted regularDriversPerRoute,
maxShipmentsPerDriver and maxRescueDrivers to 1, 70 and 0; explicit values win.
Omitting staffingMode remains legacy FIXED, whose existing required values must
still be provided. Rescue ratio defaults to 4 in either mode.

For each cycle and each Cairo induction date:

- Regular drivers required = `ceil(inducted shipments / maxShipmentsPerDriver)`.
- Rescue drivers required = `ceil(regular drivers required / rescueDriversPerRegularDrivers)`.
- Zero shipments require zero drivers. 267 shipments require 4 regular + 1 rescue.
- Weekly/monthly totals add each daily cycle requirement and are **driver shifts**,
  not the number of distinct people or `ceil(total weekly shipments / 70)`.
- Actual allocations and unique drivers are separate from calculated headcount.
  One assigned shift is one driver, assignment type, cycle and Cairo induction day
  touched by allocated shipments. A multi-day assignment counts on each touched
  day; unique people and completed assignments are counted separately.
  Operations chooses named drivers. The app does not silently create assignments.
- Route-level coverage uses each route's own shipment count. Two short routes may
  need one person on each route even when the combined volume lower bound is one.
  Route coverage findings do not change the overview's volume headcount.
- FIXED mode preserves its configured drivers per route and rescue pool for each
  induction day represented in the report. Multi-day totals are shifts, not a
  unique fixed pool of people.
- Rates and limits remain configurable. VOLUME permits multiple regular drivers
  on a route and enforces its shipment cap. Legacy FIXED rules remain available.

### Total wages spent · EGP

The replacement card totals recorded **DAILY** payroll in the selected period:
regular route wages + rescue fixed wages + delivered-shipment fees + attached
adjustments. DRAFT records and weekly/cycle summary rows are excluded. Adjustments
follow the original daily record's period, not their own creation timestamp.
It is recorded payroll cost, **not confirmation of a bank payment**.

The user's 800 EGP route / 8 EGP shipment example is a formula example, not a
universal rate reset. For a regular driver on one route with 60 delivered
shipments at those configured rates, base recorded wages are `800 + 60×8 = 1,280`
EGP, before rescue wages and adjustments. Undelivered inducted shipments do not
earn delivered-shipment fees. Assignment/config snapshots and approved/locked
payroll are not retroactively repriced.

Example create request: `examples/create-cycle-volume.json` uses the illustrative
800/8 rates; review all rates before using it. `examples/create-cycle.json` stays
a legacy FIXED example, preserving its earlier integration walkthrough.

## API and permissions

- `GET /api/reports/scope/operational`: Owner, Operations or Viewer with
  OPERATIONS_READ. No financial fields.
- `GET /api/reports/scope/financial`: Owner or Viewer with FINANCIAL_READ.
  No Operations/Driver access. PAYROLL_READ stays independent.
- Query: optional comma-separated `stationCodes` and `cycleIds`, inclusive
  `from=YYYY-MM-DD` and `to=YYYY-MM-DD`, all dates in Africa/Cairo. No lists means
  all allowed cycles/stations. Station and cycle filters intersect (AND). Existing
  cycle IDs outside the selected stations produce no matching rows. Unknown cycle
  IDs, bad/empty lists and invalid dates are rejected. A cycle appears when its
  own date is in the period or it has relevant in-period activity. Thus a cycle
  dated in the period may appear with zero activity.
- Explicit station/cycle lists accept at most 200 entries each. Use the All
  selection for wider reporting; an oversized explicit selection shows a report
  error rather than being silently truncated.
- Monetary results are two-decimal strings. The UI never relies on floating-point
  addition to total wages.
- Existing config creation/update adds explicit stationCode and staffing settings.
  Legacy API clients omitting staffingMode retain FIXED behavior.
- Only Owner changes financial/config rules, approves, locks or adjusts payroll.
  Driver self-service remains own-data-only; independent Viewer grants stay intact.
  Finance remains a read-only Viewer; proposals happen outside the application.

## Migration and compatibility

The additive migration adds Cycle.stationCode plus staffingMode and
rescueDriversPerRegularDrivers on CycleConfig. Existing stations are UNASSIGNED;
existing configs remain FIXED. Do not infer station codes from cycle names or
rewrite stored version/assignment/payroll snapshots. Current records use fallback
semantics for old snapshots without the new operational fields.

Station codes normalize to uppercase, with 1–32 letters/numbers/underscore/hyphen,
starting with a letter or number. An editable ACTIVE cycle can be tagged by Owner
through versioned configuration. The normal freeze applies after assignment or
route authorization and after ACTIVE status ends. Therefore frozen historical
cycles remain under UNASSIGNED, still visible in All stations. Plan an explicit,
audited historical metadata migration separately if historical remapping is needed.

Stage the additive SQL against a restored PostgreSQL backup before any production
upgrade. Never use db push/migrate reset. This delivery does not migrate a hosted
database, fix Neon P1001, connect external feeds, perform payouts or deploy.

## Known reporting limits

- Shipment status shows the current recorded outcome of shipments inducted in the
  selected window, not the timestamp of delivery. Legacy data can contain status
  strings outside the five standard buckets; those shipments remain in the
  inducted total but are not shown in a named bucket.
- The same driver can represent more than one shift across cycles or induction
  dates. Shift totals are not a distinct-person hiring list or an automatic
  assignment. Route coverage is a separate constraint.
- VOLUME enforces the configured shipment maximum per driver across the cycle,
  including multiple assignments. It does not silently reset a driver's allowance
  at midnight inside one cycle. Create separate operating cycles where a new
  allowance is intended.
- The Budget page retains its earlier network-wide, Monday-aligned weekly report.
  Use Overview's Station / Cycle / Period filters for the new chosen-start-week
  totals. Operational exceptions are attached to the included cycles; their
  creation time is not filtered by the induction window.

## Verification

Backend checks used native Node.js 22.21.1; frontend unit, build, UI and live
browser checks used native Node.js 26.15.1. Database tests used isolated local
PGlite instances. No production or hosted database was used.

| Check | Current release result |
|---|---|
| Backend regression | **200/200 tests, 10 suites passed.** Private PGlite databases; all five migrations applied. |
| Backend syntax | **75 files parse**: original 74-file run plus the subsequently added API test checked separately. |
| Prisma | Schema validation and client generation passed, version 5.22.0, dummy loopback URL for generation. |
| Frontend unit and demo behavior | **98/98 passed**, no failed or skipped tests; includes exact VOLUME claim/legacy-feed parity. |
| Playwright UI | **31/31 passed**, native Edge on a dedicated 127.0.0.1:5191 server after the final demo patch. Source/dist hashes stayed unchanged during the run. |
| Real Express + Prisma + PGlite browser lifecycle | **19/19 passed**, no failed or skipped tests: 13 full payroll/role/import flows plus 6 station/period flows. Both private loopback stacks stopped after testing. |
| Production build and artifact smoke | Final-source Vite build passed; built app passed 9 scope checks, 8 pages and 390px mobile navigation. Zero browser errors, failed requests, API calls or external requests in demo; reload clears session. |
| API documentation | OpenAPI 3.0 validation, internal references and actual operational/financial sample response contracts passed. |
| Independent review | No remaining implementation blockers. Additive migration preserves all 22 legacy tables in seeded upgrade tests. |

Backend coverage includes Cairo midnight and both DST transitions, daily-sum
requirements and assigned shifts across a shared multi-day assignment, exact
recorded money, adjustment replay, DRAFT exclusion, permission isolation, and
VOLUME limits for legacy events and Driver claims. The isolated backend copy
was independently byte-compared with all 81 source/test/script/migration files.
The four historical SQL migrations and migration lock remain byte-identical.

Historical earlier-release results in FRONTEND_UPDATE.md and VERIFICATION.md do
not certify this release. Real PostgreSQL concurrency, backup-restored staging,
external feed integration and deployment are still not tested or performed.
PGlite is single-connection and cannot establish production race safety.
The Vite production build retains the existing over-500-kB chunk warning.
Windows also prints repeated path-not-found diagnostics during embedded PGlite
initialization; these diagnostics were not fixed or suppressed. The measured
pass/fail results above come from the test runners, not those diagnostics.
