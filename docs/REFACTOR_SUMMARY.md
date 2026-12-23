# Modular refactor summary

RoutePay backend moved from five legacy staff roles to a four-role modular
monolith. Existing Station and On-Road integrations keep their payloads.
The original backend refactor did not change the frontend. The subsequent
frontend v1.1.0 update is described in `FRONTEND_UPDATE.md`.

## Roles

| Before | After (migration `20261206000000_modular_rules`) |
|---|---|
| `OWNER` | `OWNER` (unchanged) |
| `ADMIN` | `OPERATIONS` |
| `OPERATIONS` | `OPERATIONS` |
| `FINANCE` | `VIEWER` + `FINANCIAL_READ`, `PAYROLL_READ` |
| `STATION_MANAGER` | `VIEWER` + `OPERATIONS_READ` |
| (none) | `DRIVER`, linked to one active Driver |

The migration is additive and runs in one transaction. It keeps the old value
in `legacyRole`, audits each `ADMIN`, `FINANCE` and `STATION_MANAGER` role
conversion with `LEGACY_ROLE_MIGRATED`, sets every
`canApprovePayroll` to false and increments every `tokenVersion`, so all users
must log in again.

## Behaviour changes

- Only the Owner makes financial changes and approves, locks and adjusts
  payroll. Finance proposes rates and budgets outside RoutePay; there is no
  in-app proposal workflow.
- Operations runs operations (events, uploads, induction, staffing, route
  authorizations, payroll calculate/roll-up/submit) and never sees money.
- VIEWER is read-only and grant-based. `PAYROLL_READ` shows payroll amounts by
  design. Financial audit entries need both `PAYROLL_READ` and `FINANCIAL_READ`.
- DRIVER sees only its own routes, claims, results, history and pay.
- Config changes go through versions (draft/publish); published versions are
  immutable, and config freezes once assignments or authorizations exist.
- Event routes accept a scoped, hashed API key (`x-api-key`) or an
  OWNER/OPERATIONS JWT. Uploads and completing induction are JWT-only;
  completing induction is now audited.
- Legacy assignment feed: new `409` responses when the config is not yet
  effective, when the driver already holds a route authorization for the same
  cycle/route/type, and for `ROUTE_DRIVER_LIMIT` / `DRIVER_ROUTE_LIMIT`.

## New modules and code

- `src/domain/rulesEngine.js`, `src/domain/permissions.js`
- `src/modules/driver/` (route authorizations, claims, results, earnings)
- `src/modules/integrations/` (API credentials)
- `src/middleware/integrationAuth.js`
- `src/services/importWorkflowService.js`, `src/repositories/importRepository.js`

## Database changes

- New tables: `ViewerPermission`, `ConfigurationVersion`, `IntegrationCredential`,
  `RouteAuthorization` and `CyclePayrollSummary`.
- `User` gains a unique driver link and retained legacy role; the role enum
  becomes `OWNER`, `OPERATIONS`, `DRIVER`, `VIEWER`.
- `CycleConfig` gains effective-time and configurable route/driver capacity
  fields. `Assignment` gains claim mode and a route-authorization link;
  `DeliveryResult` gains the occurrence timestamp. Audit rows can identify a
  machine credential separately from a human user.
- The new migration adds database checks, ownership foreign keys and immutable
  record guards. Historical migrations, approved payroll and assignment
  snapshots are preserved, not recalculated. Test results and real-database
  limitations are recorded in `docs/VERIFICATION.md`.

The exact modified/new/moved file list is in `docs/CHANGE_INVENTORY.md`.

## New API surface

- `/api/integrations/credentials` (create, list, revoke)
- `/api/config/cycles/:cycleId/versions` (list, draft) and `/versions/:version/publish`
- `/api/assignments/route-authorizations` (create, list, revoke)
- `/api/driver/*` (routes, shipments, claims, assignments, results, history, earnings)
- `/api/payroll/cycles/:cycleId/summaries`

Details: `docs/API.md` and `docs/openapi.json`.

## Known gaps

- Jest results: see `docs/VERIFICATION.md`.
- Not tested on real PostgreSQL/Neon or under concurrent load; no staging
  upgrade rehearsal on real data.
- No real Station/On-Road adapters or credentials; no deployment.
- A revoked route authorization can't be re-issued for the same
  cycle/route/driver/type.
- Raw Decimal fields may serialize unpadded (`"260"`); calculated totals are
  2-decimal strings.
- Frontend local verification and remaining limits: see `FRONTEND_UPDATE.md`.
