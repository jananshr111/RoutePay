const repo = require('../repositories/payrollRepository');
const rules = require('../domain/rulesEngine');
const { serializable, lockCycle } = require('../utils/transaction');
const { dayBounds, weekBounds } = require('../utils/dates');
const { auditData } = require('../utils/audit');

const { domainError: httpError } = rules;

function json(value) {
  return value === undefined || value === null ? undefined : JSON.parse(JSON.stringify(value));
}

// Workflow columns like reviewedById reference User; a machine actor leaves them null.
function userIdOf(actor) {
  if (typeof actor === 'string') return actor;
  if (actor && typeof actor.id === 'string' && !actor.integrationCredentialId) return actor.id;
  return null;
}

async function audit(tx, { entityType, entityId, action, actor, before, after, reason }) {
  return repo.createAuditLog(tx, {
    entityType, entityId, action, ...auditData(actor), before: json(before), after: json(after), reason,
  });
}

async function calculateInTx(tx, assignmentId, actor) {
  const assignment = await repo.findAssignmentForPayroll(tx, assignmentId);
  if (!assignment) throw httpError(404, `Assignment ${assignmentId} not found`);
  await lockCycle(tx, assignment.cycleId);

  // Once a DAILY row exists it is never recalculated, whatever its status.
  const existing = await repo.findDailyRecordForAssignment(tx, assignment.id);
  if (existing) return { created: false, record: existing };

  rules.assertFinalResults(assignment);
  const snapshot = rules.readSnapshot(assignment);
  const pay = rules.computePay(assignment, snapshot);
  const { start, end } = dayBounds(assignment.assignedAt);

  const draft = await repo.createRecord(tx, {
    driverId: assignment.driverId,
    cycleId: assignment.cycleId,
    assignmentId: assignment.id,
    period: 'DAILY',
    periodStart: start,
    periodEnd: end,
    type: assignment.type,
    payableRoutes: pay.payableRoutes,
    routeEarnings: pay.routeEarnings,
    deliveredShipments: assignment.deliveredCount,
    shipmentIncentive: pay.shipmentIncentive,
    totalAmount: pay.totalAmount,
    currency: snapshot.currency,
    calculationBreakdown: rules.buildCalculationBreakdown(assignment, snapshot, pay),
    status: 'DRAFT',
  });
  await audit(tx, {
    entityType: 'PayrollRecord',
    entityId: draft.id,
    action: 'PAYROLL_DRAFT_CREATED',
    actor,
    after: { status: 'DRAFT', assignmentId: assignment.id },
    reason: 'Final return results recorded for assignment',
  });

  const record = await repo.updateRecord(tx, draft.id, { status: 'CALCULATED', calculatedAt: new Date() });
  await audit(tx, {
    entityType: 'PayrollRecord',
    entityId: record.id,
    action: 'PAYROLL_CALCULATED',
    actor,
    before: { status: 'DRAFT' },
    after: { status: 'CALCULATED', totalAmount: pay.totalAmount, currency: snapshot.currency },
    reason: `Calculated from config snapshot version ${snapshot.configVersion}`,
  });

  const summaries = await rebuildSummariesInTx(tx, record);
  return { created: true, record, ...summaries };
}

// Pass `tx` when calling from inside an existing SERIALIZABLE transaction
// (e.g. the return-event ingest) so calculation commits atomically with it.
// `actor` is a user id string or { integrationCredentialId }.
async function calculateForAssignment(assignmentId, tx, actor) {
  if (!actor) throw new Error('calculateForAssignment requires an actor for the payroll audit trail');
  auditData(actor);
  if (tx) return calculateInTx(tx, assignmentId, actor);
  try {
    return await serializable((innerTx) => calculateInTx(innerTx, assignmentId, actor));
  } catch (err) {
    // Concurrent first calculation lost the unique(DAILY, assignment) race:
    // the winner's row is the immutable result.
    if (err && err.code === 'P2002') {
      const record = await repo.findDailyRecordForAssignment(null, assignmentId);
      if (record) return { created: false, record };
    }
    throw err;
  }
}

// Weekly summaries are informational (not payable) and are always rebuilt
// from scratch from DAILY rows in the Cairo Mon-Sun week across every cycle,
// so re-running never double counts records or adjustments.
async function rollUpWeeklyInTx(tx, driverId, dateInWeek) {
  const { start, end } = weekBounds(dateInWeek);
  const dailyRecords = await repo.listSummarizableForDriverWeek(tx, driverId, start, end);
  const data = rules.buildWeeklySummaryData(dailyRecords, { driverId, weekStart: start, weekEnd: end });
  return repo.upsertWeeklySummary(tx, driverId, start, data);
}

// Same derivation, scoped to one cycle. Also non-payable.
async function rebuildCycleSummaryInTx(tx, driverId, cycleId) {
  const dailyRecords = await repo.listSummarizableForDriverCycle(tx, driverId, cycleId);
  if (dailyRecords.length === 0) {
    await repo.deleteCycleSummary(tx, cycleId, driverId);
    return null;
  }
  const data = rules.buildCycleSummaryData(dailyRecords, { driverId, cycleId });
  return repo.upsertCycleSummary(tx, cycleId, driverId, data);
}

async function rebuildSummariesInTx(tx, record) {
  const weeklySummary = await rollUpWeeklyInTx(tx, record.driverId, record.periodStart);
  const cycleSummary = await rebuildCycleSummaryInTx(tx, record.driverId, record.cycleId);
  return { weeklySummary, cycleSummary };
}

// A cycle's own date can sit in a different Cairo week than the work done in
// it (e.g. an overnight cycle dated Sunday with assignments on Monday), so the
// week is taken from the driver's actual DAILY rows in that cycle.
async function weekAnchorForCycle(tx, driverId, cycle) {
  const daily = await repo.dailyPeriodStartsForDriverCycle(tx, driverId, cycle.id);
  if (daily.length === 0) return cycle.date;
  const weeks = new Map(daily.map((r) => {
    const { start } = weekBounds(r.periodStart);
    return [start.getTime(), start];
  }));
  if (weeks.size > 1) {
    const listed = [...weeks.values()].sort((a, b) => a - b).map((d) => d.toISOString()).join(', ');
    throw httpError(400, `Cycle ${cycle.id} spans multiple payroll weeks for driver ${driverId} (${listed}); pass weekStart explicitly`);
  }
  return [...weeks.values()][0];
}

async function rollUpWeekly(driverId, cycleId, weekStart) {
  return serializable(async (tx) => {
    const driver = await repo.findDriver(tx, driverId);
    if (!driver) throw httpError(404, `Driver ${driverId} not found`);

    let anchor = weekStart;
    if (!anchor) {
      if (!cycleId) throw httpError(400, 'cycleId or weekStart is required');
      const cycle = await repo.findCycle(tx, cycleId);
      if (!cycle) throw httpError(404, `Cycle ${cycleId} not found`);
      anchor = await weekAnchorForCycle(tx, driverId, cycle);
    }

    const { start, end } = weekBounds(anchor);
    const cycleIds = await repo.distinctCycleIdsForDriverWeek(tx, driverId, start, end);
    if (cycleIds.length === 0) {
      throw httpError(404, `No daily payroll records for driver ${driverId} in week starting ${start.toISOString()}`);
    }
    // Fixed lock order avoids deadlocks between concurrent cross-cycle roll-ups.
    for (const id of cycleIds.map((c) => c.cycleId).sort()) {
      await lockCycle(tx, id);
    }
    return rollUpWeeklyInTx(tx, driverId, anchor);
  });
}

// Workflow: DRAFT -> CALCULATED -> UNDER_REVIEW -> APPROVED -> LOCKED.
// Each transition is a conditional update on the expected source status,
// so two concurrent requests cannot both succeed.
async function transition(recordId, actor, { from, to, action, data }) {
  return serializable(async (tx) => {
    const current = await repo.findRecord(tx, recordId);
    if (!current) throw httpError(404, `Payroll record ${recordId} not found`);
    if (current.period !== 'DAILY') throw httpError(409, 'Only DAILY payroll records go through the payroll workflow');
    await lockCycle(tx, current.cycleId);

    const count = await repo.transitionRecord(tx, recordId, from, to, data);
    if (count === 0) {
      const latest = await repo.findRecord(tx, recordId);
      throw httpError(409, `Cannot move record from ${latest.status} to ${to}; expected ${from}`);
    }

    await audit(tx, {
      entityType: 'PayrollRecord',
      entityId: recordId,
      action,
      actor,
      before: { status: from },
      after: { status: to, ...data },
      reason: action,
    });
    await rebuildSummariesInTx(tx, current);
    return repo.findRecord(tx, recordId);
  });
}

function submit(recordId, actor) {
  return transition(recordId, actor, {
    from: 'CALCULATED',
    to: 'UNDER_REVIEW',
    action: 'PAYROLL_SUBMITTED_FOR_REVIEW',
    data: { reviewedById: userIdOf(actor), reviewedAt: new Date() },
  });
}

function approve(recordId, userId) {
  return transition(recordId, userId, {
    from: 'UNDER_REVIEW',
    to: 'APPROVED',
    action: 'PAYROLL_APPROVED',
    data: { approvedById: userIdOf(userId), approvedAt: new Date() },
  });
}

function lock(recordId, userId) {
  return transition(recordId, userId, {
    from: 'APPROVED',
    to: 'LOCKED',
    action: 'PAYROLL_LOCKED',
    data: { lockedAt: new Date() },
  });
}

function replayAdjustment(adj, recordId, amount, reason) {
  const same = adj.payrollRecordId === recordId && rules.compareMoney(adj.amount, amount) === 0 && adj.reason === reason;
  if (!same) throw httpError(409, `sourceEventId ${adj.sourceEventId} was already used for a different adjustment`);
  return { duplicate: true, adjustment: adj };
}

// Corrections to APPROVED/LOCKED records are separate signed adjustment rows;
// the record itself stays immutable. Idempotent on sourceEventId.
async function addAdjustment(recordId, amount, reason, userId, sourceEventId) {
  if (!sourceEventId) throw httpError(400, 'sourceEventId is required');
  if (rules.isZeroMoney(amount)) throw httpError(400, 'amount must be non-zero');
  const createdById = userIdOf(userId);
  if (!createdById) throw httpError(403, 'Payroll adjustments require an authenticated Owner');

  try {
    return await serializable(async (tx) => {
      const prior = await repo.findAdjustmentBySource(tx, sourceEventId);
      if (prior) return replayAdjustment(prior, recordId, amount, reason);

      const record = await repo.findRecord(tx, recordId);
      if (!record) throw httpError(404, `Payroll record ${recordId} not found`);
      if (record.period !== 'DAILY') throw httpError(409, 'Adjustments are only allowed on DAILY payroll records');
      if (!['APPROVED', 'LOCKED'].includes(record.status)) {
        throw httpError(409, 'Adjustments are only for APPROVED or LOCKED records');
      }
      await lockCycle(tx, record.cycleId);

      const adjustment = await repo.createAdjustment(tx, { payrollRecordId: recordId, amount, reason, createdById, sourceEventId });
      await audit(tx, {
        entityType: 'PayrollAdjustment',
        entityId: adjustment.id,
        action: 'PAYROLL_ADJUSTMENT_ADDED',
        actor: userId,
        after: { payrollRecordId: recordId, amount, sourceEventId, recordStatus: record.status },
        reason,
      });
      const summaries = await rebuildSummariesInTx(tx, record);
      return { duplicate: false, adjustment, ...summaries };
    });
  } catch (err) {
    if (err && err.code === 'P2002') {
      const prior = await repo.findAdjustmentBySource(null, sourceEventId);
      if (prior) return replayAdjustment(prior, recordId, amount, reason);
    }
    throw err;
  }
}

async function listRecords({ status, period, cycleId, driverId, from, to, page, limit }) {
  const where = {};
  if (status) where.status = status;
  if (period) where.period = period;
  if (cycleId) where.cycleId = cycleId;
  if (driverId) where.driverId = driverId;
  if (from || to) {
    where.periodStart = {};
    if (from) where.periodStart.gte = from;
    if (to) where.periodStart.lte = to;
  }
  return repo.listRecords(where, page, limit);
}

async function getRecord(recordId) {
  const record = await repo.findRecordDetail(recordId);
  if (!record) throw httpError(404, `Payroll record ${recordId} not found`);
  return record;
}

async function listWeekly({ driverId, weekStart, from, to, page, limit }) {
  const where = {};
  if (driverId) where.driverId = driverId;
  if (weekStart) {
    where.weekStart = weekBounds(weekStart).start;
  } else if (from || to) {
    where.weekStart = {};
    if (from) where.weekStart.gte = weekBounds(from).start;
    if (to) where.weekStart.lte = to;
  }
  return repo.listWeekly(where, page, limit);
}

async function listCycleSummaries(cycleId, { driverId, page, limit }) {
  const cycle = await repo.findCycle(null, cycleId);
  if (!cycle) throw httpError(404, `Cycle ${cycleId} not found`);
  const where = { cycleId };
  if (driverId) where.driverId = driverId;
  return repo.listCycleSummaries(where, page, limit);
}

module.exports = {
  calculateForAssignment,
  rollUpWeekly,
  rollUpWeeklyInTx,
  rebuildCycleSummaryInTx,
  submit,
  submitForReview: submit,
  approve,
  lock,
  addAdjustment,
  listRecords,
  getRecord,
  listWeekly,
  listCycleSummaries,
};
