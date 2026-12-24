const { text, timestamp, integer, object, fail } = require('../utils/validation');
const { serializable, lockCycle } = require('../utils/transaction');
const { replay, remember, hash } = require('../utils/events');
const { auditData } = require('../utils/audit');
const { assertCycleAllowed } = require('../modules/integrations/service');
const rules = require('../domain/rulesEngine');

function requireActor(actor) {
  if (!actor) throw new Error('An audit actor (user ID or {integrationCredentialId}) is required');
  return actor;
}
function validateAssignment(input) {
  object(input, 'event');
  const assignedShipmentIds = input.assignedShipmentIds;
  if (!Array.isArray(assignedShipmentIds) || !assignedShipmentIds.length || assignedShipmentIds.length > 5000) fail(400, 'assignedShipmentIds must contain 1 to 5000 shipment IDs');
  const ids = assignedShipmentIds.map(id => text(id, 'shipmentId'));
  if (new Set(ids).size !== ids.length) fail(400, 'Duplicate shipment IDs in assignment');
  const type = input.type ?? 'REGULAR';
  if (!['REGULAR', 'RESCUE'].includes(type)) fail(400, 'Invalid assignment type');
  return { cycleId: text(input.cycleId, 'cycleId'), routeId: text(input.routeId, 'routeId'), driverId: text(input.driverId, 'driverId'), assignmentId: text(input.assignmentId, 'assignmentId'), assignedShipmentIds: ids.sort(), assignedAt: timestamp(input.assignedAt, 'assignedAt').toISOString(), type, sourceEventId: text(input.sourceEventId, 'sourceEventId') };
}
// actor: user ID string or { integrationCredentialId }; scope: { cycleIds } for machines.
async function ingestAssignmentEvent(input, actor, scope) {
  requireActor(actor);
  const e = validateAssignment(input);
  assertCycleAllowed(scope, e.cycleId);
  return serializable(async tx => {
    const cycle = await lockCycle(tx, e.cycleId);
    const duplicate = await replay(tx, 'assignment', e.sourceEventId, e);
    if (duplicate) return duplicate;
    if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
    const route = await tx.route.findUnique({ where: { cycleId_routeId: { cycleId: e.cycleId, routeId: e.routeId } } });
    if (!route) fail(404, 'Route not found in cycle');
    const driver = await tx.driver.findUnique({ where: { driverId: e.driverId } });
    if (!driver || !driver.isActive) fail(404, 'Active driver profile not found');
    const config = await tx.cycleConfig.findUnique({ where: { cycleId: e.cycleId } });
    if (!config) fail(409, 'Cycle configuration is required before assignments');
    rules.assertConfigEffective(config);
    const existing = await tx.assignment.findUnique({ where: { cycleId_assignmentId: { cycleId: e.cycleId, assignmentId: e.assignmentId } } });
    if (existing) {
      const same = existing.driverId === driver.id && existing.routeId === route.id && existing.type === e.type && existing.assignedAt.toISOString() === e.assignedAt && hash([...existing.assignedShipmentIds].sort()) === hash(e.assignedShipmentIds);
      if (!same) fail(409, 'Assignment ID reused with different data');
      return remember(tx, 'assignment', e.sourceEventId, e, { duplicate: true, assignment: existing });
    }
    if (await tx.assignment.findFirst({ where: { driverId: driver.id, routeId: route.id, type: e.type } })) fail(409, 'Driver already has this route and assignment type in this cycle');
    const shipments = await tx.shipment.findMany({ where: { cycleId: e.cycleId, shipmentId: { in: e.assignedShipmentIds } }, include: { allocation: true } });
    if (shipments.length !== e.assignedShipmentIds.length || shipments.some(s => s.routeId !== route.id)) fail(400, 'Every assigned shipment must exist in this cycle and route');
    if (shipments.some(s => s.allocation || s.status !== 'INDUCTED')) fail(409, 'Shipment is already assigned or finalized');
    if (await tx.routeAuthorization.findUnique({ where: { cycleId_routeId_driverId_type: { cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type } } })) fail(409, 'Driver holds a route authorization for this route and type; shipments must be claimed by the driver');
    const policy = await require('../modules/driver/service').assignmentPolicy(tx, { config, cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type });
    const hardViolations = policy.violations.filter(v => v.code !== 'SINGLE_REGULAR_DRIVER');
    if (hardViolations.length) throw Object.assign(new Error(hardViolations.map(v => v.message).join('; ')), { status: 409, details: hardViolations });
    if (policy.violations.some(v => v.code === 'SINGLE_REGULAR_DRIVER')) {
      const description = `Route ${route.routeId} requires one regular driver; additional regular assignment rejected`;
      const fingerprint = hash({ cycleId: e.cycleId, routeId: route.id, policy: 'SINGLE_REGULAR_DRIVER' });
      await tx.operationalException.upsert({ where: { fingerprint }, create: { cycleId: e.cycleId, routeId: route.id, type: 'OVER_CAPACITY', description, fingerprint, details: { attemptedAssignmentId: e.assignmentId } }, update: {} });
      return { rejected: true, policyException: description };
    }
    const carried = await tx.assignment.aggregate({ where: { cycleId: e.cycleId, driverId: driver.id }, _sum: { assignedCount: true } });
    rules.assertDriverShipmentLimit(config, { currentCount: carried._sum.assignedCount ?? 0, addedCount: e.assignedShipmentIds.length });
    const snapshot = rules.buildAssignmentSnapshot(config);
    const assignment = await tx.assignment.create({ data: { assignmentId: e.assignmentId, cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type, assignedShipmentIds: e.assignedShipmentIds, assignedCount: e.assignedShipmentIds.length, assignedAt: new Date(e.assignedAt), sourceEventId: e.sourceEventId, configSnapshot: snapshot, allocations: { create: shipments.map(s => ({ shipmentId: s.id })) } } });
    await tx.shipment.updateMany({ where: { id: { in: shipments.map(s => s.id) } }, data: { status: 'ASSIGNED' } });
    await tx.auditLog.create({ data: { ...auditData(actor), action: 'ON_ROAD_ASSIGNMENT_EVENT', entityType: 'Assignment', entityId: assignment.id, reason: `Assignment event ${e.sourceEventId} ingested`, after: { sourceEventId: e.sourceEventId, assignmentId: e.assignmentId, cycleId: e.cycleId, routeId: e.routeId, driverId: e.driverId, type: e.type, assignedCount: e.assignedShipmentIds.length } } });
    const staffing = await require('./routePlanningStaffingEngine').evaluateCycleStaffing(e.cycleId, tx);
    return remember(tx, 'assignment', e.sourceEventId, e, { duplicate: false, assignment, staffing });
  });
}
function validateReturn(input) {
  object(input, 'event');
  if (!Array.isArray(input.results) || !input.results.length || input.results.length > 5000) fail(400, 'results must contain 1 to 5000 shipment outcomes');
  const results = input.results.map(row => {
    object(row, 'result');
    if (!['DELIVERED', 'RETURNED', 'UNRESOLVED'].includes(row.outcome)) fail(400, 'Invalid delivery outcome');
    const reason = row.reason === null || row.reason === undefined ? null : text(row.reason, 'reason', 1000);
    if (row.outcome !== 'DELIVERED' && !reason) fail(400, 'Returned and unresolved shipments require a reason');
    return { shipmentId: text(row.shipmentId, 'shipmentId'), outcome: row.outcome, reason };
  }).sort((a,b) => a.shipmentId.localeCompare(b.shipmentId));
  if (new Set(results.map(r => r.shipmentId)).size !== results.length) fail(400, 'Duplicate shipment outcomes');
  return { cycleId: text(input.cycleId, 'cycleId'), driverId: text(input.driverId, 'driverId'), assignmentId: text(input.assignmentId, 'assignmentId'), assignedCount: integer(input.assignedCount, 'assignedCount', 1, 5000), returnedAt: timestamp(input.returnedAt, 'returnedAt').toISOString(), sourceEventId: text(input.sourceEventId, 'sourceEventId'), results };
}
async function ingestReturnEvent(input, actor, scope) {
  requireActor(actor);
  const e = validateReturn(input);
  assertCycleAllowed(scope, e.cycleId);
  return serializable(async tx => {
    const cycle = await lockCycle(tx, e.cycleId);
    const duplicate = await replay(tx, 'return', e.sourceEventId, e);
    if (duplicate) return duplicate;
    if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
    const assignment = await tx.assignment.findUnique({ where: { cycleId_assignmentId: { cycleId: e.cycleId, assignmentId: e.assignmentId } }, include: { driver: true, allocations: { include: { shipment: true } } } });
    if (!assignment) fail(404, 'Assignment not found');
    if (assignment.driver.driverId !== e.driverId) fail(400, 'Return driver does not match assignment');
    if (assignment.returnedAt) fail(409, 'Final results already recorded; use a payroll adjustment for approved corrections');
    if (assignment.claimMode && await tx.deliveryResult.count({ where: { assignmentId: assignment.id } })) fail(409, 'Driver has already started reporting results for this claimed assignment');
    if (new Date(e.returnedAt) < assignment.assignedAt) fail(400, 'Return timestamp cannot precede assignment');
    if (e.assignedCount !== assignment.assignedCount || e.results.length !== assignment.assignedCount) fail(400, 'Final return must reconcile every assigned shipment exactly once');
    const allocated = new Map(assignment.allocations.map(a => [a.shipment.shipmentId, a.shipment]));
    if (e.results.some(r => !allocated.has(r.shipmentId))) fail(400, 'Result contains a shipment not owned by this assignment');
    const delivered = e.results.filter(r => r.outcome === 'DELIVERED').length;
    const returned = e.results.filter(r => r.outcome === 'RETURNED').length;
    const unresolved = e.results.length - delivered - returned;
    await tx.deliveryResult.createMany({ data: e.results.map(r => ({ assignmentId: assignment.id, shipmentId: allocated.get(r.shipmentId).id, outcome: r.outcome, reason: r.reason, occurredAt: new Date(e.returnedAt), sourceEventId: hash([e.sourceEventId, r.shipmentId]) })) });
    for (const outcome of ['DELIVERED', 'RETURNED', 'UNRESOLVED']) await tx.shipment.updateMany({ where: { id: { in: e.results.filter(r => r.outcome === outcome).map(r => allocated.get(r.shipmentId).id) } }, data: { status: outcome } });
    await tx.assignment.update({ where: { id: assignment.id }, data: { deliveredCount: delivered, returnedCount: returned, unresolvedCount: unresolved, returnedAt: new Date(e.returnedAt) } });
    let payroll;
    let payrollException;
    const legacySnapshot = assignment.configSnapshot?.legacySnapshot === true;
    const existingPayroll = legacySnapshot
      ? await tx.payrollRecord.findFirst({ where: { assignmentId: assignment.id, period: 'DAILY' } })
      : null;
    if (legacySnapshot && !existingPayroll) {
      // Historical rates cannot be recovered from a backfill. Preserve the
      // operational return without creating pay from guessed current rates.
      const code = 'LEGACY_PAYROLL_REVIEW_REQUIRED';
      const fingerprint = hash({ code, assignmentId: assignment.id });
      const description = `Assignment ${assignment.assignmentId} has a backfilled config snapshot; verify historical rates and resolve payroll manually`;
      payrollException = await tx.operationalException.upsert({
        where: { fingerprint },
        create: { cycleId: e.cycleId, routeId: assignment.routeId, type: 'OTHER', fingerprint, description, details: { code, assignmentId: assignment.id, externalAssignmentId: assignment.assignmentId } },
        update: {},
      });
      await tx.auditLog.create({ data: { ...auditData(actor), action: 'LEGACY_PAYROLL_REVIEW_REQUIRED', entityType: 'Assignment', entityId: assignment.id, reason: description, after: { exceptionId: payrollException.id, sourceEventId: e.sourceEventId, payrollCreated: false } } });
      payroll = null;
    } else {
      payroll = existingPayroll || (await require('./payrollCalculationEngine').calculateForAssignment(assignment.id, tx, actor)).record;
    }
    await tx.auditLog.create({ data: { ...auditData(actor), action: 'ON_ROAD_RETURN_EVENT', entityType: 'Assignment', entityId: assignment.id, reason: `Return event ${e.sourceEventId} ingested`, after: { sourceEventId: e.sourceEventId, delivered, returned, unresolved, returnedAt: e.returnedAt } } });
    const staffing = await require('./routePlanningStaffingEngine').evaluateCycleStaffing(e.cycleId, tx);
    return remember(tx, 'return', e.sourceEventId, e, { duplicate: false, delivered, returned, unresolved, payroll, staffing, ...(payrollException ? { payrollReviewRequired: true, payrollException } : {}) });
  });
}
module.exports = { ingestAssignmentEvent, ingestReturnEvent };
