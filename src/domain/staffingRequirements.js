// Required headcount, never actual people. FIXED is the legacy rule
// (routes x regularDriversPerRoute plus the configured rescue pool); VOLUME
// derives regular drivers from inducted shipments and rescue from a ratio.
const STAFFING_MODES = Object.freeze(['FIXED', 'VOLUME']);
const DEFAULT_RESCUE_RATIO = 4;

function modeOf(config) {
  return config && config.staffingMode === 'VOLUME' ? 'VOLUME' : 'FIXED';
}

function ceilDiv(n, d) {
  if (!Number.isSafeInteger(n) || n <= 0) return 0;
  return Math.ceil(n / d);
}

function rescueRatioOf(config) {
  return Number.isSafeInteger(config.rescueDriversPerRegularDrivers) && config.rescueDriversPerRegularDrivers >= 1
    ? config.rescueDriversPerRegularDrivers
    : DEFAULT_RESCUE_RATIO;
}

function volumeRegular(config, shipments) {
  return ceilDiv(shipments, config.maxShipmentsPerDriver);
}

// One staffing unit: a cycle, or one Cairo induction day of a cycle.
function requirement(config, { routeCount = 0, inductedShipments = 0 } = {}) {
  if (modeOf(config) === 'VOLUME') {
    const regular = volumeRegular(config, inductedShipments);
    return { staffingMode: 'VOLUME', requiredRegularDrivers: regular, requiredRescueDrivers: ceilDiv(regular, rescueRatioOf(config)) };
  }
  return { staffingMode: 'FIXED', requiredRegularDrivers: routeCount * config.regularDriversPerRoute, requiredRescueDrivers: config.maxRescueDrivers };
}

function routeRequirement(config, shipmentCount) {
  return modeOf(config) === 'VOLUME' ? volumeRegular(config, shipmentCount) : config.regularDriversPerRoute;
}

// FIXED keeps its configured route capacity; VOLUME routes grow by adding
// drivers, so only an explicit routeShipmentCapacity caps them.
function routeCapacity(config) {
  if (config.routeShipmentCapacity != null) return config.routeShipmentCapacity;
  return modeOf(config) === 'VOLUME' ? null : config.regularDriversPerRoute * config.maxShipmentsPerDriver;
}

function cycleCapacity(config, units) {
  const req = requirement(config, units);
  const explicit = config.maxTotalCapacity !== null && config.maxTotalCapacity !== undefined;
  return {
    ...req,
    rescueLimit: req.requiredRescueDrivers,
    capacity: explicit ? config.maxTotalCapacity : req.requiredRegularDrivers + req.requiredRescueDrivers,
    source: explicit ? 'CONFIG' : 'DERIVED',
  };
}

module.exports = { STAFFING_MODES, DEFAULT_RESCUE_RATIO, modeOf, ceilDiv, rescueRatioOf, requirement, routeRequirement, routeCapacity, cycleCapacity };
