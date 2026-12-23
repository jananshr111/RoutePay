# RoutePay station and period reporting update

## Scope and decisions
- Preserve the current green-and-cream React design and role boundaries. No hosted database operations or deployment.
- Station is explicit Cycle.stationCode (normalized code). Existing cycles migrate to UNASSIGNED, never infer station from names. New UI requires a station code.
- Cascading station -> cycle -> period filters: one/multiple/all stations and cycles; daily, seven-day weekly (user-chosen start inclusive +6), monthly, and all dates for compatibility. Africa/Cairo calendar boundaries.
- Overview aggregates selected cycles and time window. Shipment metrics use inductedAt; wages use DAILY payroll periodStart plus attached adjustments, excluding DRAFT and without adding summaries. Call it recorded wages, not proof of payout.
- New cycles default to VOLUME staffing, max 70 shipments/driver and 4 regular drivers/rescue (ceil). Legacy cycles stay FIXED and their rules/payroll snapshots never change. Required headcount is automatically calculated, actual people remain Operations-controlled.
- Volume requirement per cycle = ceil(inducted shipment count / maxShipmentsPerDriver). Aggregate period requirements sum cycle/day requirements (driver shifts), not ceil(entire week's volume/70). Actual driver counts stay distinct from requirements.
- Wage rates remain Owner-configurable, 800/8 were examples, not a request to overwrite defaults or historical rates. Per-shipment fees remain delivered-only.
- Mutation pages must have one explicit working cycle; multi-cycle/period reporting is read-only and must not accidentally mutate a hidden cycle.

## Work plan
1. Add backward-compatible station/volume config schema migration and staffing validation.
2. Add permission-scoped report APIs with exact money, period boundaries, and tests.
3. Add cascading report filter bar, aggregate dashboard and cycle drilldown; retain single-cycle operations workflows.
4. Update demo, new-cycle/config UI and documentation to mirror real API.
5. Generate local Prisma client, run isolated backend and frontend/unit/browser/lifecycle checks. No .env cloud database use.
6. Independent verification, build and create a new versioned full-stack ZIP. Preserve previous full-stack and backend-only deliveries.
