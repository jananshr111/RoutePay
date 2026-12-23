# Start RoutePay locally on Windows

This station/period release includes **backend v1.3.0 and frontend v1.2.0**.
Use Node.js 22 LTS and npm. Keep your earlier full-stack/backend-only folders,
ZIPs and working backend `.env` as backups. No real secrets are bundled.

## 1. Try the updated demo without a database

Open PowerShell in this extracted package:

```powershell
cd frontend
npm ci
npm run dev
```

Open **http://127.0.0.1:5173** and choose **Explore the demo workspace**.
The demo uses sample data in memory and does not connect to Neon. Keep the
terminal open; Ctrl+C stops it. The demo resets and does not prove database
transactions or production concurrency.

On Overview, choose stations, then cycles, then a daily, weekly or monthly
period. A week starts on your chosen date and includes that day plus six more.
Date boundaries are Africa/Cairo. Use an explicit working cycle when opening
station, route, configuration, payroll or budget workflows.

## 2. Use the matching backend for real data

**This release includes a schema migration and new report endpoints.** The new
frontend requires backend v1.3.0 for its scoped dashboard. Do not point it at
backend v1.2.0 and assume the new reports are available.

1. Open another PowerShell terminal in the package root.
2. Run `npm ci`, then `npm run prisma:generate` (client generation only).
3. Copy `.env.example` to `.env` and configure your own `DATABASE_URL` and random
   `JWT_SECRET`, or carefully reuse your working backend configuration. Keep all
   secrets in the backend, never in `frontend/`.
4. **Before upgrading a database, restore a backup to separate staging PostgreSQL.**
   Review `prisma/migrations/20261220000000_station_volume_staffing/migration.sql`
   and the station update notes in `docs/STATION_PERIOD_UPDATE.md`. Check
   `npx prisma migrate status`, then run `npm run prisma:deploy` in staging only
   after confirming the target connection. Verify existing records and rules.
5. Start the matching, migrated backend using `npm start`. The default is
   `http://127.0.0.1:3000`; the frontend forwards same-origin `/api` through Vite.

A separate, confirmed production migration/deployment is required after staging
passes. No hosted database migration or deployment was performed for delivery.
Do not use `prisma db pull`, `db push`, or `migrate reset` to apply this update.
Do not recreate the Owner when upgrading. Changing the JWT secret invalidates
existing tokens; browser sessions are intentionally kept only in memory.

### Existing cycles and station codes

Existing cycles are backfilled to **UNASSIGNED** and stay in legacy **FIXED**
staffing mode. No station is guessed from a cycle name. The Owner can set a
station code and staffing rules only while an ACTIVE cycle has no assignments
or route authorizations. Frozen historical cycles remain UNASSIGNED in station
reporting but are still included in **All stations** and UNASSIGNED reports.
New-cycle UI requires a station and defaults to volume staffing with 70 shipments
per regular driver and one rescue for every four regular drivers, rounded up.
Named-driver allocation remains Operations-controlled.

## If your database is unreachable

The earlier Neon P1001 issue is not fixed by this update. Demo works without a
database; real sign-in needs a reachable backend and database. Confirm the
current hostname in your own Neon panel and test connectivity from your machine.
Never paste the database password into chat or put it in frontend files.

## Local checks

From package root:

```powershell
npm run prisma:generate
npm run check
npm test
```

From `frontend/`:

```powershell
npm test
npm run build
npm run test:ui
npm run test:live
```

Browser tests use installed Microsoft Edge by default. Live tests create fresh
in-memory PGlite databases on loopback, replacing inherited database variables;
they do not use your `.env` database. Real PostgreSQL concurrency, external
feeds and deployment remain separate validation tasks.
