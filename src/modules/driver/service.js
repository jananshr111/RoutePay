const { text, timestamp, object, fail, page } = require('../../utils/validation');
const { serializable, lockCycle } = require('../../utils/transaction');
const { hash } = require('../../utils/events');
const { auditData } = require('../../utils/audit');
const rules = require('../../domain/rulesEngine');
const repo = require('./repository');

const TYPES = ['REGULAR', 'RESCUE'];
// UNDELIVERED is accepted as an alias and stored canonically as RETURNED.
const OUTCOME_ALIASES = { DELIVERED: 'DELIVERED', RETURNED: 'RETURNED', UNRESOLVED: 'UNRESOLVED', UNDELIVERED: 'RETURNED' };
const MAX_BATCH = 500;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_DAILY = 500;
const MAX_WEEKLY = 104;

function rejectUnknown(input, allowed, name) {
  const unknown = Object.keys(input).filter(k => !allowed.includes(k));
  if (unknown.length) fail(400, `${name} contains unsupported field(s): ${unknown.join(', ')}`);
}

function notInFuture(date, name, now) {
  if (date.getTime() > now.getTime() + CLOCK_SKEW_MS) fail(400, `${name} cannot be in the future`);
  return date;
}

function idList(value, name) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_BATCH) fail(400, `${name} must contain 1 to ${MAX_BATCH} shipment IDs`);
  const ids = value.map(id => text(id, 'shipmentId'));
  if (new Set(ids).size !== ids.length) fail(400, `Duplicate shipment IDs in ${name}`);
  return ids.sort();
}

async function resolveDriver(db, userId) {
  const user = await repo.findUserDriverLink(db, userId);
  if (!user || !user.isActive || user.role !== 'DRIVER' || !user.driverId) fail(403, 'A driver account linked to an active driver is required');
  const driver = await repo.findDriverById(db, user.driverId);
  if (!driver || !driver.isActive) fail(403, 'A driver account linked to an active driver is required');
  return driver;
}

// The idempotency key and ownership checks are derived from the pre-transaction
// driver; a user relinked meanwhile must retry rather than act as either driver.
async function currentDriver(tx, userId, expected) {
  const driver = await resolveDriver(tx, userId);
  if (driver.id !== expected.id) fail(409, 'Driver account link changed; retry the request');
  return driver;
}

// Driver idempotency keys are namespaced by driver so one driver's
// sourceEventId can never replay another driver's private response.
async function driverReplay(tx, key, event) {
  const existing = await repo.findIdempotencyKey(tx, key);
  if (!existing) return null;
  if (existing.requestHash !== hash(event)) fail(409, 'Source event ID has already been used with a different payload');
  return { ...existing.responseSnapshot, duplicate: true };
}
async function driverRemember(tx, key, endpoint, event, response) {
  await repo.createIdempotencyKey(tx, { key, endpoint, requestHash: hash(event), responseSnapshot: JSON.parse(JSON.stringify(response)) });
  return response;
}

function authorizationPolicyInputs({ routeGrants, routeAssignments, driverGrants, driverAssignments, grantAssignments }) {
  const returnedByGrant = new Map(grantAssignments.map(a => [a.routeAuthorizationId, a.returnedAt]));
  return {
    routeAssignments: [
      ...routeGrants.map(g => ({ driverId: g.driverId, type: g.type })),
      ...routeAssignments.filter(a => !a.routeAuthorizationId).map(a => ({ driverId: a.driverId, type: a.type })),
    ],
    driverAssignments: [
      ...driverGrants.map(g => ({ routeId: g.routeId, returnedAt: returnedByGrant.get(g.id) ?? null })),
      ...driverAssignments.filter(a => !a.routeAuthorizationId).map(a => ({ routeId: a.routeId, returnedAt: a.returnedAt })),
    ],
  };
}

// Shared by route authorizations and the legacy On-Road assignment feed: active
// grants count as route/driver occupancy alongside non-grant assignments.
async function assignmentPolicy(tx, { config, cycleId, routeId, driverId, type, now = new Date() }) {
  const [routeGrants, routeAssignments, driverGrants, driverAssignments] = await Promise.all([
    repo.activeAuthorizationsForRoute(tx, routeId),
    repo.assignmentsForRoute(tx, routeId),
    repo.activeAuthorizationsForDriver(tx, cycleId, driverId),
    repo.assignmentsForDriverInCycle(tx, cycleId, driverId),
  ]);
  const grantAssignments = await repo.assignmentsByAuthorizationIds(tx, driverGrants.map(g => g.id));
  return rules.evaluateAssignmentPolicy({
    config, routeId, driverId, type, now,
    ...authorizationPolicyInputs({ routeGrants, routeAssignments, driverGrants, driverAssignments, grantAssignments }),
  });
}

// ---------------------------------------------------------------------------
// Operations: route authorizations
// ---------------------------------------------------------------------------

function validateAuthorization(input) {
  object(input, 'routeAuthorization');
  rejectUnknown(input, ['cycleId', 'routeId', 'driverId', 'type'], 'routeAuthorization');
  const type = input.type ?? 'REGULAR';
  if (!TYPES.includes(type)) fail(400, 'type must be REGULAR or RESCUE');
  return { cycleId: text(input.cycleId, 'cycleId'), routeId: text(input.routeId, 'routeId'), driverId: text(input.driverId, 'driverId'), type };
}

async function createRouteAuthorization(input, actorUserId) {
  const e = validateAuthorization(input);
  return serializable(async tx => {
    const cycle = await lockCycle(tx, e.cycleId);
    if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
    const route = await repo.findRoute(tx, e.cycleId, e.routeId);
    if (!route) fail(404, 'Route not found in cycle');
    const driver = await repo.findDriverByExternalId(tx, e.driverId);
    if (!driver || !driver.isActive) fail(404, 'Active driver profile not found');
    if (!await repo.findActiveDriverUser(tx, driver.id)) fail(409, 'Driver has no active DRIVER account to use a route authorization');
    const config = await repo.findConfig(tx, e.cycleId);
    if (!config) fail(409, 'A published cycle configuration is required before route authorizations');
    const now = new Date();
    rules.assertConfigEffective(config, now);
    const existing = await repo.findAuthorizationByKey(tx, { cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type });
    if (existing) fail(409, existing.revokedAt ? 'This route authorization was revoked and cannot be re-issued for the same driver, route and type' : 'Driver is already authorized for this route and type');

    const policy = await assignmentPolicy(tx, { config, cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type, now });
    if (!policy.allowed) throw Object.assign(new Error(policy.violations.map(v => v.message).join('; ')), { status: 409, details: policy.violations });

    const authorization = await repo.createAuthorization(tx, {
      cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type,
      configSnapshot: rules.buildAssignmentSnapshot(config), assignedById: actorUserId,
    });
    await repo.createAudit(tx, { ...auditData(actorUserId), action: 'ROUTE_AUTHORIZATION_CREATED', entityType: 'RouteAuthorization', entityId: authorization.id, reason: `Driver ${e.driverId} authorized for route ${e.routeId} (${e.type})`, after: { cycleId: e.cycleId, routeId: e.routeId, driverId: e.driverId, type: e.type, configVersion: config.version } });
    return { ...authorization, route: { routeId: route.routeId }, driver: { driverId: driver.driverId, name: driver.name } };
  });
}

async function revokeRouteAuthorization(id, input, actorUserId) {
  text(id, 'id');
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const reason = body.reason === undefined ? 'Route authorization revoked' : text(body.reason, 'reason', 1000);
  const found = await repo.findAuthorization(repo.prisma, id);
  if (!found) fail(404, 'Route authorization not found');
  return serializable(async tx => {
    await lockCycle(tx, found.cycleId);
    const grant = await repo.findAuthorization(tx, id);
    if (grant.revokedAt) fail(409, 'Route authorization is already revoked');
    if (await repo.findAssignmentByAuthorization(tx, id)) fail(409, 'Route authorization already has claimed shipments and cannot be revoked');
    const revoked = await repo.revokeAuthorization(tx, id, new Date());
    await repo.createAudit(tx, { ...auditData(actorUserId), action: 'ROUTE_AUTHORIZATION_REVOKED', entityType: 'RouteAuthorization', entityId: id, reason, before: { revokedAt: null }, after: { revokedAt: revoked.revokedAt } });
    return revoked;
  });
}

async function listRouteAuthorizations(query = {}) {
  const { page: p, limit, skip } = page(query);
  const where = {};
  if (query.cycleId !== undefined) where.cycleId = text(query.cycleId, 'cycleId');
  if (query.active === 'true') where.revokedAt = null;
  const [items, total] = await repo.listAuthorizations(repo.prisma, where, { skip, take: limit });
  return { items, total, page: p, limit };
}

// ---------------------------------------------------------------------------
// Driver self-service
// ---------------------------------------------------------------------------

async function listMyRoutes(userId) {
  const driver = await resolveDriver(repo.prisma, userId);
  const grants = await repo.driverAuthorizations(repo.prisma, driver.id);
  return {
    items: grants.map(g => ({
      id: g.id, cycleId: g.cycleId, type: g.type, createdAt: g.createdAt,
      routeId: g.route.routeId, routeShipmentCount: g.route.shipmentCount, cycle: g.cycle,
      assignmentId: g.assignment ? g.assignment.id : null,
      claimedCount: g.assignment ? g.assignment.assignedCount : 0,
      claimsOpen: g.cycle.status !== 'CLOSED' && (!g.assignment || (!g.assignment.returnedAt && g.assignment._count.deliveryResults === 0)),
    })),
  };
}

async function ownActiveGrant(db, driver, authorizationId) {
  const grant = await repo.findAuthorization(db, text(authorizationId, 'routeAuthorizationId'));
  if (!grant) fail(404, 'Route authorization not found');
  if (grant.driverId !== driver.id) fail(403, 'Route authorization belongs to another driver');
  if (grant.revokedAt) fail(409, 'Route authorization has been revoked');
  return grant;
}

async function listAvailableShipments(userId, authorizationId, query = {}) {
  const driver = await resolveDriver(repo.prisma, userId);
  const grant = await ownActiveGrant(repo.prisma, driver, authorizationId);
  const { page: p, limit, skip } = page(query);
  const [items, total] = await repo.availableShipments(repo.prisma, grant.routeId, { skip, take: limit });
  return { routeAuthorizationId: grant.id, items, total, page: p, limit };
}

function validateClaim(input) {
  object(input, 'claim');
  rejectUnknown(input, ['routeAuthorizationId', 'shipmentIds', 'sourceEventId'], 'claim');
  return { routeAuthorizationId: text(input.routeAuthorizationId, 'routeAuthorizationId'), shipmentIds: idList(input.shipmentIds, 'shipmentIds'), sourceEventId: text(input.sourceEventId, 'sourceEventId') };
}

function assignmentView(a) {
  return {
    id: a.id, assignmentId: a.assignmentId, cycleId: a.cycleId, type: a.type, claimMode: a.claimMode,
    routeAuthorizationId: a.routeAuthorizationId, assignedShipmentIds: a.assignedShipmentIds, assignedCount: a.assignedCount,
    deliveredCount: a.deliveredCount, returnedCount: a.returnedCount, unresolvedCount: a.unresolvedCount,
    assignedAt: a.assignedAt, returnedAt: a.returnedAt,
  };
}

async function claimShipments(userId, input) {
  const e = validateClaim(input);
  const outer = await resolveDriver(repo.prisma, userId);
  const preGrant = await ownActiveGrant(repo.prisma, outer, e.routeAuthorizationId);
  const key = `driver-claim:${outer.id}:${e.sourceEventId}`;
  return serializable(async tx => {
    const cycle = await lockCycle(tx, preGrant.cycleId);
    const driver = await currentDriver(tx, userId, outer);
    const fresh = await repo.findAuthorization(tx, e.routeAuthorizationId);
    if (!fresh || fresh.driverId !== driver.id) fail(403, 'Route authorization belongs to another driver');
    const duplicate = await driverReplay(tx, key, e);
    if (duplicate) return duplicate;
    const grant = await ownActiveGrant(tx, driver, e.routeAuthorizationId);
    if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
    const snapshot = grant.configSnapshot;
    rules.assertConfigEffective(snapshot);

    const existing = await repo.findAssignmentByAuthorization(tx, grant.id);
    if (existing && (existing.returnedAt || await repo.countDeliveryResults(tx, existing.id))) fail(409, 'Claims are frozen once delivery results have been reported');

    const shipments = await repo.shipmentsByExternalIds(tx, grant.cycleId, e.shipmentIds);
    if (shipments.length !== e.shipmentIds.length || shipments.some(s => s.routeId !== grant.routeId)) fail(400, 'Every claimed shipment must exist on the authorized route');
    const taken = shipments.filter(s => s.allocation || s.status !== 'INDUCTED').map(s => s.shipmentId);
    if (taken.length) throw Object.assign(new Error('Some shipments are no longer available to claim'), { status: 409, details: { unavailableShipmentIds: taken.sort() } });

    // Append-only: the DB guard requires the previous list to stay a prefix.
    const claimed = existing ? [...existing.assignedShipmentIds, ...e.shipmentIds] : e.shipmentIds;
    if (Number.isSafeInteger(snapshot.maxShipmentsPerDriver) && claimed.length > snapshot.maxShipmentsPerDriver) fail(409, `Claim would exceed maxShipmentsPerDriver ${snapshot.maxShipmentsPerDriver}`);
    const carried = (await repo.assignmentsForDriverInCycle(tx, grant.cycleId, driver.id)).reduce((n, a) => n + a.assignedCount, 0);
    rules.assertDriverShipmentLimit(snapshot, { currentCount: carried, addedCount: e.shipmentIds.length });

    // The list/count must change before allocations: the allocation trigger
    // only admits shipments already listed on the assignment.
    const assignment = existing
      ? await repo.updateAssignmentShipments(tx, existing.id, claimed)
      : await repo.createAssignment(tx, {
        assignmentId: `RA-${grant.id}`, cycleId: grant.cycleId, routeId: grant.routeId, driverId: driver.id, type: grant.type,
        assignedShipmentIds: claimed, assignedCount: claimed.length, assignedAt: new Date(), sourceEventId: key,
        configSnapshot: snapshot, claimMode: true, routeAuthorizationId: grant.id,
      });
    await repo.createAllocations(tx, assignment.id, shipments.map(s => s.id));
    await repo.markShipments(tx, shipments.map(s => s.id), 'ASSIGNED');
    await repo.createAudit(tx, { ...auditData(userId), action: 'DRIVER_SHIPMENTS_CLAIMED', entityType: 'Assignment', entityId: assignment.id, reason: `Driver claimed ${e.shipmentIds.length} shipment(s) via event ${e.sourceEventId}`, after: { sourceEventId: e.sourceEventId, routeAuthorizationId: grant.id, shipmentIds: e.shipmentIds, assignedCount: claimed.length, created: !existing } });
    await require('../../services/routePlanningStaffingEngine').evaluateCycleStaffing(grant.cycleId, tx);
    return driverRemember(tx, key, 'driver-claim', e, { duplicate: false, created: !existing, claimedShipmentIds: e.shipmentIds, assignment: assignmentView(assignment) });
  });
}

function validateResults(input, now) {
  object(input, 'results');
  rejectUnknown(input, ['results', 'sourceEventId', 'returnedAt'], 'results');
  if (!Array.isArray(input.results) || !input.results.length || input.results.length > MAX_BATCH) fail(400, `results must contain 1 to ${MAX_BATCH} shipment outcomes`);
  const results = input.results.map(row => {
    object(row, 'result');
    rejectUnknown(row, ['shipmentId', 'outcome', 'reason', 'deliveredAt'], 'result');
    const outcome = OUTCOME_ALIASES[row.outcome];
    if (!outcome) fail(400, 'outcome must be DELIVERED, RETURNED, UNRESOLVED or UNDELIVERED');
    const reason = row.reason === null || row.reason === undefined ? null : text(row.reason, 'reason', 1000);
    if (outcome !== 'DELIVERED' && !reason) fail(400, 'Returned and unresolved shipments require a reason');
    const occurredAt = row.deliveredAt === undefined || row.deliveredAt === null ? null : notInFuture(timestamp(row.deliveredAt, 'deliveredAt'), 'deliveredAt', now).toISOString();
    return { shipmentId: text(row.shipmentId, 'shipmentId'), outcome, reason, occurredAt };
  }).sort((a, b) => a.shipmentId.localeCompare(b.shipmentId));
  if (new Set(results.map(r => r.shipmentId)).size !== results.length) fail(400, 'Duplicate shipment outcomes');
  const returnedAt = input.returnedAt === undefined || input.returnedAt === null ? null : notInFuture(timestamp(input.returnedAt, 'returnedAt'), 'returnedAt', now).toISOString();
  return { results, sourceEventId: text(input.sourceEventId, 'sourceEventId'), returnedAt };
}

async function submitResults(userId, assignmentId, input) {
  const now = new Date();
  const e = validateResults(input, now);
  const outer = await resolveDriver(repo.prisma, userId);
  const pre = await repo.findAssignmentWithAllocations(repo.prisma, text(assignmentId, 'assignmentId'));
  if (!pre) fail(404, 'Assignment not found');
  if (pre.driverId !== outer.id) fail(403, 'Assignment belongs to another driver');
  const key = `driver-result:${outer.id}:${e.sourceEventId}`;
  const event = { assignmentId: pre.id, ...e };
  return serializable(async tx => {
    const cycle = await lockCycle(tx, pre.cycleId);
    const driver = await currentDriver(tx, userId, outer);
    const assignment = await repo.findAssignmentWithAllocations(tx, pre.id);
    if (assignment.driverId !== driver.id) fail(403, 'Assignment belongs to another driver');
    const duplicate = await driverReplay(tx, key, event);
    if (duplicate) return duplicate;
    if (!assignment.claimMode) fail(409, 'Only claimed assignments accept driver-reported results; legacy assignments use the On-Road return feed');
    if (assignment.returnedAt) fail(409, 'Final results already recorded; use a payroll adjustment for approved corrections');
    if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');

    const allocated = new Map(assignment.allocations.map(a => [a.shipment.shipmentId, a.shipment]));
    const reported = new Set(assignment.deliveryResults.map(r => r.shipmentId));
    const foreign = e.results.filter(r => !allocated.has(r.shipmentId)).map(r => r.shipmentId);
    if (foreign.length) throw Object.assign(new Error('Results contain shipments not claimed on this assignment'), { status: 400, details: { shipmentIds: foreign } });
    const again = e.results.filter(r => reported.has(allocated.get(r.shipmentId).id)).map(r => r.shipmentId);
    if (again.length) throw Object.assign(new Error('Results were already recorded for some shipments'), { status: 409, details: { shipmentIds: again } });
    const occurred = e.results.map(r => (r.occurredAt ? new Date(r.occurredAt) : now));
    if (occurred.some(d => d < assignment.assignedAt)) fail(400, 'Result timestamps cannot precede the assignment');

    const finalizes = reported.size + e.results.length === assignment.assignedCount;
    if (e.returnedAt && !finalizes) fail(400, 'returnedAt is only accepted on the submission that reports the last claimed shipment');

    await repo.createDeliveryResults(tx, e.results.map((r, i) => ({ assignmentId: assignment.id, shipmentId: allocated.get(r.shipmentId).id, outcome: r.outcome, reason: r.reason, occurredAt: occurred[i], sourceEventId: hash([key, r.shipmentId]) })));
    for (const outcome of ['DELIVERED', 'RETURNED', 'UNRESOLVED']) {
      await repo.markShipments(tx, e.results.filter(r => r.outcome === outcome).map(r => allocated.get(r.shipmentId).id), outcome);
    }
    await repo.createAudit(tx, { ...auditData(userId), action: 'DRIVER_RESULTS_RECORDED', entityType: 'Assignment', entityId: assignment.id, reason: `Driver reported ${e.results.length} result(s) via event ${e.sourceEventId}`, after: { sourceEventId: e.sourceEventId, results: e.results.map(r => ({ shipmentId: r.shipmentId, outcome: r.outcome })), finalized: finalizes } });

    const response = { duplicate: false, assignmentId: assignment.id, recorded: e.results.length, reportedCount: reported.size + e.results.length, pendingCount: assignment.assignedCount - reported.size - e.results.length, finalized: finalizes };
    if (!finalizes) return driverRemember(tx, key, 'driver-result', event, response);

    const prior = assignment.deliveryResults.map(r => r.outcome);
    const all = [...prior, ...e.results.map(r => r.outcome)];
    const delivered = all.filter(o => o === 'DELIVERED').length;
    const returned = all.filter(o => o === 'RETURNED').length;
    const unresolved = all.length - delivered - returned;
    const latest = new Date(Math.max(...occurred.map(d => d.getTime()), ...assignment.deliveryResults.map(r => r.occurredAt.getTime())));
    const returnedAt = e.returnedAt ? new Date(e.returnedAt) : (latest > now ? latest : now);
    if (returnedAt < assignment.assignedAt || returnedAt < latest) fail(400, 'returnedAt cannot precede the assignment or any reported result');
    await repo.finalizeAssignment(tx, assignment.id, { deliveredCount: delivered, returnedCount: returned, unresolvedCount: unresolved, returnedAt });
    const { record } = await require('../../services/payrollCalculationEngine').calculateForAssignment(assignment.id, tx, userId);
    await require('../../services/routePlanningStaffingEngine').evaluateCycleStaffing(assignment.cycleId, tx);
    await repo.createAudit(tx, { ...auditData(userId), action: 'DRIVER_ASSIGNMENT_FINALIZED', entityType: 'Assignment', entityId: assignment.id, reason: `All ${assignment.assignedCount} claimed shipments reported`, after: { delivered, returned, unresolved, returnedAt: returnedAt.toISOString(), payrollRecordId: record ? record.id : null } });
    return driverRemember(tx, key, 'driver-result', event, { ...response, delivered, returned, unresolved, returnedAt, payroll: record ? ownPayrollView(record) : null });
  });
}

function ownPayrollView(r) {
  return { id: r.id, cycleId: r.cycleId, assignmentId: r.assignmentId, periodStart: r.periodStart, periodEnd: r.periodEnd, type: r.type, payableRoutes: r.payableRoutes, routeEarnings: r.routeEarnings, deliveredShipments: r.deliveredShipments, shipmentIncentive: r.shipmentIncentive, totalAmount: r.totalAmount, currency: r.currency, status: r.status, calculatedAt: r.calculatedAt, calculationBreakdown: r.calculationBreakdown };
}

async function listMyAssignments(userId, query = {}, { history = false } = {}) {
  const driver = await resolveDriver(repo.prisma, userId);
  const { page: p, limit, skip } = page(query);
  const [rows, total] = await repo.driverAssignments(repo.prisma, driver.id, { returned: history ? true : undefined, skip, take: limit });
  const items = rows.map(a => ({
    ...assignmentView(a), routeId: a.route.routeId, cycle: a.cycle,
    ...(a.deliveryResults ? { results: a.deliveryResults.map(r => ({ shipmentId: r.shipment.shipmentId, outcome: r.outcome, reason: r.reason, occurredAt: r.occurredAt, recordedAt: r.recordedAt })) } : {}),
  }));
  return { items, total, page: p, limit };
}

function optionalDate(value, name) {
  return value === undefined ? undefined : timestamp(value, name);
}

// Own DAILY records only; weekly and cycle views are derived from the same rows.
async function myEarnings(userId, query = {}) {
  const driver = await resolveDriver(repo.prisma, userId);
  const range = { from: optionalDate(query.from, 'from'), to: optionalDate(query.to, 'to') };
  if (range.from && range.to && range.from > range.to) fail(400, 'from must not be after to');
  const [fetched, fetchedWeekly] = await Promise.all([
    repo.driverPayrollRecords(repo.prisma, driver.id, { ...range, take: MAX_DAILY + 1 }),
    repo.driverWeeklySummaries(repo.prisma, driver.id, { ...range, take: MAX_WEEKLY + 1 }),
  ]);
  const records = fetched.slice(0, MAX_DAILY);
  const weekly = fetchedWeekly.slice(0, MAX_WEEKLY);
  const daily = records.map(r => {
    const adjustmentAmount = rules.sumMoney('0', ...r.adjustments.map(a => a.amount.toString()));
    return { ...ownPayrollView(r), adjustments: r.adjustments, adjustmentAmount, netAmount: rules.sumMoney(r.totalAmount.toString(), adjustmentAmount) };
  });
  const byCycle = new Map();
  for (const d of daily) {
    const c = byCycle.get(d.cycleId) || { cycleId: d.cycleId, currency: d.currency, records: 0, payableRoutes: 0, deliveredShipments: 0, baseAmount: '0.00', adjustmentAmount: '0.00', totalAmount: '0.00' };
    c.records += 1;
    c.payableRoutes += d.payableRoutes;
    c.deliveredShipments += d.deliveredShipments;
    c.baseAmount = rules.sumMoney(c.baseAmount, d.totalAmount.toString());
    c.adjustmentAmount = rules.sumMoney(c.adjustmentAmount, d.adjustmentAmount);
    c.totalAmount = rules.sumMoney(c.totalAmount, d.netAmount);
    byCycle.set(d.cycleId, c);
  }
  // Newest first; when truncated, narrow from/to. Cycle totals cover returned daily rows only.
  return { driverId: driver.driverId, currency: 'EGP', truncated: fetched.length > MAX_DAILY || fetchedWeekly.length > MAX_WEEKLY, daily, weekly, cycles: [...byCycle.values()] };
}

module.exports = {
  OUTCOME_ALIASES,
  assignmentPolicy,
  createRouteAuthorization, revokeRouteAuthorization, listRouteAuthorizations,
  listMyRoutes, listAvailableShipments, claimShipments, submitResults, listMyAssignments, myEarnings,
};
