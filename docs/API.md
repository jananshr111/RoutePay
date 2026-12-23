# RoutePay REST API

Base path is `/api`. Bodies are JSON, except uploads, which are
`multipart/form-data`. The machine-readable spec is
[`openapi.json`](openapi.json) (OpenAPI 3.0.3). No Swagger UI is served.

> This documents backend **v1.3.0**, used by React frontend **v1.2.0**. v1.3.0 is
> additive: explicit cycle `stationCode`, FIXED/VOLUME staffing, and
> station/cycle/period reports under `/api/reports/scope/*`. Existing endpoints
> and legacy FIXED behaviour are unchanged. See `docs/STATION_PERIOD_UPDATE.md`,
> `frontend/README.md` and `docs/FRONTEND_UPDATE.md`.

## Conventions

- **Human auth.** Send `Authorization: Bearer <jwt>` from `POST /api/auth/login`.
  The token carries only `sub` and `ver`. Role, active status, driver link,
  VIEWER grants and `tokenVersion` are re-read on every request. If any of
  them changed, or the token has no `ver`, the request gets `401`.
- **Machine auth.** Only the three event routes accept `x-api-key: rpk_…`.
  Sending both `x-api-key` and `Authorization` returns `400`. A key that is
  unknown, expired, revoked or malformed returns `401`. The wrong scope, or a
  `cycleId` outside the key's non-empty cycle allow-list, returns `403`.
  Going over the per-key rate limit returns `429` with `Retry-After`.
- **Errors** are `{ "error": "message", "details"?: ... }`. The codes are:
  - `400` invalid input
  - `401` not authenticated
  - `403` not permitted (role, grant, scope, someone else's resource, invalid
    import approval)
  - `404` not found
  - `409` state, workflow or policy conflict, idempotency mismatch, concurrent
    update
  - `413` body or upload too large
  - `422` import validation failure, or an invalid or legacy payroll snapshot
  - `429` rate limited
- **IDs.** `cycleId` and `:id` path parameters are internal UUIDs. In event,
  authorization and claim bodies, `routeId`, `shipmentId`, `assignmentId` and
  `driverId` are external ids.
- **Timestamps** are ISO 8601 with an explicit offset. A cycle `date` also
  accepts `YYYY-MM-DD`, read as 00:00 Africa/Cairo. Scope report `from`/`to`
  are plain `YYYY-MM-DD` Cairo calendar days.
- **Station codes** are trimmed and uppercased, then must match
  `^[A-Z0-9][A-Z0-9_-]{0,31}$` (1–32 letters, digits, `_` or `-`, starting with
  a letter or digit), otherwise `400`. Cycles created before v1.3.0 are
  `UNASSIGNED`; the code is never inferred from a cycle name.
- **Money** input is a string or number with at most 2 decimals; the currency
  is always `EGP`. Responses return money as decimal strings. Calculated values
  (rule breakdowns, sums, report and summary totals) are fixed 2-decimal
  strings such as `"850.00"`. Raw stored Prisma `Decimal` fields are serialized
  without padding, so a record field may read `"260"` rather than `"260.00"`.
  Compare amounts numerically, not as strings.
- **Pagination** uses `?page` (≥1, default 1) and `limit` (1–200, default 50).
  Responses are `{ items, total, page, limit }`.
- **Idempotency.** Events, driver claims and results, and payroll adjustments
  carry a `sourceEventId`. An identical replay returns `200` with
  `duplicate: true`. Reusing the id with a different payload returns `409`.
  Driver keys are namespaced per driver.

Access column legend:

- **O** OWNER
- **Op** OPERATIONS
- **D** DRIVER (own data only)
- **V:PERM** VIEWER holding that grant, on `GET`/`HEAD` only
- **key:SCOPE** API key with that scope

OWNER passes every `authorizeRead` check.

## Health (no auth)

| Method | Path | Response |
|---|---|---|
| GET | `/health` | `{ status: "ok", service: "routepay" }` |
| GET | `/health/ready` | `{ status: "ready" }`, or `503 { status: "unavailable" }` |

## Auth and users

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| POST | `/api/auth/login` | public | `{ email, password }` | `{ token, user }`; `401` on bad credentials, an inactive user, or a DRIVER with no active driver link |
| GET | `/api/auth/me` | any authenticated | | `{ id, email, name, role, canApprovePayroll:false, driverId, permissions[] }` |
| GET | `/api/auth/users` | O | `?role=OWNER\|OPERATIONS\|DRIVER\|VIEWER&isActive=true\|false` | User[] |
| POST | `/api/auth/users` | O | `{ email, name, role, password, reason, driverId?, viewerPermissions? }` | `201` User |
| PATCH | `/api/auth/users/:id` | O | any of `name, role, isActive, password, driverId, viewerPermissions`, plus a required `reason` | User |
| POST | `/api/auth/users/:id/deactivate` | O | `{ reason }` | User |

User fields: `id, email, name, role, legacyRole, isActive, canApprovePayroll
(always false), driverId, driver, permissions[], createdAt, updatedAt`.

- `role` is one of `OPERATIONS`, `DRIVER` or `VIEWER`. It can't be set to
  `OWNER` (`403`). The single Owner comes from `npm run create-owner`, and
  that account can't be demoted or deactivated (`409`).
- `DRIVER` requires `driverId`, the internal id of an active Driver, and a
  driver can be linked to only one user (`409`). `driverId` is rejected for
  any other role.
- `viewerPermissions` is allowed only for `VIEWER`. Values are
  `OPERATIONS_READ`, `PAYROLL_READ`, `FINANCIAL_READ`, `CONFIG_READ` and
  `AUDIT_READ`. A Finance user is a `VIEWER` with
  `["FINANCIAL_READ","PAYROLL_READ"]`.
- `canApprovePayroll: true` returns `400`. Approval belongs to the Owner role
  only.
- Changing role, active status, driver link, grants or password increments
  `tokenVersion`, which revokes that user's existing tokens. Passwords are
  12–72 UTF-8 bytes. Every change is audited.

## Integration credentials (machine principals)

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| POST | `/api/integrations/credentials` | O (JWT only) | `{ name (≤100), scopes: [STATION_INDUCT\|ON_ROAD_ASSIGN\|ON_ROAD_RETURN]+, cycleIds?: [uuid] (≤100, must exist; [] = all), expiresAt?: future ISO \| null }` | `201 { credential, apiKey, notice }` with `Cache-Control: no-store` |
| GET | `/api/integrations/credentials` | O | `?page&limit&includeRevoked=true` | page of credentials |
| POST | `/api/integrations/credentials/:id/revoke` | O | `{ reason? }` | credential; `404`; `409` already revoked |

- A credential is `{ id, name, scopes, cycleIds, createdById, expiresAt,
  revokedAt, createdAt }`. `keyHash` is never returned.
- `apiKey` (`rpk_` + 43 base64url chars) is returned only once, and only its
  SHA-256 hash is stored.
- Create and revoke are audited. Credentials are not users and have no role.

## Drivers

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| GET | `/api/drivers` | O Op V:OPERATIONS_READ | `?page&limit` | page of drivers |
| POST | `/api/drivers` | O | `{ driverId (external, unique), name?, reason? }` | `201` driver |
| GET | `/api/drivers/:id` | O Op V:OPERATIONS_READ | | driver |
| PATCH | `/api/drivers/:id` | O | `{ name?, isActive?, reason? }` | driver |
| DELETE | `/api/drivers/:id` | O | | soft deactivate (`isActive=false`) |

## Cycle configuration and versions

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| POST | `/api/config/cycles` | O | `{ name, date, stationCode?, operational, financial, reason? }` | `201 { cycle, config, version }` (v1 `PUBLISHED`) |
| PATCH | `/api/config/cycles/:cycleId` | O | `{ changes, reason }` | `{ cycle, config, changed[], version }` (publishes at once; a no-op returns `changed: []` and no version) |
| GET | `/api/config/cycles/:cycleId` | O Op V:CONFIG_READ | | config (see visibility) |
| GET | `/api/config/cycles/:cycleId/history` | O | | ConfigHistory[], newest first, with `changedBy { id, email, name }` |
| GET | `/api/config/cycles/:cycleId/versions` | O | | ConfigurationVersion[], version descending |
| POST | `/api/config/cycles/:cycleId/versions` | O | `{ changes, reason, effectiveFrom? }` | `201` `DRAFT` ConfigurationVersion |
| POST | `/api/config/cycles/:cycleId/versions/:version/publish` | O | `{ reason }` | `{ cycle, config, changed[], version }` (`PUBLISHED`) |

**Fields.**

- `stationCode` (top level, optional): normalized as in Conventions. Omitted
  means `UNASSIGNED` at API level; the v1.2.0 new-cycle UI always sends one. It
  is stored on the Cycle and echoed on `config.stationCode`.
- `operational` always required: `minShipmentsPerDriver` (≥0).
- `operational.staffingMode`: `FIXED` (default when omitted, so legacy clients
  keep FIXED behaviour) or `VOLUME`.
- `operational` required for `FIXED` only: `regularDriversPerRoute` (≥1),
  `maxShipmentsPerDriver` (≥1), `maxRescueDrivers` (≥0). FIXED has no server
  default for them (`400 "<field> is required"`). With `VOLUME`, omitted values
  default to `regularDriversPerRoute: 1`, `maxShipmentsPerDriver: 70` and
  `maxRescueDrivers: 0`; an explicit value wins.
- `operational` optional: `rescueDriversPerRegularDrivers` (≥1, default 4),
  `maxTotalCapacity`, `multiDriverPerRoute` (default false),
  `shipmentTargetPerRoute`, `maxDriversPerRoute`, `routeShipmentCapacity`,
  `maxConcurrentRoutesPerDriver` (each ≥1 or null).
- `financial` required: `fixedWagePerRegularRoute`,
  `incentivePerDeliveredShipment`, `fixedRescueWage`.
- `financial` optional: `rescueDeliveryIncentive`, `weeklyBudget`,
  `cycleBudget` (each can be null), and `currency` (`EGP`).
- Unknown keys return `400`. `changes` accepts any config field (including
  `staffingMode` and `rescueDriversPerRegularDrivers`) plus the cycle fields
  `name`, `date` and `stationCode`.
- Examples: `examples/create-cycle-volume.json` (VOLUME, illustrative 800/8
  rates; review before use) and `examples/create-cycle.json` (legacy FIXED).

**Consistency rules (400).**

- `min ≤ max`.
- When `multiDriverPerRoute` is false, `regularDriversPerRoute` must be 1.
- `staffingMode: VOLUME` requires `multiDriverPerRoute: true`.
- FIXED only: `maxTotalCapacity` must be at least `max(routes,1) ×
  regularDriversPerRoute + maxRescueDrivers`. VOLUME skips this check because
  its requirement depends on inducted shipments; a shortfall is reported later
  as `CONFIG_CAPACITY_BELOW_REQUIREMENT`.
- `maxDriversPerRoute ≥ regularDriversPerRoute`.
- `shipmentTargetPerRoute` can't exceed route capacity, which is
  `routeShipmentCapacity`, or else (FIXED) `regularDriversPerRoute ×
  maxShipmentsPerDriver`. A VOLUME route without `routeShipmentCapacity` has no
  capacity limit, because it grows by adding drivers.
- `cycleBudget ≤ weeklyBudget`.

**Freezing (409).** PATCH, draft and publish are refused once the cycle is no
longer `ACTIVE`, or once it has any Assignment or RouteAuthorization, revoked
ones included. This covers `stationCode` and the staffing fields too. A
database trigger also rejects any `stationCode` update outside those
conditions. So an editable ACTIVE cycle can be given a station through a
versioned change, but frozen historical cycles stay `UNASSIGNED` and still
appear under all stations. Remapping historical cycles needs a separate,
audited metadata migration. Assignment and authorization snapshots, published
versions and payroll are never repriced.

**Visibility.**

- OWNER gets the full config.
- OPERATIONS, and VIEWER with `CONFIG_READ` only, get `{ id, cycleId, version,
  effectiveFrom, createdAt, updatedAt, stationCode }` plus the operational
  fields (including `staffingMode` and `rescueDriversPerRegularDrivers`). They
  never get rates, budgets or currency.
- VIEWER with `CONFIG_READ` and `FINANCIAL_READ` gets the full config.

**ConfigurationVersion** is `{ id, cycleConfigId, version, snapshot, status:
DRAFT|PUBLISHED, effectiveFrom, createdById|null, reason, createdAt,
publishedAt|null }`.

The snapshot envelope comes from `rulesEngine.versionSnapshot`:

```json
{ "baseVersion": 1, "changes": { "maxRescueDrivers": 5 },
  "config": { "...all 19 config fields; money as decimal strings": "" },
  "cycle": { "name": "DAI4 2026-11-28", "date": "2026-11-27T22:00:00.000Z", "stationCode": "DAI4" } }
```

- Snapshots written before v1.3.0 have 17 config fields and no
  `cycle.stationCode`. They are not rewritten; missing staffing fields read as
  `FIXED` with ratio 4, and a missing station reads as `UNASSIGNED`.

- `baseVersion` and `changes` are `null` for v1.
- Baselines created by the modular migration also carry `legacyBaseline: true`.
- Drafts and published versions share one version sequence, so
  `config.version` can skip numbers.

**Publish rules.**

- `400` for a bad version or reason. `404` for an unknown version.
- `409` if the version is already `PUBLISHED`, `effectiveFrom` is still in the
  future, the draft is stale (`baseVersion` ≠ the current `config.version`), it
  no longer changes anything, it was published concurrently, or the config is
  frozen.
- On publish, `version.effectiveFrom`, `publishedAt` and `config.effectiveFrom`
  are all set to the publish time.
- Audit actions are `CYCLE_CONFIG_CREATED`, `CONFIG_VERSION_DRAFTED` and
  `CONFIG_VERSION_PUBLISHED`. Every changed field also writes a ConfigHistory
  row.

## Cycles, routes, shipments, assignments

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/cycles` | O Op V:OPERATIONS_READ\|PAYROLL_READ\|FINANCIAL_READ | page of cycles with `stationCode` (no money). Optional `?stationCodes=DAI4,DAI3` (normalized; an empty value or invalid code returns `400`) |
| GET | `/api/cycles/:cycleId/routes` | O Op V:OPERATIONS_READ | page of routes |
| GET | `/api/cycles/:cycleId/shipments` | O Op V:OPERATIONS_READ | `?status=INDUCTED\|ASSIGNED\|DELIVERED\|RETURNED\|UNRESOLVED` |
| GET | `/api/cycles/:cycleId/assignments` | O Op V:OPERATIONS_READ | financial keys (such as `configSnapshot`) are stripped |
| POST | `/api/cycles/:cycleId/close` | O | `{ reason }`. Needs `INDUCTION_COMPLETE`, every assignment returned and every shipment finalized, otherwise `409`. Audited. |

Cycle status goes `ACTIVE` → `INDUCTION_COMPLETE` → `CLOSED`.

## Station integration

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| POST | `/api/station/induct-events` | O Op key:STATION_INDUCT | `{ shipmentId, routeId, cycleId, inductedAt, sourceEventId }` | `201 { duplicate:false, shipment }` / `200` duplicate |
| POST | `/api/station/cycles/:cycleId/complete-induction` | O Op (JWT) | none | cycle `INDUCTION_COMPLETE`. Audited `INDUCTION_COMPLETED`; repeating it is a no-op. |
| GET | `/api/station/cycles/:cycleId/progress` | O Op V:OPERATIONS_READ | | `{ cycleId, stationCode, staffingMode, status, inductionCompletedAt, routeCount, totalShipments, requiredRegularDrivers, requiredRescueDrivers, maxRescueDrivers (= requiredRescueDrivers), maxDriverCapacity, routes[] }` |
| POST | `/api/station/import` | O Op (JWT) | multipart `file`, `importApprovalId` | import report |

- The first induct for a route in a cycle creates the route. The cycle must be
  `ACTIVE`.
- Re-sending a shipment with a different route or `inductedAt` returns `409`.
- New events are audited `STATION_INDUCT_EVENT`, with the user or credential as
  actor. Replays write no audit.

## On-Road integration (legacy feed, unchanged payloads)

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| POST | `/api/on-road/assignment-events` | O Op key:ON_ROAD_ASSIGN | assignment event | `201 { duplicate:false, assignment, staffing }`; `200` duplicate; `409 { rejected:true, policyException }` for a second REGULAR on a strict route; `409 { error, details:[violations] }` for other policy limits |
| POST | `/api/on-road/return-events` | O Op key:ON_ROAD_RETURN | return event | `201 { duplicate:false, delivered, returned, unresolved, payroll, staffing }`; `200` duplicate |
| POST | `/api/on-road/import/assignments` | O Op (JWT) | multipart `file`, `importApprovalId` | import report |
| POST | `/api/on-road/import/returns` | O Op (JWT) | multipart `file`, `importApprovalId` | import report |

**Assignment event.**

```
{ cycleId, routeId, driverId, assignmentId, assignedShipmentIds: [1..5000], assignedAt, type?: REGULAR|RESCUE, sourceEventId }
```

- The cycle must not be `CLOSED`. The route must exist in the cycle and the
  driver must be active. The config must be effective (`409`).
- Every shipment must be on that route, `INDUCTED` and unallocated.
- A driver can hold one assignment per route and type.
- `409` if the driver already holds a RouteAuthorization for the same
  cycle, route and type. Those shipments must be claimed through
  `/api/driver/claims`.
- The policy counts active route authorizations together with non-claim
  assignments:
  - `SINGLE_REGULAR_DRIVER` returns the `{ rejected, policyException }` shape
    and records an `OVER_CAPACITY` exception.
  - `ROUTE_DRIVER_LIMIT` and `DRIVER_ROUTE_LIMIT` return
    `409 { details:[{code,message}] }`.
  - Under VOLUME, a driver whose total shipments in the cycle would exceed
    `maxShipmentsPerDriver` gets `409 { details:[{ code:
    "VOLUME_DRIVER_SHIPMENT_LIMIT", max, current, requested }] }`. FIXED keeps
    its per-assignment checks.
  - Other soft breaches are accepted and reported through `staffing`.
- The assignment stores `rulesEngine.buildAssignmentSnapshot(config)`.

**Return event.**

```
{ cycleId, driverId, assignmentId, assignedCount, returnedAt, sourceEventId,
  results: [{ shipmentId, outcome: DELIVERED|RETURNED|UNRESOLVED, reason? }] }
```

- `driverId` must match the assignment's driver. `results` must cover every
  allocated shipment exactly once. Any outcome other than `DELIVERED` needs a
  `reason`. `returnedAt` must be on or after `assignedAt`.
- Only one return per assignment (`409`). It is also `409` if the assignment is
  a claim and its driver has already reported results.
- In the same transaction it records results (`occurredAt = returnedAt`),
  creates the DAILY payroll record and calculates it, and rebuilds the weekly
  and cycle summaries.
- A legacy snapshot (`legacySnapshot: true`) still commits the results, but
  returns `payroll: null, payrollReviewRequired: true, payrollException`
  (`details.code = LEGACY_PAYROLL_REVIEW_REQUIRED`). Until resolved, that
  assignment contributes nothing to financial totals.
- New events are audited (`ON_ROAD_ASSIGNMENT_EVENT`, `ON_ROAD_RETURN_EVENT`).

**Response visibility.** Only a human OWNER receives financial keys
(`configSnapshot`, `payroll`, amounts). OPERATIONS users and every API key get
the stripped response, replays included.

**Import uploads.**

- One `.csv`/`.xlsx` file in `file`, up to 5 MB, 5000 rows and 50 columns.
- `importApprovalId` must refer to an Owner approval of the matching kind that
  is not expired or revoked, and whose issuing Owner is still active (`403`
  otherwise).
- Headers are case-insensitive, and unknown headers return `422`.
- The whole file is validated first. Any error returns
  `422 { error, errorCount, errors:[{row,field,message}], applied:0 }`.
- A valid file runs each event through the JSON service, one transaction per
  event, and returns `200 { importApprovalId, kind, fileName, totalRows,
  blankRowsIgnored, events, created, duplicates, rejected, failed, items[] }`.
- Audit rows: `IMPORT_<KIND>_STARTED`, then `_REJECTED` or `_COMPLETED`. If the
  final audit row can't be written after events have committed, the response
  still succeeds with `auditWarning`.
- XLSX cells must be plain text: no formulas and no Excel dates. Numeric cells
  are allowed only in `assignedCount`.

| Kind | Required headers | Optional | Template |
|---|---|---|---|
| STATION | `shipmentId, routeId, cycleId, inductedAt, sourceEventId` | | `examples/station-import-template.csv` |
| ASSIGNMENTS | `driverId, routeId, cycleId, assignmentId, assignedShipmentIds` (`;`-separated), `assignedAt, sourceEventId` | `type` | `examples/assignments-import-template.csv` |
| RETURNS | `driverId, cycleId, assignmentId, assignedCount, returnedAt, sourceEventId, shipmentId, outcome` | `reason` | `examples/returns-import-template.csv` |

RETURNS rows are grouped into one event per `(cycleId, assignmentId,
sourceEventId)`, and each group must have exactly `assignedCount` rows.

## Route authorizations (Operations)

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| POST | `/api/assignments/route-authorizations` | O Op | `{ cycleId, routeId (external), driverId (external), type?: REGULAR\|RESCUE }` | `201` authorization |
| GET | `/api/assignments/route-authorizations` | O Op V:OPERATIONS_READ | `?cycleId&active=true&page&limit` | page |
| POST | `/api/assignments/route-authorizations/:id/revoke` | O Op | `{ reason? }` | authorization |

- An authorization is `{ id, cycleId, routeId (internal), driverId (internal),
  type, configSnapshot, assignedById, createdAt, revokedAt, route:{routeId},
  driver:{driverId,name} }`. Anyone other than OWNER gets it without
  `configSnapshot`.
- **Create errors.**
  - `400` validation.
  - `404` cycle, route, or active driver not found.
  - `409` if any of these apply:
    - the cycle is `CLOSED`
    - the driver has no active DRIVER user
    - there is no config, or the config is not yet effective
    - the driver is already authorized, or a previous authorization for the
      same (cycle, route, driver, type) was revoked (it can't be re-issued)
    - a policy violation: `details:[{code,message}]` with
      `SINGLE_REGULAR_DRIVER`, `ROUTE_DRIVER_LIMIT` or `DRIVER_ROUTE_LIMIT`
- The authorization freezes `rulesEngine.buildAssignmentSnapshot(config)`, and
  claims reuse it.
- **Revoke errors.** `404`. `409` if it's already revoked, or if shipments have
  already been claimed under it.
- Audit actions: `ROUTE_AUTHORIZATION_CREATED`, `ROUTE_AUTHORIZATION_REVOKED`.

## Driver self-service

Every route here needs a DRIVER JWT. The driver is always the caller's linked
active Driver and is never taken from the body. API keys are not accepted.

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/driver/routes` | | `{ items:[{ id, cycleId, type, createdAt, routeId, routeShipmentCount, cycle:{name,date,status}, assignmentId\|null, claimedCount, claimsOpen }] }` (active, own) |
| GET | `/api/driver/routes/:authorizationId/shipments` | `?page&limit` | `{ routeAuthorizationId, items:[{shipmentId,inductedAt}], total, page, limit }`: INDUCTED, unclaimed shipments. `403` someone else's grant; `404`; `409` revoked |
| POST | `/api/driver/claims` | `{ routeAuthorizationId, shipmentIds:[1..500 unique external], sourceEventId }` | `201 { duplicate:false, created, claimedShipmentIds, assignment }`; `200` replay |
| GET | `/api/driver/assignments` | `?page&limit` | page of own assignments with `routeId` and `cycle` |
| POST | `/api/driver/assignments/:id/results` | `{ results:[{ shipmentId, outcome, reason?, deliveredAt? }] (1..500), sourceEventId, returnedAt? }` | `201 { duplicate:false, assignmentId, recorded, reportedCount, pendingCount, finalized }`; `200` replay |
| GET | `/api/driver/history` | `?page&limit` | returned assignments only, plus `results[]` |
| GET | `/api/driver/earnings` | `?from&to` | `{ driverId, currency:"EGP", daily[], weekly[], cycles[] }` |

**Claims.**

- The first claim creates one Assignment per authorization
  (`assignmentId = "RA-<authorizationId>"`, `claimMode: true`, using the
  authorization's snapshot). Later claims append shipments.
- Claimed shipments become `ASSIGNED`. Staffing is re-evaluated in the same
  transaction.
- Errors:
  - `400` if a shipment is not on the authorized route.
  - `403` if it's another driver's grant. `404` if the grant is unknown.
  - `409` if any of these apply:
    - the grant is revoked, or the cycle is `CLOSED`
    - the snapshot is not effective yet
    - claims are frozen because a result already exists
    - shipments are unavailable (`details.unavailableShipmentIds`)
    - the claim would make this assignment exceed `maxShipmentsPerDriver`
      (plain 409, no details)
    - under VOLUME, the driver's total across the cycle would exceed it:
      `details:[{ code: "VOLUME_DRIVER_SHIPMENT_LIMIT", max, current, requested }]`
- Audit action: `DRIVER_SHIPMENTS_CLAIMED`.

**Results.**

- `outcome` is `DELIVERED`, `RETURNED`, `UNRESOLVED` or `UNDELIVERED`.
  `UNDELIVERED` is stored as `RETURNED`.
- `reason` (up to 1000 characters) is required for anything other than
  `DELIVERED`.
- `deliveredAt` sets that result's `occurredAt` (default: now). It can't be
  earlier than `assignedAt` or more than 5 minutes in the future.
- Results can be reported in several batches.
- The batch that reports the last claimed shipment finalizes the assignment.
  The response then also has `finalized: true, delivered, returned, unresolved,
  returnedAt, payroll`, where `payroll` is the driver's own DAILY record,
  calculated once in the same transaction.
- `returnedAt` is accepted only on that final batch. When omitted, it defaults
  to the later of now and the latest result.
- Errors:
  - `400` if a shipment isn't on this assignment (`details.shipmentIds`), or
    for timestamp rules.
  - `403` if the assignment belongs to another driver. `404` if it doesn't
    exist.
  - `409` if any of these apply:
    - the assignment isn't a claim (legacy assignments use the On-Road return
      feed)
    - it is already final
    - the cycle is `CLOSED`
    - a shipment has already been reported (`details.shipmentIds`)
- Audit actions: `DRIVER_RESULTS_RECORDED`, `DRIVER_ASSIGNMENT_FINALIZED`.

**Earnings.**

- `daily[]` holds the driver's own DAILY records that are not `DRAFT` (up to
  500). Each has `adjustments[]`, `adjustmentAmount` and `netAmount`.
- `weekly[]` holds the driver's own weekly summaries (up to 104).
- `cycles[]` holds per-cycle totals derived from `daily`.
- `from`/`to` filter on `periodStart`/`weekStart`.

## Staffing and exceptions

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/staffing/cycles/:cycleId/evaluate` | O Op V:OPERATIONS_READ | Preview only: `persisted:false`, `findings[]` |
| POST | `/api/staffing/cycles/:cycleId/evaluate` | O Op | Upserts exceptions by fingerprint |
| GET | `/api/staffing/cycles/:cycleId/exceptions` | O Op V:OPERATIONS_READ | `?status=OPEN\|RESOLVED\|DISMISSED&type=...` |
| POST | `/api/staffing/exceptions/:id/resolve` | O Op | `{ status: RESOLVED\|DISMISSED, reason }`. Audited. |

- The report includes `staffingMode`, `totalInductedShipments`,
  `maxShipmentsPerDriver`, `rescueDriversPerRegularDrivers`, required regular
  and rescue drivers, actual drivers, route capacity and `routeCapacitySource`
  (`CONFIG`, `DERIVED`, or `UNBOUNDED` for a VOLUME route with
  `routeCapacity: null`), max driver capacity and its source,
  `shipmentTargetPerRoute`, `maxDriversPerRoute` and
  `maxConcurrentRoutesPerDriver`. Per-route detail includes `shipmentTarget`
  and `shipmentTargetVariance`. Per-driver workloads are included too.
- **Required headcount.** FIXED: regular = routes × `regularDriversPerRoute`,
  rescue = `maxRescueDrivers`. VOLUME: regular = `ceil(inducted shipments /
  maxShipmentsPerDriver)`, rescue = `ceil(regular /
  rescueDriversPerRegularDrivers)`. Zero shipments need zero drivers; 267
  shipments at 70/4 need 4 regular + 1 rescue. Under VOLUME, `maxRescueDrivers`
  in the report is that computed rescue requirement, not the legacy pool, and
  each route's requirement is `ceil(route shipments / maxShipmentsPerDriver)`.
  These are requirements only; Operations still chooses named drivers.
- Exception types: `OVER_CAPACITY`, `RESCUE_LIMIT_EXCEEDED`, `UNDER_STAFFED`,
  `UNRESOLVED_SHIPMENTS`, `OTHER`.
- Finding codes include `ROUTE_OVERSIZED`, `ROUTE_UNDER_STAFFED`,
  `ROUTE_REGULAR_EXCESS`, `STRICT_ROUTE_MULTIPLE_DRIVERS`,
  `ROUTE_DRIVER_LIMIT`, `ASSIGNMENT_ABOVE_MAX`, `ASSIGNMENT_BELOW_MIN`,
  `ASSIGNMENT_UNRESOLVED`, `DRIVER_WORKLOAD_EXCEEDED`, `DRIVER_ROUTE_LIMIT`,
  `CYCLE_RESCUE_LIMIT`, `CYCLE_TOTAL_CAPACITY` and
  `CONFIG_CAPACITY_BELOW_REQUIREMENT`.

## Payroll

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/api/payroll` | O V:PAYROLL_READ | `?status&period=DAILY\|WEEKLY&cycleId&driverId&from&to&page&limit` | page of PayrollRecord |
| GET | `/api/payroll/weekly` | O V:PAYROLL_READ | `?driverId&weekStart&from&to&page&limit` | page of WeeklyPayrollSummary |
| GET | `/api/payroll/cycles/:cycleId/summaries` | O V:PAYROLL_READ | `?driverId&page&limit` | page of CyclePayrollSummary (not payable) |
| GET | `/api/payroll/:id` | O V:PAYROLL_READ | | record with driver, assignment, adjustments, approvedBy |
| POST | `/api/payroll/calculate` | O Op | `{ assignmentId }` (internal UUID) | `201 { created:true, record, weeklySummary }` / `200 { created:false, record }` |
| POST | `/api/payroll/roll-up-weekly` | O Op | `{ driverId (internal), cycleId?, weekStart? }` (at least one of the last two) | WeeklyPayrollSummary |
| POST | `/api/payroll/:id/submit-for-review` | O Op | | `CALCULATED` → `UNDER_REVIEW` |
| POST | `/api/payroll/:id/approve` | **O only** | | `UNDER_REVIEW` → `APPROVED` |
| POST | `/api/payroll/:id/lock` | **O only** | | `APPROVED` → `LOCKED` |
| POST | `/api/payroll/:id/adjustments` | **O only** | `{ amount (signed, non-zero), reason, sourceEventId }` | `201 { duplicate:false, adjustment, weeklySummary, ... }` / `200` duplicate |

- OPERATIONS gets money-free responses from calculate, roll-up and submit
  (`payrollOperationalView` / `weeklyOperationalView` whitelists). It can drive
  the workflow but never sees amounts.
- Pay is computed from the assignment's own snapshot:
  - REGULAR: `payableRoutes = 1`, so `fixedWagePerRegularRoute + delivered ×
    incentivePerDeliveredShipment`.
  - RESCUE: `payableRoutes = 0`, so `fixedRescueWage + delivered ×
    rescueDeliveryIncentive` (when configured).
  - Example: 250 + 60 × 10 = **850.00**.
- Transitions are guarded compare-and-set updates and are audited. A
  wrong-status call returns `409`.
- DAILY records are never recalculated. A legacy snapshot returns `422`.
- Adjustments apply only to `APPROVED`/`LOCKED` DAILY records, which
  themselves stay unchanged.
- Weekly summaries (Cairo Monday–Sunday, across cycles) and cycle summaries are
  rebuilt from DAILY records that are not `DRAFT`, plus their adjustments.
  `breakdown.payable` is `false`.

## Reports, import approvals, audit

| Method | Path | Access | Response |
|---|---|---|---|
| GET | `/api/reports/cycles/:cycleId/operational` | O Op V:OPERATIONS_READ | routes, `stationCode`, `staffingMode`, shipments by status, required regular/rescue and actual drivers, delivery success rate, open exceptions (no money) |
| GET | `/api/reports/cycles/:cycleId/financial` | O V:FINANCIAL_READ | `baseAmount, adjustmentAmount, totalAmount, routeEarnings, shipmentIncentive, payableRegularRoutes, deliveredShipments, payrollRecords, statusTotals, cycleBudget, remainingBudget, budgetExceeded, dailyRecordsOnly:true` |
| GET | `/api/reports/weekly?weekStart=<ISO>` | O V:FINANCIAL_READ | the same totals for the Cairo week, plus `weeklyBudgetScope:"PER_CYCLE"` and `limits[]` |
| GET | `/api/reports/scope/operational` | O Op V:OPERATIONS_READ | station/cycle/period operational aggregate (no money); see below |
| GET | `/api/reports/scope/financial` | O V:FINANCIAL_READ | station/cycle/period recorded wages; see below |
| POST | `/api/import-approvals` | O | `{ kind: STATION\|ASSIGNMENTS\|RETURNS, expiresAt (future), reason }` → `201` |
| GET | `/api/import-approvals` | O | page |
| POST | `/api/import-approvals/:id/revoke` | O | `{ reason }` |
| GET | `/api/audit-logs` | O V:AUDIT_READ | page |

### Station, cycle and period reports

`GET /api/reports/scope/operational` and `GET /api/reports/scope/financial`
aggregate any mix of stations and cycles over a period. They are read-only and
never choose a cycle to mutate; workflow endpoints still take one explicit
`cycleId`.

**Access.** The two grants are independent.

- Operational: OWNER, OPERATIONS, or VIEWER with `OPERATIONS_READ`. The
  response passes through the financial-key filter and carries no money.
- Financial: OWNER, or VIEWER with `FINANCIAL_READ`. OPERATIONS and DRIVER get
  `403`. `PAYROLL_READ` does not grant it.
- DRIVER gets `403` on both. VIEWER access is `GET`/`HEAD` only.

**Query** (all optional; any other key returns `400`):

| Param | Format | Meaning |
|---|---|---|
| `stationCodes` | comma-separated, ≤200 | Normalized station codes, deduplicated. Omit for all stations. |
| `cycleIds` | comma-separated, ≤200 | Internal cycle UUIDs, deduplicated. Omit for all cycles. Unknown ids return `400` with `details.cycleIds`. |
| `from` | `YYYY-MM-DD` | First Africa/Cairo day, inclusive |
| `to` | `YYYY-MM-DD` | Last Africa/Cairo day, inclusive |

- `stationCodes` and `cycleIds` combine as **AND** (intersection). A cycle id
  at a station outside `stationCodes` is silently left out, not an error.
- `400` for: an empty list or empty entry (`DAI4,`), a repeated parameter, an
  invalid station code, more than 200 entries, a date that is not a real
  `YYYY-MM-DD` calendar day, or `from` after `to`.
- The window is half-open in Cairo time: `[from 00:00, (to + 1 day) 00:00)`.
  This handles DST because day boundaries are computed by the calendar, not by
  adding 24 hours. Omitting `from` or `to` leaves that side open.
- Daily, weekly (any user-chosen start day plus 6, inclusive), monthly and all
  dates are all just `from`/`to` choices made by the client.
- **Cycles in scope:** a cycle matching the filters is included when no period
  is set, when its own Cairo `date` falls in the period, or when it has
  in-window activity (an in-window shipment for operational, an in-window DAILY
  payroll record for financial).
- Both reports read in one `REPEATABLE READ` transaction.

**Operational response.**

```
{ summary: { inductedShipments, routeCount, cycleCount, stationCount,
             requiredRegularDrivers, requiredRescueDrivers,
             regularDriverShiftsAssigned, rescueDriverShiftsAssigned,
             distinctRegularDrivers, distinctRescueDrivers,
             completedAssignments, deliverySuccessRate,
             shipments: { INDUCTED, ASSIGNED, DELIVERED, RETURNED, UNRESOLVED } },
  cycles: [{ cycleId, stationCode, name, date, inductedShipments,
             requiredRegularDrivers, requiredRescueDrivers,
             regularDriverShiftsAssigned, rescueDriverShiftsAssigned }],
  exceptions: [OperationalException with resolvedBy { id, email, name }] }
```

- Shipments are windowed by `inductedAt`. `shipments` counts their current
  status. `deliverySuccessRate = DELIVERED / inductedShipments`, or 0 when
  there are none.
- **Requirements** are computed per cycle and per Cairo induction day, then
  added up as **driver shifts**. A week or month is never re-ceiled as one block
  of volume, and the total is not a count of distinct people.
  - VOLUME day: regular = `ceil(shipments / maxShipmentsPerDriver)`, rescue =
    `ceil(regular / rescueDriversPerRegularDrivers)`.
  - FIXED day (legacy): regular = routes with shipments that day ×
    `regularDriversPerRoute`, rescue = that cycle's `maxRescueDrivers` pool for
    each cycle-day.
- **Actual staffing** is separate from requirements:
  - `*DriverShiftsAssigned` counts distinct (cycle, Cairo induction day,
    driver, assignment type) across every day touched by the assignment's
    in-window allocated shipments.
  - `distinct*Drivers` counts distinct people across the whole scope.
  - `completedAssignments` counts each distinct in-scope assignment with
    `returnedAt` once.
- `stationCount` counts distinct `stationCode` values; `UNASSIGNED` is one.
- `exceptions` lists every staffing exception of the in-scope cycles (any
  status, newest first) and is not filtered by period.
- `cycles[]` has one row per in-scope cycle (zeros when nothing is in the
  window), ordered by `date`, `stationCode`, `cycleId`.

**Financial response** (the "Total wages spent · EGP" card).

```
{ summary: { totalWagesSpent, regularRouteWages, rescueWages, shipmentFees,
             adjustmentAmount, recordCount },
  cycles: [{ cycleId, stationCode, name, date, totalWagesSpent,
             regularRouteWages, rescueWages, shipmentFees, adjustmentAmount,
             recordCount }] }
```

- Includes only **DAILY** payroll records that are not `DRAFT`, with
  `periodStart` in the window. Weekly and cycle summary rows are never added.
- `regularRouteWages` and `rescueWages` are `routeEarnings` on REGULAR and
  RESCUE records. `shipmentFees` is `shipmentIncentive`, which is paid on
  delivered shipments only. `adjustmentAmount` is the signed sum of adjustments
  attached to those records. Adjustments count in the record's period, not by
  their own creation time.
- `totalWagesSpent` is the records' `totalAmount` plus attached adjustments,
  i.e. `regularRouteWages + rescueWages + shipmentFees + adjustmentAmount`. It
  is computed with exact decimals and returned as
  2-decimal strings (EGP). It is recorded payroll cost, **not** confirmation of
  a bank payment.
- Example: one regular route at configured 800 EGP/route and 8 EGP/delivered
  shipment with 60 delivered gives `"1280.00"` before rescue wages and
  adjustments. These rates are an illustration, not defaults.

For a VIEWER, `GET /api/audit-logs` strips secret-like keys (`hash`, `secret`,
`token`, `password`, `apiKey`). An entry counts as financial when its entity or
action concerns payroll, adjustments, weekly summaries, config, budgets, wages,
incentives or finance, or when its before/after holds a financial field. A
financial entry requires **both** `PAYROLL_READ` and `FINANCIAL_READ`. A viewer
missing either gets it back with `before`, `after` and `reason` set to `null`,
`redacted: true` and `redactedRequires[]` listing the missing grants.

A VIEWER with `PAYROLL_READ` alone still sees payroll amounts on the
`/api/payroll` endpoints. This is by design; only the financial reports
(including `/api/reports/scope/financial`), config rates and financial audit
detail need `FINANCIAL_READ`. `PAYROLL_READ` never grants a scope report.

## Examples

Sample UUIDs (`8b1c6f0e-…` and similar) must be replaced with ids from your
own responses.

| File | Endpoint |
|---|---|
| `create-staff-user.json` | `POST /api/auth/users` (OPERATIONS user) |
| `create-finance-viewer.json` | `POST /api/auth/users` (Finance = VIEWER with FINANCIAL_READ + PAYROLL_READ) |
| `create-driver-user.json` | `POST /api/auth/users` (DRIVER linked to an internal Driver id) |
| `create-integration-credential.json` | `POST /api/integrations/credentials` |
| `create-cycle.json` | `POST /api/config/cycles` (legacy FIXED) |
| `create-cycle-volume.json` | `POST /api/config/cycles` (VOLUME, station `DAI4`, illustrative 800/8 rates) |
| `update-config.json` | `PATCH /api/config/cycles/:cycleId` |
| `config-draft.json` | `POST /api/config/cycles/:cycleId/versions` |
| `config-publish.json` | `POST /api/config/cycles/:cycleId/versions/:version/publish` |
| `create-driver.json` | `POST /api/drivers` |
| `station-induct-event.json` | `POST /api/station/induct-events` |
| `assignment-event-regular.json`, `assignment-event-rescue.json` | `POST /api/on-road/assignment-events` |
| `return-event-regular-850.json` | `POST /api/on-road/return-events` |
| `expected-payroll-regular-850.json` | expected key fields of the resulting payroll record (Owner view); raw Decimal fields may serialize unpadded (`"850"`), so compare numerically |
| `payroll-calculate.json` | `POST /api/payroll/calculate` |
| `payroll-adjustment.json` | `POST /api/payroll/:id/adjustments` (Owner) |
| `route-authorization.json` | `POST /api/assignments/route-authorizations` |
| `driver-claim.json` | `POST /api/driver/claims` |
| `driver-results.json` | `POST /api/driver/assignments/:id/results` |
| `import-approval.json` | `POST /api/import-approvals` |
| `*-import-template.csv` | upload templates |

## Limits

- 1000 requests/min on `/api`, 100 logins per 15 min, and
  `INTEGRATION_RATE_LIMIT_PER_MINUTE` (default 600) per API key.
- JSON body 2 MB. Upload 5 MB, 5000 rows.
- 5000 IDs per legacy assignment or return. 500 per driver claim or result
  batch.
