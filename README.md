# RoutePay operations and payroll

Last Mile route staffing and driver payroll as an Express REST API, built as a
modular monolith on PostgreSQL through Prisma.

- Node.js 22 LTS recommended. `package.json` allows `>=20`. CommonJS, Express 4.
- PostgreSQL through Prisma 5.22 (`@prisma/client` and `prisma` pinned).
- JWT (HS256) for people, hashed `x-api-key` credentials for machine feeds, and
  bcrypt for passwords.

This README works for the full workspace and for a backend-only export. Paths
under `frontend/` exist only in the full workspace.

- Endpoint reference: [`docs/API.md`](docs/API.md)
- OpenAPI 3.0.3 spec (JSON only, no Swagger UI): [`docs/openapi.json`](docs/openapi.json)
- What changed in the modular refactor: [`docs/REFACTOR_SUMMARY.md`](docs/REFACTOR_SUMMARY.md)
- Plan and status: [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md)
- Verification and staging checklist: [`docs/VERIFICATION.md`](docs/VERIFICATION.md)
- Current release file inventory: [`docs/STATION_CHANGE_INVENTORY.md`](docs/STATION_CHANGE_INVENTORY.md)
- Historical backend refactor inventory: [`docs/CHANGE_INVENTORY.md`](docs/CHANGE_INVENTORY.md)
- Request examples and import templates: [`examples/`](examples/)

## Station and period release (backend 1.3.0 / frontend 1.2.0)

The current source includes an additive station/staffing migration and scoped
daily/weekly/monthly reporting. See [`docs/STATION_PERIOD_UPDATE.md`](docs/STATION_PERIOD_UPDATE.md)
for semantics, new endpoints, historical compatibility and this release's checks.
Use [`START_HERE.md`](START_HERE.md) for setup. The earlier full-stack and
backend-only delivered folders/ZIPs remain unchanged. This update has not been
applied to any hosted database or deployed.

## Earlier checkpoint status (not this release's test results)

| Area | Status |
|---|---|
| Modular backend (four roles, versioned rules, route authorizations, driver claims, machine credentials) | Implemented in `src/`. |
| `npm run check`, Prisma schema validation, app import, smoke | **PASS** (lead/reviewer runs). An independent offline diff of the schema against the four migrations matched the expected columns, defaults, enums, indexes and FKs. |
| Migration `20261206000000_modular_rules` | All four migrations applied to an empty PGlite database. Upgrading a database that already holds data has **not** been tested on real PostgreSQL. |
| End-to-end flow (Prisma over a local socket) | **PASS**: cycle/config, Finance read-only, audit redaction, scoped API key ingest/replay/revoke, driver append claims and partial/final results with own pay (260), Owner approve/lock. |
| Jest suites (`npm run test:local`) | **PASS: 157 tests / 7 suites**, native Node.js with isolated PGlite. See `docs/VERIFICATION.md` for counts, coverage and warnings. |
| Real PostgreSQL / Neon, concurrent `SERIALIZABLE` races | **Not tested.** No Neon database was created, changed or connected to. |
| Real Station / On-Road credentials and adapters | **Not built.** RoutePay only receives pushed events. |
| Deployment | **None.** |
| Frontend v1.1.0 | Updated React workspace for backend v1.2.0. See `frontend/README.md` and `docs/FRONTEND_UPDATE.md`. |

### Frontend included in this full-stack delivery

The existing React frontend has been updated for `OWNER`, `OPERATIONS`,
`DRIVER` and scoped `VIEWER` accounts. It includes driver self-service,
route authorizations, versioned rules, Viewer grants and integration-key
management. The API remains the authority for every permission and calculation.

- Start here: [`frontend/README.md`](frontend/README.md).
- Local Windows setup: [`START_HERE.md`](START_HERE.md).
- Current release changes, verification results and limitations:
  [`docs/STATION_PERIOD_UPDATE.md`](docs/STATION_PERIOD_UPDATE.md).
- Historical frontend v1.1.0 notes:
  [`docs/FRONTEND_UPDATE.md`](docs/FRONTEND_UPDATE.md).
- The separately delivered `RoutePay-Backend-Updated` folder and ZIP remain
  unchanged and do not include this frontend.

## Architecture

There is one deployable Node process and one PostgreSQL database. Modules
are separated by folder and dependency direction, not by network calls.

```
src/
  app.js, server.js           Express wiring, health checks, rate limits, graceful shutdown
  domain/
    permissions.js            Roles, VIEWER permissions, financial-field stripping (pure)
    rulesEngine.js            Config validation, version snapshots, assignment policy,
                              staffing report, Decimal money and payroll math (pure, no DB/HTTP)
  middleware/
    auth.js                   JWT authentication, authorize(), authorizeRead(), Owner-only payroll approval
    integrationAuth.js        x-api-key OR JWT for event routes; per-credential rate limit; response stripping
    upload.js, errorHandler.js
  modules/
    driver/                   Route authorizations (Operations) + driver self-service (claims, results, earnings)
    integrations/             Owner-managed machine credentials (scopes, cycle allow-list, expiry, revocation)
  routes/ controllers/ services/ repositories/
                              Existing feature areas: auth/users, config, station, on-road,
                              staffing, payroll, management/reports, imports
    services/importService.js          CSV/XLSX parsing and row validation; runs rows through the JSON event services
    services/importWorkflowService.js  Import approval check (kind, unexpired, unrevoked, active Owner), approved run, upload cleanup
    repositories/importRepository.js   Import-approval lookup and approval audit writes
  utils/                      Validation, Cairo dates, transactions, audit actor, event hashing
```

| Module | Responsibility | Depends on |
|---|---|---|
| `domain/rulesEngine` | Every config, staffing, assignment-policy and payroll calculation rule. Builds the `ConfigurationVersion.snapshot` envelope. | Prisma `Decimal` only |
| `domain/permissions` | The four roles, the five VIEWER permissions, and the stripping of financial keys from responses | none |
| `middleware/auth` | Authenticates each request against the DB (role, active status, `tokenVersion`, driver link) | `domain/permissions`, user repository |
| `middleware/integrationAuth` | Event routes accept an API key with the right scope, or an OWNER/OPERATIONS JWT | `middleware/auth`, `modules/integrations` |
| `services/ownerConfigService` | Cycle creation, legacy PATCH, draft and publish of config versions, history | `rulesEngine`, config repository |
| `services/stationIntegrationService`, `onRoadIntegrationService` | Inbound induct, assignment and return events, kept compatible with existing feeds | `rulesEngine`, `driver` policy, payroll engine |
| `services/routePlanningStaffingEngine` | Staffing evaluation and operational exceptions | `rulesEngine` |
| `services/payrollCalculationEngine` | DAILY payroll records, the review/approve/lock workflow, adjustments, weekly and cycle summaries | `rulesEngine`, payroll repository |
| `services/importWorkflowService`, `importService` | Approval-gated CSV/XLSX uploads: approval check, parse/validate, apply via event services | import repository, station/on-road services |
| `services/managementService`, `reportingService` | Drivers, cycle reads, close, import approvals, audit-log redaction, reports | `rulesEngine`, `permissions` |
| `modules/driver` | Operations grants drivers access to routes. Drivers claim individual shipments, report results and see their own pay. | `rulesEngine`, payroll and staffing engines |
| `modules/integrations` | Creates, lists and revokes API keys. Resolves a key to its scopes. | Prisma |

Routes call controllers. Controllers call services or module services.
Services call repositories and the pure `domain` layer. `domain` never
imports Express or Prisma clients, so the same rules run for the legacy
On-Road feed and for driver claims.

### Workflow

1. **Owner** creates a cycle with its operational and financial
   configuration (`POST /api/config/cycles`). This publishes version 1. Finance
   proposes rates and budgets outside RoutePay, and the Owner enters them.
2. **Owner** can change the config before anything is assigned. Changes go
   through `POST .../versions` (draft) and then `POST .../versions/:version/publish`,
   or through the one-step legacy `PATCH`. Published versions are immutable.
3. **Station feed** sends induct events (API key with `STATION_INDUCT`, or an
   OWNER/OPERATIONS user). Operations then completes induction.
4. Assignments come in one of two ways:
   - **Legacy On-Road feed.** It posts assignment and final return events,
     unchanged.
   - **Route authorization.** **Operations** authorizes a driver for a route.
     The **driver** claims shipments and reports results. Reporting the last
     result finalizes the assignment and calculates payroll.
5. Payroll records are DAILY and `CALCULATED` on return. **Operations** (or
   Owner) can trigger calculation and submit records for review, without seeing
   amounts. Only the **Owner** approves, locks and adjusts payroll.
6. **Owner** closes the cycle. VIEWERs read whatever their grants allow.
   DRIVERs see only their own data.

## Roles

There are exactly four roles: `OWNER`, `OPERATIONS`, `DRIVER`, `VIEWER`.

| Role | Can do |
|---|---|
| `OWNER` | Exactly one, created only by `npm run create-owner`. Manages users, VIEWER grants, drivers, cycle config and versions, import approvals, integration credentials, cycle close. **Only role that makes financial changes (rates, budgets, config versions) and approves, locks or adjusts payroll.** Sees all money. |
| `OPERATIONS` | Station and On-Road event ingestion and uploads, completing induction, staffing evaluation, resolving exceptions, route authorizations, triggering payroll calculation, weekly roll-up and submit-for-review. Operational reads. Payroll responses are stripped of money, and Operations never sees rates, budgets or pay. |
| `DRIVER` | Must be linked to an active Driver. Can use only `/api/driver/*`: own routes, claims, results, history and earnings (sees **own** pay only). |
| `VIEWER` | Read-only (`GET`/`HEAD`). Reads only what the Owner grants: `OPERATIONS_READ`, `PAYROLL_READ`, `FINANCIAL_READ`, `CONFIG_READ`, `AUDIT_READ`. With `PAYROLL_READ` or `FINANCIAL_READ` a VIEWER sees money, but can never change it. |

**Finance** is a `VIEWER` with `FINANCIAL_READ` and `PAYROLL_READ`. Finance
proposes rates and budgets outside RoutePay; there is no in-app proposal
workflow. The Owner enters them and is the only one who makes financial
changes or approves, locks and adjusts payroll. Operations may submit records
for review but sees no amounts. Finance reads money only through its grants. To also read cycle config
(financial fields included), the Owner must grant `CONFIG_READ` as well.

The JWT carries only the user id and `ver`. Role, active status, driver link,
grants and `tokenVersion` are re-read from the database on every request.
Changing role, active status, driver link, grants or password increments
`tokenVersion`, which revokes existing tokens.

## Setup

Run from the backend folder: `routepay/` in the workspace, or the root of a
backend-only export.

```bash
node --version           # v22.x recommended (>=20 required)
npm ci                   # exact tree from package-lock.json (bun.lock is not used by npm)

cp .env.example .env     # then set DATABASE_URL and JWT_SECRET
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"   # paste as JWT_SECRET

npm run prisma:generate  # same as `npm run build`
npm run check            # syntax check of src/, scripts/, tests/
npm run test:local       # Jest suites on embedded in-memory PGlite (same as `npm test`)
```

Use `.env`. The server and `npm run create-owner` also load `.env.local`
(which wins if present), but the **Prisma CLI reads only `.env`**. If you keep
`DATABASE_URL` in `.env.local`, export it in the shell before any `npx prisma`
/ `npm run prisma:*` command (for example `export DATABASE_URL=...`).

Variables:

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string. For a Neon pooled host (`-pooler`), append `sslmode=require&pgbouncer=true&connection_limit=1`. |
| `JWT_SECRET` | yes | Random value of at least 32 bytes. Startup fails on a short or placeholder value. |
| `JWT_EXPIRES_IN` | no | Default `12h`. |
| `HOST` / `PORT` | no | Default `127.0.0.1:3000`. |
| `CORS_ORIGINS` | no | Comma-separated origins. Unset means CORS is disabled. |
| `INTEGRATION_RATE_LIMIT_PER_MINUTE` | no | Per-API-key fixed window. Default `600`. |
| `OWNER_EMAIL` / `OWNER_NAME` / `OWNER_PASSWORD` | create-owner only | Prefer the env var over `--password`, which ends up in shell history. |

Health: `GET /health` (process), `GET /health/ready` (database).

### New, empty database

```bash
npm run prisma:deploy                       # applies all migrations in order
export OWNER_EMAIL='owner@example.com' OWNER_NAME='Owner Name'
read -rs -p 'Owner password (12-72 bytes): ' OWNER_PASSWORD; echo; export OWNER_PASSWORD
npm run create-owner                        # ONLY on an empty database: refuses if an Owner exists
unset OWNER_PASSWORD
npm start
```

### Staging upgrade of an existing database

Run this against a **staging copy** restored from a production backup, never
against production first. Do not run `create-owner`, because the upgraded data
already has its Owner.

```bash
pg_dump "$DATABASE_URL" > routepay-pre-station-periods.sql   # staging backup
npx prisma migrate status   # from v1.2.0, expect 20261220000000_station_volume_staffing pending
npm run prisma:deploy
npx prisma migrate status                            # expect "Database schema is up to date"
```

For an upgrade from v1.2.0, check that existing cycles are UNASSIGNED, their
configs remain FIXED, and stored assignment/payroll snapshots and amounts are
unchanged. Follow `docs/STATION_PERIOD_UPDATE.md` for station tagging and freezes.
If upgrading from an older pre-modular database, also check the role mapping and
grants below, confirm forced re-login, and review `LEGACY_ROLE_MIGRATED` audit rows.

### Migrations

Earlier migrations are frozen. Back up first. Prisma `migrate dev` or
`migrate diff` may propose dropping triggers, CHECK constraints and composite
foreign keys that Prisma cannot model. Keep them.

- `20261121000000_init`, `20261128000000_hardening` (legacy allocation and
  snapshot backfill), `20261129000000_token_version`: these are unchanged.
  Backfilled snapshots carry `legacySnapshot: true`, and payroll refuses
  (`422`) to calculate from them.
- `20261206000000_modular_rules` is one `BEGIN … COMMIT` transaction. It is
  additive: it adds new columns and tables, and it does not edit existing
  payroll records or assignment snapshots. Steps:

  | Legacy role | Becomes | VIEWER grants inserted |
  |---|---|---|
  | `ADMIN` | `OPERATIONS` | none |
  | `FINANCE` | `VIEWER` | `FINANCIAL_READ`, `PAYROLL_READ` |
  | `STATION_MANAGER` | `VIEWER` | `OPERATIONS_READ` |
  | `OWNER`, `OPERATIONS` | unchanged | none |

  - The original role is copied to `User.legacyRole`, and each mapped user gets
    one `LEGACY_ROLE_MIGRATED` audit row with the before and after role.
  - The `Role` enum is replaced with exactly `OWNER, OPERATIONS, DRIVER,
    VIEWER`, and the single-Owner index is recreated.
  - **Legacy approvals are cleared.** `canApprovePayroll` is set to `false` for
    every user and is then forbidden by `CHECK`.
  - **`tokenVersion` is incremented for every user**, so all existing sessions
    are revoked.
  - Each existing `CycleConfig` gets a `PUBLISHED` baseline
    `ConfigurationVersion`, with `legacyBaseline: true` in its snapshot and
    `effectiveFrom` set to the config's `createdAt`.
  - Adds `ViewerPermission`, `ConfigurationVersion`, `IntegrationCredential`,
    `RouteAuthorization` and `CyclePayrollSummary`, together with their guard
    triggers and CHECK constraints.

- `20261220000000_station_volume_staffing` adds explicit station codes and
  VOLUME/FIXED staffing settings. Existing cycles become UNASSIGNED; existing
  configs remain FIXED with rescue ratio 4. It adds validation and freeze guards
  without rewriting stored configuration versions, assignments or payroll.
  See `docs/STATION_PERIOD_UPDATE.md` before applying it to a restored backup.

## Verification

```bash
npm run check
npm run test:local
```

`test:local` (and `npm test`) run Jest. Each `tests/api` file gets its own
fresh in-memory PGlite, with all migrations applied, over a loopback socket. It does not connect to Neon or any external database. It does **not**
prove behaviour on real PostgreSQL. PGlite has one connection, so
`SERIALIZABLE` conflicts and races are not exercised. Migrations are run as raw
SQL, so `prisma migrate deploy` bookkeeping is not exercised either.

### Real PostgreSQL (manual, not yet run)

`npm test` and `npm run test:local` are the same command. Both run
`scripts/test-local.js`, which **always removes `DATABASE_URL`** and starts
private PGlite databases, so neither one can reach a real server.

To exercise a real PostgreSQL server, call Jest directly against a
loopback-only database that is **empty** and was created only for tests.
Each `tests/api` file expects a fresh database. Create a different, empty
test database for each file and migrate it before that run; never reset an
existing database to make a suite pass. This procedure has **not been run**
yet, and no results exist for it.

```bash
export ROUTEPAY_TEST_DATABASE=1
export JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('base64'))")"
createdb --host=127.0.0.1 --port=5432 --username=user routepay_test_driver  # new name; must not exist
export DATABASE_URL='postgresql://user:pass@127.0.0.1:5432/routepay_test_driver'
DATABASE_URL="$DATABASE_URL" npx prisma migrate deploy                       # explicit test DB
npx jest --config jest.config.js --runInBand --ci --runTestsByPath tests/api/driver-flows.test.js
```

The suites refuse to run unless `ROUTEPAY_TEST_DATABASE=1` is set and
`DATABASE_URL` points at a loopback host. Never point them at a shared,
staging, production or Neon database.

## Business rules

- **IDs.** In event bodies, `routeId`, `shipmentId`, `assignmentId` and
  `driverId` are external ids. `cycleId` and `:id` path parameters are internal
  UUIDs.
- **Timestamps** are ISO 8601 with an explicit offset. A cycle `date` can also
  be `YYYY-MM-DD`, read as 00:00 Africa/Cairo.
- **Money** uses exact decimals with at most 2 fractional digits, always EGP. Calculated totals are 2-decimal strings; raw stored Decimal fields may serialize unpadded (`"260"`), so compare numerically.
  Responses return it as strings.
- **Config versions.** Each version stores the snapshot envelope
  `{ baseVersion, changes, config, cycle: { name, date } }` produced by
  `rulesEngine.versionSnapshot`. Migrated baselines also carry
  `legacyBaseline: true`. Only `DRAFT → PUBLISHED` is allowed, once. A draft can
  be published only against its own `baseVersion` and only when it is already
  effective. The config freezes when the cycle leaves `ACTIVE` or gets its first
  route authorization or assignment.
- **Snapshots.** Every route authorization and assignment stores the config it
  was created under. Later versions never change what was already assigned or
  earned.
- **Assignment policy** (`rulesEngine.evaluateAssignmentPolicy`) applies to
  both the legacy feed and route authorizations. It enforces one regular driver
  per route unless `multiDriverPerRoute` is set, plus `maxDriversPerRoute`,
  `maxConcurrentRoutesPerDriver` and the effective date. Soft breaches (min/max
  shipments, rescue limit, total capacity, unresolved shipments) become
  operational exceptions.
- **Pay.** Regular: `fixedWagePerRegularRoute + delivered ×
  incentivePerDeliveredShipment`. Rescue: `fixedRescueWage + delivered ×
  rescueDeliveryIncentive` (when one is configured). Returned and unresolved
  shipments pay 0. Worked example: 250 + 60 × 10 = **850.00 EGP**.
- **Payroll workflow:** `DRAFT → CALCULATED → UNDER_REVIEW → APPROVED →
  LOCKED`. Approve and lock are Owner-only. Corrections are signed, idempotent
  Owner adjustments on `APPROVED`/`LOCKED` records. DAILY records are the only
  payable ledger. Weekly (Cairo Monday–Sunday) and cycle summaries are derived
  and never paid out.
- **Budgets.** `cycleBudget` and `weeklyBudget` are checked per cycle against
  DAILY records plus adjustments. They are never added together.

## Integrations

RoutePay never polls or connects to Station, On-Road or any other internal
system. Data comes in only through its own endpoints:

- **JSON events with an API key.** The Owner creates a credential
  (`POST /api/integrations/credentials`). It has scopes (`STATION_INDUCT`,
  `ON_ROAD_ASSIGN`, `ON_ROAD_RETURN`), an optional allow-list of cycles and an
  optional expiry. The key `rpk_…` is shown once, and only its SHA-256 hash is
  stored. Feeds send it as `x-api-key`. Event payloads and idempotency
  (`sourceEventId`) are unchanged from before the refactor.
- **JSON events with a JWT** for an OWNER or OPERATIONS user. Send either the
  API key or the JWT, not both.
- **CSV/XLSX uploads** by OWNER or OPERATIONS, each referencing an
  Owner-issued import approval of the right kind that has not expired.

No real Station or On-Road credentials or adapters have been configured or
built.

## Security defaults

- Binds to `127.0.0.1`. CORS is off unless configured. `helmet` is on and
  `x-powered-by` is removed.
- Rate limits: 1000 requests/min on `/api`, 100 login attempts per 15 min, and
  600 requests/min per API key by default.
- JSON bodies are capped at 2 MB. Uploads take one `.csv`/`.xlsx` file of at
  most 5 MB and 5000 rows. XLSX formulas, Excel date cells and numeric ID cells
  are rejected.
- Passwords are 12–72 bytes, hashed with bcrypt cost 12, and login timing does
  not reveal whether an account exists.
- Visibility of money:
  - OPERATIONS users and machine credentials get responses with financial
    keys removed. On the payroll write endpoints they get money-free
    whitelisted views.
  - A VIEWER with `PAYROLL_READ` **does see payroll amounts** (records, weekly
    and cycle summaries), even without `FINANCIAL_READ`. This is by design.
  - `FINANCIAL_READ` additionally opens the financial and weekly reports and,
    together with `CONFIG_READ`, the config rates and budgets.
  - Any payroll- or financial-related audit entry requires **both**
    `PAYROLL_READ` and `FINANCIAL_READ`. A VIEWER missing either one gets that
    entry with `before`, `after` and `reason` set to `null`, `redacted: true`
    and `redactedRequires[]` listing the missing grants. Other entries only
    have secret-like keys removed.
- The following are audited: user changes, config changes, versions, imports,
  credentials, route authorizations, claims and results, event ingestion,
  induction completion, cycle close, exception resolution, and payroll
  transitions and adjustments.
