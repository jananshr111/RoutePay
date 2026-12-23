import { addMoney, subtractMoney, multiplyMoney, toCents, fromCents } from './format.js';

export const DEMO_PASSWORD = 'routepay-demo';
export const DEMO_WEEK_START = '2026-11-23T00:00:00+02:00';

export const DEMO_IDS = Object.freeze({
  users: Object.freeze({
    owner: 'demo-user-owner',
    admin: 'demo-user-admin',
    operations: 'demo-user-operations',
    finance: 'demo-user-finance',
    stationManager: 'demo-user-station-manager',
    stationViewer: 'demo-user-station-viewer',
    payrollViewer: 'demo-user-payroll-viewer',
    financialViewer: 'demo-user-financial-viewer',
    configViewer: 'demo-user-config-viewer',
    auditViewer: 'demo-user-audit-viewer',
    driver: 'demo-user-driver',
    driverTarek: 'demo-user-driver-tarek',
  }),
  cycles: Object.freeze({
    closed: 'demo-cycle-dai4-2026-11-27',
    review: 'demo-cycle-dai4-2026-11-28',
    active: 'demo-cycle-dai4-2026-11-29',
    claims: 'demo-cycle-dai4-2026-11-30',
    volume: 'demo-cycle-dai4-2026-12-13',
    dai3Volume: 'demo-cycle-dai3-2026-12-13',
    dai3Overnight: 'demo-cycle-dai3-2026-12-19',
    volumeOpen: 'demo-cycle-dai4-2026-12-20',
  }),
  payroll: Object.freeze({
    locked: 'demo-pay-ASG-1127-R101-DRV1001',
    lockedAdjusted: 'demo-pay-ASG-1127-R102-DRV1002',
    approved: 'demo-pay-ASG-1128-R101-DRV1001',
    underReview: 'demo-pay-ASG-1128-R102-DRV1004',
    calculated: 'demo-pay-ASG-1128-R103-DRV1002',
    calculatedRescue: 'demo-pay-ASG-1128-R103-DRV2001',
  }),
  assignments: Object.freeze({
    pendingReturn: 'demo-asg-ASG-1128-R104-DRV1003',
    approved: 'demo-asg-ASG-1128-R101-DRV1001',
    claimed: 'demo-asg-RA-demo-ra-1130-R201-DRV1001',
  }),
  drivers: Object.freeze({
    ahmed: 'demo-driver-DRV-1001',
    mahmoud: 'demo-driver-DRV-1002',
    karim: 'demo-driver-DRV-1003',
    youssef: 'demo-driver-DRV-1004',
    omar: 'demo-driver-DRV-1005',
    mina: 'demo-driver-DRV-1006',
    hany: 'demo-driver-DRV-2001',
    tarek: 'demo-driver-DRV-2002',
    sameh: 'demo-driver-DRV-3001',
    fady: 'demo-driver-DRV-3002',
  }),
  importApprovals: Object.freeze({
    station: 'demo-approval-station',
    assignments: 'demo-approval-assignments',
    returns: 'demo-approval-returns',
    revoked: 'demo-approval-revoked',
  }),
  routeAuthorizations: Object.freeze({
    ahmedR201: 'demo-ra-1130-R201-DRV1001',
    tarekR202: 'demo-ra-1130-R202-DRV2002',
    tarekRevoked: 'demo-ra-1130-R201-DRV2002-rescue',
  }),
  configVersions: Object.freeze({
    activeDraft: 'demo-config-version-1129-v2',
  }),
  integrationCredentials: Object.freeze({
    station: 'demo-credential-station-scanner',
    revoked: 'demo-credential-onroad-pilot',
  }),
});

export const demoUser = Object.freeze({
  id: DEMO_IDS.users.owner,
  email: 'nadia.elsayed@routepay.demo',
  name: 'Nadia El-Sayed',
  role: 'OWNER',
  isActive: true,
  canApprovePayroll: false,
  driverId: null,
  permissions: Object.freeze([]),
});

const ROLES = ['OWNER', 'OPERATIONS', 'DRIVER', 'VIEWER'];
const VIEWER_PERMISSIONS = ['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ', 'CONFIG_READ', 'AUDIT_READ'];
const PAYROLL_STATUSES = ['DRAFT', 'CALCULATED', 'UNDER_REVIEW', 'APPROVED', 'LOCKED'];
const SHIPMENT_STATUSES = ['INDUCTED', 'ASSIGNED', 'DELIVERED', 'RETURNED', 'UNRESOLVED'];
const OUTCOMES = ['DELIVERED', 'RETURNED', 'UNRESOLVED'];
const EXCEPTION_TYPES = ['OVER_CAPACITY', 'RESCUE_LIMIT_EXCEEDED', 'UNDER_STAFFED', 'UNRESOLVED_SHIPMENTS', 'OTHER'];
const EXCEPTION_STATUSES = ['OPEN', 'RESOLVED', 'DISMISSED'];
const IMPORT_KINDS = ['STATION', 'ASSIGNMENTS', 'RETURNS'];
const ASSIGNMENT_TYPES = ['REGULAR', 'RESCUE'];
const CREDENTIAL_SCOPES = ['STATION_INDUCT', 'ON_ROAD_ASSIGN', 'ON_ROAD_RETURN'];
const STAFFING_MODES = ['FIXED', 'VOLUME'];
const UNASSIGNED_STATION = 'UNASSIGNED';
const STATION_CODE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;

class DemoError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function fail(status, message, extra) {
  throw new DemoError(status, message, extra);
}

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

let state;
let fixedNow = null;

const nowIso = () => fixedNow ?? new Date().toISOString();

function nextId(prefix) {
  state.seq += 1;
  return `demo-${prefix}-${String(state.seq).padStart(5, '0')}`;
}

function preferredId(preferred, collection, prefix) {
  return preferred && !collection.some((row) => row.id === preferred) ? preferred : nextId(prefix);
}

// ---------- validation (mirrors backend utils/validation.js) ----------

function text(value, name, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, `${name} must be a non-empty string of at most ${max} characters`);
  return value.trim();
}

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, `${name} must be an object`);
  return value;
}

function integer(value, name, min = 0, max = 2147483647) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, `${name} must be an integer between ${min} and ${max}`);
  return value;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function timestamp(value, name) {
  if (typeof value !== 'string' || !ISO.test(value)) fail(400, `${name} must be an ISO timestamp with explicit timezone`);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) fail(400, `${name} is invalid`);
  return d.toISOString();
}

function money(value, name, allowNegative = false, precision = 12) {
  if (value === undefined || value === null || !['string', 'number'].includes(typeof value)) fail(400, `${name} is required`);
  let cents;
  try {
    cents = toCents(value);
  } catch {
    fail(400, `${name} must have at most two decimal places`);
  }
  const limit = 10n ** BigInt(precision);
  if ((!allowNegative && cents < 0n) || cents >= limit || cents <= -limit) fail(400, `${name} is outside its allowed decimal range`);
  return fromCents(cents);
}

function stationCodeInput(value) {
  if (typeof value !== 'string') fail(400, 'stationCode must be a string');
  const code = value.trim().toUpperCase();
  if (!STATION_CODE.test(code)) fail(400, 'stationCode must be 1-32 characters: letters, digits, hyphen or underscore, starting with a letter or digit');
  return code;
}

function bool(value, name) {
  if (typeof value !== 'boolean') fail(400, `${name} must be a boolean`);
  return value;
}

function oneOf(value, name, allowed) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!allowed.includes(value)) fail(400, `${name} must be one of ${allowed.join(', ')}`);
  return value;
}

function rejectUnknown(input, allowed, name = 'body') {
  const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
  if (unknown.length) fail(400, `${name} contains unsupported field(s): ${unknown.join(', ')}`);
}

function pageOf(query) {
  const page = query.get('page') === null ? 1 : Number(query.get('page'));
  const limit = query.get('limit') === null ? 50 : Number(query.get('limit'));
  integer(page, 'page', 1, 1000000);
  integer(limit, 'limit', 1, 200);
  return { page, limit };
}

function paginate(rows, query) {
  const { page, limit } = pageOf(query);
  return { items: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}

const fingerprintOf = (value) => JSON.stringify(canonical(value));

// ---------- Africa/Cairo calendar ----------

const cairoParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Africa/Cairo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function cairoFields(date) {
  const parts = Object.fromEntries(cairoParts.formatToParts(date).map((p) => [p.type, p.value]));
  return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), h: Number(parts.hour), min: Number(parts.minute), s: Number(parts.second) };
}

function cairoOffsetMs(date) {
  const f = cairoFields(date);
  return Date.UTC(f.y, f.m - 1, f.d, f.h, f.min, f.s) - Math.floor(date.getTime() / 1000) * 1000;
}

function cairoMidnight(y, m, d) {
  const guess = new Date(Date.UTC(y, m - 1, d));
  const first = new Date(guess.getTime() - cairoOffsetMs(guess));
  return new Date(guess.getTime() - cairoOffsetMs(first));
}

function dayBounds(iso) {
  const f = cairoFields(new Date(iso));
  const start = cairoMidnight(f.y, f.m, f.d);
  const end = new Date(cairoMidnight(f.y, f.m, f.d + 1).getTime() - 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function weekBounds(iso) {
  const f = cairoFields(new Date(iso));
  const dow = (new Date(Date.UTC(f.y, f.m - 1, f.d)).getUTCDay() + 6) % 7;
  const start = cairoMidnight(f.y, f.m, f.d - dow);
  const end = new Date(cairoMidnight(f.y, f.m, f.d - dow + 7).getTime() - 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function cycleDate(value, name) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) fail(400, `${name} is not a valid calendar date`);
    return cairoMidnight(y, m, d).toISOString();
  }
  return timestamp(value, name);
}

const within = (iso, { start, end }) => iso >= start && iso <= end;
const pad2 = (n) => String(n).padStart(2, '0');
const cairoDay = (iso) => { const f = cairoFields(new Date(iso)); return `${f.y}-${pad2(f.m)}-${pad2(f.d)}`; };

// ---------- serializers ----------

const publicUser = (u) => {
  const d = u.driverId ? state.drivers.find((x) => x.id === u.driverId) : null;
  return {
    id: u.id, email: u.email, name: u.name, role: u.role, legacyRole: null, isActive: u.isActive, canApprovePayroll: false, driverId: u.driverId ?? null,
    driver: d ? { id: d.id, driverId: d.driverId, name: d.name, isActive: d.isActive } : null, permissions: [...(u.permissions ?? [])], createdAt: u.createdAt, updatedAt: u.updatedAt,
  };
};
const userRef = (u) => (u ? { id: u.id, email: u.email, name: u.name } : null);
const driverRef = (d) => (d ? { id: d.id, driverId: d.driverId, name: d.name } : null);
const findUser = (id) => state.users.find((u) => u.id === id);
const findDriver = (id) => state.drivers.find((d) => d.id === id);
const findRoute = (id) => state.routes.find((r) => r.id === id);
const configOf = (cycleId) => state.configs.find((c) => c.cycleId === cycleId);

function audit({ actorId, action, entityType, entityId, before = null, after = null, reason }) {
  state.auditLogs.push({ id: nextId('audit'), actorId, action, entityType, entityId, before: clone(before), after: clone(after), reason, createdAt: nowIso() });
}

function cycleOrFail(cycleId) {
  const cycle = state.cycles.find((c) => c.id === cycleId);
  if (!cycle) fail(404, 'Cycle not found');
  return cycle;
}

function touch(row) {
  row.updatedAt = nowIso();
  return row;
}

function replay(endpoint, sourceEventId, event) {
  const prior = state.idempotency.get(`${endpoint}:${sourceEventId}`);
  if (!prior) return null;
  if (prior.hash !== fingerprintOf(event)) fail(409, 'Source event ID has already been used with a different payload');
  return { ...clone(prior.response), duplicate: true };
}

function remember(endpoint, sourceEventId, event, response) {
  state.idempotency.set(`${endpoint}:${sourceEventId}`, { hash: fingerprintOf(event), response: clone(response) });
  return response;
}

// ---------- cycle configuration ----------

const OPERATIONAL_FIELDS = ['regularDriversPerRoute', 'minShipmentsPerDriver', 'maxShipmentsPerDriver', 'maxRescueDrivers', 'maxTotalCapacity', 'multiDriverPerRoute', 'shipmentTargetPerRoute', 'maxDriversPerRoute', 'routeShipmentCapacity', 'maxConcurrentRoutesPerDriver', 'staffingMode', 'rescueDriversPerRegularDrivers'];
const FINANCIAL_FIELDS = ['fixedWagePerRegularRoute', 'incentivePerDeliveredShipment', 'fixedRescueWage', 'rescueDeliveryIncentive', 'weeklyBudget', 'cycleBudget', 'currency'];
const CONFIG_FIELDS = [...OPERATIONAL_FIELDS, ...FINANCIAL_FIELDS];
const OPTIONAL_CONFIG = ['maxTotalCapacity', 'rescueDeliveryIncentive', 'weeklyBudget', 'cycleBudget', 'shipmentTargetPerRoute', 'maxDriversPerRoute', 'routeShipmentCapacity', 'maxConcurrentRoutesPerDriver'];
const CONFIG_DEFAULTS = { staffingMode: 'FIXED', rescueDriversPerRegularDrivers: 4, maxTotalCapacity: null, multiDriverPerRoute: false, rescueDeliveryIncentive: null, weeklyBudget: null, cycleBudget: null, currency: 'EGP', shipmentTargetPerRoute: null, maxDriversPerRoute: null, routeShipmentCapacity: null, maxConcurrentRoutesPerDriver: null };
const VOLUME_DEFAULTS = { maxShipmentsPerDriver: 70, regularDriversPerRoute: 1, maxRescueDrivers: 0 };
const CONFIG_VIEW_META_FIELDS = ['id', 'cycleId', 'stationCode', 'version', 'effectiveFrom', 'createdAt', 'updatedAt'];
const CYCLE_FIELDS = ['name', 'date', 'stationCode'];

function normalizeField(field, value) {
  if (OPTIONAL_CONFIG.includes(field) && value === null) return null;
  switch (field) {
    case 'regularDriversPerRoute':
    case 'maxShipmentsPerDriver':
    case 'maxTotalCapacity':
    case 'shipmentTargetPerRoute':
    case 'maxDriversPerRoute':
    case 'routeShipmentCapacity':
    case 'maxConcurrentRoutesPerDriver':
    case 'rescueDriversPerRegularDrivers':
      return integer(value, field, 1);
    case 'staffingMode':
      if (!STAFFING_MODES.includes(value)) fail(400, `staffingMode must be one of ${STAFFING_MODES.join(', ')}`);
      return value;
    case 'minShipmentsPerDriver':
    case 'maxRescueDrivers':
      return integer(value, field, 0);
    case 'multiDriverPerRoute':
      return bool(value, field);
    case 'weeklyBudget':
    case 'cycleBudget':
      return money(value, field, false, 14);
    case 'currency':
      if (text(value, field, 3).toUpperCase() !== 'EGP') fail(400, 'currency must be EGP');
      return 'EGP';
    default:
      return money(value, field, false, 12);
  }
}

const isVolume = (config) => config.staffingMode === 'VOLUME';
// VOLUME routes are unbounded unless routeShipmentCapacity is explicit; their driver requirement scales instead.
const routeCapacityOf = (config) => config.routeShipmentCapacity ?? (isVolume(config) ? null : config.regularDriversPerRoute * config.maxShipmentsPerDriver);
const ceilDiv = (n, d) => (n <= 0 ? 0 : Math.ceil(n / d));

function validateConsistency(config, routeCount = 0) {
  if (config.minShipmentsPerDriver > config.maxShipmentsPerDriver) fail(400, 'minShipmentsPerDriver cannot exceed maxShipmentsPerDriver');
  if (isVolume(config) && !config.multiDriverPerRoute) fail(400, 'multiDriverPerRoute must be true when staffingMode is VOLUME (route requirements scale with shipment volume)');
  if (!config.multiDriverPerRoute && config.regularDriversPerRoute !== 1) fail(400, 'regularDriversPerRoute must be 1 when multiDriverPerRoute is false (strict one-driver-per-route)');
  if (config.maxTotalCapacity !== null && !isVolume(config)) {
    const routes = Math.max(routeCount, 1);
    const floor = routes * config.regularDriversPerRoute + config.maxRescueDrivers;
    if (config.maxTotalCapacity < floor) fail(400, `maxTotalCapacity (${config.maxTotalCapacity}) cannot be less than required regular drivers (${routes} route(s) x ${config.regularDriversPerRoute}) plus maxRescueDrivers (${config.maxRescueDrivers}) = ${floor}`);
  }
  if (config.maxDriversPerRoute != null && config.maxDriversPerRoute < config.regularDriversPerRoute) fail(400, `maxDriversPerRoute (${config.maxDriversPerRoute}) cannot be less than regularDriversPerRoute (${config.regularDriversPerRoute})`);
  if (config.shipmentTargetPerRoute != null && routeCapacityOf(config) !== null && config.shipmentTargetPerRoute > routeCapacityOf(config)) fail(400, `shipmentTargetPerRoute (${config.shipmentTargetPerRoute}) cannot exceed route shipment capacity (${routeCapacityOf(config)})`);
  if (config.weeklyBudget !== null && config.cycleBudget !== null && toCents(config.cycleBudget) > toCents(config.weeklyBudget)) fail(400, 'cycleBudget cannot exceed weeklyBudget');
}

const auditString = (v) => (v === null || v === undefined ? null : String(v));
const configValues = (config) => Object.fromEntries(CONFIG_FIELDS.map((f) => [f, config[f] ?? CONFIG_DEFAULTS[f] ?? null]));
const isConfigEffective = (config, now = nowIso()) => !config.effectiveFrom || config.effectiveFrom <= now;

function assertConfigEffective(config) {
  if (!isConfigEffective(config)) fail(409, `Cycle configuration version ${config.version} is not effective until ${config.effectiveFrom}`);
}

const configView = (config) => ({ ...config, stationCode: cycleOrFail(config.cycleId).stationCode });

function projectConfig(config, includeFinancial) {
  const view = configView(config);
  const fields = [...CONFIG_VIEW_META_FIELDS, ...(includeFinancial ? CONFIG_FIELDS : OPERATIONAL_FIELDS)];
  return Object.fromEntries(fields.filter((f) => view[f] !== undefined).map((f) => [f, view[f]]));
}

const versionSnapshot = ({ cycle, config, baseVersion = null, changes = null }) => ({ baseVersion, changes: changes ? clone(changes) : null, config: configValues(config), cycle: { name: cycle.name, date: cycle.date, stationCode: cycle.stationCode } });

function storeVersion(config, data) {
  const version = { id: preferredId(data.preferred, state.configVersions, 'config-version'), cycleConfigId: config.id, version: data.version, snapshot: data.snapshot, status: data.status, effectiveFrom: data.effectiveFrom, createdById: data.createdById, reason: data.reason, createdAt: nowIso(), publishedAt: data.status === 'PUBLISHED' ? nowIso() : null };
  state.configVersions.push(version);
  return version;
}

function createCycle(body, actor, preferred) {
  object(body, 'body');
  rejectUnknown(body, ['name', 'date', 'stationCode', 'operational', 'financial', 'reason']);
  const operational = object(body.operational, 'operational');
  const financial = object(body.financial, 'financial');
  rejectUnknown(operational, OPERATIONAL_FIELDS, 'operational');
  rejectUnknown(financial, FINANCIAL_FIELDS, 'financial');
  const name = text(body.name, 'name');
  const date = cycleDate(body.date, 'date');
  const stationCode = body.stationCode === undefined ? UNASSIGNED_STATION : stationCodeInput(body.stationCode);
  const reason = body.reason === undefined ? 'Initial cycle configuration' : text(body.reason, 'reason', 1000);
  const supplied = { ...operational, ...financial };
  const defaults = supplied.staffingMode === 'VOLUME' ? { ...CONFIG_DEFAULTS, ...VOLUME_DEFAULTS } : CONFIG_DEFAULTS;
  const values = {};
  for (const field of CONFIG_FIELDS) {
    if (supplied[field] === undefined) {
      if (!(field in defaults)) fail(400, `${field} is required`);
      values[field] = defaults[field];
    } else values[field] = normalizeField(field, supplied[field]);
  }
  validateConsistency(values);
  const at = nowIso();
  const cycle = { id: preferredId(preferred, state.cycles, 'cycle'), name, date, stationCode, status: 'ACTIVE', inductionCompletedAt: null, createdAt: at, updatedAt: at };
  const config = { id: nextId('config'), cycleId: cycle.id, ...values, version: 1, effectiveFrom: at, createdAt: at, updatedAt: at };
  state.cycles.push(cycle);
  state.configs.push(config);
  const history = [['cycle.name', name], ['cycle.date', date], ['cycle.stationCode', stationCode], ...CONFIG_FIELDS.map((f) => [f, auditString(values[f]) ?? 'null'])];
  for (const [fieldName, newValue] of history) {
    state.configHistory.push({ id: nextId('history'), cycleConfigId: config.id, fieldName, previousValue: null, newValue, reason, changedById: actor.id, changedAt: at });
  }
  const version = storeVersion(config, { version: 1, snapshot: versionSnapshot({ cycle, config }), status: 'PUBLISHED', effectiveFrom: at, createdById: actor.id, reason });
  audit({ actorId: actor.id, action: 'CYCLE_CONFIG_CREATED', entityType: 'ConfigurationVersion', entityId: version.id, reason, after: { cycleId: cycle.id, version: 1, effectiveFrom: at } });
  return { cycle, config: configView(config), version };
}

function parseChanges(changes) {
  object(changes, 'changes');
  rejectUnknown(changes, [...CONFIG_FIELDS, ...CYCLE_FIELDS], 'changes');
  if (!Object.keys(changes).length) fail(400, 'changes must include at least one field');
  const normalized = {};
  for (const [field, value] of Object.entries(changes)) {
    normalized[field] = field === 'name' ? text(value, 'name') : field === 'date' ? cycleDate(value, 'date') : field === 'stationCode' ? stationCodeInput(value) : normalizeField(field, value);
  }
  return normalized;
}

function loadEditable(cycleId) {
  const cycle = cycleOrFail(cycleId);
  if (cycle.status !== 'ACTIVE') fail(409, `Cycle ${cycle.id} is ${cycle.status}; its configuration can no longer change`);
  const assignments = state.assignments.filter((a) => a.cycleId === cycle.id).length;
  if (assignments) fail(409, `Cycle ${cycle.id} already has ${assignments} assignment(s); its configuration snapshot is frozen`);
  const grants = state.routeAuthorizations.filter((g) => g.cycleId === cycle.id).length;
  if (grants) fail(409, `Cycle ${cycle.id} already has ${grants} route authorization(s); its configuration snapshot is frozen`);
  const config = configOf(cycle.id);
  if (!config) fail(404, `No config found for cycle ${cycle.id}`);
  return { cycle, config };
}

function planChange({ cycle, config }, normalized) {
  const configData = {};
  const cycleData = {};
  const history = [];
  for (const [field, value] of Object.entries(normalized)) {
    const isCycle = CYCLE_FIELDS.includes(field);
    const previous = auditString(isCycle ? cycle[field] : config[field]);
    if (previous === auditString(value)) continue;
    if (isCycle) cycleData[field] = value;
    else configData[field] = value;
    history.push({ fieldName: isCycle ? `cycle.${field}` : field, previousValue: previous, newValue: auditString(value) ?? 'null' });
  }
  if (history.length) validateConsistency({ ...configValues(config), ...configData }, state.routes.filter((r) => r.cycleId === cycle.id).length);
  return { configData, cycleData, history, proposedConfig: { ...config, ...configData }, proposedCycle: { ...cycle, ...cycleData } };
}

const nextVersionNumber = (config) => Math.max(config.version, ...state.configVersions.filter((v) => v.cycleConfigId === config.id).map((v) => v.version)) + 1;

function writePublished({ cycle, config }, plan, reason, actor, version) {
  const at = nowIso();
  if (Object.keys(plan.cycleData).length) touch(Object.assign(cycle, plan.cycleData));
  touch(Object.assign(config, plan.configData, { version, effectiveFrom: at }));
  for (const row of plan.history) state.configHistory.push({ id: nextId('history'), cycleConfigId: config.id, ...row, reason, changedById: actor.id, changedAt: at });
  return { cycle, config: configView(config), changed: plan.history.map((h) => h.fieldName) };
}

function updateConfig(cycleId, body, actor) {
  const { changes, reason } = body || {};
  const why = text(reason, 'reason', 1000);
  const normalized = parseChanges(changes);
  const current = loadEditable(cycleId);
  const plan = planChange(current, normalized);
  if (!plan.history.length) return { cycle: current.cycle, config: configView(current.config), changed: [] };
  const baseVersion = current.config.version;
  const versionNo = nextVersionNumber(current.config);
  const version = storeVersion(current.config, { version: versionNo, snapshot: versionSnapshot({ cycle: plan.proposedCycle, config: plan.proposedConfig, baseVersion, changes: { ...plan.cycleData, ...plan.configData } }), status: 'PUBLISHED', effectiveFrom: nowIso(), createdById: actor.id, reason: why });
  const result = writePublished(current, plan, why, actor, versionNo);
  audit({ actorId: actor.id, action: 'CONFIG_VERSION_PUBLISHED', entityType: 'ConfigurationVersion', entityId: version.id, reason: why, before: { version: baseVersion }, after: { status: 'PUBLISHED', version: versionNo, effectiveFrom: version.effectiveFrom, changed: result.changed } });
  return { ...result, version };
}

function createConfigDraft(cycleId, body, actor, preferred) {
  object(body, 'body');
  rejectUnknown(body, ['changes', 'reason', 'effectiveFrom']);
  const why = text(body.reason, 'reason', 1000);
  const normalized = parseChanges(body.changes);
  const effectiveFrom = body.effectiveFrom === undefined ? nowIso() : timestamp(body.effectiveFrom, 'effectiveFrom');
  const current = loadEditable(cycleId);
  const plan = planChange(current, normalized);
  if (!plan.history.length) fail(400, 'changes do not differ from the current published configuration');
  const versionNo = nextVersionNumber(current.config);
  const version = storeVersion(current.config, { preferred, version: versionNo, snapshot: versionSnapshot({ cycle: plan.proposedCycle, config: plan.proposedConfig, baseVersion: current.config.version, changes: { ...plan.cycleData, ...plan.configData } }), status: 'DRAFT', effectiveFrom, createdById: actor.id, reason: why });
  audit({ actorId: actor.id, action: 'CONFIG_VERSION_DRAFTED', entityType: 'ConfigurationVersion', entityId: version.id, reason: why, after: { cycleId: current.cycle.id, version: versionNo, baseVersion: current.config.version, effectiveFrom } });
  return version;
}

function publishConfigVersion(cycleId, versionInput, body, actor) {
  const why = text((body || {}).reason, 'reason', 1000);
  const versionNo = Number(versionInput);
  if (!Number.isSafeInteger(versionNo) || versionNo < 1) fail(400, 'version must be a positive integer');
  const current = loadEditable(cycleId);
  const draft = state.configVersions.find((v) => v.cycleConfigId === current.config.id && v.version === versionNo);
  if (!draft) fail(404, `Version ${versionNo} not found for cycle ${current.cycle.id}`);
  if (draft.status !== 'DRAFT') fail(409, `Version ${versionNo} is already ${draft.status}`);
  if (draft.effectiveFrom > nowIso()) fail(409, `Version is effective from ${draft.effectiveFrom}; future-dated versions stay DRAFT until that time`);
  if (draft.snapshot?.baseVersion !== current.config.version) fail(409, `Version ${versionNo} was drafted against version ${draft.snapshot?.baseVersion}, but version ${current.config.version} is current; create a new draft`);
  const baseVersion = current.config.version;
  const plan = planChange(current, parseChanges(draft.snapshot.changes));
  if (!plan.history.length) fail(409, `Version ${versionNo} no longer changes the configuration`);
  Object.assign(draft, { status: 'PUBLISHED', publishedAt: nowIso(), effectiveFrom: nowIso() });
  const result = writePublished(current, plan, why, actor, versionNo);
  audit({ actorId: actor.id, action: 'CONFIG_VERSION_PUBLISHED', entityType: 'ConfigurationVersion', entityId: draft.id, reason: why, before: { status: 'DRAFT', version: baseVersion }, after: { status: 'PUBLISHED', version: versionNo, effectiveFrom: draft.effectiveFrom, changed: result.changed } });
  return { ...result, version: draft };
}

function configOrFail(cycleId) {
  return configOf(cycleId) ?? fail(404, `No config found for cycle ${cycleId}`);
}

const listConfigVersions = (cycleId) => {
  const config = configOrFail(cycleId);
  return state.configVersions.filter((v) => v.cycleConfigId === config.id).sort((a, b) => b.version - a.version);
};

// ---------- station ----------

function ingestInduct(input) {
  object(input, 'event');
  const e = { shipmentId: text(input.shipmentId, 'shipmentId'), routeId: text(input.routeId, 'routeId'), cycleId: text(input.cycleId, 'cycleId'), inductedAt: timestamp(input.inductedAt, 'inductedAt'), sourceEventId: text(input.sourceEventId, 'sourceEventId') };
  const cycle = cycleOrFail(e.cycleId);
  const duplicate = replay('station', e.sourceEventId, e);
  if (duplicate) return duplicate;
  if (cycle.status !== 'ACTIVE') fail(409, 'Induction is completed or cycle is closed');
  const existing = state.shipments.find((s) => s.cycleId === e.cycleId && s.shipmentId === e.shipmentId);
  if (existing) {
    if (findRoute(existing.routeId).routeId !== e.routeId || existing.inductedAt !== e.inductedAt) fail(409, 'Shipment already exists with conflicting route or induction time');
    return remember('station', e.sourceEventId, e, { duplicate: true, shipment: existing });
  }
  let route = state.routes.find((r) => r.cycleId === e.cycleId && r.routeId === e.routeId);
  if (!route) {
    route = { id: nextId('route'), routeId: e.routeId, cycleId: e.cycleId, shipmentCount: 0, requiredRegularDrivers: null, createdAt: nowIso(), updatedAt: nowIso() };
    state.routes.push(route);
  }
  const shipment = { id: nextId('shipment'), shipmentId: e.shipmentId, routeId: route.id, cycleId: e.cycleId, sourceEventId: e.sourceEventId, inductedAt: e.inductedAt, status: 'INDUCTED', createdAt: nowIso() };
  state.shipments.push(shipment);
  route.shipmentCount += 1;
  touch(route);
  return remember('station', e.sourceEventId, e, { duplicate: false, shipment });
}

function completeInduction(cycleId) {
  const cycle = cycleOrFail(cycleId);
  if (cycle.status === 'INDUCTION_COMPLETE') return cycle;
  if (cycle.status !== 'ACTIVE') fail(409, 'Cycle is closed');
  Object.assign(cycle, { status: 'INDUCTION_COMPLETE', inductionCompletedAt: nowIso() });
  return touch(cycle);
}

function progress(cycleId) {
  const cycle = cycleOrFail(cycleId);
  const config = configOf(cycleId);
  if (!config) fail(409, 'Cycle configuration is required');
  const routes = state.routes.filter((r) => r.cycleId === cycleId).sort((a, b) => a.routeId.localeCompare(b.routeId));
  const need = cycleRequirement(config, routes, state.shipments.filter((s) => s.cycleId === cycleId));
  const required = need.regular;
  return {
    cycleId, stationCode: cycle.stationCode, status: cycle.status, inductionCompletedAt: cycle.inductionCompletedAt, routeCount: routes.length,
    totalShipments: routes.reduce((n, r) => n + r.shipmentCount, 0), staffingMode: config.staffingMode ?? 'FIXED', requiredRegularDrivers: required, requiredRescueDrivers: need.rescue,
    maxRescueDrivers: need.rescueLimit, maxDriverCapacity: config.maxTotalCapacity ?? required + need.rescueLimit,
    routes: routes.map((r) => ({ routeId: r.routeId, shipmentCount: r.shipmentCount })),
  };
}

// ---------- staffing (port of routePlanningStaffingEngine.buildReport) ----------

function finding(cycleId, type, code, subject, description, details, routeId = null) {
  return { fingerprint: `${cycleId}|${type}|${code}|${subject}`, cycleId, routeId, type, description, details: { code, ...details } };
}

const distinct = (values) => new Set(values).size;

// Requirements are driver shifts per (cycle, Cairo induction day), summed; never ceil of a whole period's volume.
function requirementByDay(config, shipments) {
  const days = new Map();
  for (const s of shipments) {
    const day = cairoDay(s.inductedAt);
    const g = days.get(day) || { day, inducted: 0, routes: new Set() };
    g.inducted += 1;
    g.routes.add(s.routeId);
    days.set(day, g);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).map(({ day, inducted, routes }) => {
    const regular = isVolume(config) ? ceilDiv(inducted, config.maxShipmentsPerDriver) : routes.size * config.regularDriversPerRoute;
    const rescue = isVolume(config) ? ceilDiv(regular, config.rescueDriversPerRegularDrivers) : config.maxRescueDrivers;
    return { day, inducted, routeCount: routes.size, regular, rescue };
  });
}

function cycleRequirement(config, routes, shipments) {
  if (!isVolume(config)) {
    const regular = routes.length * config.regularDriversPerRoute;
    return { regular, rescue: config.maxRescueDrivers, rescueLimit: config.maxRescueDrivers };
  }
  const days = requirementByDay(config, shipments);
  const rescue = days.reduce((n, d) => n + d.rescue, 0);
  return { regular: days.reduce((n, d) => n + d.regular, 0), rescue, rescueLimit: rescue };
}

const routeRequirement = (config, route) => (isVolume(config) ? ceilDiv(route.shipmentCount, config.maxShipmentsPerDriver) : config.regularDriversPerRoute);

function buildReport(cycle, config, routes, assignments, shipments = []) {
  const cycleId = cycle.id;
  const volume = isVolume(config);
  const perRoute = config.regularDriversPerRoute;
  const routeCapacityIsExplicit = config.routeShipmentCapacity != null;
  const routeCapacity = routeCapacityOf(config);
  const shipmentTarget = config.shipmentTargetPerRoute ?? null;
  const requirement = cycleRequirement(config, routes, shipments);
  const requiredRegularDrivers = requirement.regular;
  const maxRescueDrivers = requirement.rescueLimit;
  const explicit = config.maxTotalCapacity !== null;
  const maxDriverCapacity = explicit ? config.maxTotalCapacity : requiredRegularDrivers + maxRescueDrivers;
  const regular = assignments.filter((a) => a.type === 'REGULAR');
  const rescue = assignments.filter((a) => a.type === 'RESCUE');
  const totalRegularAssigned = distinct(regular.map((a) => a.driverId));
  const totalRescueAssigned = distinct(rescue.map((a) => a.driverId));
  const totalAssigned = distinct(assignments.map((a) => a.driverId));
  const findings = [];

  const routeDetails = routes.map((route) => {
    const onRoute = assignments.filter((a) => a.routeId === route.id);
    const regularDrivers = distinct(onRoute.filter((a) => a.type === 'REGULAR').map((a) => a.driverId));
    const rescueDrivers = distinct(onRoute.filter((a) => a.type === 'RESCUE').map((a) => a.driverId));
    const totalDrivers = distinct(onRoute.map((a) => a.driverId));
    const label = route.routeId;
    const required = routeRequirement(config, route);
    if (routeCapacity !== null && route.shipmentCount > routeCapacity) {
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'ROUTE_OVERSIZED', route.id,
        `Route ${label} has ${route.shipmentCount} shipments, exceeding its configured capacity of ${routeCapacity} (${routeCapacityIsExplicit ? 'configured routeShipmentCapacity' : `${perRoute} regular driver(s) x ${config.maxShipmentsPerDriver}`})`,
        { externalRouteId: label, shipmentCount: route.shipmentCount, routeCapacity, excess: route.shipmentCount - routeCapacity }, route.id));
    }
    if (regularDrivers < required) {
      findings.push(finding(cycleId, 'UNDER_STAFFED', 'ROUTE_UNDER_STAFFED', route.id,
        `Route ${label} requires ${required} regular driver(s) but has ${regularDrivers}`,
        { externalRouteId: label, required, actual: regularDrivers, shortfall: required - regularDrivers }, route.id));
    } else if (regularDrivers > required) {
      const code = config.multiDriverPerRoute ? 'ROUTE_REGULAR_EXCESS' : 'STRICT_ROUTE_MULTIPLE_DRIVERS';
      const rule = volume ? `volume-sized for ${required} (${route.shipmentCount} shipments / ${config.maxShipmentsPerDriver} per driver)` : config.multiDriverPerRoute ? `configured for ${required}` : 'configured as strict one-driver-per-route';
      findings.push(finding(cycleId, 'OVER_CAPACITY', code, route.id, `Route ${label} is ${rule} but has ${regularDrivers} regular drivers`,
        { externalRouteId: label, allowed: required, actual: regularDrivers, excess: regularDrivers - required }, route.id));
    }
    if (config.maxDriversPerRoute != null && totalDrivers > config.maxDriversPerRoute) {
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'ROUTE_DRIVER_LIMIT', route.id, `Route ${label} has ${totalDrivers} drivers, exceeding maxDriversPerRoute ${config.maxDriversPerRoute}`,
        { externalRouteId: label, allowed: config.maxDriversPerRoute, actual: totalDrivers, excess: totalDrivers - config.maxDriversPerRoute }, route.id));
    }
    return { id: route.id, routeId: label, shipmentCount: route.shipmentCount, routeCapacity, requiredRegularDrivers: required, regularDrivers, rescueDrivers, shipmentTarget, shipmentTargetVariance: shipmentTarget === null ? null : route.shipmentCount - shipmentTarget };
  });

  for (const a of assignments) {
    const label = findRoute(a.routeId)?.routeId ?? a.routeId;
    const base = { assignmentId: a.assignmentId, driverId: a.driverId, externalRouteId: label, assignedCount: a.assignedCount };
    if (a.assignedCount > config.maxShipmentsPerDriver) {
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'ASSIGNMENT_ABOVE_MAX', a.id,
        `Assignment ${a.assignmentId} on route ${label} has ${a.assignedCount} shipments, exceeding max ${config.maxShipmentsPerDriver} per driver`,
        { ...base, max: config.maxShipmentsPerDriver, excess: a.assignedCount - config.maxShipmentsPerDriver }, a.routeId));
    } else if (a.assignedCount < config.minShipmentsPerDriver) {
      findings.push(finding(cycleId, 'OTHER', 'ASSIGNMENT_BELOW_MIN', a.id,
        `Assignment ${a.assignmentId} on route ${label} has ${a.assignedCount} shipments, below min ${config.minShipmentsPerDriver} per driver`,
        { ...base, min: config.minShipmentsPerDriver, shortfall: config.minShipmentsPerDriver - a.assignedCount }, a.routeId));
    }
    if (a.unresolvedCount > 0) {
      findings.push(finding(cycleId, 'UNRESOLVED_SHIPMENTS', 'ASSIGNMENT_UNRESOLVED', a.id,
        `Assignment ${a.assignmentId} on route ${label} has ${a.unresolvedCount} unresolved shipments`, { ...base, unresolvedCount: a.unresolvedCount }, a.routeId));
    }
  }

  const workload = new Map();
  for (const a of assignments) {
    const w = workload.get(a.driverId) || { driverId: a.driverId, externalDriverId: findDriver(a.driverId)?.driverId ?? null, assignments: 0, routes: new Set(), openRoutes: new Set(), types: new Set(), assignedShipments: 0 };
    w.assignments += 1;
    w.routes.add(a.routeId);
    if (!a.returnedAt) w.openRoutes.add(a.routeId);
    w.types.add(a.type);
    w.assignedShipments += a.assignedCount;
    workload.set(a.driverId, w);
  }
  const driverWorkloads = [...workload.values()].map(({ openRoutes, ...w }) => ({ ...w, routes: w.routes.size, types: [...w.types].sort() }));
  for (const w of driverWorkloads) {
    if (w.assignments > 1 && w.assignedShipments > config.maxShipmentsPerDriver) {
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'DRIVER_WORKLOAD_EXCEEDED', w.driverId,
        `Driver ${w.externalDriverId ?? w.driverId} carries ${w.assignedShipments} shipments across ${w.assignments} assignments, exceeding max ${config.maxShipmentsPerDriver} per driver`,
        { ...w, max: config.maxShipmentsPerDriver, excess: w.assignedShipments - config.maxShipmentsPerDriver }));
    }
  }
  if (config.maxConcurrentRoutesPerDriver != null) {
    for (const w of workload.values()) {
      if (w.openRoutes.size > config.maxConcurrentRoutesPerDriver) {
        findings.push(finding(cycleId, 'OVER_CAPACITY', 'DRIVER_ROUTE_LIMIT', w.driverId,
          `Driver ${w.externalDriverId ?? w.driverId} holds ${w.openRoutes.size} concurrent routes, exceeding maxConcurrentRoutesPerDriver ${config.maxConcurrentRoutesPerDriver}`,
          { driverId: w.driverId, externalDriverId: w.externalDriverId, allowed: config.maxConcurrentRoutesPerDriver, actual: w.openRoutes.size, excess: w.openRoutes.size - config.maxConcurrentRoutesPerDriver }));
      }
    }
  }
  if (totalRescueAssigned > maxRescueDrivers) {
    const first = new Map();
    for (const a of [...rescue].sort((x, y) => x.assignedAt.localeCompare(y.assignedAt))) if (!first.has(a.driverId)) first.set(a.driverId, a);
    const excessDrivers = [...first.values()].slice(maxRescueDrivers).map((a) => ({ driverId: a.driverId, externalDriverId: findDriver(a.driverId)?.driverId ?? null, assignmentId: a.assignmentId, assignedAt: a.assignedAt }));
    findings.push(finding(cycleId, 'RESCUE_LIMIT_EXCEEDED', 'CYCLE_RESCUE_LIMIT', 'cycle',
      `Cycle has ${totalRescueAssigned} rescue drivers, exceeding the ${volume ? 'volume-derived' : 'configured'} max of ${maxRescueDrivers} by ${totalRescueAssigned - maxRescueDrivers}`,
      { allowed: maxRescueDrivers, actual: totalRescueAssigned, excess: totalRescueAssigned - maxRescueDrivers, excessDrivers }));
  }
  if (totalAssigned > maxDriverCapacity) {
    findings.push(finding(cycleId, 'OVER_CAPACITY', 'CYCLE_TOTAL_CAPACITY', 'cycle', `Cycle has ${totalAssigned} distinct drivers, exceeding max driver capacity of ${maxDriverCapacity}`,
      { allowed: maxDriverCapacity, actual: totalAssigned, excess: totalAssigned - maxDriverCapacity, capacitySource: explicit ? 'CONFIG' : 'DERIVED' }));
  }
  if (explicit && maxDriverCapacity < requiredRegularDrivers + maxRescueDrivers) {
    findings.push(finding(cycleId, 'OTHER', 'CONFIG_CAPACITY_BELOW_REQUIREMENT', 'cycle',
      `Configured maxTotalCapacity ${maxDriverCapacity} is below required regular drivers (${requiredRegularDrivers}) plus max rescue (${maxRescueDrivers})`,
      { maxTotalCapacity: maxDriverCapacity, requiredRegularDrivers, maxRescueDrivers, shortfall: requiredRegularDrivers + maxRescueDrivers - maxDriverCapacity }));
  }
  return {
    report: {
      cycleId, stationCode: cycle.stationCode, cycleStatus: cycle.status, configVersion: config.version, inductionCompletedAt: cycle.inductionCompletedAt, routes: routes.length,
      staffingMode: config.staffingMode ?? 'FIXED', maxShipmentsPerDriver: config.maxShipmentsPerDriver, rescueDriversPerRegularDrivers: config.rescueDriversPerRegularDrivers ?? null,
      totalInductedShipments: routes.reduce((n, r) => n + r.shipmentCount, 0), requiredRescueDrivers: requirement.rescue,
      regularDriversPerRoute: perRoute, multiDriverPerRoute: config.multiDriverPerRoute, routeCapacity, routeCapacitySource: routeCapacityIsExplicit ? 'CONFIG' : volume ? null : 'DERIVED',
      shipmentTargetPerRoute: shipmentTarget, maxDriversPerRoute: config.maxDriversPerRoute ?? null, maxConcurrentRoutesPerDriver: config.maxConcurrentRoutesPerDriver ?? null, requiredRegularDrivers, maxRescueDrivers,
      maxDriverCapacity, maxDriverCapacitySource: explicit ? 'CONFIG' : 'DERIVED', totalRegularAssigned, totalRescueAssigned, totalAssigned,
      assignmentCounts: { regular: regular.length, rescue: rescue.length, total: assignments.length }, routeDetails, driverWorkloads,
    },
    findings,
  };
}

function evaluateStaffing(cycleId, persist = true) {
  const cycle = cycleOrFail(text(cycleId, 'cycleId'));
  const config = configOf(cycle.id);
  if (!config) fail(400, `Cycle ${cycle.id} has no config`);
  const routes = state.routes.filter((r) => r.cycleId === cycle.id).sort((a, b) => a.routeId.localeCompare(b.routeId));
  const assignments = state.assignments.filter((a) => a.cycleId === cycle.id).sort((a, b) => a.assignedAt.localeCompare(b.assignedAt));
  const { report, findings } = buildReport(cycle, config, routes, assignments, state.shipments.filter((s) => s.cycleId === cycle.id));
  if (!persist) return { ...report, persisted: false, findings };
  for (const route of routes) route.requiredRegularDrivers = routeRequirement(config, route);
  const existing = state.exceptions.filter((e) => e.cycleId === cycle.id && e.fingerprint);
  const created = [];
  const updated = [];
  const suppressed = [];
  for (const f of findings) {
    const prior = existing.find((e) => e.fingerprint === f.fingerprint);
    if (!prior) {
      const row = { id: nextId('exception'), ...f, resolutionReason: null, status: 'OPEN', resolvedById: null, resolvedAt: null, createdAt: nowIso() };
      state.exceptions.push(row);
      created.push(row);
    } else if (prior.status === 'OPEN') {
      Object.assign(prior, { description: f.description, details: f.details, routeId: f.routeId });
      updated.push(prior);
    } else suppressed.push({ id: prior.id, fingerprint: prior.fingerprint, status: prior.status });
  }
  const current = new Set(findings.map((f) => f.fingerprint));
  const noLongerDetected = existing.filter((e) => e.status === 'OPEN' && !current.has(e.fingerprint)).map((e) => ({ id: e.id, type: e.type, fingerprint: e.fingerprint, description: e.description }));
  return { ...report, persisted: true, exceptionsRaised: created.length, exceptionsUpdated: updated.length, exceptions: { created, updated, suppressed, noLongerDetected } };
}

function resolveException(id, actor, body) {
  const { status, reason } = body || {};
  if (!['RESOLVED', 'DISMISSED'].includes(status)) fail(400, 'status must be one of RESOLVED, DISMISSED');
  const why = text(reason, 'reason', 1000);
  const exception = state.exceptions.find((e) => e.id === id);
  if (!exception) fail(404, `Exception ${id} not found`);
  if (exception.status !== 'OPEN') fail(409, `Exception ${id} is already ${exception.status}`);
  Object.assign(exception, { status, resolutionReason: why, resolvedById: actor.id, resolvedAt: nowIso() });
  audit({ actorId: actor.id, action: 'OPERATIONAL_EXCEPTION_RESOLVED', entityType: 'OperationalException', entityId: id, reason: why, before: { status: 'OPEN' }, after: { status, resolvedAt: exception.resolvedAt } });
  return exception;
}

function listExceptions(cycleId, query) {
  const status = oneOf(query.get('status') ?? undefined, 'status', EXCEPTION_STATUSES);
  const type = oneOf(query.get('type') ?? undefined, 'type', EXCEPTION_TYPES);
  cycleOrFail(cycleId);
  return state.exceptions
    .filter((e) => e.cycleId === cycleId && (!status || e.status === status) && (!type || e.type === type))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map((e) => ({ ...e, resolvedBy: userRef(findUser(e.resolvedById)) }));
}

// ---------- on-road ----------

// Active grants count as route/driver occupancy alongside non-grant assignments (driver module assignmentPolicy).
function assignmentPolicy({ config, cycleId, routeId, driverId, type }) {
  const routeGrants = state.routeAuthorizations.filter((g) => g.routeId === routeId && !g.revokedAt);
  const driverGrants = state.routeAuthorizations.filter((g) => g.cycleId === cycleId && g.driverId === driverId && !g.revokedAt);
  const routeAssignments = [
    ...routeGrants.map((g) => ({ driverId: g.driverId, type: g.type })),
    ...state.assignments.filter((a) => a.routeId === routeId && !a.routeAuthorizationId).map((a) => ({ driverId: a.driverId, type: a.type })),
  ];
  const driverAssignments = [
    ...driverGrants.map((g) => ({ routeId: g.routeId, returnedAt: state.assignments.find((a) => a.routeAuthorizationId === g.id)?.returnedAt ?? null })),
    ...state.assignments.filter((a) => a.cycleId === cycleId && a.driverId === driverId && !a.routeAuthorizationId).map((a) => ({ routeId: a.routeId, returnedAt: a.returnedAt })),
  ];
  const violations = [];
  if (!isConfigEffective(config)) violations.push({ code: 'CONFIG_NOT_EFFECTIVE', message: `Cycle configuration is not effective until ${config.effectiveFrom}` });
  if (!config.multiDriverPerRoute && type === 'REGULAR' && routeAssignments.some((a) => a.type === 'REGULAR')) {
    violations.push({ code: 'SINGLE_REGULAR_DRIVER', message: 'Route requires one regular driver; additional regular assignment rejected' });
  }
  if (config.maxDriversPerRoute != null) {
    const drivers = new Set(routeAssignments.map((a) => a.driverId)).add(driverId);
    if (drivers.size > config.maxDriversPerRoute) violations.push({ code: 'ROUTE_DRIVER_LIMIT', message: `Route would have ${drivers.size} drivers, exceeding maxDriversPerRoute ${config.maxDriversPerRoute}` });
  }
  if (config.maxConcurrentRoutesPerDriver != null) {
    const open = new Set(driverAssignments.filter((a) => !a.returnedAt).map((a) => a.routeId)).add(routeId);
    if (open.size > config.maxConcurrentRoutesPerDriver) violations.push({ code: 'DRIVER_ROUTE_LIMIT', message: `Driver would hold ${open.size} concurrent routes, exceeding maxConcurrentRoutesPerDriver ${config.maxConcurrentRoutesPerDriver}` });
  }
  return { allowed: violations.length === 0, violations };
}

function policyFailure(violations) {
  fail(409, violations.map((v) => v.message).join('; '), { details: violations });
}

// Mirrors rulesEngine.assertDriverShipmentLimit: VOLUME caps a driver's whole-cycle load.
function assertDriverShipmentLimit(config, { currentCount, addedCount }) {
  if (!isVolume(config) || !Number.isSafeInteger(config.maxShipmentsPerDriver)) return;
  const total = currentCount + addedCount;
  if (total > config.maxShipmentsPerDriver) {
    fail(409, `Driver would carry ${total} shipments in this cycle, exceeding maxShipmentsPerDriver ${config.maxShipmentsPerDriver}`, {
      details: [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: config.maxShipmentsPerDriver, current: currentCount, requested: addedCount }],
    });
  }
}

const carriedInCycle = (cycleId, driverId) => state.assignments.filter((a) => a.cycleId === cycleId && a.driverId === driverId).reduce((n, a) => n + a.assignedCount, 0);

const buildAssignmentSnapshot = (config) => ({ ...clone(config), configVersion: config.version });

function ingestAssignment(input, preferred) {
  object(input, 'event');
  const ids = input.assignedShipmentIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 5000) fail(400, 'assignedShipmentIds must contain 1 to 5000 shipment IDs');
  const shipmentIds = ids.map((id) => text(id, 'shipmentId'));
  if (new Set(shipmentIds).size !== shipmentIds.length) fail(400, 'Duplicate shipment IDs in assignment');
  const type = input.type ?? 'REGULAR';
  if (!['REGULAR', 'RESCUE'].includes(type)) fail(400, 'Invalid assignment type');
  const e = { cycleId: text(input.cycleId, 'cycleId'), routeId: text(input.routeId, 'routeId'), driverId: text(input.driverId, 'driverId'), assignmentId: text(input.assignmentId, 'assignmentId'), assignedShipmentIds: shipmentIds.sort(), assignedAt: timestamp(input.assignedAt, 'assignedAt'), type, sourceEventId: text(input.sourceEventId, 'sourceEventId') };
  const cycle = cycleOrFail(e.cycleId);
  const duplicate = replay('assignment', e.sourceEventId, e);
  if (duplicate) return duplicate;
  if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
  const route = state.routes.find((r) => r.cycleId === e.cycleId && r.routeId === e.routeId);
  if (!route) fail(404, 'Route not found in cycle');
  const driver = state.drivers.find((d) => d.driverId === e.driverId);
  if (!driver || !driver.isActive) fail(404, 'Active driver profile not found');
  const config = configOf(e.cycleId);
  if (!config) fail(409, 'Cycle configuration is required before assignments');
  assertConfigEffective(config);
  const existing = state.assignments.find((a) => a.cycleId === e.cycleId && a.assignmentId === e.assignmentId);
  if (existing) {
    const same = existing.driverId === driver.id && existing.routeId === route.id && existing.type === e.type && existing.assignedAt === e.assignedAt && fingerprintOf(existing.assignedShipmentIds) === fingerprintOf(e.assignedShipmentIds);
    if (!same) fail(409, 'Assignment ID reused with different data');
    return remember('assignment', e.sourceEventId, e, { duplicate: true, assignment: existing });
  }
  if (state.assignments.some((a) => a.driverId === driver.id && a.routeId === route.id && a.type === e.type)) fail(409, 'Driver already has this route and assignment type in this cycle');
  const shipments = state.shipments.filter((s) => s.cycleId === e.cycleId && e.assignedShipmentIds.includes(s.shipmentId));
  if (shipments.length !== e.assignedShipmentIds.length || shipments.some((s) => s.routeId !== route.id)) fail(400, 'Every assigned shipment must exist in this cycle and route');
  if (shipments.some((s) => s.allocationId || s.status !== 'INDUCTED')) fail(409, 'Shipment is already assigned or finalized');
  if (state.routeAuthorizations.some((g) => g.cycleId === e.cycleId && g.routeId === route.id && g.driverId === driver.id && g.type === e.type)) fail(409, 'Driver holds a route authorization for this route and type; shipments must be claimed by the driver');
  const policy = assignmentPolicy({ config, cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type });
  const hardViolations = policy.violations.filter((v) => v.code !== 'SINGLE_REGULAR_DRIVER');
  if (hardViolations.length) policyFailure(hardViolations);
  if (policy.violations.some((v) => v.code === 'SINGLE_REGULAR_DRIVER')) {
    const description = `Route ${route.routeId} requires one regular driver; additional regular assignment rejected`;
    const fingerprint = fingerprintOf({ cycleId: e.cycleId, routeId: route.id, policy: 'SINGLE_REGULAR_DRIVER' });
    if (!state.exceptions.some((x) => x.fingerprint === fingerprint)) {
      state.exceptions.push({ id: nextId('exception'), cycleId: e.cycleId, routeId: route.id, type: 'OVER_CAPACITY', description, fingerprint, details: { attemptedAssignmentId: e.assignmentId }, resolutionReason: null, status: 'OPEN', resolvedById: null, resolvedAt: null, createdAt: nowIso() });
    }
    return { rejected: true, policyException: description };
  }
  assertDriverShipmentLimit(config, { currentCount: carriedInCycle(e.cycleId, driver.id), addedCount: shipmentIds.length });
  const at = nowIso();
  const assignment = {
    id: preferredId(preferred ?? `demo-asg-${e.assignmentId}`, state.assignments, 'assignment'), assignmentId: e.assignmentId, driverId: driver.id, routeId: route.id, cycleId: e.cycleId,
    type: e.type, assignedShipmentIds: e.assignedShipmentIds, configSnapshot: buildAssignmentSnapshot(config), assignedCount: shipmentIds.length, claimMode: false, routeAuthorizationId: null,
    deliveredCount: null, returnedCount: null, unresolvedCount: null, assignedAt: e.assignedAt, returnedAt: null, sourceEventId: e.sourceEventId, createdAt: at, updatedAt: at,
  };
  state.assignments.push(assignment);
  for (const s of shipments) Object.assign(s, { status: 'ASSIGNED', allocationId: assignment.id });
  const staffing = evaluateStaffing(e.cycleId);
  return remember('assignment', e.sourceEventId, e, { duplicate: false, assignment: publicAssignment(assignment), staffing });
}

const publicShipment = ({ allocationId, ...s }) => s;
const publicAssignment = (a) => clone(a);

function ingestReturn(input, actor) {
  object(input, 'event');
  if (!Array.isArray(input.results) || !input.results.length || input.results.length > 5000) fail(400, 'results must contain 1 to 5000 shipment outcomes');
  const results = input.results.map((row) => {
    object(row, 'result');
    if (!OUTCOMES.includes(row.outcome)) fail(400, 'Invalid delivery outcome');
    const reason = row.reason === null || row.reason === undefined ? null : text(row.reason, 'reason', 1000);
    if (row.outcome !== 'DELIVERED' && !reason) fail(400, 'Returned and unresolved shipments require a reason');
    return { shipmentId: text(row.shipmentId, 'shipmentId'), outcome: row.outcome, reason };
  }).sort((a, b) => a.shipmentId.localeCompare(b.shipmentId));
  if (new Set(results.map((r) => r.shipmentId)).size !== results.length) fail(400, 'Duplicate shipment outcomes');
  const e = { cycleId: text(input.cycleId, 'cycleId'), driverId: text(input.driverId, 'driverId'), assignmentId: text(input.assignmentId, 'assignmentId'), assignedCount: integer(input.assignedCount, 'assignedCount', 1, 5000), returnedAt: timestamp(input.returnedAt, 'returnedAt'), sourceEventId: text(input.sourceEventId, 'sourceEventId'), results };
  const cycle = cycleOrFail(e.cycleId);
  const duplicate = replay('return', e.sourceEventId, e);
  if (duplicate) return duplicate;
  if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
  const assignment = state.assignments.find((a) => a.cycleId === e.cycleId && a.assignmentId === e.assignmentId);
  if (!assignment) fail(404, 'Assignment not found');
  if (findDriver(assignment.driverId).driverId !== e.driverId) fail(400, 'Return driver does not match assignment');
  if (assignment.returnedAt) fail(409, 'Final results already recorded; use a payroll adjustment for approved corrections');
  if (assignment.claimMode && state.deliveryResults.some((r) => r.assignmentId === assignment.id)) fail(409, 'Driver has already started reporting results for this claimed assignment');
  if (e.returnedAt < assignment.assignedAt) fail(400, 'Return timestamp cannot precede assignment');
  if (e.assignedCount !== assignment.assignedCount || results.length !== assignment.assignedCount) fail(400, 'Final return must reconcile every assigned shipment exactly once');
  const allocated = new Map(state.shipments.filter((s) => s.allocationId === assignment.id).map((s) => [s.shipmentId, s]));
  if (results.some((r) => !allocated.has(r.shipmentId))) fail(400, 'Result contains a shipment not owned by this assignment');
  const delivered = results.filter((r) => r.outcome === 'DELIVERED').length;
  const returned = results.filter((r) => r.outcome === 'RETURNED').length;
  const unresolved = results.length - delivered - returned;
  for (const r of results) {
    const shipment = allocated.get(r.shipmentId);
    shipment.status = r.outcome;
    state.deliveryResults.push({ id: nextId('result'), assignmentId: assignment.id, shipmentId: shipment.id, outcome: r.outcome, reason: r.reason, occurredAt: e.returnedAt, recordedAt: nowIso(), sourceEventId: `${e.sourceEventId}:${r.shipmentId}` });
  }
  Object.assign(assignment, { deliveredCount: delivered, returnedCount: returned, unresolvedCount: unresolved, returnedAt: e.returnedAt });
  touch(assignment);
  const payroll = calculate(assignment.id, actor).record;
  const staffing = evaluateStaffing(e.cycleId);
  return remember('return', e.sourceEventId, e, { duplicate: false, delivered, returned, unresolved, payroll, staffing });
}

// ---------- payroll (port of payrollCalculationEngine) ----------

function computePay(assignment) {
  const snap = assignment.configSnapshot;
  const delivered = assignment.deliveredCount;
  if (assignment.type === 'REGULAR') {
    const routeEarnings = multiplyMoney(snap.fixedWagePerRegularRoute, 1);
    const shipmentIncentive = multiplyMoney(snap.incentivePerDeliveredShipment, delivered);
    return { payableRoutes: 1, routeEarnings, shipmentIncentive, totalAmount: addMoney(routeEarnings, shipmentIncentive), formula: 'payableRoutes(1) * fixedWagePerRegularRoute + delivered * incentivePerDeliveredShipment' };
  }
  const hasIncentive = snap.rescueDeliveryIncentive !== null && snap.rescueDeliveryIncentive !== undefined;
  const routeEarnings = multiplyMoney(snap.fixedRescueWage, 1);
  const shipmentIncentive = hasIncentive ? multiplyMoney(snap.rescueDeliveryIncentive, delivered) : '0.00';
  return {
    payableRoutes: 0, routeEarnings, shipmentIncentive, totalAmount: addMoney(routeEarnings, shipmentIncentive),
    formula: hasIncentive ? 'fixedRescueWage (one per rescue assignment) + delivered * rescueDeliveryIncentive' : 'fixedRescueWage (one per rescue assignment); no rescue delivery incentive configured',
  };
}

function calculate(assignmentId, actor) {
  const assignment = state.assignments.find((a) => a.id === assignmentId);
  if (!assignment) fail(404, `Assignment ${assignmentId} not found`);
  const existing = state.payroll.find((p) => p.assignmentId === assignment.id && p.period === 'DAILY');
  if (existing) return { created: false, record: existing };
  if (!assignment.returnedAt) fail(409, `Assignment ${assignment.id} has no final return results yet`);
  const snap = assignment.configSnapshot;
  const pay = computePay(assignment);
  const { start, end } = dayBounds(assignment.assignedAt);
  const route = findRoute(assignment.routeId);
  const at = nowIso();
  const record = {
    id: preferredId(`demo-pay-${assignment.assignmentId}`, state.payroll, 'payroll'), driverId: assignment.driverId, cycleId: assignment.cycleId, assignmentId: assignment.id,
    period: 'DAILY', periodStart: start, periodEnd: end, type: assignment.type, payableRoutes: pay.payableRoutes, routeEarnings: pay.routeEarnings,
    deliveredShipments: assignment.deliveredCount, shipmentIncentive: pay.shipmentIncentive, totalAmount: pay.totalAmount, currency: snap.currency,
    status: 'CALCULATED', calculatedAt: at, reviewedById: null, reviewedAt: null, approvedById: null, approvedAt: null, lockedAt: null,
    calculationBreakdown: {
      configVersion: snap.configVersion, currency: snap.currency,
      rates: { fixedWagePerRegularRoute: snap.fixedWagePerRegularRoute, incentivePerDeliveredShipment: snap.incentivePerDeliveredShipment, fixedRescueWage: snap.fixedRescueWage, rescueDeliveryIncentive: snap.rescueDeliveryIncentive },
      type: assignment.type, assigned: assignment.assignedCount, delivered: assignment.deliveredCount, returned: assignment.returnedCount, unresolved: assignment.unresolvedCount,
      payableRoutes: pay.payableRoutes, routeEarnings: pay.routeEarnings, shipmentIncentive: pay.shipmentIncentive, totalAmount: pay.totalAmount, formula: pay.formula,
      source: { assignmentId: assignment.id, externalAssignmentId: assignment.assignmentId, assignmentSourceEventId: assignment.sourceEventId, routeId: assignment.routeId, externalRouteId: route.routeId, cycleId: assignment.cycleId, assignedAt: assignment.assignedAt, returnedAt: assignment.returnedAt },
    },
    createdAt: at, updatedAt: at,
  };
  state.payroll.push(record);
  audit({ actorId: actor.id, action: 'PAYROLL_DRAFT_CREATED', entityType: 'PayrollRecord', entityId: record.id, after: { status: 'DRAFT', assignmentId: assignment.id }, reason: 'Final return results recorded for assignment' });
  audit({ actorId: actor.id, action: 'PAYROLL_CALCULATED', entityType: 'PayrollRecord', entityId: record.id, before: { status: 'DRAFT' }, after: { status: 'CALCULATED', totalAmount: pay.totalAmount, currency: snap.currency }, reason: `Calculated from config snapshot version ${snap.configVersion}` });
  return { created: true, record, weeklySummary: rollUpWeek(assignment.driverId, assignment.assignedAt) };
}

const adjustmentsOf = (recordId) => state.adjustments.filter((a) => a.payrollRecordId === recordId);

function rollUpWeek(driverId, dateInWeek) {
  const bounds = weekBounds(dateInWeek);
  const daily = state.payroll.filter((r) => r.driverId === driverId && r.period === 'DAILY' && r.status !== 'DRAFT' && within(r.periodStart, bounds)).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const adjustments = daily.flatMap((r) => adjustmentsOf(r.id));
  const baseAmount = addMoney('0', ...daily.map((r) => r.totalAmount));
  const adjustmentAmount = addMoney('0', ...adjustments.map((a) => a.amount));
  const data = {
    weekEnd: bounds.end, currency: 'EGP', baseAmount, adjustmentAmount, totalAmount: addMoney(baseAmount, adjustmentAmount),
    breakdown: {
      timezone: 'Africa/Cairo', payable: false, dailyRecordCount: daily.length, adjustmentCount: adjustments.length,
      payableRoutes: daily.reduce((n, r) => n + r.payableRoutes, 0), deliveredShipments: daily.reduce((n, r) => n + r.deliveredShipments, 0),
      routeEarnings: addMoney('0', ...daily.map((r) => r.routeEarnings)), shipmentIncentive: addMoney('0', ...daily.map((r) => r.shipmentIncentive)),
      cycleIds: [...new Set(daily.map((r) => r.cycleId))],
      dailyRecords: daily.map((r) => ({ id: r.id, cycleId: r.cycleId, periodStart: r.periodStart, type: r.type, status: r.status, totalAmount: r.totalAmount, adjustmentAmount: addMoney('0', ...adjustmentsOf(r.id).map((a) => a.amount)) })),
    },
    updatedAt: nowIso(),
  };
  let summary = state.weekly.find((w) => w.driverId === driverId && w.weekStart === bounds.start);
  if (summary) Object.assign(summary, data);
  else state.weekly.push((summary = { id: nextId('weekly'), driverId, weekStart: bounds.start, ...data }));
  return summary;
}

function rollUpWeekly(body) {
  object(body, 'body');
  const driverId = text(body.driverId, 'driverId', 100);
  const cycleId = body.cycleId === undefined || body.cycleId === '' ? undefined : text(body.cycleId, 'cycleId', 100);
  const weekStart = body.weekStart === undefined || body.weekStart === '' ? undefined : timestamp(body.weekStart, 'weekStart');
  if (!cycleId && !weekStart) fail(400, 'cycleId or weekStart is required');
  if (!findDriver(driverId)) fail(404, `Driver ${driverId} not found`);
  let anchor = weekStart;
  if (!anchor) {
    const cycle = cycleOrFail(cycleId);
    const weeks = [...new Set(state.payroll.filter((r) => r.driverId === driverId && r.cycleId === cycle.id && r.period === 'DAILY').map((r) => weekBounds(r.periodStart).start))];
    if (weeks.length > 1) fail(400, `Cycle ${cycle.id} spans multiple payroll weeks for driver ${driverId} (${weeks.sort().join(', ')}); pass weekStart explicitly`);
    anchor = weeks[0] ?? cycle.date;
  }
  const bounds = weekBounds(anchor);
  if (!state.payroll.some((r) => r.driverId === driverId && r.period === 'DAILY' && within(r.periodStart, bounds))) fail(404, `No daily payroll records for driver ${driverId} in week starting ${bounds.start}`);
  return rollUpWeek(driverId, anchor);
}

function transition(recordId, actor, { from, to, action, data }) {
  const record = state.payroll.find((r) => r.id === recordId);
  if (!record) fail(404, `Payroll record ${recordId} not found`);
  if (record.status !== from) fail(409, `Cannot move record from ${record.status} to ${to}; expected ${from}`);
  Object.assign(record, { status: to, ...data });
  touch(record);
  audit({ actorId: actor.id, action, entityType: 'PayrollRecord', entityId: recordId, before: { status: from }, after: { status: to, ...data }, reason: action });
  rollUpWeek(record.driverId, record.periodStart);
  return record;
}

const TRANSITIONS = {
  'submit-for-review': (actor) => ({ from: 'CALCULATED', to: 'UNDER_REVIEW', action: 'PAYROLL_SUBMITTED_FOR_REVIEW', data: { reviewedById: actor.id, reviewedAt: nowIso() } }),
  approve: (actor) => ({ from: 'UNDER_REVIEW', to: 'APPROVED', action: 'PAYROLL_APPROVED', data: { approvedById: actor.id, approvedAt: nowIso() } }),
  lock: () => ({ from: 'APPROVED', to: 'LOCKED', action: 'PAYROLL_LOCKED', data: { lockedAt: nowIso() } }),
};

function addAdjustment(recordId, body, actor) {
  object(body, 'body');
  const amount = money(body.amount, 'amount', true);
  const reason = text(body.reason, 'reason', 500);
  const sourceEventId = text(body.sourceEventId, 'sourceEventId', 200);
  if (toCents(amount) === 0n) fail(400, 'amount must be non-zero');
  const prior = state.adjustments.find((a) => a.sourceEventId === sourceEventId);
  if (prior) {
    if (prior.payrollRecordId !== recordId || toCents(prior.amount) !== toCents(amount) || prior.reason !== reason) fail(409, `sourceEventId ${sourceEventId} was already used for a different adjustment`);
    return ok({ duplicate: true, adjustment: prior }, 200);
  }
  const record = state.payroll.find((r) => r.id === recordId);
  if (!record) fail(404, `Payroll record ${recordId} not found`);
  if (!['APPROVED', 'LOCKED'].includes(record.status)) fail(409, 'Adjustments are only for APPROVED or LOCKED records');
  const adjustment = { id: nextId('adjustment'), payrollRecordId: recordId, amount, reason, createdById: actor.id, sourceEventId, createdAt: nowIso() };
  state.adjustments.push(adjustment);
  audit({ actorId: actor.id, action: 'PAYROLL_ADJUSTMENT_ADDED', entityType: 'PayrollAdjustment', entityId: adjustment.id, after: { payrollRecordId: recordId, amount, sourceEventId, recordStatus: record.status }, reason });
  return ok({ duplicate: false, adjustment, weeklySummary: rollUpWeek(record.driverId, record.periodStart) }, 201);
}

function dateRange(query) {
  const from = query.get('from') ? timestamp(query.get('from'), 'from') : undefined;
  const to = query.get('to') ? timestamp(query.get('to'), 'to') : undefined;
  if (from && to && from > to) fail(400, 'from must not be after to');
  return { from, to };
}

function listPayroll(query) {
  const status = oneOf(query.get('status'), 'status', PAYROLL_STATUSES);
  const period = oneOf(query.get('period'), 'period', ['DAILY', 'WEEKLY']);
  const cycleId = query.get('cycleId') || undefined;
  const driverId = query.get('driverId') || undefined;
  const { from, to } = dateRange(query);
  const rows = state.payroll
    .filter((r) => (!status || r.status === status) && (!period || r.period === period) && (!cycleId || r.cycleId === cycleId) && (!driverId || r.driverId === driverId) && (!from || r.periodStart >= from) && (!to || r.periodStart <= to))
    .sort((a, b) => b.periodStart.localeCompare(a.periodStart) || a.id.localeCompare(b.id))
    .map((r) => ({ ...r, driver: driverRef(findDriver(r.driverId)) }));
  return paginate(rows, query);
}

function payrollDetail(id) {
  const record = state.payroll.find((r) => r.id === id);
  if (!record) fail(404, `Payroll record ${id} not found`);
  const a = state.assignments.find((x) => x.id === record.assignmentId);
  return {
    ...record, driver: driverRef(findDriver(record.driverId)),
    assignment: a ? { id: a.id, assignmentId: a.assignmentId, routeId: a.routeId, type: a.type, assignedAt: a.assignedAt, returnedAt: a.returnedAt } : null,
    adjustments: adjustmentsOf(record.id).sort((x, y) => x.createdAt.localeCompare(y.createdAt)),
    approvedBy: userRef(findUser(record.approvedById)),
  };
}

function listWeekly(query) {
  const driverId = query.get('driverId') || undefined;
  const weekStart = query.get('weekStart') ? weekBounds(timestamp(query.get('weekStart'), 'weekStart')).start : undefined;
  const { from, to } = dateRange(query);
  const fromWeek = from ? weekBounds(from).start : undefined;
  const rows = state.weekly
    .filter((w) => (!driverId || w.driverId === driverId) && (weekStart ? w.weekStart === weekStart : (!fromWeek || w.weekStart >= fromWeek) && (!to || w.weekStart <= to)))
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart) || a.driverId.localeCompare(b.driverId))
    .map((w) => ({ ...w, driver: driverRef(findDriver(w.driverId)) }));
  return paginate(rows, query);
}

// Derived on read; the live API persists the same non-payable rows on every payroll write.
function cycleSummaryOf(cycleId, driverId) {
  const records = state.payroll.filter((r) => r.cycleId === cycleId && r.driverId === driverId && r.period === 'DAILY' && r.status !== 'DRAFT').sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  if (!records.length) return null;
  const adjustments = records.flatMap((r) => adjustmentsOf(r.id));
  const baseAmount = addMoney('0', ...records.map((r) => r.totalAmount));
  const adjustmentAmount = addMoney('0', ...adjustments.map((a) => a.amount));
  return {
    id: `demo-cycle-summary-${cycleId}-${driverId}`, cycleId, driverId, baseAmount, adjustmentAmount, totalAmount: addMoney(baseAmount, adjustmentAmount), currency: 'EGP',
    breakdown: {
      timezone: 'Africa/Cairo', payable: false, dailyRecordCount: records.length, adjustmentCount: adjustments.length,
      payableRoutes: records.reduce((n, r) => n + r.payableRoutes, 0), deliveredShipments: records.reduce((n, r) => n + r.deliveredShipments, 0),
      routeEarnings: addMoney('0', ...records.map((r) => r.routeEarnings)), shipmentIncentive: addMoney('0', ...records.map((r) => r.shipmentIncentive)),
      statusCounts: Object.fromEntries(PAYROLL_STATUSES.map((st) => [st, records.filter((r) => r.status === st).length])),
      dailyRecords: records.map((r) => ({ id: r.id, cycleId: r.cycleId, periodStart: r.periodStart, type: r.type, status: r.status, totalAmount: r.totalAmount, adjustmentAmount: addMoney('0', ...adjustmentsOf(r.id).map((a) => a.amount)) })),
    },
    updatedAt: [...records.map((r) => r.updatedAt), ...adjustments.map((a) => a.createdAt)].sort().pop(),
  };
}

function listCycleSummaries(cycleId, query) {
  const driverId = query.get('driverId') ? text(query.get('driverId'), 'driverId', 100) : undefined;
  cycleOrFail(cycleId);
  const drivers = [...new Set(state.payroll.filter((r) => r.cycleId === cycleId && (!driverId || r.driverId === driverId)).map((r) => r.driverId))].sort();
  const rows = drivers.map((d) => cycleSummaryOf(cycleId, d)).filter(Boolean).map((row) => ({ ...row, driver: driverRef(findDriver(row.driverId)) }));
  return paginate(rows, query);
}

const PAYROLL_OPERATIONAL_FIELDS = ['id', 'driverId', 'cycleId', 'assignmentId', 'period', 'periodStart', 'periodEnd', 'type', 'status', 'payableRoutes', 'deliveredShipments', 'calculatedAt', 'reviewedAt', 'approvedAt', 'lockedAt', 'createdAt', 'updatedAt'];
const payrollOperationalView = (record) => (record ? Object.fromEntries(PAYROLL_OPERATIONAL_FIELDS.filter((f) => record[f] !== undefined).map((f) => [f, record[f]])) : record);
const weeklyOperationalView = (w) => (w ? { id: w.id, driverId: w.driverId, weekStart: w.weekStart, weekEnd: w.weekEnd, updatedAt: w.updatedAt, dailyRecordCount: w.breakdown?.dailyRecordCount ?? null } : w);

// ---------- reports ----------

function totals(records) {
  const adjustments = records.flatMap((r) => adjustmentsOf(r.id));
  const baseAmount = addMoney('0', ...records.map((r) => r.totalAmount));
  const adjustmentAmount = addMoney('0', ...adjustments.map((a) => a.amount));
  return {
    baseAmount, adjustmentAmount, totalAmount: addMoney(baseAmount, adjustmentAmount),
    routeEarnings: addMoney('0', ...records.map((r) => r.routeEarnings)), shipmentIncentive: addMoney('0', ...records.map((r) => r.shipmentIncentive)),
    payableRegularRoutes: records.reduce((n, r) => n + r.payableRoutes, 0), deliveredShipments: records.reduce((n, r) => n + r.deliveredShipments, 0),
    payrollRecords: records.length,
    statusTotals: Object.fromEntries(PAYROLL_STATUSES.map((s) => [s, addMoney('0', ...records.filter((r) => r.status === s).map((r) => r.totalAmount))])),
  };
}

function configuredCycle(cycleId) {
  const cycle = cycleOrFail(cycleId);
  const config = configOf(cycleId);
  if (!config) fail(409, 'Cycle configuration is required');
  return { cycle, config };
}

function operationalReport(cycleId) {
  const { cycle, config } = configuredCycle(cycleId);
  const routes = state.routes.filter((r) => r.cycleId === cycleId).sort((a, b) => a.routeId.localeCompare(b.routeId));
  const assignments = state.assignments.filter((a) => a.cycleId === cycleId);
  const shipments = {};
  for (const s of state.shipments.filter((x) => x.cycleId === cycleId)) shipments[s.status] = (shipments[s.status] ?? 0) + 1;
  const totalShipments = Object.values(shipments).reduce((n, v) => n + v, 0);
  const need = cycleRequirement(config, routes, state.shipments.filter((s) => s.cycleId === cycleId));
  const required = need.regular;
  const drivers = (type) => distinct(assignments.filter((a) => !type || a.type === type).map((a) => a.driverId));
  return {
    cycleId, stationCode: cycle.stationCode, cycleName: cycle.name, date: cycle.date, inductionStatus: cycle.status, totalRoutes: routes.length, totalShipments, staffingMode: config.staffingMode ?? 'FIXED',
    requiredRegularDrivers: required, requiredRescueDrivers: need.rescue, maxRescueDrivers: need.rescueLimit, maxDriverCapacity: config.maxTotalCapacity ?? required + need.rescueLimit,
    actualRegularDrivers: drivers('REGULAR'), actualRescueDrivers: drivers('RESCUE'), actualTotalDrivers: drivers(), completedAssignments: assignments.filter((a) => a.returnedAt).length,
    shipments, deliverySuccessRate: totalShipments ? (shipments.DELIVERED ?? 0) / totalShipments : 0,
    openExceptions: state.exceptions.filter((e) => e.cycleId === cycleId && e.status === 'OPEN').length, routes,
  };
}

function financialReport(cycleId) {
  const { config } = configuredCycle(cycleId);
  const values = totals(state.payroll.filter((r) => r.cycleId === cycleId && r.period === 'DAILY'));
  const budget = config.cycleBudget;
  return {
    cycleId, currency: 'EGP', ...values, cycleBudget: budget, remainingBudget: budget === null ? null : subtractMoney(budget, values.totalAmount),
    budgetExceeded: budget === null ? false : toCents(values.totalAmount) > toCents(budget), dailyRecordsOnly: true, weeklySummariesAreNotAdditionalPayments: true,
  };
}

function weeklyReport(query) {
  const bounds = weekBounds(query.get('weekStart') ? timestamp(query.get('weekStart'), 'weekStart') : DEMO_WEEK_START);
  const records = state.payroll.filter((r) => r.period === 'DAILY' && within(r.periodStart, bounds));
  const cycleIds = new Set(records.map((r) => r.cycleId));
  const limits = state.cycles
    .filter((c) => within(c.date, bounds) || cycleIds.has(c.id))
    .map((c) => ({ c, config: configOf(c.id) }))
    .filter(({ config }) => config && config.weeklyBudget !== null)
    .map(({ c, config }) => {
      const totalAmount = totals(records.filter((r) => r.cycleId === c.id)).totalAmount;
      return { cycleId: c.id, budget: config.weeklyBudget, totalAmount, remaining: subtractMoney(config.weeklyBudget, totalAmount), exceeded: toCents(totalAmount) > toCents(config.weeklyBudget) };
    });
  return { weekStart: bounds.start, weekEnd: bounds.end, timezone: 'Africa/Cairo', currency: 'EGP', ...totals(records), limits, weeklyBudgetScope: 'PER_CYCLE', dailyRecordsOnly: true };
}

// ---------- station/period scope reports ----------

const SCOPE_QUERY = ['stationCodes', 'cycleIds', 'from', 'to'];

function listParam(query, name, normalize) {
  if (!query.has(name)) return undefined;
  const values = query.getAll(name).join(',').split(',').map((v) => v.trim());
  if (values.some((v) => !v)) fail(400, `${name} must be a comma-separated list without empty values`);
  return [...new Set(values.map(normalize))];
}

function calendarDay(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, `${name} must be a YYYY-MM-DD date`);
  cycleDate(value, name);
  return value;
}

function stationCycles(query) {
  const stationCodes = listParam(query, 'stationCodes', stationCodeInput);
  return state.cycles.filter((c) => !stationCodes || stationCodes.includes(c.stationCode));
}

function parseScope(query) {
  const unknown = [...new Set(query.keys())].filter((k) => !SCOPE_QUERY.includes(k));
  if (unknown.length) fail(400, `Unsupported query parameter(s): ${unknown.join(', ')}`);
  const cycleIds = listParam(query, 'cycleIds', (v) => text(v, 'cycleId'));
  const missing = (cycleIds ?? []).filter((id) => !state.cycles.some((c) => c.id === id));
  if (missing.length) fail(400, `Unknown cycleId(s): ${missing.join(', ')}`);
  const from = query.has('from') ? calendarDay(query.get('from'), 'from') : undefined;
  const to = query.has('to') ? calendarDay(query.get('to'), 'to') : undefined;
  if (from && to && from > to) fail(400, 'from must not be after to');
  const inWindow = (day) => (!from || day >= from) && (!to || day <= to);
  const cycles = stationCycles(query).filter((c) => !cycleIds || cycleIds.includes(c.id)).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const includes = (cycle, hasActivity) => (!from && !to) || hasActivity || inWindow(cairoDay(cycle.date));
  return { inWindow, cycles, includes };
}

const cycleRow = (c) => ({ cycleId: c.id, stationCode: c.stationCode, name: c.name, date: c.date });

function operationalScope(query) {
  const { inWindow, cycles, includes } = parseScope(query);
  const rows = [];
  const counts = Object.fromEntries(SHIPMENT_STATUSES.map((st) => [st, 0]));
  const routeIds = new Set();
  const regularDrivers = new Set();
  const rescueDrivers = new Set();
  let completedAssignments = 0;
  for (const cycle of cycles) {
    const config = configOf(cycle.id);
    if (!config) continue;
    const shipments = state.shipments.filter((s) => s.cycleId === cycle.id && inWindow(cairoDay(s.inductedAt)));
    if (!includes(cycle, shipments.length > 0)) continue;
    const days = requirementByDay(config, shipments);
    const dayOf = new Map(shipments.map((s) => [s.shipmentId, cairoDay(s.inductedAt)]));
    const shifts = { REGULAR: new Set(), RESCUE: new Set() };
    for (const a of state.assignments.filter((x) => x.cycleId === cycle.id)) {
      // One shift per Cairo induction day the assignment's in-window shipments touch, so daily shifts sum to weekly.
      const days = new Set(a.assignedShipmentIds.map((id) => dayOf.get(id)).filter(Boolean));
      if (!days.size) continue;
      for (const day of days) shifts[a.type].add(`${a.driverId}|${day}`);
      (a.type === 'REGULAR' ? regularDrivers : rescueDrivers).add(a.driverId);
      if (a.returnedAt) completedAssignments += 1;
    }
    for (const s of shipments) {
      counts[s.status] += 1;
      routeIds.add(s.routeId);
    }
    rows.push({
      ...cycleRow(cycle), inductedShipments: shipments.length,
      requiredRegularDrivers: days.reduce((n, d) => n + d.regular, 0), requiredRescueDrivers: days.reduce((n, d) => n + d.rescue, 0),
      regularDriverShiftsAssigned: shifts.REGULAR.size, rescueDriverShiftsAssigned: shifts.RESCUE.size,
    });
  }
  const sum = (key) => rows.reduce((n, r) => n + r[key], 0);
  const inducted = sum('inductedShipments');
  const included = new Set(rows.map((r) => r.cycleId));
  const exceptions = state.exceptions
    .filter((e) => included.has(e.cycleId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map((e) => ({ ...e, resolvedBy: userRef(findUser(e.resolvedById)) }));
  return stripFinancial({
    summary: {
      inductedShipments: inducted, routeCount: routeIds.size, cycleCount: rows.length, stationCount: distinct(rows.map((r) => r.stationCode)),
      requiredRegularDrivers: sum('requiredRegularDrivers'), requiredRescueDrivers: sum('requiredRescueDrivers'),
      regularDriverShiftsAssigned: sum('regularDriverShiftsAssigned'), rescueDriverShiftsAssigned: sum('rescueDriverShiftsAssigned'),
      distinctRegularDrivers: regularDrivers.size, distinctRescueDrivers: rescueDrivers.size, completedAssignments,
      deliverySuccessRate: inducted ? counts.DELIVERED / inducted : 0, shipments: counts,
    },
    cycles: rows,
    exceptions,
  });
}

function wageTotals(records) {
  const routeWages = (type) => addMoney('0', ...records.filter((r) => r.type === type).map((r) => r.routeEarnings));
  const baseAmount = addMoney('0', ...records.map((r) => r.totalAmount));
  const adjustmentAmount = addMoney('0', ...records.flatMap((r) => adjustmentsOf(r.id)).map((a) => a.amount));
  return {
    totalWagesSpent: addMoney(baseAmount, adjustmentAmount), regularRouteWages: routeWages('REGULAR'), rescueWages: routeWages('RESCUE'),
    shipmentFees: addMoney('0', ...records.map((r) => r.shipmentIncentive)), adjustmentAmount, recordCount: records.length,
  };
}

function financialScope(query) {
  const { inWindow, cycles, includes } = parseScope(query);
  const all = [];
  const rows = [];
  for (const cycle of cycles) {
    const records = state.payroll.filter((r) => r.cycleId === cycle.id && r.period === 'DAILY' && r.status !== 'DRAFT' && inWindow(cairoDay(r.periodStart)));
    if (!includes(cycle, records.length > 0)) continue;
    all.push(...records);
    rows.push({ ...cycleRow(cycle), ...wageTotals(records) });
  }
  return { summary: wageTotals(all), cycles: rows };
}

// ---------- users, drivers, cycles ----------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function staffRole(role) {
  if (!ROLES.includes(role)) fail(400, `role must be one of: ${ROLES.join(', ')}`);
  if (role === 'OWNER') fail(403, 'The Owner role cannot be assigned; there is exactly one Owner, created via the create-owner CLI');
  return role;
}

function password(value) {
  if (typeof value !== 'string') fail(400, 'password must be a string');
  const bytes = new TextEncoder().encode(value).length;
  if (bytes < 12 || bytes > 72) fail(400, 'password must be between 12 and 72 bytes (UTF-8)');
  return value;
}

function rejectPayrollGrant(value) {
  if (value === undefined) return;
  if (bool(value, 'canApprovePayroll')) fail(400, 'canApprovePayroll cannot be granted; only the Owner approves, locks and adjusts payroll');
}

function driverIdInput(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return text(value, 'driverId', 100);
}

function viewerPermissionsInput(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail(400, 'viewerPermissions must be an array of permission strings');
  if (value.some((p) => !VIEWER_PERMISSIONS.includes(p))) fail(400, `viewerPermissions must only contain: ${VIEWER_PERMISSIONS.join(', ')}`);
  return [...new Set(value)].sort();
}

function assertLinkableDriver(driverId, userId) {
  const driver = findDriver(driverId);
  if (!driver) fail(400, 'driverId must reference an existing driver');
  if (!driver.isActive) fail(400, 'driverId must reference an active driver');
  const linked = state.users.find((u) => u.driverId === driverId);
  if (linked && linked.id !== userId) fail(409, 'This driver is already linked to another user');
}

function userBody(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Request body must be a JSON object');
  const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
  if (unknown.length) fail(400, `Unsupported fields: ${unknown.join(', ')}`);
  return input;
}

function normalizeEmail(value) {
  if (typeof value !== 'string') fail(400, 'email must be a string');
  const email = value.normalize('NFC').trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL.test(email)) fail(400, 'email is not a valid address');
  return email;
}

function createUser(body, actor) {
  const input = userBody(body, ['email', 'password', 'name', 'role', 'driverId', 'viewerPermissions', 'canApprovePayroll', 'reason']);
  const email = normalizeEmail(input.email);
  const name = text(input.name, 'name', 200);
  const role = staffRole(input.role);
  const reason = text(input.reason, 'reason', 1000);
  rejectPayrollGrant(input.canApprovePayroll);
  const driverId = driverIdInput(input.driverId) ?? null;
  const permissions = viewerPermissionsInput(input.viewerPermissions) ?? [];
  if (role === 'DRIVER' && !driverId) fail(400, 'DRIVER users require driverId (internal id of an active driver)');
  if (role !== 'DRIVER' && driverId) fail(400, 'driverId is only allowed for DRIVER users');
  if (role !== 'VIEWER' && permissions.length) fail(400, 'viewerPermissions are only allowed for VIEWER users');
  const secret = password(input.password);
  if (state.users.some((u) => u.email === email)) fail(409, 'A user with this email already exists');
  if (driverId) assertLinkableDriver(driverId, null);
  const at = nowIso();
  const user = { id: nextId('user'), email, name, role, isActive: true, driverId, permissions, createdAt: at, updatedAt: at, password: secret, tokenVersion: 0 };
  state.users.push(user);
  audit({ actorId: actor.id, action: 'USER_CREATED', entityType: 'User', entityId: user.id, after: { email, name, role, isActive: true, driverId, viewerPermissions: permissions }, reason });
  return publicUser(user);
}

const SESSION_FIELDS = ['role', 'isActive', 'driverId', 'viewerPermissions', 'passwordChanged'];
const sameValue = (a, b) => (Array.isArray(a) ? JSON.stringify(a) === JSON.stringify(b) : a === b);

function updateUser(id, body, actor, action = 'USER_UPDATED') {
  const input = userBody(body, ['name', 'role', 'isActive', 'canApprovePayroll', 'password', 'driverId', 'viewerPermissions', 'reason']);
  const reason = text(input.reason, 'reason', 1000);
  rejectPayrollGrant(input.canApprovePayroll);
  const requested = {};
  if (input.name !== undefined) requested.name = text(input.name, 'name', 200);
  if (input.role !== undefined) requested.role = staffRole(input.role);
  if (input.isActive !== undefined) requested.isActive = bool(input.isActive, 'isActive');
  if (input.driverId !== undefined) requested.driverId = driverIdInput(input.driverId);
  if (input.viewerPermissions !== undefined) requested.viewerPermissions = viewerPermissionsInput(input.viewerPermissions);
  const secret = input.password === undefined ? undefined : password(input.password);
  if (!Object.keys(requested).length && !secret && input.canApprovePayroll === undefined) fail(400, 'No changes supplied');
  const user = findUser(id);
  if (!user) fail(404, 'User not found');
  if (user.role === 'OWNER') {
    if (requested.role !== undefined) fail(409, 'The sole Owner cannot change role');
    if (requested.isActive === false) fail(409, 'The sole Owner cannot be deactivated');
  }
  const current = { ...user, viewerPermissions: user.permissions };
  const finalRole = requested.role ?? user.role;
  if (finalRole === 'DRIVER') {
    const finalDriverId = requested.driverId !== undefined ? requested.driverId : user.driverId;
    if (!finalDriverId) fail(400, 'DRIVER users require driverId (internal id of an active driver)');
    if (finalDriverId !== user.driverId || user.role !== 'DRIVER') assertLinkableDriver(finalDriverId, id);
    requested.driverId = finalDriverId;
  } else {
    if (requested.driverId) fail(400, 'driverId is only allowed for DRIVER users');
    requested.driverId = null;
  }
  if (finalRole === 'VIEWER') {
    if (requested.viewerPermissions === undefined) requested.viewerPermissions = user.permissions;
  } else {
    if (requested.viewerPermissions && requested.viewerPermissions.length) fail(400, 'viewerPermissions are only allowed for VIEWER users');
    requested.viewerPermissions = [];
  }
  const before = {};
  const after = {};
  for (const [k, v] of Object.entries(requested)) if (!sameValue(current[k], v)) { before[k] = current[k]; after[k] = v; }
  if (secret) { before.passwordChanged = false; after.passwordChanged = true; user.password = secret; }
  if (!Object.keys(after).length) return publicUser(user);
  for (const k of ['name', 'role', 'isActive', 'driverId']) if (k in after) user[k] = after[k];
  if ('viewerPermissions' in after) user.permissions = after.viewerPermissions;
  if (Object.keys(after).some((k) => SESSION_FIELDS.includes(k))) user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  touch(user);
  audit({ actorId: actor.id, action, entityType: 'User', entityId: id, before, after, reason });
  return publicUser(user);
}

function driverAudit(actor, action, driver, before, after, reason) {
  if (actor) audit({ actorId: actor.id, action, entityType: 'Driver', entityId: driver.id, before, after, reason });
}

function createDriver(body, actor) {
  object(body, 'body');
  const unknown = Object.keys(body).filter((k) => !['driverId', 'name', 'reason'].includes(k));
  if (unknown.length) fail(400, `Unsupported fields: ${unknown.join(', ')}`);
  const driverId = text(body.driverId, 'driverId');
  const name = body.name === undefined || body.name === null ? null : text(body.name, 'name');
  const reason = body.reason === undefined ? 'Driver created' : text(body.reason, 'reason', 1000);
  if (state.drivers.some((d) => d.driverId === driverId)) fail(409, 'Record conflicts with an existing unique record');
  const at = nowIso();
  const driver = { id: preferredId(`demo-driver-${driverId}`, state.drivers, 'driver'), driverId, name, isActive: true, createdAt: at, updatedAt: at };
  state.drivers.push(driver);
  driverAudit(actor, 'DRIVER_CREATED', driver, null, { driverId, name, isActive: true }, reason);
  return driver;
}

function driverOrFail(id, message = 'Driver not found') {
  const driver = findDriver(id);
  if (!driver) fail(404, message);
  return driver;
}

function applyDriverChange(actor, id, data, action, reason) {
  const driver = driverOrFail(id);
  const before = {};
  const after = {};
  for (const [k, v] of Object.entries(data)) if (driver[k] !== v) { before[k] = driver[k]; after[k] = v; }
  if (!Object.keys(after).length) return driver;
  touch(Object.assign(driver, after));
  driverAudit(actor, action, driver, before, after, reason);
  return driver;
}

function updateDriver(id, body, actor) {
  object(body, 'body');
  if (Object.keys(body).some((k) => !['name', 'isActive', 'reason'].includes(k))) fail(400, 'Only name and isActive may be updated');
  const data = {};
  if (body.name !== undefined) data.name = text(body.name, 'name');
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') fail(400, 'isActive must be boolean');
    data.isActive = body.isActive;
  }
  if (!Object.keys(data).length) fail(400, 'No driver changes supplied');
  const reason = body.reason === undefined ? 'Driver updated' : text(body.reason, 'reason', 1000);
  return applyDriverChange(actor, id, data, 'DRIVER_UPDATED', reason);
}

function closeCycle(cycleId, body, actor) {
  const reason = text((body || {}).reason, 'reason', 1000);
  const cycle = cycleOrFail(cycleId);
  if (cycle.status === 'CLOSED') return cycle;
  if (cycle.status !== 'INDUCTION_COMPLETE') fail(409, 'Complete induction before closing cycle');
  if (state.assignments.some((a) => a.cycleId === cycle.id && !a.returnedAt)) fail(409, 'Cycle has unfinished assignments');
  if (state.shipments.some((s) => s.cycleId === cycle.id && ['INDUCTED', 'ASSIGNED'].includes(s.status))) fail(409, 'Cycle has unfinalized shipments');
  const before = cycle.status;
  cycle.status = 'CLOSED';
  touch(cycle);
  audit({ actorId: actor.id, action: 'CYCLE_CLOSED', entityType: 'Cycle', entityId: cycle.id, reason, before: { status: before }, after: { status: 'CLOSED' } });
  return cycle;
}

// ---------- import approvals and CSV imports ----------

function createApproval(body, actor, preferred) {
  object(body, 'body');
  const kind = text(body.kind, 'kind');
  if (!IMPORT_KINDS.includes(kind)) fail(400, 'Invalid import kind');
  const expiresAt = timestamp(body.expiresAt, 'expiresAt');
  if (expiresAt <= new Date().toISOString()) fail(400, 'Approval expiry must be in the future');
  const reason = text(body.reason, 'reason', 1000);
  const approval = { id: preferredId(preferred, state.approvals, 'approval'), kind, approvedById: actor.id, reason, expiresAt, revokedAt: null, createdAt: nowIso() };
  state.approvals.push(approval);
  audit({ actorId: actor.id, action: 'IMPORT_APPROVED', entityType: 'ImportApproval', entityId: approval.id, reason, after: { kind, expiresAt } });
  return approval;
}

function revokeApproval(id, body, actor) {
  const reason = text((body || {}).reason, 'reason', 1000);
  const approval = state.approvals.find((a) => a.id === id);
  if (!approval) fail(404, 'Record not found');
  approval.revokedAt = nowIso();
  audit({ actorId: actor.id, action: 'IMPORT_REVOKED', entityType: 'ImportApproval', entityId: id, reason });
  return approval;
}

const IMPORT_HEADERS = {
  STATION: { required: ['shipmentId', 'routeId', 'cycleId', 'inductedAt', 'sourceEventId'], optional: [] },
  ASSIGNMENTS: { required: ['driverId', 'routeId', 'cycleId', 'assignmentId', 'assignedShipmentIds', 'assignedAt', 'sourceEventId'], optional: ['type'] },
  RETURNS: { required: ['driverId', 'cycleId', 'assignmentId', 'assignedCount', 'returnedAt', 'sourceEventId', 'shipmentId', 'outcome'], optional: ['reason'] },
};

function parseCsv(textValue) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const input = textValue.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function importFail(message, errors = []) {
  fail(422, message, { errorCount: errors.length, errors, applied: 0 });
}

function buildImportEvents(kind, dataRows) {
  const errors = [];
  if (kind === 'STATION') return { errors, units: dataRows.map((r) => ({ rows: [r.row], event: { ...r.values } })) };
  if (kind === 'ASSIGNMENTS') {
    return {
      errors,
      units: dataRows.map((r) => {
        const { type, assignedShipmentIds, ...rest } = r.values;
        const ids = (assignedShipmentIds ?? '').split(';').map((s) => s.trim());
        if (ids.some((s) => !s)) errors.push({ row: r.row, field: 'assignedShipmentIds', message: 'Shipment IDs must be separated by single semicolons with no empty entries' });
        return { rows: [r.row], event: { ...rest, assignedShipmentIds: ids, type: (type || '').trim().toUpperCase() || 'REGULAR' } };
      }),
    };
  }
  const groups = new Map();
  for (const r of dataRows) {
    const v = r.values;
    if (!/^\d+$/.test(v.assignedCount ?? '')) errors.push({ row: r.row, field: 'assignedCount', message: 'assignedCount must be a whole number' });
    const outcome = (v.outcome || '').toUpperCase();
    if (outcome && outcome !== 'DELIVERED' && !v.reason) errors.push({ row: r.row, field: 'reason', message: 'reason is required for RETURNED and UNRESOLVED shipments' });
    const key = JSON.stringify([v.cycleId, v.assignmentId, v.sourceEventId]);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { rows: [], event: { driverId: v.driverId, cycleId: v.cycleId, assignmentId: v.assignmentId, assignedCount: Number(v.assignedCount), returnedAt: v.returnedAt, sourceEventId: v.sourceEventId, results: [] } }));
    group.rows.push(r.row);
    group.event.results.push({ shipmentId: v.shipmentId, outcome, reason: v.reason || null });
  }
  for (const g of groups.values()) {
    if (g.rows.length !== g.event.assignedCount) errors.push({ row: g.rows[0], field: 'assignedCount', message: `Return event ${g.event.sourceEventId} has ${g.rows.length} shipment rows but assignedCount is ${g.event.assignedCount}; every assigned shipment must have exactly one row` });
  }
  return { errors, units: [...groups.values()] };
}

async function runImport(kind, body, actor) {
  if (typeof FormData === 'undefined' || !(body instanceof FormData)) fail(400, 'file is required (multipart field name: file)');
  const file = body.get('file');
  if (!file || typeof file === 'string' || typeof file.text !== 'function') fail(400, 'file is required (multipart field name: file)');
  const approvalId = text(body.get('importApprovalId') ?? undefined, 'importApprovalId', 100);
  const approval = state.approvals.find((a) => a.id === approvalId);
  if (!approval) fail(403, 'Import approval not found');
  if (approval.kind !== kind) fail(403, `Import approval is for ${approval.kind}, not ${kind}`);
  if (approval.revokedAt) fail(403, 'Import approval has been revoked');
  if (approval.expiresAt <= new Date().toISOString()) fail(403, 'Import approval has expired');
  if (file.size > 5 * 1024 * 1024) fail(413, 'Invalid upload or upload limit exceeded');
  const fileName = String(file.name || 'upload.csv').split(/[\\/]/).pop();
  const audited = (action, after) => audit({ actorId: actor.id, action: `IMPORT_${kind}_${action}`, entityType: 'ImportApproval', entityId: approval.id, reason: approval.reason, after });
  audited('STARTED', { fileName, size: file.size });
  const reject = (message, errors) => {
    audited('REJECTED', { fileName, errorCount: errors.length });
    importFail(message, errors);
  };
  if (!/\.csv$/i.test(fileName)) reject('Demo mode imports CSV files only; XLSX parsing needs the live API', []);
  const rows = parseCsv(await file.text());
  const header = (rows.shift() ?? []).map((h) => h.trim());
  if (!header.length || header.every((h) => !h)) reject('File is empty; a header row is required', []);
  const { required, optional } = IMPORT_HEADERS[kind];
  const known = new Map([...required, ...optional].map((h) => [h.toLowerCase(), h]));
  const headerErrors = [];
  const columns = header.map((h) => {
    if (!known.has(h.toLowerCase())) headerErrors.push({ row: 1, field: h || 'column', message: 'Unknown header' });
    return known.get(h.toLowerCase());
  });
  for (const h of required) if (!columns.includes(h)) headerErrors.push({ row: 1, field: h, message: 'Required header is missing' });
  if (headerErrors.length) reject('File headers are invalid', headerErrors);
  let blankRowsIgnored = 0;
  const dataRows = [];
  rows.forEach((cells, i) => {
    if (cells.every((c) => !c.trim())) { blankRowsIgnored++; return; }
    const values = {};
    columns.forEach((name, c) => { if (name) values[name] = (cells[c] ?? '').trim(); });
    dataRows.push({ row: i + 2, values });
  });
  if (!dataRows.length) reject('File contains no data rows', []);
  if (dataRows.length > 5000) reject('File exceeds the 5000 data row limit', []);
  const errors = dataRows.flatMap((r) => required.filter((h) => h !== 'assignedCount' && !r.values[h]).map((h) => ({ row: r.row, field: h, message: `${h} must be a non-empty string of at most 200 characters` })));
  const built = buildImportEvents(kind, dataRows);
  errors.push(...built.errors);
  if (errors.length) reject(`File has ${errors.length} validation error(s); nothing was imported`, errors.sort((a, b) => a.row - b.row));
  const report = { kind, fileName, totalRows: dataRows.length, blankRowsIgnored, events: built.units.length, created: 0, duplicates: 0, rejected: 0, failed: 0, items: [] };
  const ingest = { STATION: ingestInduct, ASSIGNMENTS: (e) => ingestAssignment(e), RETURNS: (e) => ingestReturn(e, actor) }[kind];
  for (const { rows: rowNumbers, event } of built.units) {
    const item = { rows: rowNumbers, sourceEventId: event.sourceEventId };
    try {
      const outcome = ingest(event);
      if (outcome.rejected) { report.rejected++; Object.assign(item, { status: 'REJECTED', error: outcome.policyException }); } else if (outcome.duplicate) { report.duplicates++; item.status = 'DUPLICATE'; } else { report.created++; item.status = 'CREATED'; }
    } catch (err) {
      if (!(err instanceof DemoError)) throw err;
      report.failed++;
      Object.assign(item, { status: 'FAILED', httpStatus: err.status, error: err.message });
    }
    report.items.push(item);
  }
  audited('COMPLETED', { fileName, totalRows: report.totalRows, events: report.events, created: report.created, duplicates: report.duplicates, rejected: report.rejected, failed: report.failed });
  return { importApprovalId: approval.id, ...report };
}

// ---------- money visibility (port of domain/permissions.stripFinancial) ----------

const FINANCIAL_KEYS = new Set([
  ...FINANCIAL_FIELDS, 'configSnapshot', 'payroll', 'payrollRecord', 'payrollRecords', 'payrollException', 'payrollReviewRequired', 'financial',
  'weeklySummary', 'weeklySummaries', 'calculationBreakdown', 'breakdown', 'adjustments', 'adjustment', 'amount', 'totalAmount', 'baseAmount',
  'adjustmentAmount', 'routeEarnings', 'shipmentIncentive', 'statusTotals', 'remainingBudget', 'budgetExceeded', 'limits',
]);
const isFinancialKey = (key) => FINANCIAL_KEYS.has(key) || /wage|incentive|budget|payroll|salary|earning|payout/i.test(key);

function stripFinancial(data) {
  if (Array.isArray(data)) return data.map(stripFinancial);
  if (!data || typeof data !== 'object') return data;
  return Object.fromEntries(Object.entries(data).filter(([k]) => !isFinancialKey(k)).map(([k, v]) => [k, stripFinancial(v)]));
}

const ownerView = (user, value) => (user.role === 'OWNER' ? value : stripFinancial(value));
const hasGrant = (user, permission) => user.role === 'VIEWER' && user.permissions.includes(permission);

const PAYROLL_AUDIT = /payroll|adjustment|weekly/i;
const FINANCIAL_AUDIT = /config|budget|wage|incentive|financ/i;
const SECRET_KEY = /hash|secret|token|password|apikey/i;
const FINANCIAL_AUDIT_GRANTS = ['FINANCIAL_READ', 'PAYROLL_READ'];

function containsFinancial(value) {
  if (Array.isArray(value)) return value.some(containsFinancial);
  if (!value || typeof value !== 'object') return false;
  if (['fieldName', 'field', 'key'].some((k) => typeof value[k] === 'string' && isFinancialKey(value[k]))) return true;
  return Object.entries(value).some(([k, v]) => isFinancialKey(k) || containsFinancial(v));
}

function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !SECRET_KEY.test(k)).map(([k, v]) => [k, withoutSecrets(v)]));
}

function viewAuditEntry(user, entry) {
  if (user.role === 'OWNER') return entry;
  const clean = { ...entry, before: withoutSecrets(entry.before), after: withoutSecrets(entry.after) };
  const label = `${entry.entityType} ${entry.action}`;
  const financial = PAYROLL_AUDIT.test(label) || FINANCIAL_AUDIT.test(label) || containsFinancial(entry.before) || containsFinancial(entry.after);
  const missing = financial ? FINANCIAL_AUDIT_GRANTS.filter((g) => !user.permissions.includes(g)) : [];
  if (!missing.length) return clean;
  return { ...clean, before: null, after: null, reason: null, redacted: true, redactedRequires: missing };
}

// ---------- route authorizations and driver self-service (port of modules/driver) ----------

const MAX_BATCH = 500;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const OUTCOME_ALIASES = { DELIVERED: 'DELIVERED', RETURNED: 'RETURNED', UNRESOLVED: 'UNRESOLVED', UNDELIVERED: 'RETURNED' };

function notInFuture(iso, name) {
  if (new Date(iso).getTime() > new Date(nowIso()).getTime() + CLOCK_SKEW_MS) fail(400, `${name} cannot be in the future`);
  return iso;
}

function idList(value, name) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_BATCH) fail(400, `${name} must contain 1 to ${MAX_BATCH} shipment IDs`);
  const ids = value.map((id) => text(id, 'shipmentId'));
  if (new Set(ids).size !== ids.length) fail(400, `Duplicate shipment IDs in ${name}`);
  return ids.sort();
}

function resolveDriver(user) {
  const driver = user.role === 'DRIVER' && user.isActive && user.driverId ? findDriver(user.driverId) : null;
  if (!driver || !driver.isActive) fail(403, 'A driver account linked to an active driver is required');
  return driver;
}

function grantView(g) {
  const route = findRoute(g.routeId);
  const driver = findDriver(g.driverId);
  return { ...g, route: { routeId: route.routeId }, driver: { driverId: driver.driverId, name: driver.name } };
}

function createRouteAuthorization(input, actor, preferred) {
  object(input, 'routeAuthorization');
  rejectUnknown(input, ['cycleId', 'routeId', 'driverId', 'type'], 'routeAuthorization');
  const type = input.type ?? 'REGULAR';
  if (!ASSIGNMENT_TYPES.includes(type)) fail(400, 'type must be REGULAR or RESCUE');
  const e = { cycleId: text(input.cycleId, 'cycleId'), routeId: text(input.routeId, 'routeId'), driverId: text(input.driverId, 'driverId'), type };
  const cycle = cycleOrFail(e.cycleId);
  if (cycle.status === 'CLOSED') fail(409, 'Cycle is closed');
  const route = state.routes.find((r) => r.cycleId === e.cycleId && r.routeId === e.routeId);
  if (!route) fail(404, 'Route not found in cycle');
  const driver = state.drivers.find((d) => d.driverId === e.driverId);
  if (!driver || !driver.isActive) fail(404, 'Active driver profile not found');
  if (!state.users.some((u) => u.driverId === driver.id && u.role === 'DRIVER' && u.isActive)) fail(409, 'Driver has no active DRIVER account to use a route authorization');
  const config = configOf(e.cycleId);
  if (!config) fail(409, 'A published cycle configuration is required before route authorizations');
  assertConfigEffective(config);
  const existing = state.routeAuthorizations.find((g) => g.cycleId === e.cycleId && g.routeId === route.id && g.driverId === driver.id && g.type === e.type);
  if (existing) fail(409, existing.revokedAt ? 'This route authorization was revoked and cannot be re-issued for the same driver, route and type' : 'Driver is already authorized for this route and type');
  const policy = assignmentPolicy({ config, cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type });
  if (!policy.allowed) policyFailure(policy.violations);
  const grant = { id: preferredId(preferred, state.routeAuthorizations, 'route-authorization'), cycleId: e.cycleId, routeId: route.id, driverId: driver.id, type: e.type, configSnapshot: buildAssignmentSnapshot(config), assignedById: actor.id, createdAt: nowIso(), revokedAt: null };
  state.routeAuthorizations.push(grant);
  audit({ actorId: actor.id, action: 'ROUTE_AUTHORIZATION_CREATED', entityType: 'RouteAuthorization', entityId: grant.id, reason: `Driver ${e.driverId} authorized for route ${e.routeId} (${e.type})`, after: { cycleId: e.cycleId, routeId: e.routeId, driverId: e.driverId, type: e.type, configVersion: config.version } });
  return grantView(grant);
}

function revokeRouteAuthorization(id, input, actor) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const reason = body.reason === undefined ? 'Route authorization revoked' : text(body.reason, 'reason', 1000);
  const grant = state.routeAuthorizations.find((g) => g.id === id);
  if (!grant) fail(404, 'Route authorization not found');
  if (grant.revokedAt) fail(409, 'Route authorization is already revoked');
  if (state.assignments.some((a) => a.routeAuthorizationId === id)) fail(409, 'Route authorization already has claimed shipments and cannot be revoked');
  grant.revokedAt = nowIso();
  audit({ actorId: actor.id, action: 'ROUTE_AUTHORIZATION_REVOKED', entityType: 'RouteAuthorization', entityId: id, reason, before: { revokedAt: null }, after: { revokedAt: grant.revokedAt } });
  return grant;
}

function listRouteAuthorizations(query) {
  const cycleId = query.get('cycleId') === null ? undefined : text(query.get('cycleId'), 'cycleId');
  const active = query.get('active') === 'true';
  const rows = state.routeAuthorizations
    .filter((g) => (!cycleId || g.cycleId === cycleId) && (!active || !g.revokedAt))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return paginate(rows, query);
}

const resultsOf = (assignmentId) => state.deliveryResults.filter((r) => r.assignmentId === assignmentId);

function listMyRoutes(user) {
  const driver = resolveDriver(user);
  const grants = state.routeAuthorizations.filter((g) => g.driverId === driver.id && !g.revokedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200);
  return {
    items: grants.map((g) => {
      const route = findRoute(g.routeId);
      const cycle = cycleOrFail(g.cycleId);
      const a = state.assignments.find((x) => x.routeAuthorizationId === g.id);
      return {
        id: g.id, cycleId: g.cycleId, type: g.type, createdAt: g.createdAt, routeId: route.routeId, routeShipmentCount: route.shipmentCount,
        cycle: { name: cycle.name, date: cycle.date, status: cycle.status }, assignmentId: a ? a.id : null, claimedCount: a ? a.assignedCount : 0,
        claimsOpen: cycle.status !== 'CLOSED' && (!a || (!a.returnedAt && resultsOf(a.id).length === 0)),
      };
    }),
  };
}

function ownActiveGrant(driver, authorizationId) {
  const grant = state.routeAuthorizations.find((g) => g.id === text(authorizationId, 'routeAuthorizationId'));
  if (!grant) fail(404, 'Route authorization not found');
  if (grant.driverId !== driver.id) fail(403, 'Route authorization belongs to another driver');
  if (grant.revokedAt) fail(409, 'Route authorization has been revoked');
  return grant;
}

function listAvailableShipments(user, authorizationId, query) {
  const driver = resolveDriver(user);
  const grant = ownActiveGrant(driver, authorizationId);
  const { page, limit } = pageOf(query);
  const rows = state.shipments
    .filter((s) => s.routeId === grant.routeId && s.status === 'INDUCTED' && !s.allocationId)
    .sort((a, b) => a.inductedAt.localeCompare(b.inductedAt) || a.shipmentId.localeCompare(b.shipmentId))
    .map((s) => ({ shipmentId: s.shipmentId, inductedAt: s.inductedAt }));
  return { routeAuthorizationId: grant.id, items: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit };
}

function driverReplay(key, event) {
  const prior = state.idempotency.get(key);
  if (!prior) return null;
  if (prior.hash !== fingerprintOf(event)) fail(409, 'Source event ID has already been used with a different payload');
  return { ...clone(prior.response), duplicate: true };
}

function driverRemember(key, event, response) {
  state.idempotency.set(key, { hash: fingerprintOf(event), response: clone(response) });
  return response;
}

const driverAssignmentView = (a) => ({
  id: a.id, assignmentId: a.assignmentId, cycleId: a.cycleId, type: a.type, claimMode: a.claimMode, routeAuthorizationId: a.routeAuthorizationId,
  assignedShipmentIds: a.assignedShipmentIds, assignedCount: a.assignedCount, deliveredCount: a.deliveredCount, returnedCount: a.returnedCount,
  unresolvedCount: a.unresolvedCount, assignedAt: a.assignedAt, returnedAt: a.returnedAt,
});

function claimShipments(user, input, preferred) {
  object(input, 'claim');
  rejectUnknown(input, ['routeAuthorizationId', 'shipmentIds', 'sourceEventId'], 'claim');
  const e = { routeAuthorizationId: text(input.routeAuthorizationId, 'routeAuthorizationId'), shipmentIds: idList(input.shipmentIds, 'shipmentIds'), sourceEventId: text(input.sourceEventId, 'sourceEventId') };
  const driver = resolveDriver(user);
  ownActiveGrant(driver, e.routeAuthorizationId);
  const key = `driver-claim:${driver.id}:${e.sourceEventId}`;
  const duplicate = driverReplay(key, e);
  if (duplicate) return duplicate;
  const grant = ownActiveGrant(driver, e.routeAuthorizationId);
  if (cycleOrFail(grant.cycleId).status === 'CLOSED') fail(409, 'Cycle is closed');
  const snapshot = grant.configSnapshot;
  assertConfigEffective(snapshot);
  const existing = state.assignments.find((a) => a.routeAuthorizationId === grant.id);
  if (existing && (existing.returnedAt || resultsOf(existing.id).length)) fail(409, 'Claims are frozen once delivery results have been reported');
  const shipments = state.shipments.filter((s) => s.cycleId === grant.cycleId && e.shipmentIds.includes(s.shipmentId));
  if (shipments.length !== e.shipmentIds.length || shipments.some((s) => s.routeId !== grant.routeId)) fail(400, 'Every claimed shipment must exist on the authorized route');
  const taken = shipments.filter((s) => s.allocationId || s.status !== 'INDUCTED').map((s) => s.shipmentId);
  if (taken.length) fail(409, 'Some shipments are no longer available to claim', { details: { unavailableShipmentIds: taken.sort() } });
  const claimed = existing ? [...existing.assignedShipmentIds, ...e.shipmentIds] : e.shipmentIds;
  if (Number.isSafeInteger(snapshot.maxShipmentsPerDriver) && claimed.length > snapshot.maxShipmentsPerDriver) fail(409, `Claim would exceed maxShipmentsPerDriver ${snapshot.maxShipmentsPerDriver}`);
  assertDriverShipmentLimit(snapshot, { currentCount: carriedInCycle(grant.cycleId, driver.id), addedCount: e.shipmentIds.length });
  let assignment = existing;
  if (existing) touch(Object.assign(existing, { assignedShipmentIds: claimed, assignedCount: claimed.length }));
  else {
    const at = nowIso();
    assignment = {
      id: preferredId(preferred ?? `demo-asg-RA-${grant.id}`, state.assignments, 'assignment'), assignmentId: `RA-${grant.id}`, driverId: driver.id, routeId: grant.routeId, cycleId: grant.cycleId,
      type: grant.type, assignedShipmentIds: claimed, configSnapshot: snapshot, assignedCount: claimed.length, deliveredCount: null, returnedCount: null, unresolvedCount: null,
      assignedAt: at, returnedAt: null, sourceEventId: key, claimMode: true, routeAuthorizationId: grant.id, createdAt: at, updatedAt: at,
    };
    state.assignments.push(assignment);
  }
  for (const s of shipments) Object.assign(s, { status: 'ASSIGNED', allocationId: assignment.id });
  audit({ actorId: user.id, action: 'DRIVER_SHIPMENTS_CLAIMED', entityType: 'Assignment', entityId: assignment.id, reason: `Driver claimed ${e.shipmentIds.length} shipment(s) via event ${e.sourceEventId}`, after: { sourceEventId: e.sourceEventId, routeAuthorizationId: grant.id, shipmentIds: e.shipmentIds, assignedCount: claimed.length, created: !existing } });
  evaluateStaffing(grant.cycleId);
  return driverRemember(key, e, { duplicate: false, created: !existing, claimedShipmentIds: e.shipmentIds, assignment: driverAssignmentView(assignment) });
}

function ownPayrollView(r) {
  return { id: r.id, cycleId: r.cycleId, assignmentId: r.assignmentId, periodStart: r.periodStart, periodEnd: r.periodEnd, type: r.type, payableRoutes: r.payableRoutes, routeEarnings: r.routeEarnings, deliveredShipments: r.deliveredShipments, shipmentIncentive: r.shipmentIncentive, totalAmount: r.totalAmount, currency: r.currency, status: r.status, calculatedAt: r.calculatedAt, calculationBreakdown: r.calculationBreakdown };
}

function submitResults(user, assignmentId, input) {
  object(input, 'results');
  rejectUnknown(input, ['results', 'sourceEventId', 'returnedAt'], 'results');
  if (!Array.isArray(input.results) || !input.results.length || input.results.length > MAX_BATCH) fail(400, `results must contain 1 to ${MAX_BATCH} shipment outcomes`);
  const results = input.results.map((row) => {
    object(row, 'result');
    rejectUnknown(row, ['shipmentId', 'outcome', 'reason', 'deliveredAt'], 'result');
    const outcome = OUTCOME_ALIASES[row.outcome];
    if (!outcome) fail(400, 'outcome must be DELIVERED, RETURNED, UNRESOLVED or UNDELIVERED');
    const reason = row.reason === null || row.reason === undefined ? null : text(row.reason, 'reason', 1000);
    if (outcome !== 'DELIVERED' && !reason) fail(400, 'Returned and unresolved shipments require a reason');
    const occurredAt = row.deliveredAt === undefined || row.deliveredAt === null ? null : notInFuture(timestamp(row.deliveredAt, 'deliveredAt'), 'deliveredAt');
    return { shipmentId: text(row.shipmentId, 'shipmentId'), outcome, reason, occurredAt };
  }).sort((a, b) => a.shipmentId.localeCompare(b.shipmentId));
  if (new Set(results.map((r) => r.shipmentId)).size !== results.length) fail(400, 'Duplicate shipment outcomes');
  const requestedReturn = input.returnedAt === undefined || input.returnedAt === null ? null : notInFuture(timestamp(input.returnedAt, 'returnedAt'), 'returnedAt');
  const e = { results, sourceEventId: text(input.sourceEventId, 'sourceEventId'), returnedAt: requestedReturn };
  const driver = resolveDriver(user);
  const assignment = state.assignments.find((a) => a.id === text(assignmentId, 'assignmentId'));
  if (!assignment) fail(404, 'Assignment not found');
  if (assignment.driverId !== driver.id) fail(403, 'Assignment belongs to another driver');
  const key = `driver-result:${driver.id}:${e.sourceEventId}`;
  const event = { assignmentId: assignment.id, ...e };
  const duplicate = driverReplay(key, event);
  if (duplicate) return duplicate;
  if (!assignment.claimMode) fail(409, 'Only claimed assignments accept driver-reported results; legacy assignments use the On-Road return feed');
  if (assignment.returnedAt) fail(409, 'Final results already recorded; use a payroll adjustment for approved corrections');
  if (cycleOrFail(assignment.cycleId).status === 'CLOSED') fail(409, 'Cycle is closed');
  const allocated = new Map(state.shipments.filter((s) => s.allocationId === assignment.id).map((s) => [s.shipmentId, s]));
  const prior = resultsOf(assignment.id);
  const reported = new Set(prior.map((r) => r.shipmentId));
  const foreign = results.filter((r) => !allocated.has(r.shipmentId)).map((r) => r.shipmentId);
  if (foreign.length) fail(400, 'Results contain shipments not claimed on this assignment', { details: { shipmentIds: foreign } });
  const again = results.filter((r) => reported.has(allocated.get(r.shipmentId).id)).map((r) => r.shipmentId);
  if (again.length) fail(409, 'Results were already recorded for some shipments', { details: { shipmentIds: again } });
  const now = nowIso();
  const occurred = results.map((r) => r.occurredAt ?? now);
  if (occurred.some((d) => d < assignment.assignedAt)) fail(400, 'Result timestamps cannot precede the assignment');
  const finalizes = reported.size + results.length === assignment.assignedCount;
  if (e.returnedAt && !finalizes) fail(400, 'returnedAt is only accepted on the submission that reports the last claimed shipment');
  results.forEach((r, i) => {
    const shipment = allocated.get(r.shipmentId);
    shipment.status = r.outcome;
    state.deliveryResults.push({ id: nextId('result'), assignmentId: assignment.id, shipmentId: shipment.id, outcome: r.outcome, reason: r.reason, occurredAt: occurred[i], recordedAt: now, sourceEventId: fingerprintOf([key, r.shipmentId]) });
  });
  audit({ actorId: user.id, action: 'DRIVER_RESULTS_RECORDED', entityType: 'Assignment', entityId: assignment.id, reason: `Driver reported ${results.length} result(s) via event ${e.sourceEventId}`, after: { sourceEventId: e.sourceEventId, results: results.map((r) => ({ shipmentId: r.shipmentId, outcome: r.outcome })), finalized: finalizes } });
  const response = { duplicate: false, assignmentId: assignment.id, recorded: results.length, reportedCount: reported.size + results.length, pendingCount: assignment.assignedCount - reported.size - results.length, finalized: finalizes };
  if (!finalizes) return driverRemember(key, event, response);
  const all = resultsOf(assignment.id);
  const delivered = all.filter((r) => r.outcome === 'DELIVERED').length;
  const returned = all.filter((r) => r.outcome === 'RETURNED').length;
  const unresolved = all.length - delivered - returned;
  const latest = all.map((r) => r.occurredAt).sort().pop();
  const returnedAt = e.returnedAt ?? (latest > now ? latest : now);
  if (returnedAt < assignment.assignedAt || returnedAt < latest) fail(400, 'returnedAt cannot precede the assignment or any reported result');
  touch(Object.assign(assignment, { deliveredCount: delivered, returnedCount: returned, unresolvedCount: unresolved, returnedAt }));
  const { record } = calculate(assignment.id, user);
  evaluateStaffing(assignment.cycleId);
  audit({ actorId: user.id, action: 'DRIVER_ASSIGNMENT_FINALIZED', entityType: 'Assignment', entityId: assignment.id, reason: `All ${assignment.assignedCount} claimed shipments reported`, after: { delivered, returned, unresolved, returnedAt, payrollRecordId: record ? record.id : null } });
  return driverRemember(key, event, { ...response, delivered, returned, unresolved, returnedAt, payroll: record ? ownPayrollView(record) : null });
}

function listMyAssignments(user, query, history = false) {
  const driver = resolveDriver(user);
  const rows = state.assignments.filter((a) => a.driverId === driver.id && (!history || a.returnedAt)).sort((a, b) => b.assignedAt.localeCompare(a.assignedAt));
  const page = paginate(rows, query);
  page.items = page.items.map((a) => {
    const cycle = cycleOrFail(a.cycleId);
    return {
      ...driverAssignmentView(a), routeId: findRoute(a.routeId).routeId, cycle: { id: cycle.id, name: cycle.name, date: cycle.date, status: cycle.status },
      ...(history ? { results: resultsOf(a.id).map((r) => ({ shipmentId: state.shipments.find((s) => s.id === r.shipmentId).shipmentId, outcome: r.outcome, reason: r.reason, occurredAt: r.occurredAt ?? r.recordedAt, recordedAt: r.recordedAt })) } : {}),
    };
  });
  return page;
}

function myEarnings(user, query) {
  const driver = resolveDriver(user);
  const from = query.get('from') === null ? undefined : timestamp(query.get('from'), 'from');
  const to = query.get('to') === null ? undefined : timestamp(query.get('to'), 'to');
  if (from && to && from > to) fail(400, 'from must not be after to');
  const inRange = (iso) => (!from || iso >= from) && (!to || iso <= to);
  const fetched = state.payroll.filter((r) => r.driverId === driver.id && r.period === 'DAILY' && r.status !== 'DRAFT' && inRange(r.periodStart)).sort((a, b) => b.periodStart.localeCompare(a.periodStart) || a.id.localeCompare(b.id));
  const fetchedWeekly = state.weekly.filter((w) => w.driverId === driver.id && inRange(w.weekStart)).sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  const daily = fetched.slice(0, 500).map((r) => {
    const adjustments = adjustmentsOf(r.id).map((a) => ({ id: a.id, amount: a.amount, reason: a.reason, createdAt: a.createdAt }));
    const adjustmentAmount = addMoney('0', ...adjustments.map((a) => a.amount));
    return { ...ownPayrollView(r), adjustments, adjustmentAmount, netAmount: addMoney(r.totalAmount, adjustmentAmount) };
  });
  const weekly = fetchedWeekly.slice(0, 104).map((w) => ({ weekStart: w.weekStart, weekEnd: w.weekEnd, baseAmount: w.baseAmount, adjustmentAmount: w.adjustmentAmount, totalAmount: w.totalAmount, currency: w.currency, updatedAt: w.updatedAt }));
  const byCycle = new Map();
  for (const d of daily) {
    const c = byCycle.get(d.cycleId) || { cycleId: d.cycleId, currency: d.currency, records: 0, payableRoutes: 0, deliveredShipments: 0, baseAmount: '0.00', adjustmentAmount: '0.00', totalAmount: '0.00' };
    c.records += 1;
    c.payableRoutes += d.payableRoutes;
    c.deliveredShipments += d.deliveredShipments;
    c.baseAmount = addMoney(c.baseAmount, d.totalAmount);
    c.adjustmentAmount = addMoney(c.adjustmentAmount, d.adjustmentAmount);
    c.totalAmount = addMoney(c.totalAmount, d.netAmount);
    byCycle.set(d.cycleId, c);
  }
  return { driverId: driver.driverId, currency: 'EGP', truncated: fetched.length > 500 || fetchedWeekly.length > 104, daily, weekly, cycles: [...byCycle.values()] };
}

// ---------- integration credentials (demo only: keys are shown once and never accepted) ----------

function generateApiKey() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `rpk_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

const PUBLIC_CREDENTIAL_FIELDS = ['id', 'name', 'scopes', 'cycleIds', 'createdById', 'expiresAt', 'revokedAt', 'createdAt'];
const publicCredential = (c) => Object.fromEntries(PUBLIC_CREDENTIAL_FIELDS.map((k) => [k, c[k]]));

function createCredential(input, actor, preferred) {
  object(input, 'credential');
  const unknown = Object.keys(input).filter((k) => !['name', 'scopes', 'cycleIds', 'expiresAt'].includes(k));
  if (unknown.length) fail(400, `credential contains unsupported field(s): ${unknown.join(', ')}`);
  if (!Array.isArray(input.scopes) || !input.scopes.length) fail(400, `scopes must be a non-empty array of ${CREDENTIAL_SCOPES.join(', ')}`);
  if (input.scopes.some((s) => !CREDENTIAL_SCOPES.includes(s))) fail(400, `scopes must only contain ${CREDENTIAL_SCOPES.join(', ')}`);
  const cycleIds = input.cycleIds === undefined ? [] : input.cycleIds;
  if (!Array.isArray(cycleIds) || cycleIds.length > 100) fail(400, 'cycleIds must be an array of at most 100 cycle IDs');
  const expiresAt = input.expiresAt === undefined || input.expiresAt === null ? null : timestamp(input.expiresAt, 'expiresAt');
  if (expiresAt && expiresAt <= new Date().toISOString()) fail(400, 'expiresAt must be in the future');
  const data = { name: text(input.name, 'name', 100), scopes: [...new Set(input.scopes)].sort(), cycleIds: [...new Set(cycleIds.map((id) => text(id, 'cycleId')))].sort(), expiresAt };
  if (data.cycleIds.some((id) => !state.cycles.some((c) => c.id === id))) fail(400, 'Every cycleId must reference an existing cycle');
  const apiKey = generateApiKey();
  const credential = { id: preferredId(preferred, state.credentials, 'credential'), ...data, createdById: actor.id, revokedAt: null, createdAt: nowIso() };
  state.credentials.push(credential);
  audit({ actorId: actor.id, action: 'INTEGRATION_CREDENTIAL_CREATED', entityType: 'IntegrationCredential', entityId: credential.id, reason: `Integration credential ${credential.name} created`, after: { name: credential.name, scopes: credential.scopes, cycleIds: credential.cycleIds, expiresAt: credential.expiresAt } });
  return { credential: publicCredential(credential), apiKey, notice: 'Store this API key now; it cannot be retrieved again.' };
}

function revokeCredential(id, input, actor) {
  const body = input && typeof input === 'object' ? input : {};
  const reason = body.reason === undefined ? 'Integration credential revoked' : text(body.reason, 'reason', 1000);
  const credential = state.credentials.find((c) => c.id === id);
  if (!credential) fail(404, 'Integration credential not found');
  if (credential.revokedAt) fail(409, 'Integration credential is already revoked');
  credential.revokedAt = nowIso();
  audit({ actorId: actor.id, action: 'INTEGRATION_CREDENTIAL_REVOKED', entityType: 'IntegrationCredential', entityId: id, reason, before: { revokedAt: null }, after: { revokedAt: credential.revokedAt } });
  return publicCredential(credential);
}

function listCredentials(query) {
  const includeRevoked = query.get('includeRevoked') === 'true';
  const rows = state.credentials.filter((c) => includeRevoked || !c.revokedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(publicCredential);
  return paginate(rows, query);
}

// ---------- router ----------

const REPLY = Symbol('reply');
const ok = (body, status = 200) => ({ [REPLY]: true, status, body });
const listOf = (rows, query) => paginate(rows, query);
const byCycle = (rows, cycleId) => rows.filter((r) => r.cycleId === cycleId);

const READ_METHODS = ['GET', 'HEAD'];
const forbidden = (message = 'You are not permitted to perform this action') => fail(403, message);

// Mirrors middleware/auth: authorize() never admits VIEWER; authorizeRead() admits OWNER, the listed roles,
// and a VIEWER only on GET/HEAD holding one of the grants.
const authorize = (...roles) => (user) => { if (!roles.includes(user.role)) forbidden(); };
const authorizeRead = (permission, ...roles) => {
  const permissions = [].concat(permission);
  return (user, verb) => {
    if (user.role === 'OWNER' || roles.includes(user.role)) return;
    if (user.role === 'VIEWER' && READ_METHODS.includes(verb) && permissions.some((p) => user.permissions.includes(p))) return;
    forbidden();
  };
};
const authenticated = () => {};
const ownerOnly = authorize('OWNER');
const operators = authorize('OWNER', 'OPERATIONS');
const driverOnly = authorize('DRIVER');
const opsRead = authorizeRead('OPERATIONS_READ', 'OPERATIONS');
const cycleListRead = authorizeRead(['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ'], 'OPERATIONS');
const payrollRead = authorizeRead('PAYROLL_READ');
const financialRead = authorizeRead('FINANCIAL_READ');
const approver = (user) => { if (user.role !== 'OWNER' || !user.isActive) forbidden('You are not permitted to approve payroll'); };

const seesMoney = (user) => user.role === 'OWNER';
const operational = (rows, query) => stripFinancial(paginate(rows, query));

const ROUTES = [
  ['POST', '/auth/login', null, ({ body }) => login(body)],
  ['GET', '/auth/me', authenticated, ({ user }) => { const { isActive, ...me } = user; return me; }],
  ['GET', '/auth/users', ownerOnly, ({ query }) => {
    const role = query.get('role') ?? undefined;
    if (role !== undefined && !ROLES.includes(role)) fail(400, `role must be one of: ${ROLES.join(', ')}`);
    const active = query.get('isActive') ?? undefined;
    if (active !== undefined && active !== 'true' && active !== 'false') fail(400, 'isActive must be true or false');
    return state.users.filter((u) => (!role || u.role === role) && (!active || String(u.isActive) === active)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(publicUser);
  }],
  ['POST', '/auth/users', ownerOnly, ({ body, user }) => ok(createUser(body, user), 201)],
  ['PATCH', '/auth/users/:id', ownerOnly, ({ params, body, user }) => updateUser(params.id, body, user)],
  ['POST', '/auth/users/:id/deactivate', ownerOnly, ({ params, body, user }) => {
    const input = body || {};
    const unknown = Object.keys(input).filter((k) => k !== 'reason');
    if (unknown.length) fail(400, `Unsupported fields: ${unknown.join(', ')}`);
    return updateUser(params.id, { isActive: false, reason: input.reason }, user, 'USER_DEACTIVATED');
  }],
  ['GET', '/drivers', opsRead, ({ query }) => operational(state.drivers, query)],
  ['POST', '/drivers', ownerOnly, ({ body, user }) => ok(createDriver(body, user), 201)],
  ['GET', '/drivers/:id', opsRead, ({ params }) => stripFinancial(driverOrFail(params.id))],
  ['PATCH', '/drivers/:id', ownerOnly, ({ params, body, user }) => updateDriver(params.id, body, user)],
  ['DELETE', '/drivers/:id', ownerOnly, ({ params, user }) => applyDriverChange(user, params.id, { isActive: false }, 'DRIVER_DEACTIVATED', 'Driver deactivated')],
  ['POST', '/config/cycles', ownerOnly, ({ body, user }) => ok(createCycle(body, user), 201)],
  ['PATCH', '/config/cycles/:cycleId', ownerOnly, ({ params, body, user }) => updateConfig(params.cycleId, body, user)],
  ['GET', '/config/cycles/:cycleId', authorizeRead('CONFIG_READ', 'OPERATIONS'), ({ params, user }) => {
    const config = configOrFail(params.cycleId);
    return user.role === 'OWNER' || hasGrant(user, 'FINANCIAL_READ') ? configView(config) : projectConfig(config, false);
  }],
  ['GET', '/config/cycles/:cycleId/history', ownerOnly, ({ params }) => {
    const config = configOrFail(params.cycleId);
    return state.configHistory.filter((h) => h.cycleConfigId === config.id).sort((a, b) => b.changedAt.localeCompare(a.changedAt) || b.id.localeCompare(a.id)).map((h) => ({ ...h, changedBy: userRef(findUser(h.changedById)) }));
  }],
  ['GET', '/config/cycles/:cycleId/versions', ownerOnly, ({ params }) => listConfigVersions(params.cycleId)],
  ['POST', '/config/cycles/:cycleId/versions', ownerOnly, ({ params, body, user }) => ok(createConfigDraft(params.cycleId, body, user), 201)],
  ['POST', '/config/cycles/:cycleId/versions/:version/publish', ownerOnly, ({ params, body, user }) => publishConfigVersion(params.cycleId, params.version, body, user)],
  ['GET', '/cycles', cycleListRead, ({ query }) => operational(stationCycles(query).sort((a, b) => b.date.localeCompare(a.date)), query)],
  ['GET', '/cycles/:cycleId/routes', opsRead, ({ params, query }) => operational(byCycle(state.routes, params.cycleId), query)],
  ['GET', '/cycles/:cycleId/shipments', opsRead, ({ params, query }) => {
    const status = query.get('status') || undefined;
    if (status && !SHIPMENT_STATUSES.includes(status)) fail(400, 'Invalid status');
    return operational(byCycle(state.shipments, params.cycleId).filter((s) => !status || s.status === status).map(publicShipment), query);
  }],
  ['GET', '/cycles/:cycleId/assignments', opsRead, ({ params, query }) => operational(byCycle(state.assignments, params.cycleId).map((a) => ({ ...a, driver: driverRef(findDriver(a.driverId)) })), query)],
  ['POST', '/cycles/:cycleId/close', ownerOnly, ({ params, body, user }) => closeCycle(params.cycleId, body, user)],
  ['POST', '/station/induct-events', operators, ({ body, user }) => {
    const { shipmentId, routeId, cycleId, inductedAt, sourceEventId } = body || {};
    if (!shipmentId || !routeId || !cycleId || !inductedAt || !sourceEventId) fail(400, 'shipmentId, routeId, cycleId, inductedAt and sourceEventId are required');
    const r = ingestInduct({ shipmentId, routeId, cycleId, inductedAt, sourceEventId });
    return ok(ownerView(user, r), r.duplicate ? 200 : 201);
  }],
  ['POST', '/station/cycles/:cycleId/complete-induction', operators, ({ params }) => completeInduction(params.cycleId)],
  ['GET', '/station/cycles/:cycleId/progress', opsRead, ({ params }) => progress(params.cycleId)],
  ['POST', '/station/import', operators, ({ body, user }) => runImport('STATION', body, user)],
  ['POST', '/on-road/assignment-events', operators, ({ body, user }) => { const r = ingestAssignment(body); return ok(ownerView(user, r), r.rejected ? 409 : r.duplicate ? 200 : 201); }],
  ['POST', '/on-road/return-events', operators, ({ body, user }) => { const r = ingestReturn(body, user); return ok(ownerView(user, r), r.duplicate ? 200 : 201); }],
  ['POST', '/on-road/import/assignments', operators, ({ body, user }) => runImport('ASSIGNMENTS', body, user)],
  ['POST', '/on-road/import/returns', operators, ({ body, user }) => runImport('RETURNS', body, user)],
  ['POST', '/import-approvals', ownerOnly, ({ body, user }) => ok(createApproval(body, user), 201)],
  ['GET', '/import-approvals', ownerOnly, ({ query }) => listOf([...state.approvals].reverse(), query)],
  ['POST', '/import-approvals/:id/revoke', ownerOnly, ({ params, body, user }) => revokeApproval(params.id, body, user)],
  ['GET', '/audit-logs', authorizeRead('AUDIT_READ'), ({ query, user }) => {
    const result = listOf([...state.auditLogs].reverse(), query);
    return { ...result, items: result.items.map((entry) => viewAuditEntry(user, entry)) };
  }],
  ['GET', '/staffing/cycles/:cycleId/evaluate', opsRead, ({ params }) => evaluateStaffing(params.cycleId, false)],
  ['POST', '/staffing/cycles/:cycleId/evaluate', operators, ({ params }) => evaluateStaffing(params.cycleId, true)],
  ['GET', '/staffing/cycles/:cycleId/exceptions', opsRead, ({ params, query }) => listExceptions(params.cycleId, query)],
  ['POST', '/staffing/exceptions/:id/resolve', operators, ({ params, body, user }) => resolveException(params.id, user, body)],
  ['GET', '/payroll', payrollRead, ({ query }) => listPayroll(query)],
  ['GET', '/payroll/weekly', payrollRead, ({ query }) => listWeekly(query)],
  ['GET', '/payroll/cycles/:cycleId/summaries', payrollRead, ({ params, query }) => listCycleSummaries(params.cycleId, query)],
  ['POST', '/payroll/calculate', operators, ({ body, user }) => {
    const r = calculate(text((body || {}).assignmentId, 'assignmentId', 100), user);
    return ok(seesMoney(user) ? r : { created: r.created, record: payrollOperationalView(r.record) }, r.created ? 201 : 200);
  }],
  ['POST', '/payroll/roll-up-weekly', operators, ({ body, user }) => { const w = rollUpWeekly(body); return seesMoney(user) ? w : weeklyOperationalView(w); }],
  ['GET', '/payroll/:id', payrollRead, ({ params }) => payrollDetail(params.id)],
  ['POST', '/payroll/:id/submit-for-review', operators, ({ params, user }) => { const r = transition(params.id, user, TRANSITIONS['submit-for-review'](user)); return seesMoney(user) ? r : payrollOperationalView(r); }],
  ['POST', '/payroll/:id/approve', [ownerOnly, approver], ({ params, user }) => transition(params.id, user, TRANSITIONS.approve(user))],
  ['POST', '/payroll/:id/lock', [ownerOnly, approver], ({ params, user }) => transition(params.id, user, TRANSITIONS.lock(user))],
  ['POST', '/payroll/:id/adjustments', ownerOnly, ({ params, body, user }) => addAdjustment(params.id, body, user)],
  ['GET', '/reports/cycles/:cycleId/operational', opsRead, ({ params }) => stripFinancial(operationalReport(params.cycleId))],
  ['GET', '/reports/cycles/:cycleId/financial', financialRead, ({ params }) => financialReport(params.cycleId)],
  ['GET', '/reports/weekly', financialRead, ({ query }) => weeklyReport(query)],
  ['GET', '/reports/scope/operational', opsRead, ({ query }) => operationalScope(query)],
  ['GET', '/reports/scope/financial', financialRead, ({ query }) => financialScope(query)],
  ['POST', '/assignments/route-authorizations', operators, ({ body, user }) => ok(ownerView(user, createRouteAuthorization(body, user)), 201)],
  ['GET', '/assignments/route-authorizations', opsRead, ({ query, user }) => ownerView(user, listRouteAuthorizations(query))],
  ['POST', '/assignments/route-authorizations/:id/revoke', operators, ({ params, body, user }) => ownerView(user, revokeRouteAuthorization(params.id, body, user))],
  ['GET', '/driver/routes', driverOnly, ({ user }) => listMyRoutes(user)],
  ['GET', '/driver/routes/:authorizationId/shipments', driverOnly, ({ params, query, user }) => listAvailableShipments(user, params.authorizationId, query)],
  ['POST', '/driver/claims', driverOnly, ({ body, user }) => { const r = claimShipments(user, body); return ok(r, r.duplicate ? 200 : 201); }],
  ['GET', '/driver/assignments', driverOnly, ({ query, user }) => listMyAssignments(user, query)],
  ['POST', '/driver/assignments/:id/results', driverOnly, ({ params, body, user }) => { const r = submitResults(user, params.id, body); return ok(r, r.duplicate ? 200 : 201); }],
  ['GET', '/driver/history', driverOnly, ({ query, user }) => listMyAssignments(user, query, true)],
  ['GET', '/driver/earnings', driverOnly, ({ query, user }) => myEarnings(user, query)],
  ['POST', '/integrations/credentials', ownerOnly, ({ body, user }) => ok(createCredential(body, user), 201)],
  ['GET', '/integrations/credentials', ownerOnly, ({ query }) => listCredentials(query)],
  ['POST', '/integrations/credentials/:id/revoke', ownerOnly, ({ params, body, user }) => revokeCredential(params.id, body, user)],
].map(([method, pattern, guard, run]) => ({ method, parts: pattern.split('/').slice(1), guards: guard === null ? null : [].concat(guard), run }));

function match(method, pathname) {
  const segments = pathname.split('/').slice(1).map((s) => decodeURIComponent(s));
  for (const route of ROUTES) {
    if (route.parts.length !== segments.length || route.method !== method) continue;
    const params = {};
    const hit = route.parts.every((p, i) => (p.startsWith(':') ? ((params[p.slice(1)] = segments[i]), true) : p === segments[i]));
    if (hit) return { route, params };
  }
  return {};
}

function canSignIn(user) {
  if (!user.isActive || !ROLES.includes(user.role)) return false;
  if (user.role === 'DRIVER') return Boolean(user.driverId && findDriver(user.driverId)?.isActive);
  return true;
}

function login(body) {
  const { email, password: secret } = body || {};
  if (typeof email !== 'string' || typeof secret !== 'string') fail(400, 'email and password are required');
  const user = state.users.find((u) => u.email === email.normalize('NFC').trim().toLowerCase());
  if (!user || user.password !== secret || !canSignIn(user)) fail(401, 'Invalid credentials');
  return { token: `demo.${user.id}.${user.tokenVersion ?? 0}`, user: publicUser(user) };
}

const requestUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, isActive: u.isActive, canApprovePayroll: false, driverId: u.driverId ?? null, permissions: u.role === 'VIEWER' ? [...u.permissions] : [] });

// No token means the demo Owner, so the app can browse before signing in.
function userFromToken(token) {
  if (!token) return requestUser(findUser(DEMO_IDS.users.owner));
  const m = /^demo\.(.+)\.(\d+)$/.exec(token);
  if (!m) fail(401, 'Invalid or expired token');
  const user = findUser(m[1]);
  if (!user || !user.isActive) fail(401, 'Account is inactive or no longer exists');
  if (String(user.tokenVersion ?? 0) !== m[2]) fail(401, 'Invalid or expired token');
  if (!ROLES.includes(user.role)) fail(401, 'Account role is no longer supported');
  if (user.role === 'DRIVER' && !findDriver(user.driverId)?.isActive) fail(401, 'Driver account is not linked to an active driver');
  return requestUser(user);
}

function snapshotState() {
  return { ...clone({ ...state, idempotency: undefined }), idempotency: new Map(state.idempotency) };
}

export async function handleDemoRequest({ method = 'GET', path, body, token = '' } = {}) {
  if (!state) resetDemo();
  const [pathname, search = ''] = String(path).split('?');
  const query = new URLSearchParams(search);
  const verb = String(method).toUpperCase();
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const input = isForm ? body : clone(body);
  const before = snapshotState();
  try {
    const { route, params } = match(verb, pathname);
    if (!route) fail(404, 'Not found');
    const user = route.guards === null ? null : userFromToken(token);
    if (user) for (const guard of route.guards) guard(user, verb);
    const result = await route.run({ params, query, body: input, user });
    const reply = result?.[REPLY] ? result : ok(result);
    return { status: reply.status, body: clone(reply.body) ?? null };
  } catch (err) {
    if (!(err instanceof DemoError)) throw err;
    // Failed demo mutations leave no partial state behind, like a rolled-back transaction.
    // Import rejections keep their audit rows, as the live API writes them outside the event transactions.
    if (!(err.status === 422 && err.extra.applied === 0 && pathname.includes('import'))) state = before;
    return { status: err.status, body: { error: err.message, ...clone(err.extra) } };
  }
}

// ---------- seed: DAI4 sample week (labelled demo data) ----------

const REASONS = { RETURNED: ['Customer unavailable', 'Customer refused delivery', 'Address not found', 'Customer requested reschedule'], UNRESOLVED: ['Package not scanned at return; under investigation'] };

function at(iso, fn) {
  fixedNow = new Date(iso).toISOString();
  try {
    return fn();
  } finally {
    fixedNow = null;
  }
}

const shipmentNo = (day, n) => `SHP-${day}-${String(n).padStart(4, '0')}`;

function seedCycle(actor, { id, day, date, budgets, routes }) {
  at(`${date}T05:30:00+02:00`, () => createCycle({
    name: `DAI4 ${date}`, date, stationCode: 'DAI4', reason: 'Standard DAI4 daily configuration',
    operational: { regularDriversPerRoute: 1, minShipmentsPerDriver: 20, maxShipmentsPerDriver: 80, maxRescueDrivers: 2, maxTotalCapacity: null, multiDriverPerRoute: false },
    financial: { fixedWagePerRegularRoute: '250.00', incentivePerDeliveredShipment: '10.00', fixedRescueWage: '150.00', rescueDeliveryIncentive: '5.00', weeklyBudget: budgets.weekly, cycleBudget: budgets.cycle, currency: 'EGP' },
  }, actor, id));
  let n = 0;
  const byRoute = {};
  routes.forEach(([routeId, count], r) => {
    byRoute[routeId] = [];
    for (let i = 0; i < count; i++) {
      n += 1;
      const shipmentId = shipmentNo(day, n);
      const minute = String((i * 7 + r * 3) % 60).padStart(2, '0');
      at(`${date}T06:${minute}:00+02:00`, () => ingestInduct({ shipmentId, routeId, cycleId: id, inductedAt: `${date}T06:${minute}:00+02:00`, sourceEventId: `station-induct-${shipmentId}` }));
      byRoute[routeId].push(shipmentId);
    }
  });
  return byRoute;
}

// Volume-staffed sample cycles (December, outside the Nov 23-29 demo payroll week).
function seedVolumeCycle(actor, { id, station, date, prefix, inductions }) {
  at(`${date}T05:30:00+02:00`, () => createCycle({
    name: `${station} ${date}`, date, stationCode: station, reason: `${station} volume-staffed daily configuration`,
    operational: { staffingMode: 'VOLUME', maxShipmentsPerDriver: 70, rescueDriversPerRegularDrivers: 4, multiDriverPerRoute: true, regularDriversPerRoute: 1, minShipmentsPerDriver: 0, maxRescueDrivers: 0 },
    financial: { fixedWagePerRegularRoute: '800.00', incentivePerDeliveredShipment: '8.00', fixedRescueWage: '400.00', rescueDeliveryIncentive: '4.00', currency: 'EGP' },
  }, actor, id));
  let n = 0;
  const byRoute = {};
  for (const [routeId, count, inductedAt] of inductions) {
    byRoute[routeId] ??= [];
    for (let i = 0; i < count; i++) {
      n += 1;
      const shipmentId = `SHP-${prefix}-${String(n).padStart(4, '0')}`;
      at(inductedAt, () => ingestInduct({ shipmentId, routeId, cycleId: id, inductedAt, sourceEventId: `station-induct-${shipmentId}` }));
      byRoute[routeId].push(shipmentId);
    }
  }
  return byRoute;
}

function seedAssignment(cycleId, date, { driverId, routeId, type = 'REGULAR', shipments, time }) {
  const assignmentId = `ASG-${date.slice(5).replace('-', '')}-${routeId.replace('-', '')}-${driverId.replace('-', '')}`;
  const assignedAt = `${date}T${time}:00+02:00`;
  at(assignedAt, () => ingestAssignment({ cycleId, routeId, driverId, assignmentId, assignedShipmentIds: shipments, assignedAt, type, sourceEventId: `onroad-assign-${assignmentId}` }));
  return { assignmentId, driverId, shipments };
}

function seedReturn(cycleId, date, actor, { assignmentId, driverId, shipments }, { returned = 0, unresolved = 0, time }) {
  const returnedAt = `${date}T${time}:00+02:00`;
  const results = shipments.map((shipmentId, i) => {
    const fromEnd = shipments.length - i;
    if (fromEnd <= unresolved) return { shipmentId, outcome: 'UNRESOLVED', reason: REASONS.UNRESOLVED[0] };
    if (fromEnd <= unresolved + returned) return { shipmentId, outcome: 'RETURNED', reason: REASONS.RETURNED[fromEnd % REASONS.RETURNED.length] };
    return { shipmentId, outcome: 'DELIVERED' };
  });
  at(returnedAt, () => ingestReturn({ cycleId, driverId, assignmentId, assignedCount: shipments.length, returnedAt, sourceEventId: `onroad-return-${assignmentId}`, results }, actor));
  return `demo-pay-${assignmentId}`;
}

function resolveStale(cycleId, actor, iso) {
  at(iso, () => {
    for (const stale of evaluateStaffing(cycleId).exceptions.noLongerDetected) {
      resolveException(stale.id, actor, { status: 'RESOLVED', reason: 'Route staffed by a later self-assignment' });
    }
  });
}

function seed() {
  const users = [
    [DEMO_IDS.users.owner, demoUser.email, demoUser.name, 'OWNER'],
    [DEMO_IDS.users.admin, 'sherif.kamal@routepay.demo', 'Sherif Kamal', 'OPERATIONS'],
    [DEMO_IDS.users.operations, 'rania.fawzy@routepay.demo', 'Rania Fawzy', 'OPERATIONS'],
    [DEMO_IDS.users.finance, 'walid.mansour@routepay.demo', 'Walid Mansour', 'VIEWER', ['FINANCIAL_READ', 'PAYROLL_READ']],
    [DEMO_IDS.users.stationManager, 'hossam.lotfy@routepay.demo', 'Hossam Lotfy', 'VIEWER', ['OPERATIONS_READ', 'PAYROLL_READ']],
    [DEMO_IDS.users.stationViewer, 'dina.ashraf@routepay.demo', 'Dina Ashraf', 'VIEWER', ['OPERATIONS_READ']],
    [DEMO_IDS.users.payrollViewer, 'nour.ali@routepay.demo', 'Nour Ali', 'VIEWER', ['PAYROLL_READ']],
    [DEMO_IDS.users.financialViewer, 'khaled.youssef@routepay.demo', 'Khaled Youssef', 'VIEWER', ['FINANCIAL_READ']],
    [DEMO_IDS.users.configViewer, 'mona.hassan@routepay.demo', 'Mona Hassan', 'VIEWER', ['CONFIG_READ']],
    [DEMO_IDS.users.auditViewer, 'amr.salah@routepay.demo', 'Amr Salah', 'VIEWER', ['AUDIT_READ']],
    [DEMO_IDS.users.driver, 'ahmed.mostafa@routepay.demo', 'Ahmed Mostafa', 'DRIVER', [], DEMO_IDS.drivers.ahmed],
    [DEMO_IDS.users.driverTarek, 'tarek.nabil@routepay.demo', 'Tarek Nabil', 'DRIVER', [], DEMO_IDS.drivers.tarek],
  ];
  for (const [id, email, name, role, permissions = [], driverId = null] of users) {
    state.users.push({ id, email, name, role, isActive: true, driverId, permissions, createdAt: '2026-11-01T08:00:00.000Z', updatedAt: '2026-11-01T08:00:00.000Z', password: DEMO_PASSWORD, tokenVersion: 0 });
  }
  const owner = findUser(DEMO_IDS.users.owner);
  const ops = findUser(DEMO_IDS.users.operations);
  const driverAhmed = findUser(DEMO_IDS.users.driver);

  const drivers = [['DRV-1001', 'Ahmed Mostafa'], ['DRV-1002', 'Mahmoud Saeed'], ['DRV-1003', 'Karim Adel'], ['DRV-1004', 'Youssef Ibrahim'], ['DRV-1005', 'Omar Fathy'], ['DRV-1006', 'Mina Girgis'], ['DRV-2001', 'Hany Samir'], ['DRV-2002', 'Tarek Nabil'], ['DRV-3001', 'Sameh Wagdy'], ['DRV-3002', 'Fady Nassar']];
  at('2026-11-02T09:00:00+02:00', () => drivers.forEach(([driverId, name]) => createDriver({ driverId, name })));
  at('2026-11-20T09:00:00+02:00', () => updateDriver(DEMO_IDS.drivers.mina, { isActive: false }));

  // 27 Nov: complete, closed cycle with locked pay and one adjustment.
  const c27 = DEMO_IDS.cycles.closed;
  const r27 = seedCycle(owner, { id: c27, day: '1127', date: '2026-11-27', budgets: { weekly: '25000.00', cycle: '4000.00' }, routes: [['R-101', 65], ['R-102', 72], ['R-103', 58]] });
  at('2026-11-27T08:00:00+02:00', () => completeInduction(c27));
  const a27 = [
    [seedAssignment(c27, '2026-11-27', { driverId: 'DRV-1001', routeId: 'R-101', shipments: r27['R-101'], time: '08:20' }), { returned: 4, time: '17:40' }],
    [seedAssignment(c27, '2026-11-27', { driverId: 'DRV-1002', routeId: 'R-102', shipments: r27['R-102'], time: '08:25' }), { returned: 5, unresolved: 1, time: '18:05' }],
    [seedAssignment(c27, '2026-11-27', { driverId: 'DRV-1003', routeId: 'R-103', shipments: r27['R-103'], time: '08:30' }), { returned: 3, time: '17:15' }],
  ];
  resolveStale(c27, ops, '2026-11-27T08:45:00+02:00');
  const p27 = a27.map(([a, r]) => seedReturn(c27, '2026-11-27', ops, a, r));
  at('2026-11-27T19:00:00+02:00', () => {
    const unresolved = state.exceptions.find((e) => e.cycleId === c27 && e.type === 'UNRESOLVED_SHIPMENTS');
    resolveException(unresolved.id, ops, { status: 'RESOLVED', reason: 'Shipment found in cage at station; returned to inventory next morning' });
  });
  at('2026-11-27T20:00:00+02:00', () => p27.forEach((id) => transition(id, ops, TRANSITIONS['submit-for-review'](ops))));
  at('2026-11-27T21:00:00+02:00', () => p27.forEach((id) => transition(id, owner, TRANSITIONS.approve(owner))));
  at('2026-11-28T07:00:00+02:00', () => p27.forEach((id) => transition(id, owner, TRANSITIONS.lock(owner))));
  at('2026-11-28T07:15:00+02:00', () => addAdjustment(DEMO_IDS.payroll.lockedAdjusted, { amount: '40.00', reason: 'Toll reimbursement for Ring Road closure detour', sourceEventId: 'adj-1127-DRV1002-toll' }, owner));
  at('2026-11-28T07:30:00+02:00', () => closeCycle(c27, { reason: 'All DAI4 27 Nov routes returned and reconciled' }, owner));

  // 28 Nov: in review, oversized route, rescue driver, one route still on road.
  const c28 = DEMO_IDS.cycles.review;
  const r28 = seedCycle(owner, { id: c28, day: '1128', date: '2026-11-28', budgets: { weekly: '25000.00', cycle: '4000.00' }, routes: [['R-101', 70], ['R-102', 64], ['R-103', 85], ['R-104', 48]] });
  at('2026-11-28T08:00:00+02:00', () => completeInduction(c28));
  const a101 = seedAssignment(c28, '2026-11-28', { driverId: 'DRV-1001', routeId: 'R-101', shipments: r28['R-101'], time: '08:15' });
  const a102 = seedAssignment(c28, '2026-11-28', { driverId: 'DRV-1004', routeId: 'R-102', shipments: r28['R-102'], time: '08:20' });
  const a103 = seedAssignment(c28, '2026-11-28', { driverId: 'DRV-1002', routeId: 'R-103', shipments: r28['R-103'].slice(0, 75), time: '08:25' });
  const rescue = seedAssignment(c28, '2026-11-28', { driverId: 'DRV-2001', routeId: 'R-103', type: 'RESCUE', shipments: r28['R-103'].slice(75), time: '12:30' });
  seedAssignment(c28, '2026-11-28', { driverId: 'DRV-1003', routeId: 'R-104', shipments: r28['R-104'], time: '08:35' });
  resolveStale(c28, ops, '2026-11-28T12:45:00+02:00');
  seedReturn(c28, '2026-11-28', ops, a101, { returned: 10, time: '17:30' });
  seedReturn(c28, '2026-11-28', ops, a102, { returned: 5, unresolved: 1, time: '18:10' });
  seedReturn(c28, '2026-11-28', ops, a103, { returned: 5, time: '18:40' });
  seedReturn(c28, '2026-11-28', ops, rescue, { returned: 1, time: '16:50' });
  at('2026-11-28T20:00:00+02:00', () => {
    transition(DEMO_IDS.payroll.approved, ops, TRANSITIONS['submit-for-review'](ops));
    transition(DEMO_IDS.payroll.underReview, ops, TRANSITIONS['submit-for-review'](ops));
  });
  at('2026-11-28T21:00:00+02:00', () => transition(DEMO_IDS.payroll.approved, owner, TRANSITIONS.approve(owner)));

  // 29 Nov: open cycle, inducting, no assignments yet (config still editable).
  seedCycle(owner, { id: DEMO_IDS.cycles.active, day: '1129', date: '2026-11-29', budgets: { weekly: '25000.00', cycle: '3000.00' }, routes: [['R-101', 42], ['R-102', 38]] });
  at('2026-11-29T07:30:00+02:00', () => createConfigDraft(DEMO_IDS.cycles.active, { changes: { maxShipmentsPerDriver: 90 }, reason: 'Proposed higher per-driver cap for peak week' }, owner, DEMO_IDS.configVersions.activeDraft));

  // 30 Nov: driver self-service cycle; Ahmed has claimed part of R-201 and reported some results.
  const c30 = DEMO_IDS.cycles.claims;
  const r30 = seedCycle(owner, { id: c30, day: '1130', date: '2026-11-30', budgets: { weekly: '25000.00', cycle: '3000.00' }, routes: [['R-201', 30], ['R-202', 26]] });
  at('2026-11-30T07:30:00+02:00', () => {
    createRouteAuthorization({ cycleId: c30, routeId: 'R-201', driverId: 'DRV-1001' }, ops, DEMO_IDS.routeAuthorizations.ahmedR201);
    createRouteAuthorization({ cycleId: c30, routeId: 'R-201', driverId: 'DRV-2002', type: 'RESCUE' }, ops, DEMO_IDS.routeAuthorizations.tarekRevoked);
    revokeRouteAuthorization(DEMO_IDS.routeAuthorizations.tarekRevoked, { reason: 'Rescue not needed; Tarek moved to R-202' }, ops);
    createRouteAuthorization({ cycleId: c30, routeId: 'R-202', driverId: 'DRV-2002' }, ops, DEMO_IDS.routeAuthorizations.tarekR202);
  });
  const claimedIds = r30['R-201'].slice(0, 12);
  at('2026-11-30T08:30:00+02:00', () => claimShipments(driverAhmed, { routeAuthorizationId: DEMO_IDS.routeAuthorizations.ahmedR201, shipmentIds: claimedIds, sourceEventId: 'driver-claim-1130-R201-1' }, DEMO_IDS.assignments.claimed));
  at('2026-11-30T12:00:00+02:00', () => submitResults(driverAhmed, DEMO_IDS.assignments.claimed, {
    sourceEventId: 'driver-results-1130-R201-1',
    results: claimedIds.slice(0, 5).map((shipmentId, i) => (i === 4 ? { shipmentId, outcome: 'RETURNED', reason: REASONS.RETURNED[0] } : { shipmentId, outcome: 'DELIVERED' })),
  }));

  seedVolumeFixtures(owner, ops);

  const week = Date.now() + 7 * 24 * 3600 * 1000;
  const expiresAt = new Date(week).toISOString();
  at('2026-11-25T10:00:00+02:00', () => {
    const old = createApproval({ kind: 'STATION', expiresAt, reason: 'Station feed outage backfill (superseded)' }, owner, DEMO_IDS.importApprovals.revoked);
    revokeApproval(old.id, { reason: 'Feed restored; approval no longer needed' }, owner);
  });
  at('2026-11-29T07:00:00+02:00', () => {
    createApproval({ kind: 'STATION', expiresAt, reason: 'Manual induct upload while scanner sync is offline' }, owner, DEMO_IDS.importApprovals.station);
    createApproval({ kind: 'ASSIGNMENTS', expiresAt, reason: 'On-Road app export fallback for DAI4' }, owner, DEMO_IDS.importApprovals.assignments);
    createApproval({ kind: 'RETURNS', expiresAt, reason: 'End-of-day return sheet upload for DAI4' }, owner, DEMO_IDS.importApprovals.returns);
  });
  at('2026-11-26T09:00:00+02:00', () => {
    createCredential({ name: 'On-Road pilot feed (retired)', scopes: ['ON_ROAD_ASSIGN', 'ON_ROAD_RETURN'] }, owner, DEMO_IDS.integrationCredentials.revoked);
    revokeCredential(DEMO_IDS.integrationCredentials.revoked, { reason: 'Pilot ended; feed moved to driver self-service' }, owner);
  });
  at('2026-11-29T06:00:00+02:00', () => createCredential({ name: 'DAI4 induct scanner', scopes: ['STATION_INDUCT'] }, owner, DEMO_IDS.integrationCredentials.station));
}

function seedVolumeFixtures(owner, ops) {
  // DAI4 13 Dec: 267 shipments -> ceil(267/70)=4 regular + ceil(4/4)=1 rescue, fully staffed and paid.
  const c13 = DEMO_IDS.cycles.volume;
  const day13 = '2026-12-13';
  const r13 = seedVolumeCycle(owner, { id: c13, station: 'DAI4', date: day13, prefix: 'D4-1213', inductions: [['R-301', 140, `${day13}T06:10:00+02:00`], ['R-302', 70, `${day13}T06:20:00+02:00`], ['R-303', 57, `${day13}T06:30:00+02:00`]] });
  at(`${day13}T07:30:00+02:00`, () => completeInduction(c13));
  const v13 = [
    [seedAssignment(c13, day13, { driverId: 'DRV-1005', routeId: 'R-301', shipments: r13['R-301'].slice(0, 70), time: '08:00' }), { returned: 4, time: '17:00' }],
    [seedAssignment(c13, day13, { driverId: 'DRV-1004', routeId: 'R-301', shipments: r13['R-301'].slice(70), time: '08:05' }), { returned: 2, unresolved: 1, time: '17:20' }],
    [seedAssignment(c13, day13, { driverId: 'DRV-1003', routeId: 'R-302', shipments: r13['R-302'].slice(0, 65), time: '08:10' }), { returned: 3, time: '17:30' }],
    [seedAssignment(c13, day13, { driverId: 'DRV-2001', routeId: 'R-302', type: 'RESCUE', shipments: r13['R-302'].slice(65), time: '12:00' }), { time: '15:00' }],
    [seedAssignment(c13, day13, { driverId: 'DRV-1002', routeId: 'R-303', shipments: r13['R-303'], time: '08:15' }), { returned: 1, time: '16:45' }],
  ];
  const p13 = v13.map(([a, r]) => seedReturn(c13, day13, ops, a, r));
  at(`${day13}T19:00:00+02:00`, () => p13.forEach((id) => transition(id, ops, TRANSITIONS['submit-for-review'](ops))));
  at(`${day13}T20:00:00+02:00`, () => transition(p13[0], owner, TRANSITIONS.approve(owner)));
  at(`${day13}T20:15:00+02:00`, () => addAdjustment(p13[0], { amount: '35.50', reason: 'Fuel top-up for Nasr City detour', sourceEventId: 'adj-1213-DRV1005-fuel' }, owner));

  // DAI3 13 Dec: 80 shipments -> 2 regular + 1 rescue required; only R-401 staffed.
  const d13 = DEMO_IDS.cycles.dai3Volume;
  const s13 = seedVolumeCycle(owner, { id: d13, station: 'DAI3', date: day13, prefix: 'D3-1213', inductions: [['R-401', 60, `${day13}T06:15:00+02:00`], ['R-402', 20, `${day13}T06:25:00+02:00`]] });
  at(`${day13}T07:30:00+02:00`, () => completeInduction(d13));
  const sameh = seedAssignment(d13, day13, { driverId: 'DRV-3001', routeId: 'R-401', shipments: s13['R-401'], time: '08:20' });
  seedReturn(d13, day13, ops, sameh, { returned: 2, time: '17:10' });

  // DAI3 19 Dec: induction runs past Cairo midnight, so requirements are summed per induction day (no pay yet).
  const d19 = DEMO_IDS.cycles.dai3Overnight;
  seedVolumeCycle(owner, { id: d19, station: 'DAI3', date: '2026-12-19', prefix: 'D3-1219', inductions: [['R-401', 35, '2026-12-19T06:30:00+02:00'], ['R-401', 3, '2026-12-19T23:50:00+02:00'], ['R-402', 2, '2026-12-20T00:20:00+02:00']] });
  at('2026-12-20T00:30:00+02:00', () => completeInduction(d19));

  // DAI4 20 Dec: open volume cycle, inducted only.
  seedVolumeCycle(owner, { id: DEMO_IDS.cycles.volumeOpen, station: 'DAI4', date: '2026-12-20', prefix: 'D4-1220', inductions: [['R-301', 75, '2026-12-20T06:40:00+02:00']] });
}

export function resetDemo() {
  state = { seq: 0, users: [], drivers: [], cycles: [], configs: [], configHistory: [], routes: [], shipments: [], assignments: [], deliveryResults: [], payroll: [], adjustments: [], weekly: [], exceptions: [], auditLogs: [], approvals: [], configVersions: [], routeAuthorizations: [], credentials: [], idempotency: new Map() };
  seed();
}
