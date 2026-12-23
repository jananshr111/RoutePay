# Implementation plan and status

Test results are recorded separately in `docs/VERIFICATION.md`. This file does
not claim any result that is not recorded there.

## Done (in `src/` and `prisma/`)

| Area | Delivered |
|---|---|
| Roles | Exactly `OWNER`, `OPERATIONS`, `DRIVER`, `VIEWER`. VIEWER grants `OPERATIONS_READ`, `PAYROLL_READ`, `FINANCIAL_READ`, `CONFIG_READ`, `AUDIT_READ`. Tokens carry `sub` + `ver`; role, grants, driver link and `tokenVersion` are re-read per request. |
| Owner authority | Only the Owner manages users, grants, drivers, credentials, import approvals and cycle config, and approves, locks and adjusts payroll. Finance is a VIEWER (`FINANCIAL_READ` + `PAYROLL_READ`) and proposes outside the app. |
| Rules engine | `domain/rulesEngine.js`: config validation, version snapshot envelope, assignment policy (`SINGLE_REGULAR_DRIVER`, `ROUTE_DRIVER_LIMIT`, `DRIVER_ROUTE_LIMIT`), staffing report, payroll math. |
| Config versions | Draft/publish (`/api/config/cycles/:cycleId/versions`), immutable published versions, freezing once assignments or route authorizations exist, effective-time checks. |
| Driver module | Route authorizations (Operations), driver claims, batched results, finalize + DAILY payroll, own history and earnings. |
| Integrations module | Owner-managed hashed API keys with scopes, cycle allow-list, expiry, revocation and per-key rate limit; accepted only on the three event routes. |
| Imports | `importWorkflowService` (approval check, approved run, upload cleanup), `importService` (parse/validate, apply via event services), `importRepository`. |
| Legacy feeds | Station and On-Road payloads unchanged; new 409 cases (config not effective, conflicting route authorization, route/driver limits). |
| Migration | `20261206000000_modular_rules`: additive, atomic; ADMIN→OPERATIONS, FINANCE→VIEWER(FINANCIAL_READ, PAYROLL_READ), STATION_MANAGER→VIEWER(OPERATIONS_READ); clears legacy approval flags; bumps every `tokenVersion`; baseline config versions with `legacyBaseline: true`. |
| Docs | README, `docs/API.md`, `docs/openapi.json` (67 operations, validated), `docs/REFACTOR_SUMMARY.md`, `examples/`. |

- Completed regression checks: **157 tests / 7 suites passed**. See `docs/VERIFICATION.md`.

## Frontend follow-up

Frontend v1.1.0 implements the four-role workspace. Current local verification
and production-hosting limits are recorded in `FRONTEND_UPDATE.md`.

## Remaining work (not done)

1. Real PostgreSQL and Neon runs, including concurrent `SERIALIZABLE` races.
   Nothing has been run against Neon, and no Neon resource was changed.
2. Staging upgrade rehearsal of the migration on a copy of real data.
3. Real Station / On-Road credentials and adapters (RoutePay only receives
   pushed events today).
4. Deployment (none exists).
5. Optional: allow re-issuing a revoked route authorization for the same
   cycle/route/driver/type (currently refused with 409).
6. Future `prisma migrate dev` runs must not drop the custom DB integrity
   objects (triggers/guards) added by the migrations.

Out of scope by decision: an in-app Finance proposal/approval workflow.
