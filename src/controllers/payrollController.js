const engine = require('../services/payrollCalculationEngine');
const { asyncHandler } = require('../middleware/errorHandler');
const { fail, text, timestamp, money, page } = require('../utils/validation');
const { PAYROLL_STATUSES, payrollOperationalView, weeklyOperationalView } = require('../domain/rulesEngine');

const PERIODS = ['DAILY', 'WEEKLY'];

function bodyOf(req) {
  const { body } = req;
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

function optional(value, validate) {
  return value === undefined || value === '' ? undefined : validate(value);
}

function oneOf(value, name, allowed) {
  if (value === undefined || value === '') return undefined;
  if (!allowed.includes(value)) fail(400, `${name} must be one of ${allowed.join(', ')}`);
  return value;
}

function pagination(query) {
  const { page: pageNumber, limit } = page(query);
  return { page: pageNumber, limit };
}

function dateRange(query) {
  const from = optional(query.from, (v) => timestamp(v, 'from'));
  const to = optional(query.to, (v) => timestamp(v, 'to'));
  if (from && to && from > to) fail(400, 'from must not be after to');
  return { from, to };
}

// Operations can drive the workflow but never receives money.
function seesMoney(req) {
  return req.user.role === 'OWNER';
}

const calculate = asyncHandler(async (req, res) => {
  const assignmentId = text(bodyOf(req).assignmentId, 'assignmentId', 100);
  const result = await engine.calculateForAssignment(assignmentId, undefined, req.user.id);
  const body = seesMoney(req)
    ? result
    : { created: result.created, record: payrollOperationalView(result.record) };
  res.status(result.created ? 201 : 200).json(body);
});

const rollUpWeekly = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const driverId = text(body.driverId, 'driverId', 100);
  const cycleId = optional(body.cycleId, (v) => text(v, 'cycleId', 100));
  const weekStart = optional(body.weekStart, (v) => timestamp(v, 'weekStart'));
  if (!cycleId && !weekStart) fail(400, 'cycleId or weekStart is required');
  const summary = await engine.rollUpWeekly(driverId, cycleId, weekStart);
  res.json(seesMoney(req) ? summary : weeklyOperationalView(summary));
});

const submitForReview = asyncHandler(async (req, res) => {
  const record = await engine.submit(text(req.params.id, 'id', 100), req.user.id);
  res.json(seesMoney(req) ? record : payrollOperationalView(record));
});

const approve = asyncHandler(async (req, res) => {
  res.json(await engine.approve(text(req.params.id, 'id', 100), req.user.id));
});

const lock = asyncHandler(async (req, res) => {
  res.json(await engine.lock(text(req.params.id, 'id', 100), req.user.id));
});

const addAdjustment = asyncHandler(async (req, res) => {
  const recordId = text(req.params.id, 'id', 100);
  const body = bodyOf(req);
  const amount = money(body.amount, 'amount', true);
  const reason = text(body.reason, 'reason', 500);
  const sourceEventId = text(body.sourceEventId, 'sourceEventId', 200);
  const result = await engine.addAdjustment(recordId, amount, reason, req.user.id, sourceEventId);
  res.status(result.duplicate ? 200 : 201).json(result);
});

const list = asyncHandler(async (req, res) => {
  const q = req.query;
  res.json(
    await engine.listRecords({
      status: oneOf(q.status, 'status', PAYROLL_STATUSES),
      period: oneOf(q.period, 'period', PERIODS),
      cycleId: optional(q.cycleId, (v) => text(v, 'cycleId', 100)),
      driverId: optional(q.driverId, (v) => text(v, 'driverId', 100)),
      ...dateRange(q),
      ...pagination(q),
    })
  );
});

const detail = asyncHandler(async (req, res) => {
  res.json(await engine.getRecord(text(req.params.id, 'id', 100)));
});

const listWeekly = asyncHandler(async (req, res) => {
  const q = req.query;
  res.json(
    await engine.listWeekly({
      driverId: optional(q.driverId, (v) => text(v, 'driverId', 100)),
      weekStart: optional(q.weekStart, (v) => timestamp(v, 'weekStart')),
      ...dateRange(q),
      ...pagination(q),
    })
  );
});

const listCycleSummaries = asyncHandler(async (req, res) => {
  const q = req.query;
  res.json(
    await engine.listCycleSummaries(text(req.params.cycleId, 'cycleId', 100), {
      driverId: optional(q.driverId, (v) => text(v, 'driverId', 100)),
      ...pagination(q),
    })
  );
});

module.exports = { calculate, rollUpWeekly, submitForReview, approve, lock, addAdjustment, list, detail, listWeekly, listCycleSummaries };
