const prisma = require('../config/prisma');
const { text, timestamp, object, fail } = require('../utils/validation');
const { serializable, lockCycle } = require('../utils/transaction');
const { replay, remember } = require('../utils/events');
const { auditData } = require('../utils/audit');
const { assertCycleAllowed } = require('../modules/integrations/service');
const rules = require('../domain/rulesEngine');

function validate(input) {
  object(input, 'event');
  return { shipmentId: text(input.shipmentId, 'shipmentId'), routeId: text(input.routeId, 'routeId'), cycleId: text(input.cycleId, 'cycleId'), inductedAt: timestamp(input.inductedAt, 'inductedAt').toISOString(), sourceEventId: text(input.sourceEventId, 'sourceEventId') };
}

function requireActor(actor) {
  if (!actor) throw new Error('An audit actor (user ID or {integrationCredentialId}) is required');
  return actor;
}

// actor: user ID string or { integrationCredentialId }; scope: { cycleIds } for machines.
async function ingestInductEvent(input, actor, scope) {
  requireActor(actor);
  const event = validate(input);
  assertCycleAllowed(scope, event.cycleId);
  return serializable(async tx => {
    const cycle = await lockCycle(tx, event.cycleId);
    const duplicate = await replay(tx, 'station', event.sourceEventId, event);
    if (duplicate) return duplicate;
    if (cycle.status !== 'ACTIVE') fail(409, 'Induction is completed or cycle is closed');
    const existing = await tx.shipment.findUnique({ where: { cycleId_shipmentId: { cycleId: event.cycleId, shipmentId: event.shipmentId } }, include: { route: true } });
    if (existing) {
      if (existing.route.routeId !== event.routeId || existing.inductedAt.toISOString() !== event.inductedAt) fail(409, 'Shipment already exists with conflicting route or induction time');
      return remember(tx, 'station', event.sourceEventId, event, { duplicate: true, shipment: existing });
    }
    const route = await tx.route.upsert({ where: { cycleId_routeId: { cycleId: event.cycleId, routeId: event.routeId } }, update: {}, create: { cycleId: event.cycleId, routeId: event.routeId } });
    const shipment = await tx.shipment.create({ data: { ...event, routeId: route.id, inductedAt: new Date(event.inductedAt) } });
    await tx.route.update({ where: { id: route.id }, data: { shipmentCount: { increment: 1 } } });
    await tx.auditLog.create({ data: { ...auditData(actor), action: 'STATION_INDUCT_EVENT', entityType: 'Shipment', entityId: shipment.id, reason: `Induct event ${event.sourceEventId} ingested`, after: { sourceEventId: event.sourceEventId, cycleId: event.cycleId, routeId: event.routeId, shipmentId: event.shipmentId } } });
    return remember(tx, 'station', event.sourceEventId, event, { duplicate: false, shipment });
  });
}

// Human-only (OWNER/OPERATIONS); a repeat call is a no-op and is not audited.
async function completeInduction(cycleId, actor) {
  requireActor(actor);
  text(cycleId, 'cycleId');
  return serializable(async tx => {
    const cycle = await lockCycle(tx, cycleId);
    if (cycle.status === 'INDUCTION_COMPLETE') return cycle;
    if (cycle.status !== 'ACTIVE') fail(409, 'Cycle is closed');
    const updated = await tx.cycle.update({ where: { id: cycleId }, data: { status: 'INDUCTION_COMPLETE', inductionCompletedAt: new Date() } });
    await tx.auditLog.create({ data: { ...auditData(actor), action: 'INDUCTION_COMPLETED', entityType: 'Cycle', entityId: cycleId, reason: 'Station induction marked complete', before: { status: cycle.status }, after: { status: updated.status, inductionCompletedAt: updated.inductionCompletedAt } } });
    return updated;
  });
}

async function getInductionProgress(cycleId) {
  const cycle = await prisma.cycle.findUnique({ where: { id: text(cycleId, 'cycleId') }, include: { routes: { orderBy: { routeId: 'asc' } }, config: true } });
  if (!cycle) fail(404, 'Cycle not found');
  if (!cycle.config) fail(409, 'Cycle configuration is required');
  const totalShipments = cycle.routes.reduce((n, r) => n + r.shipmentCount, 0);
  const { required: requiredRegularDrivers, requiredRescue: requiredRescueDrivers, capacity: maxDriverCapacity, staffingMode } = rules.driverCapacity(cycle.config, cycle.routes.length, totalShipments);
  return { cycleId, stationCode: cycle.stationCode, staffingMode, status: cycle.status, inductionCompletedAt: cycle.inductionCompletedAt, routeCount: cycle.routes.length, totalShipments, requiredRegularDrivers, requiredRescueDrivers, maxRescueDrivers: requiredRescueDrivers, maxDriverCapacity, routes: cycle.routes.map(r => ({ routeId: r.routeId, shipmentCount: r.shipmentCount })) };
}

module.exports = { ingestInductEvent, completeInduction, getInductionProgress };
