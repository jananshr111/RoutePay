const prisma = require('../config/prisma');

// Keeps IN lists well under PostgreSQL's bind-parameter limit.
const CHUNK = 5000;

async function chunked(ids, fetch) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...await fetch(ids.slice(i, i + CHUNK)));
  return out;
}

function windowFilter({ start, end }) {
  if (!start && !end) return undefined;
  return { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) };
}

module.exports = {
  prisma,
  findCycles: (db, { stationCodes, cycleIds }) => db.cycle.findMany({
    where: { ...(stationCodes ? { stationCode: { in: stationCodes } } : {}), ...(cycleIds ? { id: { in: cycleIds } } : {}) },
    select: { id: true, name: true, date: true, stationCode: true, config: true },
  }),
  existingCycleIds: async (db, ids) => (await db.cycle.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((c) => c.id),
  shipmentsInWindow: (db, cycleIds, window) => chunked(cycleIds, async (ids) => (await db.shipment.findMany({
    where: { cycleId: { in: ids }, ...(windowFilter(window) ? { inductedAt: windowFilter(window) } : {}) },
    select: { id: true, cycleId: true, routeId: true, status: true, inductedAt: true, allocation: { select: { assignmentId: true } } },
  })).map((s) => ({ id: s.id, cycleId: s.cycleId, routeId: s.routeId, status: s.status, inductedAt: s.inductedAt, assignmentId: s.allocation?.assignmentId ?? null }))),
  assignmentsByIds: (db, ids) => chunked(ids, (part) => db.assignment.findMany({
    where: { id: { in: part } },
    select: { id: true, driverId: true, type: true, returnedAt: true },
  })),
  exceptionsForCycles: (db, cycleIds) => chunked(cycleIds, (ids) => db.operationalException.findMany({
    where: { cycleId: { in: ids } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: { resolvedBy: { select: { id: true, email: true, name: true } } },
  })),
  // DAILY is the only payable ledger; DRAFT is not yet a recorded wage.
  payrollInWindow: (db, cycleIds, window) => chunked(cycleIds, (ids) => db.payrollRecord.findMany({
    where: { cycleId: { in: ids }, period: 'DAILY', status: { not: 'DRAFT' }, ...(windowFilter(window) ? { periodStart: windowFilter(window) } : {}) },
    select: { id: true, cycleId: true, type: true, routeEarnings: true, shipmentIncentive: true, totalAmount: true, adjustments: { select: { amount: true } } },
  })),
};
