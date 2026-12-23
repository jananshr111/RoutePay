# Verification and remaining staging work

Historical backend checkpoint: 2026-12-06. The subsequent frontend update and
current local test results are recorded in `FRONTEND_UPDATE.md`. No Neon database was connected to or changed, and no deployment was performed.

For the current station/period release, use `STATION_PERIOD_UPDATE.md`. All
numbers below refer to earlier checkpoints unless explicitly stated otherwise.

## Completed checks

- Native Node.js v22.21.1 syntax check: 66 backend JavaScript files passed at this checkpoint.
- Prisma 5.22 schema validation passed.
- The complete Express application loaded successfully with dummy local configuration.
- Independent end-to-end Supertest run using the real Prisma client and a fresh, in-memory PGlite database over a loopback PostgreSQL socket passed. It applied all four SQL migrations, created a cycle/config and linked Driver, and exercised:
  - Finance Viewer read-only access: financial config writes and payroll approval denied.
  - Audit-only Viewer: configuration audit before/after/reason redacted.
  - Scoped machine API key: induction, idempotent replay, wrong-scope rejection, revocation and immediate authentication rejection.
  - Operations route authorization, driver shipment claims, append order preservation and replay.
  - Partial delivery results and final returned result (UNDELIVERED alias), automatic DAILY payroll, own earnings of 260 EGP and rejection of generic payroll access for Driver.
  - Owner submit-for-review, approval and lock; Finance Viewer read of the locked payroll.
- Independent migration review on seeded legacy PGlite data verified existing Assignment snapshots, allocations and all PayrollRecord columns preserved, correct role migration, append-only delivery outcomes, authorization ownership constraints, and approved/locked payroll protection.
- Offline schema comparison found every Prisma-expected column, default, enum, index and foreign key in the four migrations. Extra hand-written integrity objects are intentional.
- All 31 frontend/historical-migration files in the saved baseline matched their original SHA-256 hashes; ZIP CRC comparison also matched. This describes the original backend checkpoint only; the frontend has since been updated separately.

## Automated Jest regression suite

**PASS: 157 tests across 7 suites; no failed or skipped tests.**

Executed with native Node.js v22.21.1 using `node scripts/test-local.js`
(the same entry point as `npm test`) on 2026-12-06. The runner started fresh
private PGlite databases, applied all four migrations, used the real Prisma
client and Supertest, and finished with `all test runs passed`.

| Run | Suites passed | Tests passed |
|---|---:|---:|
| Domain, money and migration suites | 4 | 77 |
| Driver claims, results and integration credentials | 1 | 10 |
| Existing integration regression suite, updated for the four-role policy | 1 | 52 |
| Role access, config versions and audit redaction | 1 | 18 |
| **Total** | **7** | **157** |

Coverage includes legacy-data migration preservation, immutable payroll and
configuration, Decimal calculations, operational staffing limits, idempotent
Station/On-Road events, approved CSV/XLSX imports, Owner-only financial writes,
Viewer redaction, driver ownership and automatic payroll/summary workflows.

The Windows host printed repeated `The system cannot find the path specified.`
messages and Node printed its experimental VM-module warning. All suites still
passed. The Windows diagnostics occurred during embedded-database
initialization; they were not fixed or suppressed.

## Not tested or deployed

- Real PostgreSQL/Neon migration deployment and Prisma migration bookkeeping.
- Concurrent requests across multiple real PostgreSQL connections, including SERIALIZABLE retries and competing shipment claims.
- A real Station or On-Road producer. RoutePay exposes inbound APIs; no external producer adapter or production credentials are supplied.
- Production hosting, TLS, centralized rate limiting, backup recovery or monitoring.
- At the original backend checkpoint, frontend integration was out of scope.
  See `FRONTEND_UPDATE.md` for the subsequent frontend verification.

## Before production

1. Install the exported package with native Node.js and npm ci. Set your own DATABASE_URL and random JWT_SECRET in .env, then generate the Prisma client.
2. Run npm run check and npm test. The default test runner ignores cloud database variables and starts private embedded databases.
3. Restore a backup into an isolated staging PostgreSQL database. Run prisma migrate status, then npm run prisma:deploy there. Never run prisma migrate reset or db push to upgrade existing data.
4. Confirm the legacy-role mapping, Viewer grants, preserved payroll/snapshots and forced re-login. Do not recreate the Owner when upgrading an existing database.
5. Test parallel claims and payroll workflow against real PostgreSQL. Recheck integration scopes, cycle allow-lists and expiry.
6. Only after staging passes, arrange a separate production migration/deployment. Review any future prisma migrate dev-generated SQL: do not drop the custom partial indexes, composite foreign keys, triggers or CHECK constraints.

## Export integrity

The backend-only ZIP excludes the frontend, node_modules, real environment files, Neon CLI state and temporary files. FILE_SHA256.json records checksums for the exported files; it is not a digital signature. The final ZIP is independently re-read and checked against its source folder before delivery.
