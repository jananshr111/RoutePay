# Station scope review (final, read-only)
Reviewed: scopeReportService, scopeReportRepository, domain/scopeReport, utils/dates, managementRoutes, frontend App/ScopeOverview (partially). No backend tests for /reports/scope exist yet (rg "reports/scope" tests -> none; only frontend demo.js).

## Defects
1. **Shift undercount, non-additive, window-dependent** – src/domain/scopeReport.js buildOperational: `assignmentDay` keeps ONE anchor per assignment (earliest in-scope inducted shipment). An assignment whose shipments span two Cairo days counts 1 assigned shift in a weekly report but 1 in each daily report (anchor = earliest in that window) => daily sums (2) != weekly (1), while required shifts are 2 either way (per cycle|day ceil). Fix: for every allocated shipment add shiftKey `cycle|day|driver` per type (set), not one per assignment. Also `completedAssignments` counts assignments once (fine, but label it assignments not shifts). Driver-day type conflict (same driver REGULAR and RESCUE same day) counted in both sets; acceptable but state it.
2. **FIXED mode per-day inflation** – groupRequirement uses routes seen per (cycle|day) plus full maxRescueDrivers each day; a FIXED cycle inducting across 2 Cairo days gets routes*perRoute and the whole rescue pool counted twice. Plan says daily-sum for VOLUME; for legacy FIXED confirm or compute once per cycle.
3. **Route vs cycle requirement labels** – cycle/day headcount = ceil(day shipments/70) (intended, additive across days). Route findings (rulesEngine routeRequirement sum of per-route ceils) measure physical route coverage; 30+30 => cycle 1, routes 2 under-staffed. Not a bug in formula but UI/API must label them distinctly ("required drivers (volume)" vs "route coverage shortfall"); shortfall findings must not feed the headcount total.
4. **Silent filter mismatch** – scopeReportService.matchingCycles: unknown cycleIds -> 400, but cycleIds that exist yet fall outside stationCodes are silently dropped (AND). Document or 400.
5. **Status buckets** – Shipment.status is free String (schema:196); statuses outside the 5 listed are excluded from counts but included in inductedShipments => buckets may not sum. Add OTHER or assert.
6. Cycle selection includes cycles by own date even with no activity (zero rows) – intended? Mention in API doc.

## Verified OK
- Dates: cairoDayWindow is inclusive from/to as half-open [start of from, start of to+1) with luxon plus({days:1}) (DST safe); validated calendar day strings. Legacy dates.js weekBounds untouched.
- Money: DAILY only, status != DRAFT, window on periodStart, adjustments added once via attached rows; base + adjustments matches rulesEngine.payrollTotals semantics; no weekly/cycle summaries added; Decimal arithmetic, toFixed(2). Caveat: regularRouteWages+rescueWages+shipmentFees equals base only if totalAmount has no other components – not verified; add a test.
- Permissions: scope financial needs FINANCIAL_READ; operational uses stripFinancial and OPERATIONS_READ; cycle list open to payroll/financial readers (comment claims no money — confirm listCycles omits config money). Exceptions include resolvedBy email/name for operations readers – confirm intended.
- Migration additive; historical config untouched (earlier review).
- Frontend: mutation pages use single working cycle select; overview shows note that reports use filters (App.jsx:137).

## Blockers / still needed
Backend tests for scope reports (DST days 23/25h, boundary at 23:59:59.9995, multi-day assignment, DRAFT exclusion, adjustment once, Viewer/Operations leakage). Fix #1 before ship.

## Re-verification (after fix)
- **Shift fix verified in code:** src/domain/scopeReport.js now records every (cycle|day) per assignment (`assignmentDays`) and adds a shift key for each; daily reports sum to the period. Fixed.
- tests/station-scope.test.js: 20/20 pass (native node + jest). Covers VOLUME ceil(n/70)/ceil(/4), FIXED legacy, Cairo 23:59 vs 00:00 grouping, query parsing and half-open window, exact decimal financial math, distinct shift counting.
- **Remaining gap (non-blocking, test only):** no backend test for an assignment spanning two Cairo days (the demo has a midnight shared-assignment test; backend test at line 125 uses single-day assignments), and no API-level tests for /reports/scope RBAC leakage, DRAFT exclusion (repository filter), or adjustments counted once via DB. Recommend adding the multi-day backend test.
- Status free-string: legacy data limitation; non-listed statuses are not bucketed.
- Frontend items (stale key display, empty report hiding failure) left to frontend owner; not reviewed.

## FINAL STATUS (supersedes all earlier sections; earlier text kept for history)
Resolved: shift undercount (assignmentDays; backend multiday regression test at tests/station-scope.test.js:156 added); legacy weekly Monday behavior (accepted, untouched); 70 default (accepted: VOLUME configs now default maxShipmentsPerDriver=70 in the backend too, asserted at tests/station-scope.test.js:18-19 (volumeConfig() with no input); omitted staffingMode stays FIXED and keeps its required value; the UI also defaults to 70); station+cycle AND (accepted, documented); FIXED per-day counting (accepted: shifts, documented in STATION_PERIOD_UPDATE); route-vs-cycle ceil (accepted as distinct concepts, labeling is frontend's).
Accepted limitation: Shipment.status is a free String in schema; unlisted statuses count in inductedShipments but in no status bucket (legacy data; I did not verify the API rejects invalid statuses).
Verified money semantics: payroll totalAmount = routeEarnings + shipmentIncentive (rulesEngine.js:714,724), so regular+rescue+fees+adjustments = totalWagesSpent in scopeReport.buildFinancial; DAILY, non-DRAFT, periodStart window, adjustments once.
Frontend (ScopeOverview.jsx, read only): request race handled (AbortController + per-query key; stale values only reused for the same query and shown with an out-of-date warning); an errored report is never treated as empty (`empty` requires !error && !loading) and shows "No figures are shown until it loads"; mutation is bound to the single working-cycle selector, overview shows a note and cycle-row buttons call openCycle. Money gated by financeRead.
Not verified: openCycle body, ScopeFilters/scope.js details; API-level tests for /reports/scope RBAC (rg found none in tests/api at review time - backend agent finalizing); no scripts run beyond jest on station-scope.test.js earlier.

Correction: the earlier 'UI default only' wording for 70 is superseded; see Resolved list above.

## CLOSURE (API evidence + frontend scope handling) — NO BLOCKERS
- API evidence: tests/api/station-scope.test.js (14 tests) read; log ~/.aki/tmp/rp-logs/station-scope-api.log shows 14/14 PASS on private in-memory PGlite (not Neon). I did not re-run. Covers: station code normalize/freeze, VOLUME default 70, per-driver cap, ceil(n/70)/ceil(/4) per Cairo day, weekly == sum of daily with a shared multi-day assignment, half-open Cairo days across both DST changes, station+cycle intersection, 400 on malformed scopes, exact DAILY money with each adjustment once and DRAFT excluded, and RBAC (Operations/Viewer-ops: no money keys and financial 403; Viewer-finance: financial 200, operational 403; Driver 403; unauthenticated 401). The earlier API/RBAC gap is closed.
- frontend/src/scope.js vs scopeReportService: query keys (stationCodes, cycleIds, from, to) match the server whitelist; lists are comma-joined with encoded items; "all" omits the key; period always sends both from and to (weekly = start..+6, monthly = first..last day) as YYYY-MM-DD; UNASSIGNED passes normalizeStationCode. Invalid scope -> query null -> "scope no longer available", no request. Compatible.
- ScopeFilters: draft state resets via key=JSON(scope) on apply; Apply disabled when invalid/unchanged/busy; narrowing stations prunes hidden cycles (setStations), pruneScope drops removed cycles on list refresh. Read-only; cannot mutate.
- App.jsx openCycle (line 120): sets the single working cycle, closes detail, navigates; scope is untouched; rows only offer it for cycles in the loaded list. Safe.
- Minor, non-blocking: the server caps each list at 200 entries (scopeReportService MAX_LIST). The UI sends explicit cycleIds when "All cycles" is unchecked, so selecting >200 specific cycles (or >200 stations) would return 400 and show a report error. Fine at current scale; consider sending "all" when the selection equals all options, or note the limit.
- Remaining stated limits: status free-string (legacy); cycle-list endpoint money-free claim for payroll/financial readers not verified by me.
