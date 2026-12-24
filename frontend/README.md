# RoutePay frontend v1.2.0

## 🚀 Live Demo

## 🚀 Live Demo

[Open RoutePay Website](https://route-pay-eight.vercel.app/)

React 19 + Vite, JavaScript and plain CSS. The app uses the existing authenticated Express REST APIs; the backend remains the authority for permissions, wages and data integrity.

This station/period update requires matching backend **1.3.0** and its additive
migration for real-data reports. It adds station/cycle multi-selects, Cairo-aware
daily/weekly/monthly aggregation, volume-derived staffing and recorded total wages.
See [`../docs/STATION_PERIOD_UPDATE.md`](../docs/STATION_PERIOD_UPDATE.md).

## Included

- Role-aware sign-in and navigation for exactly Owner, Operations, Driver and Viewer. Viewer reads are separately granted by the Owner; only the Owner approves, locks or adjusts payroll.
- A Driver workspace for authorized routes, ordered shipment claims, explicit delivery results, assignment history and personal earnings. Drivers never use the generic management/payroll APIs.
- Station/cycle/period overview, automatic required-headcount calculation, staffing checks and operational exception resolution.
- Station induction, completion and Owner-only cycle closure; legacy route/driver assignments and final shipment outcomes, plus route authorizations for Driver self-service.
- Driver directory, creation and profile updates.
- Daily payroll review, approval, locking and audited adjustments. The detail panel shows base and net earnings separately.
- Cycle and weekly financial reports, per-cycle budgets and base-pay CSV exports. Weekly summaries are not additional payments.
- Owner administration: cycle configuration/history, draft/publish versions, team roles and Viewer grants, linked Driver accounts, audit logs and import approvals. Approved CSV/XLSX uploads retain templates and row-level result reports.
- Scoped integration credentials: Owner create/list/revoke, with the new secret shown once in memory. No secret is saved in browser storage.
- Operations can prepare final assignments for payroll review and roll up weekly records without fetching payroll lists or financial reports. Finance is a read-only Viewer, not a separate role or an in-app proposal workflow.
- Responsive layout, keyboard navigation, labelled fields, native dialog focus management and reduced-motion support.

## Run locally

Requires genuine Node.js 20.19+ and npm (verified using Node 22). From `routepay/frontend/`:

```bash
npm ci
npm run dev
```

Open **http://127.0.0.1:5173** and choose **Explore the demo workspace**. No database or account is required for the demo. It uses clearly labelled sample data in memory, never sends API calls, and is reset when you reopen it. The demo button opens the Owner view. Other demo roles are exercised by the test suite. The demo is not a production database and does not prove real integration behavior. Demo CSV imports are supported; XLSX parsing is handled by the real backend, not simulated.

### Connect the backend

Start the backend separately using the parent [README](../README.md), listening on `127.0.0.1:3000`. Sign in with the Owner account you created, or a user created by the Owner. No real user or password is bundled in this app.

Vite proxies `/api` to `http://127.0.0.1:3000`. To use another backend, set `ROUTEPAY_API_TARGET` in the shell **before** starting Vite (PowerShell: `$env:ROUTEPAY_API_TARGET = 'http://127.0.0.1:3000'`). This variable is read by Vite's Node configuration, not exposed as a client-side secret. The `.env.example` is documentation only; Vite does not load this custom variable into `process.env` automatically.

Sessions live only in React memory, not localStorage or sessionStorage. Reloading or closing the page ends the frontend session. A backend 401 signs the user out. Use HTTPS when hosting outside loopback. Do not put database URLs, JWT signing secrets or real credentials in any frontend file.

## Business safeguards

- Cycle rules can change only while ACTIVE with no assignments or route authorizations. The server enforces this; an invalid save displays its 409 response.
- Final returns are immutable. The form starts with **blank outcomes**, not assumed deliveries. List every assigned shipment once with DELIVERED, RETURNED or UNRESOLVED; non-delivery requires a reason. JSON editing is used for manual final-return entry; CSV templates are available for batch entry.
- Approved and locked payroll cannot be overwritten. Corrections use separate adjustments with reasons and event IDs.
- Import approval IDs are reusable until they expire or are revoked. Files are limited to 5 MB and 5000 rows. Imports may partially apply; inspect the row report. After an upload timeout or network failure, check the audit trail before retrying the **unchanged** file. Event IDs deduplicate retries; editing data under the same event ID is rejected.
- Monetary totals use integer cents, not floating-point addition. Timestamps are displayed in Africa/Cairo. The approval expiry input explicitly uses the operator's local time.
- A failed background refresh preserves existing content and displays a stale-data warning. A failed initial page resource shows an unavailable state rather than implying an empty operation.

## Build and host

```bash
npm run build
npm run preview
```

`build` produces `dist/`. Local preview runs at **http://127.0.0.1:4173** and also proxies `/api`. Preview is for local checks, not production hosting.

For production, serve `dist/` over HTTPS and reverse-proxy **same-origin `/api/*`** to the Express service. Keep `/api` in the proxy path; do not rewrite it away. RoutePay has no deployment or TLS automation. The UI does not connect directly to PostgreSQL, Station, On-Road, bank or payout systems.

## Tests

```bash
npm test             # API client, exact money, permissions and demo behavior
npm run test:ui      # Playwright demo UI and mobile tests; starts Vite if needed
npm run test:live    # isolated real Express + PGlite + Vite + browser lifecycle tests
```

Browser tests use Microsoft Edge by default. To use an installed Chromium browser, set `PLAYWRIGHT_EXECUTABLE_PATH` for `test:ui`, and `ROUTEPAY_LIVE_BROWSER` for `test:live`. `ROUTEPAY_UI_URL` optionally points the demo tests at an already-running frontend.

The live suite requires the parent backend dependencies and generated Prisma client. It creates its own in-memory PGlite, random local database credentials and JWT secret, starts servers on ephemeral loopback ports, and closes them afterwards. It does not use your `.env` database or a hosted PostgreSQL/Neon instance. PGlite has one database connection, so this does not validate multi-connection PostgreSQL races or production deployment.

Test counts/results belong to the specific verified run recorded in
[`../docs/STATION_PERIOD_UPDATE.md`](../docs/STATION_PERIOD_UPDATE.md), not this README.
The separate backend-only delivery is unchanged.

## Scoped Viewer behavior

`PAYROLL_READ` opens payroll records and amounts, independently of financial
reports. `FINANCIAL_READ` opens cycle/weekly reports, independently of payroll.
`OPERATIONS_READ` opens station, routes and drivers. `CONFIG_READ` opens rules;
configuration versions and history remain Owner-only under the current API.
Financial config is returned to Viewers only with `FINANCIAL_READ` as well.
`AUDIT_READ` opens audit history. Financial audit before/after/reason requires
both Payroll read and Financial read in addition to Audit read.

A Config-only Viewer cannot list all cycles through the API. Administration
accepts a known internal cycle UUID instead. Audit-only Viewers need no cycle
selection. User/driver setup and integration keys are available to the Owner
before creating the first cycle.

