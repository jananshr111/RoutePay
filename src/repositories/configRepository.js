const prisma = require('../config/prisma');
const { lockCycle } = require('../utils/transaction');

const USER_SUMMARY = { select: { id: true, email: true, name: true } };

module.exports = {
  lockCycle: (tx, cycleId) => lockCycle(tx, cycleId),
  findCycle: (db, cycleId) => (db || prisma).cycle.findUnique({ where: { id: cycleId } }),
  createCycle: (tx, data) => tx.cycle.create({ data }),
  updateCycle: (tx, cycleId, data) => tx.cycle.update({ where: { id: cycleId }, data }),

  findConfigByCycle: (db, cycleId) => (db || prisma).cycleConfig.findUnique({ where: { cycleId } }),
  createConfig: (tx, data) => tx.cycleConfig.create({ data }),
  updateConfig: (tx, cycleId, data) => tx.cycleConfig.update({ where: { cycleId }, data }),

  appendHistory: (tx, rows) => tx.configHistory.createMany({ data: rows }),
  listHistory: (db, cycleConfigId) => (db || prisma).configHistory.findMany({
    where: { cycleConfigId },
    orderBy: { changedAt: 'desc' },
    include: { changedBy: USER_SUMMARY },
  }),

  countAssignments: (db, cycleId) => db.assignment.count({ where: { cycleId } }),
  countRouteAuthorizations: (db, cycleId) => db.routeAuthorization.count({ where: { cycleId } }),
  countRoutes: (db, cycleId) => db.route.count({ where: { cycleId } }),

  async maxVersionNumber(db, cycleConfigId) {
    const { _max } = await db.configurationVersion.aggregate({ where: { cycleConfigId }, _max: { version: true } });
    return _max.version;
  },
  createVersion: (tx, data) => tx.configurationVersion.create({ data }),
  createAuditLog: (tx, data) => tx.auditLog.create({ data }),
  findVersion: (db, cycleConfigId, version) => (db || prisma).configurationVersion.findUnique({
    where: { cycleConfigId_version: { cycleConfigId, version } },
  }),
  listVersions: (db, cycleConfigId) => (db || prisma).configurationVersion.findMany({
    where: { cycleConfigId },
    orderBy: { version: 'desc' },
  }),
  // Conditional on DRAFT so two concurrent publishes cannot both win.
  async markVersionPublished(tx, id, { publishedAt, effectiveFrom }) {
    const { count } = await tx.configurationVersion.updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'PUBLISHED', publishedAt, effectiveFrom },
    });
    return count;
  },
};
