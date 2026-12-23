const prisma = require('../config/prisma');

const DRIVER_SELECT = { id: true, driverId: true, name: true, isActive: true, createdAt: true, updatedAt: true };

// configSnapshot carries the cycle's wage/budget config and must never be selected here.
const ASSIGNMENT_SELECT = {
  id: true,
  assignmentId: true,
  driverId: true,
  routeId: true,
  cycleId: true,
  type: true,
  assignedShipmentIds: true,
  assignedCount: true,
  deliveredCount: true,
  returnedCount: true,
  unresolvedCount: true,
  assignedAt: true,
  returnedAt: true,
  sourceEventId: true,
  createdAt: true,
  updatedAt: true,
  driver: { select: { id: true, driverId: true, name: true } },
};

const AUDIT_LOG_SELECT = {
  id: true,
  actorId: true,
  integrationCredentialId: true,
  action: true,
  entityType: true,
  entityId: true,
  before: true,
  after: true,
  reason: true,
  createdAt: true,
};

async function paginate(model, where, { skip, limit }, select) {
  const [items, total] = await prisma.$transaction([
    prisma[model].findMany({ where, skip, take: limit, orderBy: { id: 'asc' }, ...(select ? { select } : {}) }),
    prisma[model].count({ where }),
  ]);
  return { items, total };
}

const listDrivers = (paging) => paginate('driver', {}, paging, DRIVER_SELECT);
const findDriver = (id, db = prisma) => db.driver.findUnique({ where: { id }, select: DRIVER_SELECT });
const createDriver = (data, db = prisma) => db.driver.create({ data, select: DRIVER_SELECT });
const updateDriver = (id, data, db = prisma) => db.driver.update({ where: { id }, data, select: DRIVER_SELECT });

const listCycles = (paging, where = {}) => paginate('cycle', where, paging);
const listRoutes = (cycleId, paging) => paginate('route', { cycleId }, paging);
const listShipments = (where, paging) => paginate('shipment', where, paging);
const listAssignments = (cycleId, paging) => paginate('assignment', { cycleId }, paging, ASSIGNMENT_SELECT);

const countOpenAssignments = (tx, cycleId) => tx.assignment.count({ where: { cycleId, returnedAt: null } });
const countUnfinalizedShipments = (tx, cycleId) => tx.shipment.count({ where: { cycleId, status: { in: ['INDUCTED', 'ASSIGNED'] } } });
const closeCycle = (tx, cycleId) => tx.cycle.update({ where: { id: cycleId }, data: { status: 'CLOSED' } });

const createImportApproval = (tx, data) => tx.importApproval.create({ data });
const listImportApprovals = (paging) => paginate('importApproval', {}, paging);
const revokeImportApproval = (tx, id) => tx.importApproval.update({ where: { id }, data: { revokedAt: new Date() } });

const listAuditLogs = (paging) => paginate('auditLog', {}, paging, AUDIT_LOG_SELECT);
const createAudit = (tx, data) => tx.auditLog.create({ data });

module.exports = {
  listDrivers,
  findDriver,
  createDriver,
  updateDriver,
  listCycles,
  listRoutes,
  listShipments,
  listAssignments,
  countOpenAssignments,
  countUnfinalizedShipments,
  closeCycle,
  createImportApproval,
  listImportApprovals,
  revokeImportApproval,
  listAuditLogs,
  createAudit,
};
