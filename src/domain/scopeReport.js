// Pure aggregation for multi-station / multi-cycle / period reports.
// Requirements are computed per (cycle, Cairo induction day) and then summed
// as driver shifts; a period is never re-ceiled as one block of volume.
const { Prisma } = require('@prisma/client');
const staffing = require('./staffingRequirements');

const SHIPMENT_STATUSES = ['INDUCTED', 'ASSIGNED', 'DELIVERED', 'RETURNED', 'UNRESOLVED'];
const MONEY_KEYS = ['totalWagesSpent', 'regularRouteWages', 'rescueWages', 'shipmentFees', 'adjustmentAmount'];

function cycleHeader(cycle) {
  return { cycleId: cycle.id, stationCode: cycle.stationCode, name: cycle.name, date: cycle.date };
}

function groupRequirement(config, group) {
  if (!config) return { requiredRegularDrivers: 0, requiredRescueDrivers: 0 };
  const r = staffing.requirement(config, { routeCount: group.routes.size, inductedShipments: group.shipments });
  return { requiredRegularDrivers: r.requiredRegularDrivers, requiredRescueDrivers: r.requiredRescueDrivers };
}

// shipments: [{ id, cycleId, routeId, status, inductedAt, assignmentId|null }]
// assignments: [{ id, driverId, type, returnedAt }]
// dayOf: instant -> Cairo 'YYYY-MM-DD'
function buildOperational({ cycles, shipments, assignments, exceptions, dayOf }) {
  const byId = new Map(cycles.map((c) => [c.id, c]));
  const groups = new Map();
  const shipmentCounts = Object.fromEntries(SHIPMENT_STATUSES.map((s) => [s, 0]));
  const routes = new Set();
  const assignmentDays = new Map();

  for (const s of shipments) {
    const day = dayOf(s.inductedAt);
    const key = `${s.cycleId}|${day}`;
    const g = groups.get(key) || { cycleId: s.cycleId, day, shipments: 0, routes: new Set() };
    g.shipments += 1;
    g.routes.add(s.routeId);
    groups.set(key, g);
    routes.add(s.routeId);
    if (s.status in shipmentCounts) shipmentCounts[s.status] += 1;
    if (s.assignmentId) {
      const days = assignmentDays.get(s.assignmentId) || new Map();
      days.set(key, { cycleId: s.cycleId, day });
      assignmentDays.set(s.assignmentId, days);
    }
  }

  const perCycle = new Map(cycles.map((c) => [c.id, {
    ...cycleHeader(c), inductedShipments: 0, requiredRegularDrivers: 0, requiredRescueDrivers: 0, regularDriverShiftsAssigned: 0, rescueDriverShiftsAssigned: 0,
  }]));
  for (const g of groups.values()) {
    const row = perCycle.get(g.cycleId);
    const req = groupRequirement(byId.get(g.cycleId).config, g);
    row.inductedShipments += g.shipments;
    row.requiredRegularDrivers += req.requiredRegularDrivers;
    row.requiredRescueDrivers += req.requiredRescueDrivers;
  }

  // A shift is one driver working one cycle on one Cairo day, per assignment type.
  // An assignment whose in-scope shipments were inducted on several days is a
  // shift on each of those days, so daily reports always sum to the period.
  const shifts = { REGULAR: new Set(), RESCUE: new Set() };
  const drivers = { REGULAR: new Set(), RESCUE: new Set() };
  let completedAssignments = 0;
  for (const a of assignments) {
    const days = assignmentDays.get(a.id);
    if (!days || !shifts[a.type]) continue;
    for (const { cycleId, day } of days.values()) {
      const shiftKey = `${cycleId}|${day}|${a.driverId}`;
      if (shifts[a.type].has(shiftKey)) continue;
      shifts[a.type].add(shiftKey);
      const row = perCycle.get(cycleId);
      if (a.type === 'REGULAR') row.regularDriverShiftsAssigned += 1;
      else row.rescueDriverShiftsAssigned += 1;
    }
    drivers[a.type].add(a.driverId);
    if (a.returnedAt) completedAssignments += 1;
  }

  const rows = [...perCycle.values()].sort(compareCycles);
  const sum = (key) => rows.reduce((n, r) => n + r[key], 0);
  const inductedShipments = shipments.length;
  return {
    summary: {
      inductedShipments,
      routeCount: routes.size,
      cycleCount: rows.length,
      stationCount: new Set(rows.map((r) => r.stationCode)).size,
      requiredRegularDrivers: sum('requiredRegularDrivers'),
      requiredRescueDrivers: sum('requiredRescueDrivers'),
      regularDriverShiftsAssigned: shifts.REGULAR.size,
      rescueDriverShiftsAssigned: shifts.RESCUE.size,
      distinctRegularDrivers: drivers.REGULAR.size,
      distinctRescueDrivers: drivers.RESCUE.size,
      completedAssignments,
      deliverySuccessRate: inductedShipments ? shipmentCounts.DELIVERED / inductedShipments : 0,
      shipments: shipmentCounts,
    },
    cycles: rows,
    exceptions,
  };
}

function zeroMoney() {
  return Object.fromEntries(MONEY_KEYS.map((k) => [k, new Prisma.Decimal(0)]));
}

function addRecord(acc, r) {
  const adjustments = (r.adjustments || []).reduce((sum, a) => sum.plus(a.amount), new Prisma.Decimal(0));
  if (r.type === 'REGULAR') acc.regularRouteWages = acc.regularRouteWages.plus(r.routeEarnings);
  else acc.rescueWages = acc.rescueWages.plus(r.routeEarnings);
  acc.shipmentFees = acc.shipmentFees.plus(r.shipmentIncentive);
  acc.adjustmentAmount = acc.adjustmentAmount.plus(adjustments);
  acc.totalWagesSpent = acc.totalWagesSpent.plus(r.totalAmount).plus(adjustments);
  acc.recordCount += 1;
}

function moneyView(acc) {
  const out = Object.fromEntries(MONEY_KEYS.map((k) => [k, acc[k].toFixed(2)]));
  out.recordCount = acc.recordCount;
  return out;
}

// records: DAILY, non-DRAFT PayrollRecords with their attached adjustments.
function buildFinancial({ cycles, records }) {
  const total = { ...zeroMoney(), recordCount: 0 };
  const perCycle = new Map(cycles.map((c) => [c.id, { ...zeroMoney(), recordCount: 0 }]));
  for (const r of records) {
    addRecord(total, r);
    addRecord(perCycle.get(r.cycleId), r);
  }
  return {
    summary: moneyView(total),
    cycles: [...cycles].sort(compareCycles).map((c) => ({ ...cycleHeader(c), ...moneyView(perCycle.get(c.id)) })),
  };
}

function compareCycles(a, b) {
  const da = new Date(a.date).getTime();
  const db = new Date(b.date).getTime();
  if (da !== db) return da - db;
  const sa = a.stationCode.localeCompare(b.stationCode);
  return sa || (a.cycleId ?? a.id).localeCompare(b.cycleId ?? b.id);
}

module.exports = { SHIPMENT_STATUSES, buildOperational, buildFinancial };
