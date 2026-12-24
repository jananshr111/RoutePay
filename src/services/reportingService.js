const prisma = require('../config/prisma');
const { fail } = require('../utils/validation');
const { weekBounds } = require('../utils/dates');
const payrollRepo = require('../repositories/payrollRepository');
const rules = require('../domain/rulesEngine');

const REPEATABLE_READ = { isolationLevel: 'RepeatableRead' };

async function cycleOrFail(cycleId, db) {
  const cycle = await db.cycle.findUnique({ where: { id: cycleId }, include: { config: true } });
  if (!cycle) fail(404, 'Cycle not found');
  if (!cycle.config) fail(409, 'Cycle configuration is required');
  return cycle;
}

async function operational(cycleId) {
  return prisma.$transaction(async (tx) => {
    const cycle = await cycleOrFail(cycleId, tx);
    const [routes, assignments, statuses, exceptions] = await Promise.all([
      tx.route.findMany({ where: { cycleId }, orderBy: { routeId: 'asc' } }),
      tx.assignment.findMany({ where: { cycleId } }),
      tx.shipment.groupBy({ by: ['status'], where: { cycleId }, _count: { _all: true } }),
      tx.operationalException.count({ where: { cycleId, status: 'OPEN' } }),
    ]);
    const inducted = routes.reduce((n, r) => n + r.shipmentCount, 0);
    const { capacity, required, requiredRescue, staffingMode } = rules.driverCapacity(cycle.config, routes.length, inducted);
    const distinctDrivers = (type) => new Set(assignments.filter((a) => a.type === type).map((a) => a.driverId)).size;
    const shipments = Object.fromEntries(statuses.map((s) => [s.status, s._count._all]));
    const totalShipments = statuses.reduce((n, s) => n + s._count._all, 0);
    return {
      cycleId,
      cycleName: cycle.name,
      date: cycle.date,
      inductionStatus: cycle.status,
      totalRoutes: routes.length,
      totalShipments,
      stationCode: cycle.stationCode,
      staffingMode,
      requiredRegularDrivers: required,
      requiredRescueDrivers: requiredRescue,
      maxRescueDrivers: requiredRescue,
      maxDriverCapacity: capacity,
      actualRegularDrivers: distinctDrivers('REGULAR'),
      actualRescueDrivers: distinctDrivers('RESCUE'),
      actualTotalDrivers: new Set(assignments.map((a) => a.driverId)).size,
      completedAssignments: assignments.filter((a) => a.returnedAt).length,
      shipments,
      deliverySuccessRate: totalShipments ? (shipments.DELIVERED ?? 0) / totalShipments : 0,
      openExceptions: exceptions,
      routes,
    };
  }, REPEATABLE_READ);
}

// DAILY records are the only payable ledger; weekly and cycle summaries are
// derived views and are never added on top.
async function financial(cycleId) {
  return prisma.$transaction(async (tx) => {
    const cycle = await cycleOrFail(cycleId, tx);
    const values = rules.payrollTotals(await payrollRepo.listDailyForCycle(tx, cycleId));
    const budget = rules.budgetPosition(cycle.config.cycleBudget, values.totalAmount);
    return {
      cycleId,
      currency: rules.CURRENCY,
      ...values,
      cycleBudget: budget.budget,
      remainingBudget: budget.remaining,
      budgetExceeded: budget.exceeded,
      dailyRecordsOnly: true,
      weeklySummariesAreNotAdditionalPayments: true,
    };
  }, REPEATABLE_READ);
}

async function weekly(weekDate) {
  const bounds = weekBounds(weekDate);
  return prisma.$transaction(async (tx) => {
    const records = await payrollRepo.listDailyInRange(tx, bounds.start, bounds.end);
    const cycles = await payrollRepo.findCyclesWithConfig(tx, {
      OR: [{ date: { gte: bounds.start, lte: bounds.end } }, { id: { in: [...new Set(records.map((r) => r.cycleId))] } }],
    });
    // Weekly limits are cycle-scoped, not additive copies of one network limit.
    const limits = cycles.filter((c) => c.config && c.config.weeklyBudget !== null).map((c) => {
      const { totalAmount } = rules.payrollTotals(records.filter((r) => r.cycleId === c.id));
      const position = rules.budgetPosition(c.config.weeklyBudget, totalAmount);
      return { cycleId: c.id, budget: position.budget, totalAmount, remaining: position.remaining, exceeded: position.exceeded };
    });
    return {
      weekStart: bounds.start,
      weekEnd: bounds.end,
      timezone: 'Africa/Cairo',
      currency: rules.CURRENCY,
      ...rules.payrollTotals(records),
      limits,
      weeklyBudgetScope: 'PER_CYCLE',
      dailyRecordsOnly: true,
    };
  }, REPEATABLE_READ);
}

module.exports = { operational, financial, weekly };
