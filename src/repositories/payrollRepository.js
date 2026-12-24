const prisma = require('../config/prisma');

const DRIVER_SUMMARY = { select: { id: true, driverId: true, name: true } };
const USER_SUMMARY = { select: { id: true, name: true, email: true } };

function paged(model, { where, orderBy, page, limit, include }) {
  return prisma.$transaction([
    prisma[model].findMany({ where, orderBy, skip: (page - 1) * limit, take: limit, include }),
    prisma[model].count({ where }),
  ]).then(([items, total]) => ({ items, page, limit, total }));
}

module.exports = {
  findAssignmentForPayroll: (tx, id) => tx.assignment.findUnique({
    where: { id },
    include: {
      route: true,
      allocations: { include: { shipment: true } },
      deliveryResults: { include: { shipment: true } },
    },
  }),
  findDailyRecordForAssignment: (db, assignmentId) => (db || prisma).payrollRecord.findFirst({ where: { assignmentId, period: 'DAILY' } }),
  createRecord: (tx, data) => tx.payrollRecord.create({ data }),
  updateRecord: (tx, id, data) => tx.payrollRecord.update({ where: { id }, data }),
  findRecord: (db, id) => (db || prisma).payrollRecord.findUnique({ where: { id } }),
  async transitionRecord(tx, id, from, to, data) {
    const { count } = await tx.payrollRecord.updateMany({ where: { id, status: from, period: 'DAILY' }, data: { status: to, ...data } });
    return count;
  },
  findRecordDetail: (id) => prisma.payrollRecord.findUnique({
    where: { id },
    include: {
      driver: DRIVER_SUMMARY,
      assignment: { select: { id: true, assignmentId: true, routeId: true, type: true, assignedAt: true, returnedAt: true } },
      adjustments: { orderBy: { createdAt: 'asc' } },
      approvedBy: USER_SUMMARY,
    },
  }),

  listSummarizableForDriverWeek: (tx, driverId, start, end) => tx.payrollRecord.findMany({
    where: { driverId, period: 'DAILY', status: { not: 'DRAFT' }, periodStart: { gte: start, lte: end } },
    include: { adjustments: true },
    orderBy: { periodStart: 'asc' },
  }),
  listSummarizableForDriverCycle: (tx, driverId, cycleId) => tx.payrollRecord.findMany({
    where: { driverId, cycleId, period: 'DAILY', status: { not: 'DRAFT' } },
    include: { adjustments: true },
    orderBy: { periodStart: 'asc' },
  }),
  dailyPeriodStartsForDriverCycle: (tx, driverId, cycleId) => tx.payrollRecord.findMany({
    where: { driverId, cycleId, period: 'DAILY' },
    select: { periodStart: true },
  }),
  distinctCycleIdsForDriverWeek: (tx, driverId, start, end) => tx.payrollRecord.findMany({
    where: { driverId, period: 'DAILY', periodStart: { gte: start, lte: end } },
    distinct: ['cycleId'],
    select: { cycleId: true },
  }),
  upsertWeeklySummary: (tx, driverId, weekStart, data) => tx.weeklyPayrollSummary.upsert({
    where: { driverId_weekStart: { driverId, weekStart } },
    update: data,
    create: { driverId, weekStart, ...data },
  }),
  upsertCycleSummary: (tx, cycleId, driverId, data) => tx.cyclePayrollSummary.upsert({
    where: { cycleId_driverId: { cycleId, driverId } },
    update: data,
    create: { cycleId, driverId, ...data },
  }),
  deleteCycleSummary: (tx, cycleId, driverId) => tx.cyclePayrollSummary.deleteMany({ where: { cycleId, driverId } }),

  findDriver: (tx, id) => tx.driver.findUnique({ where: { id } }),
  findCycle: (db, id) => (db || prisma).cycle.findUnique({ where: { id } }),

  findAdjustmentBySource: (db, sourceEventId) => (db || prisma).payrollAdjustment.findUnique({ where: { sourceEventId } }),
  createAdjustment: (tx, data) => tx.payrollAdjustment.create({ data }),
  createAuditLog: (tx, data) => tx.auditLog.create({ data }),

  listRecords: (where, page, limit) => paged('payrollRecord', {
    where, page, limit, orderBy: [{ periodStart: 'desc' }, { id: 'asc' }], include: { driver: DRIVER_SUMMARY },
  }),
  listWeekly: (where, page, limit) => paged('weeklyPayrollSummary', {
    where, page, limit, orderBy: [{ weekStart: 'desc' }, { driverId: 'asc' }], include: { driver: DRIVER_SUMMARY },
  }),
  listCycleSummaries: (where, page, limit) => paged('cyclePayrollSummary', {
    where, page, limit, orderBy: [{ driverId: 'asc' }], include: { driver: DRIVER_SUMMARY },
  }),

  listDailyForCycle: (tx, cycleId) => tx.payrollRecord.findMany({ where: { cycleId, period: 'DAILY' }, include: { adjustments: true } }),
  listDailyInRange: (tx, start, end) => tx.payrollRecord.findMany({
    where: { period: 'DAILY', periodStart: { gte: start, lte: end } },
    include: { adjustments: true },
  }),
  findCyclesWithConfig: (tx, where) => tx.cycle.findMany({ where, include: { config: true } }),
};
