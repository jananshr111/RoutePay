const repo = require('../repositories/scopeReportRepository');
const report = require('../domain/scopeReport');
const rules = require('../domain/rulesEngine');
const { stripFinancial } = require('../domain/permissions');
const { fail } = require('../utils/validation');
const { cairoDateKey, cairoDayWindow, isCalendarDay } = require('../utils/dates');

const QUERY_KEYS = new Set(['stationCodes', 'cycleIds', 'from', 'to']);
const MAX_LIST = 200;
const REPEATABLE_READ = { isolationLevel: 'RepeatableRead' };

function list(value, name, normalize) {
  if (value === undefined) return null;
  if (typeof value !== 'string') fail(400, `${name} must be a single comma-separated value`);
  const items = value.split(',').map((v) => v.trim());
  if (!items.length || items.some((v) => !v)) fail(400, `${name} must be a comma-separated list without empty entries; omit it to include all`);
  if (items.length > MAX_LIST) fail(400, `${name} accepts at most ${MAX_LIST} entries`);
  return [...new Set(items.map(normalize))];
}

function day(value, name) {
  if (value === undefined) return null;
  if (!isCalendarDay(value)) fail(400, `${name} must be a calendar date YYYY-MM-DD`);
  return value;
}

function parseScope(query = {}) {
  const unknown = Object.keys(query).filter((k) => !QUERY_KEYS.has(k));
  if (unknown.length) fail(400, `Unsupported query parameter(s): ${unknown.join(', ')}`);
  const from = day(query.from, 'from');
  const to = day(query.to, 'to');
  if (from && to && from > to) fail(400, 'from must not be after to');
  return {
    stationCodes: list(query.stationCodes, 'stationCodes', (v) => rules.normalizeStationCode(v, 'stationCodes entry')),
    cycleIds: list(query.cycleIds, 'cycleIds', (v) => v),
    from,
    to,
    window: cairoDayWindow(from, to),
  };
}

async function matchingCycles(tx, scope) {
  if (scope.cycleIds) {
    const found = new Set(await repo.existingCycleIds(tx, scope.cycleIds));
    const missing = scope.cycleIds.filter((id) => !found.has(id));
    if (missing.length) throw Object.assign(new Error('Unknown cycleIds'), { status: 400, details: { cycleIds: missing } });
  }
  return repo.findCycles(tx, scope);
}

// A cycle is in scope when it matches the filters and either no period is
// set, its own Cairo date falls in the period, or it has in-period activity.
function inPeriod(scope, cycles, activeCycleIds) {
  if (!scope.from && !scope.to) return cycles;
  return cycles.filter((c) => {
    if (activeCycleIds.has(c.id)) return true;
    const key = cairoDateKey(c.date);
    return (!scope.from || key >= scope.from) && (!scope.to || key <= scope.to);
  });
}

async function operational(query) {
  const scope = parseScope(query);
  const result = await repo.prisma.$transaction(async (tx) => {
    const matched = await matchingCycles(tx, scope);
    const shipments = await repo.shipmentsInWindow(tx, matched.map((c) => c.id), scope.window);
    const cycles = inPeriod(scope, matched, new Set(shipments.map((s) => s.cycleId)));
    const assignmentIds = [...new Set(shipments.map((s) => s.assignmentId).filter(Boolean))];
    const [assignments, exceptions] = await Promise.all([
      repo.assignmentsByIds(tx, assignmentIds),
      repo.exceptionsForCycles(tx, cycles.map((c) => c.id)),
    ]);
    return report.buildOperational({ cycles, shipments, assignments, exceptions, dayOf: cairoDateKey });
  }, REPEATABLE_READ);
  return stripFinancial(result);
}

async function financial(query) {
  const scope = parseScope(query);
  return repo.prisma.$transaction(async (tx) => {
    const matched = await matchingCycles(tx, scope);
    const records = await repo.payrollInWindow(tx, matched.map((c) => c.id), scope.window);
    const cycles = inPeriod(scope, matched, new Set(records.map((r) => r.cycleId)));
    return report.buildFinancial({ cycles, records });
  }, REPEATABLE_READ);
}

module.exports = { parseScope, operational, financial };
