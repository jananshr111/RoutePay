# Station/volume migration independent review (2026-12-20)

Scope: `prisma/migrations/20261220000000_station_volume_staffing` only. Read-only review. No app file or old delivery was modified. No `.env` or hosted DB was used. Every database was a private in-memory PGlite instance, and the Prisma diff ran offline with a dummy `DATABASE_URL` that is never connected to.

Scripts and outputs are in `~/.aki/tmp/routepay-scope/`: `verify-fifth.js`, `verify-fifth.out.txt`, `prisma-diff.sql`.

## Method
1. **Baseline hashes.** `source-before.json` hashes for `migration_lock.toml`, the init, hardening, token_version and modular_rules `migration.sql` files, and `tests/helpers/migrations.js` all still match (SHA-256). The first four migrations are therefore byte-identical.
2. **Legacy upgrade.**
   - I built the legacy DB with the existing helpers: init, `LEGACY_SEED`, then an extra driver, assignment, delivery result and a LOCKED payroll record.
   - I applied migrations 2-4, then added an adjustment, an APPROVED payroll record, and cycles in ACTIVE, INDUCTION_COMPLETE and CLOSED states, one of them with a RouteAuthorization.
   - I took a raw `to_jsonb` snapshot of all 22 public tables (35 rows), applied the fifth migration, and snapshotted again.
3. **Offline Prisma diff.** I ran `prisma migrate diff` from the previous delivery's `schema.prisma` to the current one.

## Results (14/14 checks PASS)
- **Frozen data unchanged.** All 22 tables are row-for-row identical after the upgrade, apart from the three added columns. Payroll, adjustments, assignments, delivery results, config history, ConfigurationVersion snapshots and AuditLog are untouched. `updatedAt` did not change.
- **Defaults.** Every existing Cycle is `UNASSIGNED`. Every existing CycleConfig is `FIXED` with a rescue ratio of 4.
- **Catalog.** The migration adds exactly one trigger (`Cycle_station_freeze`), one function (`routepay_cycle_station_freeze`) and three constraints: `Cycle_stationCode_format_check`, `CycleConfig_rescue_ratio_check` and `CycleConfig_volume_multi_driver_check`. It also adds the `Cycle_stationCode_idx` index and the `StaffingMode` enum. No existing trigger, constraint or `routepay_*` function was dropped or changed (function bodies compared by md5).
- **Payroll guards.** APPROVED/LOCKED payroll updates and deletes are still rejected. Adjustments are still append-only, and the CycleConfig freeze still applies.
- **Station freeze trigger.**
  - Allowed: changing the station on a clean ACTIVE cycle.
  - Rejected: a change when the cycle has an Assignment (c1), has only a RouteAuthorization (c4), is INDUCTION_COMPLETE (c5), or is CLOSED (c2).
  - Allowed: same-value writes and other column updates, such as the name, on a frozen cycle.
  - The status guard still works.
- **stationCode check.** Rejected: empty, lowercase, leading space, leading `-`, internal space, 33 characters, trailing newline, non-ASCII, and NULL. Accepted: 1 character, 32 characters, `DAI4`, and `0A-_`.
- **CycleConfig constraints.**
  - A new config defaults to FIXED, 4, and `multiDriverPerRoute` false.
  - Rescue ratios of 0 and -1 are rejected.
  - VOLUME is rejected unless `multiDriverPerRoute` is true. Turning `multiDriverPerRoute` off for a VOLUME config is also rejected. An invalid enum value is rejected.
  - A legacy config on a frozen cycle cannot be flipped to VOLUME, because the existing freeze trigger blocks it.
- **Atomicity and fresh install.** Re-running the migration fails with "already exists" and leaves no partial state. A fresh DB with all 5 migrations applies cleanly.
- **Prisma match.** Offline `prisma migrate diff` (Prisma 5.22) produced exactly: the enum, `CycleConfig.staffingMode` (FIXED default), `CycleConfig.rescueDriversPerRegularDrivers` (4 default), `Cycle.stationCode` (`'UNASSIGNED'` default), and `Cycle_stationCode_idx`. This is identical to the migration's columns, defaults and index. The CHECK constraints and trigger are hand-written. Prisma cannot represent them, so they are expected extras. Run `prisma migrate diff` against a staging DB later to confirm no drift.

## Risks / notes
1. **Dedicated test added (resolved).** `tests/station-migration.test.js` has 8 tests covering raw before/after preservation, defaults, new-object inventory, guards, station freeze, format check, config constraints and atomic rerun/fresh install. Run under native Node 22.21.1 with `NODE_OPTIONS=--experimental-vm-modules node.exe node_modules/jest/bin/jest.js`, together with `migration.test.js` and `modular-migration.test.js`: 3 suites, 36/36 tests passed (log: `~/.aki/tmp/routepay-scope/station-test.log`). Note: plain `node` on PATH resolved to Bun, where PGlite fails, so use the native `node.exe` path.
2. **Published ConfigurationVersion snapshots predate the new fields.** They are immutable and lack `staffingMode`. `staffingRequirements.modeOf` defaults a missing value to FIXED (`src/domain/staffingRequirements.js:8`), which is correct. Any reader of old snapshots must keep that fallback.
3. **UNASSIGNED passes the format check.** Legacy cycles show as one station in reports. Users must assign stations via the UI/API. The trigger only allows this while the cycle is ACTIVE with no routes authorized or assigned, so most legacy cycles can never be assigned a real station.
4. **Station freeze only covers UPDATE OF "stationCode".** There is no protection against `status` and station changing in the same statement, but the OLD status is checked, so that case is fine. It is a race-free row-level check only within a single transaction. I did not test and do not claim production concurrency behaviour: an authorization inserted concurrently with a station update could slip past the `EXISTS` check under READ COMMITTED.
5. **The trigger checks the application's own rule set.** It needs `routepay_reject` from the hardening migration and runs on PGlite, not real PostgreSQL. Run the migration on a backup or staging PostgreSQL before production, as the file header says.
6. **Backend agent coordination.** I did not receive a reply from the backend agent. The review covered the files as they stood on disk at review time.

## Correction (2026-12-20, after backend revision)
- The installed `tests/station-migration.test.js` has **7** `it` declarations, not the 8 stated in the risk-1 update above. The backend revised the file after my original version, which had 8. My targeted 36/36 run (3 suites) used my original file and is superseded for that suite. I did not rerun it, and I only counted the current declarations and read the log.
- Latest backend full runner log (`~/.aki/tmp/rp-logs/full-backend.log`, 200/200 passed): migration/domain unit group 6 suites / 106 tests, including `station-migration.test.js` (PASS, 9.6 s), then API groups of 10, 52, 18 and 14 tests. Their sum is 200.
- The current 7 tests are: row preservation, one new trigger and function with existing guards unchanged, payroll/adjustment/config guards, station changes only on clean ACTIVE cycles, normalized station codes, rescue ratio plus VOLUME multi-driver rule, and atomic re-run plus fresh DB. I did not review the revised test bodies line by line.
- Blockers: none found. The report's own migration-SQL findings (14/14 isolated checks via `verify-fifth.js`, prisma diff) are unchanged.
