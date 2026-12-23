const repo = require('../repositories/configRepository');
const rules = require('../domain/rulesEngine');
const { fail, text, timestamp, object } = require('../utils/validation');
const { serializable } = require('../utils/transaction');
const { auditData } = require('../utils/audit');
const { DateTime } = require('luxon');
const { ZONE } = require('../utils/dates');

const DEFAULT_CREATE_REASON = 'Initial cycle configuration';
const MAX_REASON_LENGTH = 1000;
const UPDATABLE_FIELDS = new Set([...rules.CONFIG_FIELDS, ...rules.CYCLE_FIELDS]);

function rejectUnknownKeys(value, allowed, name) {
  const unknown = Object.keys(value).filter((k) => !allowed.has(k));
  if (unknown.length) fail(400, `${name} contains unsupported field(s): ${unknown.join(', ')}`);
}

// Cycle dates are business days, so a bare YYYY-MM-DD means midnight in
// Cairo; anything else must be a full timestamp with explicit zone.
function cycleDate(value, name) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = DateTime.fromISO(value, { zone: ZONE });
    if (!parsed.isValid) fail(400, `${name} is not a valid calendar date`);
    return parsed.startOf('day').toJSDate();
  }
  return timestamp(value, name);
}

function parseCreateInput(input) {
  const body = object(input, 'body');
  rejectUnknownKeys(body, new Set(['name', 'date', 'stationCode', 'operational', 'financial', 'reason']), 'body');
  const operational = object(body.operational, 'operational');
  const financial = object(body.financial, 'financial');
  rejectUnknownKeys(operational, new Set(rules.OPERATIONAL_FIELDS), 'operational');
  rejectUnknownKeys(financial, new Set(rules.FINANCIAL_FIELDS), 'financial');
  return {
    name: text(body.name, 'name'),
    date: cycleDate(body.date, 'date'),
    stationCode: body.stationCode === undefined ? rules.UNASSIGNED_STATION : rules.normalizeStationCode(body.stationCode),
    reason: body.reason === undefined ? DEFAULT_CREATE_REASON : text(body.reason, 'reason', MAX_REASON_LENGTH),
    config: rules.buildInitialConfig(operational, financial),
  };
}

function parseChanges(changes) {
  const parsed = object(changes, 'changes');
  rejectUnknownKeys(parsed, UPDATABLE_FIELDS, 'changes');
  if (Object.keys(parsed).length === 0) fail(400, 'changes must include at least one field');
  const normalized = {};
  for (const [field, value] of Object.entries(parsed)) {
    if (field === 'name') normalized.name = text(value, 'name');
    else if (field === 'date') normalized.date = cycleDate(value, 'date');
    else if (field === 'stationCode') normalized.stationCode = rules.normalizeStationCode(value);
    else normalized[field] = rules.normalizeField(field, value);
  }
  return normalized;
}

// Config is the snapshot staffing, authorization and payroll read against;
// once a driver is authorized or assigned, or the cycle has moved on, it is frozen.
async function assertCycleEditable(tx, cycle) {
  if (cycle.status !== 'ACTIVE') {
    fail(409, `Cycle ${cycle.id} is ${cycle.status}; its configuration can no longer change`);
  }
  const assignmentCount = await repo.countAssignments(tx, cycle.id);
  if (assignmentCount > 0) {
    fail(409, `Cycle ${cycle.id} already has ${assignmentCount} assignment(s); its configuration snapshot is frozen`);
  }
  const authorizationCount = await repo.countRouteAuthorizations(tx, cycle.id);
  if (authorizationCount > 0) {
    fail(409, `Cycle ${cycle.id} already has ${authorizationCount} route authorization(s); its configuration snapshot is frozen`);
  }
}

async function loadEditable(tx, cycleId) {
  const cycle = await repo.lockCycle(tx, cycleId);
  await assertCycleEditable(tx, cycle);
  const config = await repo.findConfigByCycle(tx, cycleId);
  if (!config) fail(404, `No config found for cycle ${cycleId}`);
  return { cycle, config };
}

async function nextVersionNumber(tx, config) {
  const max = await repo.maxVersionNumber(tx, config.id);
  return Math.max(max ?? 0, config.version) + 1;
}

// The UI reads station beside the config fields; it is stored on Cycle.
function withStation(config, cycle) {
  return config && cycle ? { ...config, stationCode: cycle.stationCode } : config;
}

function changedFields(plan) {
  return { ...plan.cycleData, ...plan.configData };
}

async function planFor(tx, { cycle, config }, normalized) {
  const plan = rules.planConfigChange({ cycle, config }, normalized);
  if (plan.history.length) {
    rules.validateConfigConsistency(plan.proposedConfig, await repo.countRoutes(tx, cycle.id));
  }
  return plan;
}

async function writePublished(tx, { cycle, config, plan, reason, changedById, version, now }) {
  const updatedCycle = Object.keys(plan.cycleData).length ? await repo.updateCycle(tx, cycle.id, plan.cycleData) : cycle;
  const updatedConfig = await repo.updateConfig(tx, cycle.id, { ...plan.configData, version, effectiveFrom: now });
  await repo.appendHistory(tx, plan.history.map((row) => ({ ...row, cycleConfigId: config.id, reason, changedById })));
  return { cycle: updatedCycle, config: withStation(updatedConfig, updatedCycle), changed: plan.history.map((h) => h.fieldName) };
}

async function createCycleWithConfig(input, userId) {
  const { name, date, stationCode, reason, config } = parseCreateInput(input);
  const changedById = text(userId, 'userId');
  const now = new Date();

  return serializable(async (tx) => {
    const cycle = await repo.createCycle(tx, { name, date, stationCode });
    const created = await repo.createConfig(tx, { cycleId: cycle.id, ...config, version: 1, effectiveFrom: now });

    const history = [
      { fieldName: 'cycle.name', newValue: rules.auditString(name) },
      { fieldName: 'cycle.date', newValue: rules.auditString(date) },
      { fieldName: 'cycle.stationCode', newValue: stationCode },
      ...rules.CONFIG_FIELDS.map((field) => ({ fieldName: field, newValue: rules.auditString(config[field]) ?? 'null' })),
    ].map((row) => ({ ...row, cycleConfigId: created.id, previousValue: null, reason, changedById }));
    await repo.appendHistory(tx, history);

    const version = await repo.createVersion(tx, {
      cycleConfigId: created.id,
      version: 1,
      snapshot: rules.versionSnapshot({ cycle, config, baseVersion: null, changes: null }),
      status: 'PUBLISHED',
      effectiveFrom: now,
      createdById: changedById,
      reason,
      publishedAt: now,
    });
    await repo.createAuditLog(tx, {
      ...auditData(changedById),
      action: 'CYCLE_CONFIG_CREATED',
      entityType: 'ConfigurationVersion',
      entityId: version.id,
      reason,
      after: { cycleId: cycle.id, version: 1, effectiveFrom: now.toISOString() },
    });
    return { cycle, config: withStation(created, cycle), version };
  });
}

// Legacy PATCH: draft-and-publish in one step, producing an immutable version.
async function updateCycleConfig(cycleId, changes, userId, reason) {
  const id = text(cycleId, 'cycleId');
  const changedById = text(userId, 'userId');
  const why = text(reason, 'reason', MAX_REASON_LENGTH);
  const normalized = parseChanges(changes);

  return serializable(async (tx) => {
    const state = await loadEditable(tx, id);
    const plan = await planFor(tx, state, normalized);
    if (plan.history.length === 0) return { cycle: state.cycle, config: withStation(state.config, state.cycle), changed: [] };

    const now = new Date();
    const versionNo = await nextVersionNumber(tx, state.config);
    const version = await repo.createVersion(tx, {
      cycleConfigId: state.config.id,
      version: versionNo,
      snapshot: rules.versionSnapshot({ cycle: plan.proposedCycle, config: plan.proposedConfig, baseVersion: state.config.version, changes: changedFields(plan) }),
      status: 'PUBLISHED',
      effectiveFrom: now,
      createdById: changedById,
      reason: why,
      publishedAt: now,
    });
    const result = await writePublished(tx, { ...state, plan, reason: why, changedById, version: versionNo, now });
    await repo.createAuditLog(tx, {
      ...auditData(changedById),
      action: 'CONFIG_VERSION_PUBLISHED',
      entityType: 'ConfigurationVersion',
      entityId: version.id,
      reason: why,
      before: { version: state.config.version },
      after: { status: 'PUBLISHED', version: versionNo, effectiveFrom: now.toISOString(), changed: result.changed },
    });
    return { ...result, version };
  });
}

async function createConfigDraft(cycleId, input, userId) {
  const id = text(cycleId, 'cycleId');
  const createdById = text(userId, 'userId');
  const body = object(input, 'body');
  rejectUnknownKeys(body, new Set(['changes', 'reason', 'effectiveFrom']), 'body');
  const why = text(body.reason, 'reason', MAX_REASON_LENGTH);
  const normalized = parseChanges(body.changes);
  const effectiveFrom = body.effectiveFrom === undefined ? new Date() : timestamp(body.effectiveFrom, 'effectiveFrom');

  return serializable(async (tx) => {
    const state = await loadEditable(tx, id);
    const plan = await planFor(tx, state, normalized);
    if (plan.history.length === 0) fail(400, 'changes do not differ from the current published configuration');

    const versionNo = await nextVersionNumber(tx, state.config);
    const version = await repo.createVersion(tx, {
      cycleConfigId: state.config.id,
      version: versionNo,
      snapshot: rules.versionSnapshot({ cycle: plan.proposedCycle, config: plan.proposedConfig, baseVersion: state.config.version, changes: changedFields(plan) }),
      status: 'DRAFT',
      effectiveFrom,
      createdById,
      reason: why,
    });
    await repo.createAuditLog(tx, {
      ...auditData(createdById),
      action: 'CONFIG_VERSION_DRAFTED',
      entityType: 'ConfigurationVersion',
      entityId: version.id,
      reason: why,
      after: { cycleId: id, version: versionNo, baseVersion: state.config.version, effectiveFrom: effectiveFrom.toISOString() },
    });
    return version;
  });
}

async function publishConfigVersion(cycleId, versionInput, userId, reason) {
  const id = text(cycleId, 'cycleId');
  const changedById = text(userId, 'userId');
  const why = text(reason, 'reason', MAX_REASON_LENGTH);
  const versionNo = Number(versionInput);
  if (!Number.isSafeInteger(versionNo) || versionNo < 1) fail(400, 'version must be a positive integer');

  return serializable(async (tx) => {
    const state = await loadEditable(tx, id);
    const draft = await repo.findVersion(tx, state.config.id, versionNo);
    if (!draft) fail(404, `Version ${versionNo} not found for cycle ${id}`);
    if (draft.status !== 'DRAFT') fail(409, `Version ${versionNo} is already ${draft.status}`);
    const now = new Date();
    rules.assertPublishableAt(draft.effectiveFrom, now);
    // A draft records a diff against one base; publishing it over a newer
    // version would silently discard or reapply someone else's change.
    if (draft.snapshot?.baseVersion !== state.config.version) {
      fail(409, `Version ${versionNo} was drafted against version ${draft.snapshot?.baseVersion}, but version ${state.config.version} is current; create a new draft`);
    }
    const plan = await planFor(tx, state, parseChanges(draft.snapshot.changes));
    if (plan.history.length === 0) fail(409, `Version ${versionNo} no longer changes the configuration`);

    const marked = await repo.markVersionPublished(tx, draft.id, { publishedAt: now, effectiveFrom: now });
    if (marked === 0) fail(409, `Version ${versionNo} was published concurrently`);
    const result = await writePublished(tx, { ...state, plan, reason: why, changedById, version: versionNo, now });
    await repo.createAuditLog(tx, {
      ...auditData(changedById),
      action: 'CONFIG_VERSION_PUBLISHED',
      entityType: 'ConfigurationVersion',
      entityId: draft.id,
      reason: why,
      before: { status: 'DRAFT', version: state.config.version },
      after: { status: 'PUBLISHED', version: versionNo, effectiveFrom: now.toISOString(), changed: result.changed },
    });
    return { ...result, version: await repo.findVersion(tx, state.config.id, versionNo) };
  });
}

async function configOrFail(cycleId) {
  const config = await repo.findConfigByCycle(null, cycleId);
  if (!config) fail(404, `No config found for cycle ${cycleId}`);
  return config;
}

async function listConfigVersions(cycleId) {
  const config = await configOrFail(cycleId);
  return repo.listVersions(null, config.id);
}

async function getConfigHistory(cycleId) {
  const config = await configOrFail(cycleId);
  return repo.listHistory(null, config.id);
}

async function getCycleConfig(cycleId, { includeFinancial = true } = {}) {
  const config = await configOrFail(cycleId);
  const cycle = await repo.findCycle(null, config.cycleId);
  return withStation(includeFinancial ? config : rules.projectConfig(config, { includeFinancial: false }), cycle);
}

module.exports = {
  createCycleWithConfig,
  updateCycleConfig,
  createConfigDraft,
  publishConfigVersion,
  listConfigVersions,
  getConfigHistory,
  getCycleConfig,
};
