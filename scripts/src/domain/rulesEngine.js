const { Prisma } = require('@prisma/client');
const staffing = require('./staffingRequirements');

const { Decimal } = Prisma;

const CURRENCY = 'EGP';
const RECORD_DIGITS = 12;
const WEEKLY_DIGITS = 14;
const SUMMARY_DIGITS = 14;

const OPERATIONAL_FIELDS = [
  'regularDriversPerRoute',
  'minShipmentsPerDriver',
  'maxShipmentsPerDriver',
  'maxRescueDrivers',
  'maxTotalCapacity',
  'multiDriverPerRoute',
  'shipmentTargetPerRoute',
  'maxDriversPerRoute',
  'routeShipmentCapacity',
  'maxConcurrentRoutesPerDriver',
  'staffingMode',
  'rescueDriversPerRegularDrivers',
];
const FINANCIAL_FIELDS = [
  'fixedWagePerRegularRoute',
  'incentivePerDeliveredShipment',
  'fixedRescueWage',
  'rescueDeliveryIncentive',
  'weeklyBudget',
  'cycleBudget',
  'currency',
];
const CONFIG_FIELDS = [...OPERATIONAL_FIELDS, ...FINANCIAL_FIELDS];
const MONEY_DIGITS = {
  fixedWagePerRegularRoute: RECORD_DIGITS,
  incentivePerDeliveredShipment: RECORD_DIGITS,
  fixedRescueWage: RECORD_DIGITS,
  rescueDeliveryIncentive: RECORD_DIGITS,
  weeklyBudget: WEEKLY_DIGITS,
  cycleBudget: WEEKLY_DIGITS,
};
const MONEY_FIELDS = new Set(Object.keys(MONEY_DIGITS));
const OPTIONAL_FIELDS = new Set([
  'maxTotalCapacity',
  'rescueDeliveryIncentive',
  'weeklyBudget',
  'cycleBudget',
  'shipmentTargetPerRoute',
  'maxDriversPerRoute',
  'routeShipmentCapacity',
  'maxConcurrentRoutesPerDriver',
]);
const CONFIG_DEFAULTS = {
  maxTotalCapacity: null,
  multiDriverPerRoute: false,
  rescueDeliveryIncentive: null,
  weeklyBudget: null,
  cycleBudget: null,
  currency: CURRENCY,
  shipmentTargetPerRoute: null,
  maxDriversPerRoute: null,
  routeShipmentCapacity: null,
  maxConcurrentRoutesPerDriver: null,
  staffingMode: 'FIXED',
  rescueDriversPerRegularDrivers: staffing.DEFAULT_RESCUE_RATIO,
};
// VOLUME derives headcount from shipments, so the per-route and rescue-pool
// inputs FIXED requires are optional there.
const VOLUME_DEFAULTS = { regularDriversPerRoute: 1, maxRescueDrivers: 0, maxShipmentsPerDriver: 70 };
const STATION_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
const UNASSIGNED_STATION = 'UNASSIGNED';
const CYCLE_FIELDS = ['name', 'date', 'stationCode'];
const CONFIG_VIEW_META_FIELDS = ['id', 'cycleId', 'version', 'effectiveFrom', 'createdAt', 'updatedAt'];
const MAX_INT = 2147483647;

const SNAPSHOT_RATE_FIELDS = ['fixedWagePerRegularRoute', 'incentivePerDeliveredShipment', 'fixedRescueWage'];
const FINAL_OUTCOMES = ['DELIVERED', 'RETURNED', 'UNRESOLVED'];
const PAYROLL_STATUSES = ['DRAFT', 'CALCULATED', 'UNDER_REVIEW', 'APPROVED', 'LOCKED'];

function domainError(status, message) {
  return Object.assign(new Error(message), { status });
}

// ---------------------------------------------------------------------------
// Money: exact base-10 via Prisma.Decimal, always at most 2 fractional digits.
// ---------------------------------------------------------------------------

const MONEY_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;

function decimal(value, name = 'amount', status = 400) {
  if (Decimal.isDecimal(value)) {
    if (!value.isFinite() || value.decimalPlaces() > 2) throw domainError(status, `${name} must be a decimal with at most two fractional digits`);
    return value;
  }
  const raw = typeof value === 'string' ? value.trim() : (typeof value === 'number' || (value && typeof value === 'object')) ? String(value) : '';
  if (!MONEY_PATTERN.test(raw)) throw domainError(status, `${name} must be a decimal with at most two fractional digits`);
  return new Decimal(raw);
}

function toMoney(value, name) {
  return decimal(value, name).toFixed(2);
}

function sumMoney(...values) {
  return values.reduce((sum, v) => sum.plus(decimal(v)), new Decimal(0)).toFixed(2);
}

function subtractMoney(a, b) {
  return decimal(a).minus(decimal(b)).toFixed(2);
}

function multiplyMoney(amount, count) {
  if (!Number.isSafeInteger(count) || count < 0) throw domainError(400, 'Money multiplier must be a non-negative integer');
  return decimal(amount).times(count).toFixed(2);
}

function compareMoney(a, b) {
  return decimal(a).comparedTo(decimal(b));
}

function isZeroMoney(value) {
  return decimal(value).isZero();
}

// Mirrors Decimal(p,2) column limits so an oversized amount is a 422 business
// error instead of a failed DB write.
function assertFits(amount, name, digits) {
  const cents = decimal(amount, name, 422).times(100).abs();
  if (cents.gte(new Decimal(10).pow(digits))) {
    throw domainError(422, `${name} ${amount} exceeds the maximum storable amount for Decimal(${digits},2)`);
  }
  return decimal(amount).toFixed(2);
}

// ---------------------------------------------------------------------------
// Configuration rules
// ---------------------------------------------------------------------------

function intField(value, field, min) {
  if (!Number.isSafeInteger(value) || value < min || value > MAX_INT) {
    throw domainError(400, `${field} must be an integer between ${min} and ${MAX_INT}`);
  }
  return value;
}

function moneyField(value, field) {
  if (value === undefined || value === null || !['string', 'number'].includes(typeof value)) throw domainError(400, `${field} is required`);
  let amount;
  try {
    amount = decimal(value, field);
  } catch {
    throw domainError(400, `${field} must have at most two decimal places`);
  }
  if (amount.isNegative() && !amount.isZero()) throw domainError(400, `${field} is outside its allowed decimal range`);
  if (amount.times(100).gte(new Decimal(10).pow(MONEY_DIGITS[field]))) throw domainError(400, `${field} is outside its allowed decimal range`);
  return amount.toFixed(2);
}

function normalizeField(field, value) {
  if (OPTIONAL_FIELDS.has(field) && value === null) return null;
  switch (field) {
    case 'regularDriversPerRoute':
    case 'maxShipmentsPerDriver':
    case 'maxTotalCapacity':
    case 'shipmentTargetPerRoute':
    case 'maxDriversPerRoute':
    case 'routeShipmentCapacity':
    case 'maxConcurrentRoutesPerDriver':
    case 'rescueDriversPerRegularDrivers':
      return intField(value, field, 1);
    case 'staffingMode':
      if (!staffing.STAFFING_MODES.includes(value)) throw domainError(400, `staffingMode must be one of ${staffing.STAFFING_MODES.join(', ')}`);
      return value;
    case 'minShipmentsPerDriver':
    case 'maxRescueDrivers':
      return intField(value, field, 0);
    case 'multiDriverPerRoute':
      if (typeof value !== 'boolean') throw domainError(400, `${field} must be a boolean`);
      return value;
    case 'currency': {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 3) {
        throw domainError(400, `${field} must be a non-empty string of at most 3 characters`);
      }
      const currency = value.trim().toUpperCase();
      if (currency !== CURRENCY) throw domainError(400, `currency must be ${CURRENCY}`);
      return currency;
    }
    default:
      if (MONEY_FIELDS.has(field)) return moneyField(value, field);
      throw domainError(400, `Unsupported config field: ${field}`);
  }
}

function canonicalStored(field, value) {
  if (value === null || value === undefined) return null;
  if (MONEY_FIELDS.has(field)) return toMoney(value, field);
  return value;
}

function canonicalConfig(config) {
  const out = {};
  for (const field of CONFIG_FIELDS) out[field] = canonicalStored(field, config[field] ?? CONFIG_DEFAULTS[field] ?? null);
  return out;
}

function normalizeStationCode(value, name = 'stationCode') {
  if (typeof value !== 'string') throw domainError(400, `${name} must be a string`);
  const code = value.trim().toUpperCase();
  if (!STATION_CODE_PATTERN.test(code)) throw domainError(400, `${name} must be 1-32 characters of A-Z, 0-9, '_' or '-', starting with a letter or digit`);
  return code;
}

// null in VOLUME without an explicit routeShipmentCapacity: such routes grow by adding drivers.
function routeCapacityOf(config) {
  return staffing.routeCapacity(config);
}

function driverCapacity(config, routeCount, inductedShipments = 0) {
  const c = staffing.cycleCapacity(config, { routeCount, inductedShipments });
  return { capacity: c.capacity, source: c.source, required: c.requiredRegularDrivers, requiredRescue: c.requiredRescueDrivers, staffingMode: c.staffingMode };
}

// VOLUME caps what one driver carries across the whole cycle; FIXED keeps its
// historical per-assignment checks, so legacy flows behave as before.
function assertDriverShipmentLimit(config, { currentCount, addedCount }) {
  if (staffing.modeOf(config) !== 'VOLUME' || !Number.isSafeInteger(config.maxShipmentsPerDriver)) return;
  const total = currentCount + addedCount;
  if (total > config.maxShipmentsPerDriver) {
    throw Object.assign(domainError(409, `Driver would carry ${total} shipments in this cycle, exceeding maxShipmentsPerDriver ${config.maxShipmentsPerDriver}`), {
      details: [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: config.maxShipmentsPerDriver, current: currentCount, requested: addedCount }],
    });
  }
}

// routeCount is only known once routes exist; before that the floor is a
// single route's regular drivers plus the rescue allowance.
function validateConfigConsistency(config, routeCount = 0) {
  if (config.minShipmentsPerDriver > config.maxShipmentsPerDriver) {
    throw domainError(400, 'minShipmentsPerDriver cannot exceed maxShipmentsPerDriver');
  }
  if (!config.multiDriverPerRoute && config.regularDriversPerRoute !== 1) {
    throw domainError(400, 'regularDriversPerRoute must be 1 when multiDriverPerRoute is false (strict one-driver-per-route)');
  }
  const volume = staffing.modeOf(config) === 'VOLUME';
  if (volume && !config.multiDriverPerRoute) {
    throw domainError(400, 'staffingMode VOLUME requires multiDriverPerRoute true');
  }
  // VOLUME requirements depend on inducted shipments, so a cap below them is
  // reported by the staffing engine instead of being rejected here.
  if (!volume && config.maxTotalCapacity !== null && config.maxTotalCapacity !== undefined) {
    const floorRoutes = Math.max(routeCount, 1);
    const floor = floorRoutes * config.regularDriversPerRoute + config.maxRescueDrivers;
    if (config.maxTotalCapacity < floor) {
      throw domainError(400, `maxTotalCapacity (${config.maxTotalCapacity}) cannot be less than required regular drivers (${floorRoutes} route(s) x ${config.regularDriversPerRoute}) plus maxRescueDrivers (${config.maxRescueDrivers}) = ${floor}`);
    }
  }
  if (config.maxDriversPerRoute != null && config.maxDriversPerRoute < config.regularDriversPerRoute) {
    throw domainError(400, `maxDriversPerRoute (${config.maxDriversPerRoute}) cannot be less than regularDriversPerRoute (${config.regularDriversPerRoute})`);
  }
  if (config.shipmentTargetPerRoute != null && routeCapacityOf(config) !== null && config.shipmentTargetPerRoute > routeCapacityOf(config)) {
    throw domainError(400, `shipmentTargetPerRoute (${config.shipmentTargetPerRoute}) cannot exceed route shipment capacity (${routeCapacityOf(config)})`);
  }
  if (config.weeklyBudget != null && config.cycleBudget != null && compareMoney(config.cycleBudget, config.weeklyBudget) > 0) {
    throw domainError(400, 'cycleBudget cannot exceed weeklyBudget');
  }
  if (config.currency !== CURRENCY) throw domainError(400, `currency must be ${CURRENCY}`);
  return config;
}

function buildInitialConfig(operational, financial) {
  const supplied = { ...operational, ...financial };
  const defaults = supplied.staffingMode === 'VOLUME' ? { ...CONFIG_DEFAULTS, ...VOLUME_DEFAULTS } : CONFIG_DEFAULTS;
  const config = {};
  for (const field of CONFIG_FIELDS) {
    if (supplied[field] === undefined) {
      if (!(field in defaults)) throw domainError(400, `${field} is required`);
      config[field] = defaults[field];
    } else {
      config[field] = normalizeField(field, supplied[field]);
    }
  }
  return validateConfigConsistency(config);
}

function auditString(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

// Pure diff of normalized changes (config fields plus cycle name/date)
// against the current published state.
function planConfigChange({ cycle, config }, changes) {
  const current = canonicalConfig(config);
  const configData = {};
  const cycleData = {};
  const history = [];
  for (const [field, newValue] of Object.entries(changes)) {
    if (CYCLE_FIELDS.includes(field)) {
      const previous = auditString(field === 'date' ? new Date(cycle.date) : (cycle[field] ?? (field === 'stationCode' ? UNASSIGNED_STATION : null)));
      const next = auditString(newValue);
      if (previous === next) continue;
      cycleData[field] = newValue;
      history.push({ fieldName: `cycle.${field}`, previousValue: previous, newValue: next });
    } else {
      const previous = auditString(current[field]);
      const next = auditString(newValue);
      if (previous === next) continue;
      configData[field] = newValue;
      history.push({ fieldName: field, previousValue: previous, newValue: next ?? 'null' });
    }
  }
  return {
    current,
    configData,
    cycleData,
    history,
    proposedConfig: { ...current, ...configData },
    proposedCycle: {
      name: cycleData.name ?? cycle.name,
      date: cycleData.date ?? cycle.date,
      stationCode: cycleData.stationCode ?? cycle.stationCode ?? UNASSIGNED_STATION,
    },
  };
}

function versionSnapshot({ cycle, config, baseVersion, changes }) {
  const serializedChanges = changes
    ? Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))
    : null;
  return {
    baseVersion: baseVersion ?? null,
    changes: serializedChanges,
    config: canonicalConfig(config),
    cycle: { name: cycle.name, date: new Date(cycle.date).toISOString(), stationCode: cycle.stationCode ?? UNASSIGNED_STATION },
  };
}

// Future-dated publication would need a scheduler to activate on time; drafts
// cover planning and only what is effective now can be published.
function assertPublishableAt(effectiveFrom, now) {
  if (effectiveFrom && new Date(effectiveFrom).getTime() > now.getTime()) {
    throw domainError(409, `Version is effective from ${new Date(effectiveFrom).toISOString()}; future-dated versions stay DRAFT until that time`);
  }
}

function isConfigEffective(config, now = new Date()) {
  return !config.effectiveFrom || new Date(config.effectiveFrom).getTime() <= now.getTime();
}

function assertConfigEffective(config, now = new Date()) {
  if (!isConfigEffective(config, now)) {
    throw domainError(409, `Cycle configuration version ${config.version} is not effective until ${new Date(config.effectiveFrom).toISOString()}`);
  }
}

function projectConfig(config, { includeFinancial }) {
  const fields = includeFinancial ? [...CONFIG_VIEW_META_FIELDS, ...CONFIG_FIELDS] : [...CONFIG_VIEW_META_FIELDS, ...OPERATIONAL_FIELDS];
  const out = {};
  for (const field of fields) if (config[field] !== undefined) out[field] = config[field];
  return out;
}

// The exact snapshot shape assignments have always stored; payroll reads it.
function buildAssignmentSnapshot(config) {
  const snapshot = JSON.parse(JSON.stringify(config));
  snapshot.configVersion = config.version;
  return snapshot;
}

function distinct(values) {
  return new Set(values).size;
}

// Hard pre-assignment checks. Soft capacity breaches are still reported by
// buildStaffingReport after the fact, as before.
function evaluateAssignmentPolicy({ config, routeAssignments = [], driverAssignments = [], routeId, driverId, type, now = new Date() }) {
  const violations = [];
  if (!isConfigEffective(config, now)) {
    violations.push({ code: 'CONFIG_NOT_EFFECTIVE', message: `Cycle configuration is not effective until ${new Date(config.effectiveFrom).toISOString()}` });
  }
  if (!config.multiDriverPerRoute && type === 'REGULAR' && routeAssignments.some((a) => a.type === 'REGULAR')) {
    violations.push({ code: 'SINGLE_REGULAR_DRIVER', message: 'Route requires one regular driver; additional regular assignment rejected' });
  }
  if (config.maxDriversPerRoute != null) {
    const drivers = new Set(routeAssignments.map((a) => a.driverId));
    drivers.add(driverId);
    if (drivers.size > config.maxDriversPerRoute) {
      violations.push({ code: 'ROUTE_DRIVER_LIMIT', message: `Route would have ${drivers.size} drivers, exceeding maxDriversPerRoute ${config.maxDriversPerRoute}` });
    }
  }
  if (config.maxConcurrentRoutesPerDriver != null) {
    const open = new Set(driverAssignments.filter((a) => !a.returnedAt).map((a) => a.routeId));
    open.add(routeId);
    if (open.size > config.maxConcurrentRoutesPerDriver) {
      violations.push({ code: 'DRIVER_ROUTE_LIMIT', message: `Driver would hold ${open.size} concurrent routes, exceeding maxConcurrentRoutesPerDriver ${config.maxConcurrentRoutesPerDriver}` });
    }
  }
  return { allowed: violations.length === 0, violations };
}

// ---------------------------------------------------------------------------
// Staffing report
// ---------------------------------------------------------------------------

function assertStaffingConfig(config) {
  if (!config) throw domainError(400, 'Staffing evaluation requires a cycle config');
  for (const field of ['regularDriversPerRoute', 'maxShipmentsPerDriver', 'minShipmentsPerDriver', 'maxRescueDrivers']) {
    if (!Number.isSafeInteger(config[field])) throw domainError(422, `Cycle config ${field} must be an integer`);
  }
}

// Fingerprints identify an issue, not its current magnitude, so a changing
// count updates the same OPEN row instead of spawning a new exception.
function finding(cycleId, type, code, subject, description, details, routeId = null) {
  return { fingerprint: `${cycleId}|${type}|${code}|${subject}`, cycleId, routeId, type, description, details: { code, ...details } };
}

function buildStaffingReport(cycle, config, routes, assignments) {
  assertStaffingConfig(config);
  const cycleId = cycle.id;
  const staffingMode = staffing.modeOf(config);
  const volume = staffingMode === 'VOLUME';
  const perRoute = config.regularDriversPerRoute;
  const routeCapacityIsExplicit = config.routeShipmentCapacity != null;
  const routeCapacity = routeCapacityOf(config);
  const totalInductedShipments = routes.reduce((n, r) => n + r.shipmentCount, 0);
  const { capacity: maxDriverCapacity, source: capacitySource, required: requiredRegularDrivers, requiredRescue: requiredRescueDrivers } = driverCapacity(config, routes.length, totalInductedShipments);
  // VOLUME's rescue limit is the computed ratio requirement, never the legacy pool size.
  const maxRescueDrivers = requiredRescueDrivers;
  const capacityIsExplicit = capacitySource === 'CONFIG';
  const shipmentTarget = config.shipmentTargetPerRoute ?? null;

  const routeById = new Map(routes.map((r) => [r.id, r]));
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
    const required = staffing.routeRequirement(config, route.shipmentCount);

    if (routeCapacity !== null && route.shipmentCount > routeCapacity) {
      const basis = routeCapacityIsExplicit
        ? 'configured routeShipmentCapacity'
        : `${perRoute} regular driver(s) x ${config.maxShipmentsPerDriver}`;
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'ROUTE_OVERSIZED', route.id,
        `Route ${label} has ${route.shipmentCount} shipments, exceeding its configured capacity of ${routeCapacity} (${basis})`,
        { externalRouteId: label, shipmentCount: route.shipmentCount, routeCapacity, excess: route.shipmentCount - routeCapacity }, route.id));
    }
    if (regularDrivers < required) {
      const basis = volume ? ` (${route.shipmentCount} shipments / ${config.maxShipmentsPerDriver} per driver)` : '';
      findings.push(finding(cycleId, 'UNDER_STAFFED', 'ROUTE_UNDER_STAFFED', route.id,
        `Route ${label} requires ${required} regular driver(s)${basis} but has ${regularDrivers}`,
        { externalRouteId: label, required, actual: regularDrivers, shortfall: required - regularDrivers }, route.id));
    } else if (!volume && regularDrivers > perRoute) {
      const code = config.multiDriverPerRoute ? 'ROUTE_REGULAR_EXCESS' : 'STRICT_ROUTE_MULTIPLE_DRIVERS';
      const rule = config.multiDriverPerRoute ? `configured for ${perRoute}` : 'configured as strict one-driver-per-route';
      findings.push(finding(cycleId, 'OVER_CAPACITY', code, route.id,
        `Route ${label} is ${rule} but has ${regularDrivers} regular drivers`,
        { externalRouteId: label, allowed: perRoute, actual: regularDrivers, excess: regularDrivers - perRoute }, route.id));
    }
    if (config.maxDriversPerRoute != null && totalDrivers > config.maxDriversPerRoute) {
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'ROUTE_DRIVER_LIMIT', route.id,
        `Route ${label} has ${totalDrivers} drivers, exceeding maxDriversPerRoute ${config.maxDriversPerRoute}`,
        { externalRouteId: label, allowed: config.maxDriversPerRoute, actual: totalDrivers, excess: totalDrivers - config.maxDriversPerRoute }, route.id));
    }

    return {
      id: route.id,
      routeId: label,
      shipmentCount: route.shipmentCount,
      routeCapacity,
      requiredRegularDrivers: required,
      regularDrivers,
      rescueDrivers,
      shipmentTarget,
      shipmentTargetVariance: shipmentTarget === null ? null : route.shipmentCount - shipmentTarget,
    };
  });

  for (const a of assignments) {
    const label = routeById.get(a.routeId)?.routeId ?? a.routeId;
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
        `Assignment ${a.assignmentId} on route ${label} has ${a.unresolvedCount} unresolved shipments`,
        { ...base, unresolvedCount: a.unresolvedCount }, a.routeId));
    }
  }

  const workloadByDriver = new Map();
  for (const a of assignments) {
    const w = workloadByDriver.get(a.driverId) || { driverId: a.driverId, externalDriverId: a.driver?.driverId ?? null, assignments: 0, routes: new Set(), openRoutes: new Set(), types: new Set(), assignedShipments: 0 };
    w.assignments += 1;
    w.routes.add(a.routeId);
    if (!a.returnedAt) w.openRoutes.add(a.routeId);
    w.types.add(a.type);
    w.assignedShipments += a.assignedCount;
    workloadByDriver.set(a.driverId, w);
  }
  const workloads = [...workloadByDriver.values()];
  const driverWorkloads = workloads.map((w) => ({
    driverId: w.driverId,
    externalDriverId: w.externalDriverId,
    assignments: w.assignments,
    routes: w.routes.size,
    types: [...w.types].sort(),
    assignedShipments: w.assignedShipments,
  }));
  // A single over-max assignment is already reported above; this catches
  // drivers who stay under max per assignment but exceed it in aggregate.
  for (const w of driverWorkloads) {
    if (w.assignments > 1 && w.assignedShipments > config.maxShipmentsPerDriver) {
      findings.push(finding(cycleId, 'OVER_CAPACITY', 'DRIVER_WORKLOAD_EXCEEDED', w.driverId,
        `Driver ${w.externalDriverId ?? w.driverId} carries ${w.assignedShipments} shipments across ${w.assignments} assignments, exceeding max ${config.maxShipmentsPerDriver} per driver`,
        { ...w, max: config.maxShipmentsPerDriver, excess: w.assignedShipments - config.maxShipmentsPerDriver }));
    }
  }
  if (config.maxConcurrentRoutesPerDriver != null) {
    for (const w of workloads) {
      if (w.openRoutes.size > config.maxConcurrentRoutesPerDriver) {
        findings.push(finding(cycleId, 'OVER_CAPACITY', 'DRIVER_ROUTE_LIMIT', w.driverId,
          `Driver ${w.externalDriverId ?? w.driverId} holds ${w.openRoutes.size} concurrent routes, exceeding maxConcurrentRoutesPerDriver ${config.maxConcurrentRoutesPerDriver}`,
          { driverId: w.driverId, externalDriverId: w.externalDriverId, allowed: config.maxConcurrentRoutesPerDriver, actual: w.openRoutes.size, excess: w.openRoutes.size - config.maxConcurrentRoutesPerDriver }));
      }
    }
  }

  if (totalRescueAssigned > maxRescueDrivers) {
    const firstRescueAt = new Map();
    for (const a of [...rescue].sort((x, y) => new Date(x.assignedAt) - new Date(y.assignedAt))) {
      if (!firstRescueAt.has(a.driverId)) firstRescueAt.set(a.driverId, a);
    }
    const excessDrivers = [...firstRescueAt.values()].slice(maxRescueDrivers).map((a) => ({
      driverId: a.driverId,
      externalDriverId: a.driver?.driverId ?? null,
      assignmentId: a.assignmentId,
      assignedAt: new Date(a.assignedAt).toISOString(),
    }));
    findings.push(finding(cycleId, 'RESCUE_LIMIT_EXCEEDED', 'CYCLE_RESCUE_LIMIT', 'cycle',
      `Cycle has ${totalRescueAssigned} rescue drivers, exceeding the configured max of ${maxRescueDrivers} by ${totalRescueAssigned - maxRescueDrivers}`,
      { allowed: maxRescueDrivers, actual: totalRescueAssigned, excess: totalRescueAssigned - maxRescueDrivers, excessDrivers }));
  }

  if (totalAssigned > maxDriverCapacity) {
    findings.push(finding(cycleId, 'OVER_CAPACITY', 'CYCLE_TOTAL_CAPACITY', 'cycle',
      `Cycle has ${totalAssigned} distinct drivers, exceeding max driver capacity of ${maxDriverCapacity}`,
      { allowed: maxDriverCapacity, actual: totalAssigned, excess: totalAssigned - maxDriverCapacity, capacitySource }));
  }

  // Routes can be inducted after the config was saved, so an explicit cap
  // that was valid at config time can fall below today's requirement.
  if (capacityIsExplicit && maxDriverCapacity < requiredRegularDrivers + maxRescueDrivers) {
    findings.push(finding(cycleId, 'OTHER', 'CONFIG_CAPACITY_BELOW_REQUIREMENT', 'cycle',
      `Configured maxTotalCapacity ${maxDriverCapacity} is below required regular drivers (${requiredRegularDrivers}) plus max rescue (${maxRescueDrivers})`,
      { maxTotalCapacity: maxDriverCapacity, requiredRegularDrivers, maxRescueDrivers, shortfall: requiredRegularDrivers + maxRescueDrivers - maxDriverCapacity }));
  }

  return {
    report: {
      cycleId,
      cycleStatus: cycle.status,
      configVersion: config.version ?? null,
      inductionCompletedAt: cycle.inductionCompletedAt ?? null,
      staffingMode,
      routes: routes.length,
      totalInductedShipments,
      maxShipmentsPerDriver: config.maxShipmentsPerDriver,
      rescueDriversPerRegularDrivers: staffing.rescueRatioOf(config),
      regularDriversPerRoute: perRoute,
      multiDriverPerRoute: config.multiDriverPerRoute,
      routeCapacity,
      routeCapacitySource: routeCapacityIsExplicit ? 'CONFIG' : (routeCapacity === null ? 'UNBOUNDED' : 'DERIVED'),
      shipmentTargetPerRoute: shipmentTarget,
      maxDriversPerRoute: config.maxDriversPerRoute ?? null,
      maxConcurrentRoutesPerDriver: config.maxConcurrentRoutesPerDriver ?? null,
      requiredRegularDrivers,
      requiredRescueDrivers,
      maxRescueDrivers,
      maxDriverCapacity,
      maxDriverCapacitySource: capacitySource,
      totalRegularAssigned,
      totalRescueAssigned,
      totalAssigned,
      assignmentCounts: { regular: regular.length, rescue: rescue.length, total: assignments.length },
      routeDetails,
      driverWorkloads,
    },
    findings,
  };
}

// ---------------------------------------------------------------------------
// Payroll math
// ---------------------------------------------------------------------------

// Pay is always derived from the rates captured on the assignment at
// self-assignment time, so a later config version cannot retroactively change
// what an already-assigned driver earns.
function readSnapshot(assignment) {
  const snap = assignment.configSnapshot;
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    throw domainError(422, `Assignment ${assignment.id} has no config snapshot; cannot calculate payroll`);
  }
  // Backfilled snapshots copy today's config, not the rates in force at
  // assignment time, so paying from them would silently misstate history.
  if (snap.legacySnapshot === true) {
    throw domainError(
      422,
      `Assignment ${assignment.id} has a backfilled legacy config snapshot; historical rates are unrecoverable, so payroll must be resolved manually`
    );
  }
  for (const field of SNAPSHOT_RATE_FIELDS) {
    if (snap[field] === undefined || snap[field] === null) {
      throw domainError(422, `Assignment ${assignment.id} config snapshot is missing ${field}`);
    }
  }
  if (snap.configVersion === undefined || snap.configVersion === null) {
    throw domainError(422, `Assignment ${assignment.id} config snapshot has unknown version`);
  }
  if (!snap.currency) {
    throw domainError(422, `Assignment ${assignment.id} config snapshot is missing currency`);
  }
  const rate = (field) => {
    let amount;
    try {
      amount = decimal(snap[field], field);
    } catch {
      throw domainError(422, `Assignment ${assignment.id} config snapshot ${field} is not a valid 2-decimal amount`);
    }
    if (amount.isNegative() && !amount.isZero()) throw domainError(422, `Assignment ${assignment.id} config snapshot ${field} is negative`);
    return assertFits(amount.toFixed(2), `Config snapshot ${field}`, RECORD_DIGITS);
  };
  const hasRescueIncentive = snap.rescueDeliveryIncentive !== undefined && snap.rescueDeliveryIncentive !== null;
  const rates = {
    fixedWagePerRegularRoute: rate('fixedWagePerRegularRoute'),
    incentivePerDeliveredShipment: rate('incentivePerDeliveredShipment'),
    fixedRescueWage: rate('fixedRescueWage'),
    rescueDeliveryIncentive: hasRescueIncentive ? rate('rescueDeliveryIncentive') : null,
  };
  return { configVersion: snap.configVersion, currency: snap.currency, rates };
}

function assertFinalResults(assignment) {
  const { assignedCount, deliveredCount, returnedCount, unresolvedCount, returnedAt } = assignment;
  if (!returnedAt || deliveredCount === null || returnedCount === null || unresolvedCount === null) {
    throw domainError(409, `Assignment ${assignment.id} has no final return results yet`);
  }
  if (deliveredCount + returnedCount + unresolvedCount !== assignedCount) {
    throw domainError(
      409,
      `Assignment ${assignment.id} counts do not reconcile: delivered ${deliveredCount} + returned ${returnedCount} + unresolved ${unresolvedCount} != assigned ${assignedCount}`
    );
  }

  const assignedIds = new Set(assignment.allocations.map((a) => a.shipment.shipmentId));
  if (assignedIds.size !== assignedCount) {
    throw domainError(409, `Assignment ${assignment.id} shipment allocations do not match assignedCount`);
  }
  const tally = { DELIVERED: 0, RETURNED: 0, UNRESOLVED: 0 };
  const seen = new Set();
  for (const result of assignment.deliveryResults) {
    const externalId = result.shipment.shipmentId;
    if (!assignedIds.has(externalId)) {
      throw domainError(409, `Shipment ${externalId} has a result on assignment ${assignment.id} but was not assigned to it`);
    }
    if (!FINAL_OUTCOMES.includes(result.outcome)) {
      throw domainError(409, `Shipment ${externalId} has non-final outcome ${result.outcome}`);
    }
    seen.add(externalId);
    tally[result.outcome] += 1;
  }
  const missing = [...assignedIds].filter((id) => !seen.has(id));
  if (missing.length) {
    throw domainError(409, `Assignment ${assignment.id} is missing results for ${missing.length} assigned shipment(s): ${missing.slice(0, 10).join(', ')}`);
  }
  if (tally.DELIVERED !== deliveredCount || tally.RETURNED !== returnedCount || tally.UNRESOLVED !== unresolvedCount) {
    throw domainError(409, `Assignment ${assignment.id} stored counts do not match its per-shipment delivery results`);
  }
}

// Regular: 1 payable route * fixed route wage + delivered * shipment incentive.
// Rescue: one fixed rescue wage per rescue assignment (0 payable routes, never
// the regular route wage) + delivered * rescue incentive when configured.
// Returned/unresolved shipments earn nothing.
function computeRawPay(assignment, snapshot) {
  const { rates } = snapshot;
  const delivered = assignment.deliveredCount;
  if (assignment.type === 'REGULAR') {
    const routeEarnings = multiplyMoney(rates.fixedWagePerRegularRoute, 1);
    const shipmentIncentive = multiplyMoney(rates.incentivePerDeliveredShipment, delivered);
    return {
      payableRoutes: 1,
      routeEarnings,
      shipmentIncentive,
      totalAmount: sumMoney(routeEarnings, shipmentIncentive),
      formula: 'payableRoutes(1) * fixedWagePerRegularRoute + delivered * incentivePerDeliveredShipment',
    };
  }
  const routeEarnings = multiplyMoney(rates.fixedRescueWage, 1);
  const shipmentIncentive = rates.rescueDeliveryIncentive === null ? '0.00' : multiplyMoney(rates.rescueDeliveryIncentive, delivered);
  return {
    payableRoutes: 0,
    routeEarnings,
    shipmentIncentive,
    totalAmount: sumMoney(routeEarnings, shipmentIncentive),
    formula:
      rates.rescueDeliveryIncentive === null
        ? 'fixedRescueWage (one per rescue assignment); no rescue delivery incentive configured'
        : 'fixedRescueWage (one per rescue assignment) + delivered * rescueDeliveryIncentive',
  };
}

function computePay(assignment, snapshot) {
  const pay = computeRawPay(assignment, snapshot);
  for (const field of ['routeEarnings', 'shipmentIncentive', 'totalAmount']) {
    assertFits(pay[field], `Payroll ${field}`, RECORD_DIGITS);
  }
  return pay;
}

function buildCalculationBreakdown(assignment, snapshot, pay) {
  return {
    configVersion: snapshot.configVersion,
    currency: snapshot.currency,
    rates: snapshot.rates,
    type: assignment.type,
    assigned: assignment.assignedCount,
    delivered: assignment.deliveredCount,
    returned: assignment.returnedCount,
    unresolved: assignment.unresolvedCount,
    payableRoutes: pay.payableRoutes,
    routeEarnings: pay.routeEarnings,
    shipmentIncentive: pay.shipmentIncentive,
    totalAmount: pay.totalAmount,
    formula: pay.formula,
    source: {
      assignmentId: assignment.id,
      externalAssignmentId: assignment.assignmentId,
      assignmentSourceEventId: assignment.sourceEventId,
      routeId: assignment.routeId,
      externalRouteId: assignment.route.routeId,
      cycleId: assignment.cycleId,
      assignedAt: new Date(assignment.assignedAt).toISOString(),
      returnedAt: new Date(assignment.returnedAt).toISOString(),
    },
  };
}

function singleCurrency(records, context) {
  const currencies = [...new Set(records.map((r) => r.currency))];
  if (currencies.length > 1) throw domainError(409, `${context} has mixed currencies (${currencies.join(', ')})`);
  return currencies[0] || CURRENCY;
}

// Shared by weekly and cycle summaries: totals come only from DAILY rows and
// their own adjustments, so a summary is never an additional payment.
function summarizeDailyRecords(records, { digits, label }) {
  const adjustments = records.flatMap((r) => r.adjustments || []);
  const baseAmount = assertFits(sumMoney(...records.map((r) => r.totalAmount)), `${label} baseAmount`, digits);
  const adjustmentAmount = assertFits(sumMoney(...adjustments.map((a) => a.amount)), `${label} adjustmentAmount`, digits);
  const totalAmount = assertFits(sumMoney(baseAmount, adjustmentAmount), `${label} totalAmount`, digits);
  return {
    baseAmount,
    adjustmentAmount,
    totalAmount,
    totals: {
      dailyRecordCount: records.length,
      adjustmentCount: adjustments.length,
      payableRoutes: records.reduce((sum, r) => sum + r.payableRoutes, 0),
      deliveredShipments: records.reduce((sum, r) => sum + r.deliveredShipments, 0),
      routeEarnings: sumMoney(...records.map((r) => r.routeEarnings)),
      shipmentIncentive: sumMoney(...records.map((r) => r.shipmentIncentive)),
    },
    dailyRecords: records.map((r) => ({
      id: r.id,
      cycleId: r.cycleId,
      periodStart: new Date(r.periodStart).toISOString(),
      type: r.type,
      status: r.status,
      totalAmount: toMoney(r.totalAmount),
      adjustmentAmount: sumMoney(...(r.adjustments || []).map((a) => a.amount)),
    })),
  };
}

function buildWeeklySummaryData(records, { driverId, weekStart, weekEnd }) {
  const currency = singleCurrency(records, `Driver ${driverId} in week starting ${new Date(weekStart).toISOString()}`);
  const s = summarizeDailyRecords(records, { digits: WEEKLY_DIGITS, label: 'Weekly' });
  return {
    weekEnd,
    currency,
    baseAmount: s.baseAmount,
    adjustmentAmount: s.adjustmentAmount,
    totalAmount: s.totalAmount,
    breakdown: {
      timezone: 'Africa/Cairo',
      payable: false,
      ...s.totals,
      cycleIds: [...new Set(records.map((r) => r.cycleId))],
      dailyRecords: s.dailyRecords,
    },
  };
}

function buildCycleSummaryData(records, { driverId, cycleId }) {
  const currency = singleCurrency(records, `Driver ${driverId} in cycle ${cycleId}`);
  const s = summarizeDailyRecords(records, { digits: SUMMARY_DIGITS, label: 'Cycle summary' });
  return {
    currency,
    baseAmount: s.baseAmount,
    adjustmentAmount: s.adjustmentAmount,
    totalAmount: s.totalAmount,
    breakdown: {
      timezone: 'Africa/Cairo',
      payable: false,
      ...s.totals,
      statusCounts: Object.fromEntries(PAYROLL_STATUSES.map((st) => [st, records.filter((r) => r.status === st).length])),
      dailyRecords: s.dailyRecords,
    },
  };
}

function payrollTotals(records) {
  const adjustments = records.flatMap((r) => r.adjustments || []);
  const baseAmount = sumMoney(...records.map((r) => r.totalAmount));
  const adjustmentAmount = sumMoney(...adjustments.map((a) => a.amount));
  return {
    baseAmount,
    adjustmentAmount,
    totalAmount: sumMoney(baseAmount, adjustmentAmount),
    routeEarnings: sumMoney(...records.map((r) => r.routeEarnings)),
    shipmentIncentive: sumMoney(...records.map((r) => r.shipmentIncentive)),
    payableRegularRoutes: records.reduce((n, r) => n + r.payableRoutes, 0),
    deliveredShipments: records.reduce((n, r) => n + r.deliveredShipments, 0),
    payrollRecords: records.length,
    statusTotals: Object.fromEntries(PAYROLL_STATUSES.map((status) => [status, sumMoney(...records.filter((r) => r.status === status).map((r) => r.totalAmount))])),
  };
}

function budgetPosition(budget, spent) {
  if (budget === null || budget === undefined) return { budget: null, remaining: null, exceeded: false };
  return { budget: toMoney(budget), remaining: subtractMoney(budget, spent), exceeded: compareMoney(spent, budget) > 0 };
}

const PAYROLL_OPERATIONAL_FIELDS = [
  'id', 'driverId', 'cycleId', 'assignmentId', 'period', 'periodStart', 'periodEnd', 'type', 'status',
  'payableRoutes', 'deliveredShipments', 'calculatedAt', 'reviewedAt', 'approvedAt', 'lockedAt', 'createdAt', 'updatedAt',
];

// Whitelist, not blacklist: any money field added later stays hidden.
function payrollOperationalView(record) {
  if (!record) return record;
  const out = {};
  for (const field of PAYROLL_OPERATIONAL_FIELDS) if (record[field] !== undefined) out[field] = record[field];
  return out;
}

function weeklyOperationalView(summary) {
  if (!summary) return summary;
  const { id, driverId, weekStart, weekEnd, updatedAt, breakdown } = summary;
  return { id, driverId, weekStart, weekEnd, updatedAt, dailyRecordCount: breakdown?.dailyRecordCount ?? null };
}

module.exports = {
  CURRENCY,
  RECORD_DIGITS,
  WEEKLY_DIGITS,
  SUMMARY_DIGITS,
  OPERATIONAL_FIELDS,
  FINANCIAL_FIELDS,
  CONFIG_FIELDS,
  MONEY_FIELDS,
  OPTIONAL_FIELDS,
  CONFIG_DEFAULTS,
  CYCLE_FIELDS,
  UNASSIGNED_STATION,
  PAYROLL_STATUSES,
  domainError,
  decimal,
  toMoney,
  sumMoney,
  subtractMoney,
  multiplyMoney,
  compareMoney,
  isZeroMoney,
  assertFits,
  normalizeField,
  canonicalStored,
  canonicalConfig,
  normalizeStationCode,
  routeCapacityOf,
  driverCapacity,
  assertDriverShipmentLimit,
  validateConfigConsistency,
  buildInitialConfig,
  auditString,
  planConfigChange,
  versionSnapshot,
  assertPublishableAt,
  isConfigEffective,
  assertConfigEffective,
  projectConfig,
  buildAssignmentSnapshot,
  evaluateAssignmentPolicy,
  buildStaffingReport,
  readSnapshot,
  assertFinalResults,
  computeRawPay,
  computePay,
  buildCalculationBreakdown,
  summarizeDailyRecords,
  buildWeeklySummaryData,
  buildCycleSummaryData,
  payrollTotals,
  budgetPosition,
  payrollOperationalView,
  weeklyOperationalView,
};
