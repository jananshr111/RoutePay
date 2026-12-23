const repo = require('../repositories/managementRepository');
const reporting = require('./reportingService');
const { text, object, fail, timestamp, page } = require('../utils/validation');
const { serializable, lockCycle } = require('../utils/transaction');
const { stripFinancial, isFinancialKey } = require('../domain/permissions');
const rules = require('../domain/rulesEngine');

const SHIPMENT_STATUSES = ['INDUCTED', 'ASSIGNED', 'DELIVERED', 'RETURNED', 'UNRESOLVED'];
const IMPORT_KINDS = ['STATION', 'ASSIGNMENTS', 'RETURNS'];
const DRIVER_FIELDS = ['name', 'isActive', 'reason'];

async function paged(query, fetch) {
  const p = page(query);
  const { items, total } = await fetch({ skip: p.skip, limit: p.limit });
  return { items, total, page: p.page, limit: p.limit };
}

async function operationalPage(query, fetch) {
  return stripFinancial(await paged(query, fetch));
}

function optionalReason(value, fallback) {
  return value === undefined ? fallback : text(value, 'reason', 1000);
}

function driverAudit(tx, actor, action, driver, before, after, reason) {
  return repo.createAudit(tx, { actorId: actor.id, action, entityType: 'Driver', entityId: driver.id, before: before ?? undefined, after: after ?? undefined, reason });
}

const listDrivers = (query) => operationalPage(query, repo.listDrivers);

async function getDriver(id) {
  const driver = await repo.findDriver(id);
  if (!driver) fail(404, 'Driver not found');
  return stripFinancial(driver);
}

async function createDriver(actor, body) {
  const b = object(body, 'body');
  const unknown = Object.keys(b).filter((k) => !['driverId', 'name', 'reason'].includes(k));
  if (unknown.length) fail(400, `Unsupported fields: ${unknown.join(', ')}`);
  const driverId = text(b.driverId, 'driverId');
  const name = b.name === undefined || b.name === null ? null : text(b.name, 'name');
  const reason = optionalReason(b.reason, 'Driver created');
  return serializable(async (tx) => {
    const driver = await repo.createDriver({ driverId, name }, tx);
    await driverAudit(tx, actor, 'DRIVER_CREATED', driver, null, { driverId, name, isActive: true }, reason);
    return driver;
  });
}

async function updateDriver(actor, id, body) {
  const b = object(body, 'body');
  if (Object.keys(b).some((k) => !DRIVER_FIELDS.includes(k))) fail(400, 'Only name and isActive may be updated');
  const data = {};
  if (b.name !== undefined) data.name = text(b.name, 'name');
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== 'boolean') fail(400, 'isActive must be boolean');
    data.isActive = b.isActive;
  }
  if (!Object.keys(data).length) fail(400, 'No driver changes supplied');
  const reason = optionalReason(b.reason, 'Driver updated');
  return applyDriverChange(actor, id, data, 'DRIVER_UPDATED', reason);
}

function deactivateDriver(actor, id) {
  return applyDriverChange(actor, id, { isActive: false }, 'DRIVER_DEACTIVATED', 'Driver deactivated');
}

function applyDriverChange(actor, id, data, action, reason) {
  return serializable(async (tx) => {
    const current = await repo.findDriver(id, tx);
    if (!current) fail(404, 'Driver not found');
    const before = {};
    const after = {};
    for (const [key, value] of Object.entries(data)) {
      if (current[key] !== value) {
        before[key] = current[key];
        after[key] = value;
      }
    }
    if (!Object.keys(after).length) return current;
    const updated = await repo.updateDriver(id, after, tx);
    await driverAudit(tx, actor, action, updated, before, after, reason);
    return updated;
  });
}

function listCycles(query) {
  const where = {};
  if (query.stationCodes !== undefined) {
    if (typeof query.stationCodes !== 'string' || !query.stationCodes.trim()) fail(400, 'stationCodes must be a comma-separated list');
    const codes = query.stationCodes.split(',').map((c) => rules.normalizeStationCode(c, 'stationCodes entry'));
    where.stationCode = { in: [...new Set(codes)] };
  }
  return operationalPage(query, (paging) => repo.listCycles(paging, where));
}
const listRoutes = (cycleId, query) => operationalPage(query, (paging) => repo.listRoutes(cycleId, paging));
const listAssignments = (cycleId, query) => operationalPage(query, (paging) => repo.listAssignments(cycleId, paging));

function listShipments(cycleId, query) {
  const where = { cycleId };
  if (query.status) {
    if (!SHIPMENT_STATUSES.includes(query.status)) fail(400, 'Invalid status');
    where.status = query.status;
  }
  return operationalPage(query, (paging) => repo.listShipments(where, paging));
}

function closeCycle(actor, cycleId, body) {
  const reason = text((body || {}).reason, 'reason', 1000);
  return serializable(async (tx) => {
    const cycle = await lockCycle(tx, cycleId);
    if (cycle.status === 'CLOSED') return cycle;
    if (cycle.status !== 'INDUCTION_COMPLETE') fail(409, 'Complete induction before closing cycle');
    if (await repo.countOpenAssignments(tx, cycle.id)) fail(409, 'Cycle has unfinished assignments');
    if (await repo.countUnfinalizedShipments(tx, cycle.id)) fail(409, 'Cycle has unfinalized shipments');
    const updated = await repo.closeCycle(tx, cycle.id);
    await repo.createAudit(tx, { actorId: actor.id, action: 'CYCLE_CLOSED', entityType: 'Cycle', entityId: cycle.id, reason, before: { status: cycle.status }, after: { status: 'CLOSED' } });
    return updated;
  });
}

async function operationalReport(cycleId) {
  return stripFinancial(await reporting.operational(cycleId));
}

function financialReport(cycleId) {
  return reporting.financial(cycleId);
}

function weeklyReport(query) {
  return reporting.weekly(query.weekStart ? timestamp(query.weekStart, 'weekStart') : new Date());
}

function createImportApproval(actor, body) {
  const b = body || {};
  const kind = text(b.kind, 'kind');
  if (!IMPORT_KINDS.includes(kind)) fail(400, 'Invalid import kind');
  const expiresAt = timestamp(b.expiresAt, 'expiresAt');
  if (expiresAt <= new Date()) fail(400, 'Approval expiry must be in the future');
  const reason = text(b.reason, 'reason', 1000);
  return serializable(async (tx) => {
    const approval = await repo.createImportApproval(tx, { kind, approvedById: actor.id, reason, expiresAt });
    await repo.createAudit(tx, { actorId: actor.id, action: 'IMPORT_APPROVED', entityType: 'ImportApproval', entityId: approval.id, reason, after: { kind, expiresAt: expiresAt.toISOString() } });
    return approval;
  });
}

const listImportApprovals = (query) => paged(query, repo.listImportApprovals);

function revokeImportApproval(actor, id, body) {
  const reason = text((body || {}).reason, 'reason', 1000);
  return serializable(async (tx) => {
    const approval = await repo.revokeImportApproval(tx, id);
    await repo.createAudit(tx, { actorId: actor.id, action: 'IMPORT_REVOKED', entityType: 'ImportApproval', entityId: approval.id, reason });
    return approval;
  });
}

const PAYROLL_AUDIT = /payroll|adjustment|weekly/i;
const FINANCIAL_AUDIT = /config|budget|wage|incentive|financ/i;
const SECRET_KEY = /hash|secret|token|password|apikey/i;
const FIELD_NAME_KEYS = ['fieldName', 'field', 'key'];

// Field-level change records ({fieldName, previousValue, newValue}) keep the
// money under generic value keys, so the field name decides sensitivity.
function namesFinancialField(obj) {
  return FIELD_NAME_KEYS.some((k) => typeof obj[k] === 'string' && isFinancialKey(obj[k]));
}

function containsFinancial(value) {
  if (Array.isArray(value)) return value.some(containsFinancial);
  if (!value || typeof value !== 'object' || value instanceof Date) return false;
  if (namesFinancialField(value)) return true;
  return Object.entries(value).some(([k, v]) => isFinancialKey(k) || containsFinancial(v));
}

function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !SECRET_KEY.test(k)).map(([k, v]) => [k, withoutSecrets(v)]));
}

const FINANCIAL_AUDIT_GRANTS = ['FINANCIAL_READ', 'PAYROLL_READ'];

// Payroll and financial-config entries are not separated: payroll audits embed
// wage rates and config audits drive payroll amounts, so either needs both grants.
function isFinancialAudit(entry) {
  const label = `${entry.entityType} ${entry.action}`;
  return PAYROLL_AUDIT.test(label) || FINANCIAL_AUDIT.test(label) || containsFinancial(entry.before) || containsFinancial(entry.after);
}

// OWNER sees entries verbatim. A VIEWER without both grants gets only metadata for
// financial entries: before/after and the free-text reason can all carry amounts.
function viewAuditEntry(actor, entry) {
  if (actor && actor.role === 'OWNER') return entry;
  const permissions = (actor && actor.permissions) || [];
  const clean = { ...entry, before: withoutSecrets(entry.before), after: withoutSecrets(entry.after) };
  const missing = isFinancialAudit(entry) ? FINANCIAL_AUDIT_GRANTS.filter((g) => !permissions.includes(g)) : [];
  if (!missing.length) return clean;
  return { ...clean, before: null, after: null, reason: null, redacted: true, redactedRequires: missing };
}

async function listAuditLogs(actor, query) {
  const result = await paged(query, repo.listAuditLogs);
  return { ...result, items: result.items.map((entry) => viewAuditEntry(actor, entry)) };
}

module.exports = {
  listDrivers,
  getDriver,
  createDriver,
  updateDriver,
  deactivateDriver,
  listCycles,
  listRoutes,
  listShipments,
  listAssignments,
  closeCycle,
  operationalReport,
  financialReport,
  weeklyReport,
  createImportApproval,
  listImportApprovals,
  revokeImportApproval,
  listAuditLogs,
  viewAuditEntry,
};
