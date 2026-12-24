const prisma = require('../../config/prisma');

// Every function takes a Prisma client or transaction so the service can run
// whole workflows in one transaction without depending on Express.

function findUserDriverLink(db, userId) {
  return db.user.findUnique({ where: { id: userId }, select: { id: true, role: true, isActive: true, driverId: true } });
}
function findDriverById(db, id) {
  return db.driver.findUnique({ where: { id } });
}
function findDriverByExternalId(db, driverId) {
  return db.driver.findUnique({ where: { driverId } });
}
function findActiveDriverUser(db, driverInternalId) {
  return db.user.findFirst({ where: { driverId: driverInternalId, role: 'DRIVER', isActive: true }, select: { id: true } });
}
function findRoute(db, cycleId, externalRouteId) {
  return db.route.findUnique({ where: { cycleId_routeId: { cycleId, routeId: externalRouteId } } });
}
function findConfig(db, cycleId) {
  return db.cycleConfig.findUnique({ where: { cycleId } });
}

function createAuthorization(db, data) {
  return db.routeAuthorization.create({ data });
}
function findAuthorization(db, id) {
  return db.routeAuthorization.findUnique({ where: { id } });
}
function findAuthorizationByKey(db, { cycleId, routeId, driverId, type }) {
  return db.routeAuthorization.findUnique({ where: { cycleId_routeId_driverId_type: { cycleId, routeId, driverId, type } } });
}
function revokeAuthorization(db, id, revokedAt) {
  return db.routeAuthorization.update({ where: { id }, data: { revokedAt } });
}
function listAuthorizations(db, where, { skip, take }) {
  return Promise.all([
    db.routeAuthorization.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    db.routeAuthorization.count({ where }),
  ]);
}
function activeAuthorizationsForRoute(db, routeId) {
  return db.routeAuthorization.findMany({ where: { routeId, revokedAt: null } });
}
function activeAuthorizationsForDriver(db, cycleId, driverId) {
  return db.routeAuthorization.findMany({ where: { cycleId, driverId, revokedAt: null } });
}
// Driver-facing: no configSnapshot or granting user.
function driverAuthorizations(db, driverId) {
  return db.routeAuthorization.findMany({
    where: { driverId, revokedAt: null },
    orderBy: { createdAt: 'desc' },
    take: 200,
    select: {
      id: true, cycleId: true, type: true, createdAt: true,
      route: { select: { routeId: true, shipmentCount: true } },
      cycle: { select: { name: true, date: true, status: true } },
      assignment: { select: { id: true, assignedCount: true, returnedAt: true, _count: { select: { deliveryResults: true } } } },
    },
  });
}

function assignmentsForRoute(db, routeId) {
  return db.assignment.findMany({ where: { routeId }, select: { id: true, driverId: true, routeId: true, type: true, returnedAt: true, routeAuthorizationId: true } });
}
function assignmentsForDriverInCycle(db, cycleId, driverId) {
  return db.assignment.findMany({ where: { cycleId, driverId }, select: { id: true, driverId: true, routeId: true, type: true, returnedAt: true, routeAuthorizationId: true, assignedCount: true } });
}
function findAssignmentByAuthorization(db, routeAuthorizationId) {
  return db.assignment.findUnique({ where: { routeAuthorizationId } });
}
function assignmentsByAuthorizationIds(db, ids) {
  return db.assignment.findMany({ where: { routeAuthorizationId: { in: ids } }, select: { id: true, routeAuthorizationId: true, assignedCount: true, returnedAt: true } });
}
function createAssignment(db, data) {
  return db.assignment.create({ data });
}
function updateAssignmentShipments(db, id, assignedShipmentIds) {
  return db.assignment.update({ where: { id }, data: { assignedShipmentIds, assignedCount: assignedShipmentIds.length } });
}
function finalizeAssignment(db, id, data) {
  return db.assignment.update({ where: { id }, data });
}
function findAssignmentWithAllocations(db, id) {
  return db.assignment.findUnique({ where: { id }, include: { route: true, allocations: { include: { shipment: true } }, deliveryResults: true } });
}
function countDeliveryResults(db, assignmentId) {
  return db.deliveryResult.count({ where: { assignmentId } });
}

function availableShipments(db, routeId, { skip, take }) {
  const where = { routeId, status: 'INDUCTED', allocation: { is: null } };
  return Promise.all([
    db.shipment.findMany({ where, orderBy: [{ inductedAt: 'asc' }, { shipmentId: 'asc' }], skip, take, select: { shipmentId: true, inductedAt: true } }),
    db.shipment.count({ where }),
  ]);
}
function shipmentsByExternalIds(db, cycleId, shipmentIds) {
  return db.shipment.findMany({ where: { cycleId, shipmentId: { in: shipmentIds } }, include: { allocation: true } });
}
function createAllocations(db, assignmentId, shipmentIds) {
  return db.assignmentShipment.createMany({ data: shipmentIds.map(shipmentId => ({ assignmentId, shipmentId })) });
}
function markShipments(db, ids, status) {
  if (!ids.length) return Promise.resolve({ count: 0 });
  return db.shipment.updateMany({ where: { id: { in: ids } }, data: { status } });
}
function createDeliveryResults(db, rows) {
  return db.deliveryResult.createMany({ data: rows });
}

function findIdempotencyKey(db, key) {
  return db.idempotencyKey.findUnique({ where: { key } });
}
function createIdempotencyKey(db, data) {
  return db.idempotencyKey.create({ data });
}
function createAudit(db, data) {
  return db.auditLog.create({ data });
}

const DRIVER_ASSIGNMENT_SELECT = {
  id: true, assignmentId: true, cycleId: true, type: true, claimMode: true, routeAuthorizationId: true,
  assignedShipmentIds: true, assignedCount: true, deliveredCount: true, returnedCount: true, unresolvedCount: true,
  assignedAt: true, returnedAt: true, createdAt: true,
  route: { select: { routeId: true } },
  cycle: { select: { id: true, name: true, date: true, status: true } },
};
function driverAssignments(db, driverId, { returned, skip, take }) {
  const where = { driverId, ...(returned === undefined ? {} : { returnedAt: returned ? { not: null } : null }) };
  return Promise.all([
    db.assignment.findMany({ where, orderBy: { assignedAt: 'desc' }, skip, take, select: { ...DRIVER_ASSIGNMENT_SELECT, ...(returned ? { deliveryResults: { select: { outcome: true, reason: true, occurredAt: true, recordedAt: true, shipment: { select: { shipmentId: true } } } } } : {}) } }),
    db.assignment.count({ where }),
  ]);
}

function driverPayrollRecords(db, driverId, { from, to, take }) {
  return db.payrollRecord.findMany({
    where: { driverId, period: 'DAILY', status: { not: 'DRAFT' }, ...(from || to ? { periodStart: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) },
    orderBy: [{ periodStart: 'desc' }, { id: 'asc' }],
    take,
    select: { id: true, cycleId: true, assignmentId: true, periodStart: true, periodEnd: true, type: true, payableRoutes: true, routeEarnings: true, deliveredShipments: true, shipmentIncentive: true, totalAmount: true, currency: true, status: true, calculatedAt: true, calculationBreakdown: true, adjustments: { select: { id: true, amount: true, reason: true, createdAt: true } } },
  });
}
function driverWeeklySummaries(db, driverId, { from, to, take }) {
  return db.weeklyPayrollSummary.findMany({
    where: { driverId, ...(from || to ? { weekStart: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) },
    orderBy: { weekStart: 'desc' },
    take,
    select: { weekStart: true, weekEnd: true, baseAmount: true, adjustmentAmount: true, totalAmount: true, currency: true, updatedAt: true },
  });
}

module.exports = {
  prisma,
  findUserDriverLink, findDriverById, findDriverByExternalId, findActiveDriverUser, findRoute, findConfig,
  createAuthorization, findAuthorization, findAuthorizationByKey, revokeAuthorization, listAuthorizations,
  activeAuthorizationsForRoute, activeAuthorizationsForDriver, driverAuthorizations,
  assignmentsForRoute, assignmentsForDriverInCycle, findAssignmentByAuthorization, assignmentsByAuthorizationIds,
  createAssignment, updateAssignmentShipments, finalizeAssignment, findAssignmentWithAllocations, countDeliveryResults,
  availableShipments, shipmentsByExternalIds, createAllocations, markShipments, createDeliveryResults,
  findIdempotencyKey, createIdempotencyKey, createAudit,
  driverAssignments, driverPayrollRecords, driverWeeklySummaries,
};
