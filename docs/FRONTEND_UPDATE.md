# Frontend v1.1.0 update for backend v1.2.0

Historical frontend-only release note. The current backend 1.3.0 / frontend
1.2.0 station/period release is documented in `STATION_PERIOD_UPDATE.md` and does
include backend/schema changes. Counts below certify only the earlier release.

## Scope

Updated the existing React frontend, keeping its green-and-cream operations
style and existing station, legacy On-Road, imports and payroll workflows.
No backend source, schema, migration, business-rule or integration contract
was changed for this update. The separately delivered backend-only folder
and ZIP remain intact. No Neon database was changed or deployment performed.

The frontend uses the existing API; UI permission checks are only hints. The
server remains responsible for authentication, roles, grants, immutable
snapshots, calculations and payroll transitions.

## Workspaces

| Account | Frontend behavior |
|---|---|
| Owner | All operations, drivers, payroll and reports. Manage users/grants/Driver links, cycle rules and versions, import approvals and integration credentials. Only Owner approves, locks or adjusts pay. |
| Operations | Station, routes, staffing, authorizations, imports and read-only operational config. Prepare completed assignments for payroll review and roll up weekly without fetching generic payroll or financial reports. |
| Driver | Own authorized routes, ordered shipment claims, explicit results, history and earnings. No generic management/cycle/payroll requests. |
| Viewer | Read-only navigation and resource loading based on the Owner's grants. Payroll and financial report grants stay independent. |

Finance remains a Viewer with `PAYROLL_READ` and `FINANCIAL_READ`. Finance
proposes changes outside the application; the Owner applies them. No new
Finance role, delegated payroll approval or in-app proposal workflow was added.

### Administration

- Exactly four roles. Managed user forms offer Operations, Driver and Viewer;
  Owner bootstrap remains the backend command, not a second-Owner UI.
- Viewer grants: `OPERATIONS_READ`, `PAYROLL_READ`, `FINANCIAL_READ`,
  `CONFIG_READ`, `AUDIT_READ`.
- Driver users link to an active, unlinked Driver by its internal ID.
- Cycle creation and rules forms expose configurable operational limits,
  including shipment target, route capacity and driver concurrency. Draft,
  publish and immutable version history remain server-enforced. Rules freeze
  after the first assignment or route authorization, or when not ACTIVE.
- Config-only Viewers enter a known cycle UUID, since their grant does not
  authorize listing all cycles. Configuration versions/history are Owner-only
  under the existing API. Audit-only Viewers need no cycle list.
- Integration credentials are Owner-only, scoped to supported event routes,
  optionally restricted by cycle and expiry. A new API key lives only in the
  component's state and is discarded on close/tab change/unmount; never stored
  in browser storage or printed in a toast.
- Team and integration setup work before the first cycle. Imports retain
  reusable, unexpired Owner approval IDs, CSV/XLSX templates and row reports.

### Driver self-service

- Loads only `/driver/*`, preserving own-data isolation.
- Claims retain existing shipment-prefix order and do not bypass the configured
  capacity. Results start with blank outcomes, support batches and require a
  reason for returned/unresolved shipments.
- Retry after an uncertain network outcome reuses the exact payload and event
  ID. Claims freeze after results begin. The API decides finalization/payroll.
- Daily earnings and adjustments are distinct. Weekly and cycle totals regroup
  daily pay, not additional payments.

### Reliability and presentation

- Session tokens remain in React memory, not local/session storage. A 401 signs
  the user out. API requests remain same-origin under `/api`.
- A failed refresh retains existing records and marks them potentially stale.
  Failed initial resources show an unavailable state instead of an empty report.
- Native dialogs keep keyboard focus. Labelled inputs, responsive navigation,
  scrollable tables and reduced-motion styling are retained.
- Default cycle date uses Africa/Cairo. Monetary totals use integer cents.
- Real route authorizations return raw internal IDs; the UI resolves their route
  and Driver names from granted resources. Legacy final returns omit empty
  optional reasons and show business-policy rejection messages.

## Local verification (2026-12-20)

- Backend regression suite: **157/157 tests, 7/7 suites passed** using native Node.js, the real Prisma client and isolated in-memory PGlite. The backend-only package was separately preserved; historical checkpoints are detailed in `VERIFICATION.md`.
- Frontend data and Driver suites: **55/55 tests passed** under native Node.js (API client, exact money, four-role permissions, grant-aware resource loading, demo and Driver helpers). `npm test` is configured to run both files.
- Frontend `npm run test:ui`: **15/15 Playwright tests passed**, including the config-only Viewer retry, demo workflows, failed-load resilience, mobile navigation and cleared session on reload.
- Frontend production build: **passed**, 1,592 modules transformed, with CSS/JS/assets in `frontend/dist/`. Built-output browser smoke covered all eight Owner pages and 390 px mobile navigation with no browser errors, failed requests, external requests or API calls in the demo; reload cleared the session.
- Independent resource/permission check: 12 demo identities against 25 GET endpoints each and grant-aware resource loads, money isolation and write guards; no mismatches. Isolated real Express + in-memory PGlite administration UI checks passed **14/14**, plus **8/8** optional scheduling/freeze checks.
- Frontend isolated live lifecycle suite: **13/13 tests passed**, zero failed or skipped. Headless Edge exercised real Express + Prisma against fresh in-memory PGlite with all four migrations behind Vite on loopback. This included Owner rules/users/approve/lock/adjust, Operations induction/route authorization/payroll preparation without money exposure, Driver claim/result/own earnings, independent Viewer grants, approved CSV imports and API-side role enforcement. The harness replaced inherited database connection variables with an ephemeral loopback PGlite instance; it did not use Neon.

These checks do not establish production PostgreSQL concurrency, external-feed integration or deployment readiness.

## Limits and deployment

- Neon P1001 reported on the user's machine is not resolved by this frontend
  update. The demo works without a database; real sign-in requires a working
  backend/database connection.
- Local PGlite tests do not prove multi-connection PostgreSQL concurrency,
  production migration upgrades, real external feed credentials or deployment.
- The assignment-list API does not identify which partial results were reported
  in an earlier browser session. The Driver UI warns about this, handles the
  server's already-reported IDs and preserves exact retries; it does not invent
  outcomes. Finalized history contains the results.
- The revoked route-authorization uniqueness restriction remains unchanged.
- The demo is an in-memory approximation, not proof of production behavior.
- For hosting, serve `frontend/dist/` over HTTPS with same-origin `/api/*`
  reverse-proxied to Express. Vite preview is not a production server.

## File inventory and package integrity

Compared with the saved pre-frontend baseline. No tracked file was removed.

### Modified existing files

- `README.md`
- `docs/API.md`
- `docs/CHANGE_INVENTORY.md`
- `docs/IMPLEMENTATION_PLAN.md`
- `docs/REFACTOR_SUMMARY.md`
- `docs/VERIFICATION.md`
- `docs/openapi.json`
- `frontend/README.md`
- `frontend/package-lock.json`
- `frontend/package.json`
- `frontend/preview.png` (refreshed demo image)
- `frontend/src/App.jsx`
- `frontend/src/Pages.jsx`
- `frontend/src/Settings.jsx`
- `frontend/src/Workflows.jsx`
- `frontend/src/api.js`
- `frontend/src/demo.js`
- `frontend/src/permissions.js`
- `frontend/src/styles.css`
- `frontend/tests/data.test.js`
- `frontend/tests/helpers/live-stack.cjs`
- `frontend/tests/live.test.cjs`
- `frontend/tests/resilience.spec.js`

### New source and documentation files

- `START_HERE.md`
- `docs/FRONTEND_UPDATE.md`
- `frontend/src/AdminExtras.jsx`
- `frontend/src/DriverWorkspace.jsx`
- `frontend/src/workspace.js`
- `frontend/tests/driver.test.js`

The production build regenerates `frontend/dist/`. Real `.env` files,
dependencies, Neon CLI state, temporary logs and browser test artifacts are
excluded from the full-stack package. Source and built frontend assets are
included. `FILE_SHA256.json` is a checksum manifest, not a signature.

Full-stack archive is prepared separately from the intact backend-only delivery. The ZIP and folder include a SHA-256 manifest; post-package integrity and source comparison are performed before handoff. The manifest is not a digital signature.
