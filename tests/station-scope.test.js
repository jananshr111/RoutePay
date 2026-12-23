const rules = require('../src/domain/rulesEngine');
const staffing = require('../src/domain/staffingRequirements');
const scope = require('../src/domain/scopeReport');
const { parseScope } = require('../src/services/scopeReportService');
const { cairoDateKey, cairoDayWindow } = require('../src/utils/dates');

const FIN = { fixedWagePerRegularRoute: '800.00', incentivePerDeliveredShipment: '8.00', fixedRescueWage: '400.00' };
const VOLUME = { staffingMode: 'VOLUME', maxShipmentsPerDriver: 70, minShipmentsPerDriver: 0, rescueDriversPerRegularDrivers: 4, multiDriverPerRoute: true };
const FIXED = { regularDriversPerRoute: 1, minShipmentsPerDriver: 1, maxShipmentsPerDriver: 100, maxRescueDrivers: 3 };
const volumeConfig = (o = {}) => ({ ...rules.buildInitialConfig({ ...VOLUME, ...o }, FIN), version: 1 });
const fixedConfig = (o = {}) => ({ ...rules.buildInitialConfig({ ...FIXED, ...o }, FIN), version: 1 });
const status = (fn) => { try { fn(); } catch (e) { return e.status; } return 'no error'; };
const route = (id, shipmentCount) => ({ id, routeId: id.toUpperCase(), shipmentCount });

describe('staffing mode config', () => {
  test('omitted mode stays legacy FIXED with ratio 4; VOLUME defaults per-route and pool inputs', () => {
    expect(fixedConfig()).toMatchObject({ staffingMode: 'FIXED', rescueDriversPerRegularDrivers: 4, regularDriversPerRoute: 1, maxRescueDrivers: 3 });
    expect(volumeConfig()).toMatchObject({ staffingMode: 'VOLUME', maxShipmentsPerDriver: 70, rescueDriversPerRegularDrivers: 4, regularDriversPerRoute: 1, maxRescueDrivers: 0 });
  });

  test('new VOLUME config defaults maxShipmentsPerDriver to 70 when omitted; explicit value wins', () => {
    const { maxShipmentsPerDriver, ...rest } = VOLUME;
    expect(rules.buildInitialConfig(rest, FIN).maxShipmentsPerDriver).toBe(70);
    expect(rules.buildInitialConfig({ ...rest, maxShipmentsPerDriver: 50 }, FIN).maxShipmentsPerDriver).toBe(50);
  });

  test('rejects VOLUME without multiDriverPerRoute, bad modes and ratios', () => {
    expect(status(() => volumeConfig({ multiDriverPerRoute: false }))).toBe(400);
    expect(status(() => volumeConfig({ staffingMode: 'WEEKLY' }))).toBe(400);
    expect(status(() => volumeConfig({ rescueDriversPerRegularDrivers: 0 }))).toBe(400);
    expect(status(() => volumeConfig({ rescueDriversPerRegularDrivers: 1.5 }))).toBe(400);
  });

  test('VOLUME skips the FIXED maxTotalCapacity floor; FIXED keeps it', () => {
    expect(volumeConfig({ maxTotalCapacity: 1 }).maxTotalCapacity).toBe(1);
    expect(status(() => fixedConfig({ maxTotalCapacity: 1 }))).toBe(400);
  });

  test('station codes are trimmed, uppercased and strictly formatted', () => {
    expect(rules.normalizeStationCode(' dai4 ')).toBe('DAI4');
    expect(rules.normalizeStationCode('dgi7-b_2')).toBe('DGI7-B_2');
    for (const bad of ['', '  ', '-X', 'A B', 'A'.repeat(33), 'ÄB', 7, null]) expect(status(() => rules.normalizeStationCode(bad))).toBe(400);
  });

  test('stationCode is a tracked cycle field in plans and version snapshots', () => {
    const plan = rules.planConfigChange({ cycle: { name: 'C', date: new Date('2026-12-06T22:00:00Z'), stationCode: 'UNASSIGNED' }, config: fixedConfig() }, { stationCode: 'DAI4' });
    expect(plan.history).toEqual([{ fieldName: 'cycle.stationCode', previousValue: 'UNASSIGNED', newValue: 'DAI4' }]);
    expect(plan.cycleData).toEqual({ stationCode: 'DAI4' });
    expect(rules.versionSnapshot({ cycle: plan.proposedCycle, config: plan.proposedConfig, baseVersion: 1, changes: plan.cycleData }).cycle.stationCode).toBe('DAI4');
  });
});

describe('required headcount', () => {
  test('VOLUME: ceil(inducted / 70) regular, ceil(regular / 4) rescue', () => {
    const c = volumeConfig();
    expect(staffing.requirement(c, { inductedShipments: 0 })).toMatchObject({ requiredRegularDrivers: 0, requiredRescueDrivers: 0 });
    expect(staffing.requirement(c, { inductedShipments: 70 })).toMatchObject({ requiredRegularDrivers: 1, requiredRescueDrivers: 1 });
    expect(staffing.requirement(c, { inductedShipments: 71 })).toMatchObject({ requiredRegularDrivers: 2, requiredRescueDrivers: 1 });
    expect(staffing.requirement(c, { inductedShipments: 280 })).toMatchObject({ requiredRegularDrivers: 4, requiredRescueDrivers: 1 });
    expect(staffing.requirement(c, { inductedShipments: 281 })).toMatchObject({ requiredRegularDrivers: 5, requiredRescueDrivers: 2 });
  });

  test('VOLUME rescue is never truncated by a legacy maxRescueDrivers pool', () => {
    const c = volumeConfig({ maxRescueDrivers: 3 });
    expect(staffing.requirement(c, { inductedShipments: 7000 })).toMatchObject({ requiredRegularDrivers: 100, requiredRescueDrivers: 25 });
  });

  test('FIXED keeps routes x regularDriversPerRoute and the configured rescue pool', () => {
    const c = fixedConfig({ multiDriverPerRoute: true, regularDriversPerRoute: 2 });
    expect(staffing.requirement(c, { routeCount: 3, inductedShipments: 9999 })).toMatchObject({ requiredRegularDrivers: 6, requiredRescueDrivers: 3 });
    expect(rules.driverCapacity(c, 3)).toMatchObject({ required: 6, capacity: 9, source: 'DERIVED' });
  });

  test('VOLUME staffing report: per-route ceil, dynamic rescue limit, no implicit route capacity', () => {
    const cycle = { id: 'c1', status: 'ACTIVE' };
    const routes = [route('r1', 140), route('r2', 1), route('r3', 0)];
    const a = (id, driverId, routeId, type = 'REGULAR', assignedCount = 10) => ({ id, assignmentId: id, driverId, routeId, type, assignedCount, assignedAt: new Date(), unresolvedCount: 0 });
    const assignments = [a('a1', 'd1', 'r1'), a('a2', 'd2', 'r1'), a('a3', 'd3', 'r3'), a('a4', 'd4', 'r1', 'RESCUE'), a('a5', 'd5', 'r2', 'RESCUE')];
    const { report, findings } = rules.buildStaffingReport(cycle, volumeConfig({ maxRescueDrivers: 3 }), routes, assignments);
    expect(report).toMatchObject({ staffingMode: 'VOLUME', totalInductedShipments: 141, requiredRegularDrivers: 3, requiredRescueDrivers: 1, maxRescueDrivers: 1, maxDriverCapacity: 4, routeCapacity: null, routeCapacitySource: 'UNBOUNDED' });
    expect(report.routeDetails.map((r) => r.requiredRegularDrivers)).toEqual([2, 1, 0]);
    const codes = findings.map((f) => `${f.details.code}:${f.routeId ?? '-'}`);
    expect(codes).toEqual(expect.arrayContaining(['ROUTE_UNDER_STAFFED:r2', 'CYCLE_RESCUE_LIMIT:-', 'CYCLE_TOTAL_CAPACITY:-']));
    expect(codes.some((c) => c.startsWith('ROUTE_OVERSIZED') || c.startsWith('ROUTE_REGULAR_EXCESS'))).toBe(false);
  });

  test('FIXED staffing report keeps legacy numbers', () => {
    const { report } = rules.buildStaffingReport({ id: 'c', status: 'ACTIVE' }, fixedConfig(), [route('r1', 50), route('r2', 150)], []);
    expect(report).toMatchObject({ staffingMode: 'FIXED', requiredRegularDrivers: 2, maxRescueDrivers: 3, requiredRescueDrivers: 3, maxDriverCapacity: 5, routeCapacity: 100 });
    expect(report.routeDetails.map((r) => r.requiredRegularDrivers)).toEqual([1, 1]);
  });

  test('VOLUME caps a driver across the whole cycle; FIXED is unchanged', () => {
    const c = volumeConfig();
    expect(() => rules.assertDriverShipmentLimit(c, { currentCount: 40, addedCount: 30 })).not.toThrow();
    let err;
    try { rules.assertDriverShipmentLimit(c, { currentCount: 70, addedCount: 1 }); } catch (e) { err = e; }
    expect(err).toMatchObject({ status: 409, details: [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 70, requested: 1 }] });
    expect(() => rules.assertDriverShipmentLimit(fixedConfig(), { currentCount: 500, addedCount: 500 })).not.toThrow();
    expect(() => rules.assertDriverShipmentLimit({ maxShipmentsPerDriver: 70 }, { currentCount: 70, addedCount: 70 })).not.toThrow();
  });
});

describe('scope report aggregation', () => {
  const cycle = (id, stationCode, config, date = '2026-12-12T22:00:00.000Z') => ({ id, name: id, stationCode, date: new Date(date), config });
  const ship = (id, cycleId, routeId, inductedAt, statusValue = 'INDUCTED', assignmentId = null) => ({ id, cycleId, routeId, status: statusValue, inductedAt: new Date(inductedAt), assignmentId });

  test('sums per cycle per Cairo day; never re-ceils the period', () => {
    const c1 = cycle('c1', 'DAI4', volumeConfig());
    const shipments = [];
    for (let i = 0; i < 35; i++) shipments.push(ship(`a${i}`, 'c1', 'r1', '2026-12-13T08:00:00Z'));
    for (let i = 0; i < 35; i++) shipments.push(ship(`b${i}`, 'c1', 'r1', '2026-12-14T08:00:00Z'));
    const out = scope.buildOperational({ cycles: [c1], shipments, assignments: [], exceptions: [], dayOf: cairoDateKey });
    expect(out.summary).toMatchObject({ inductedShipments: 70, requiredRegularDrivers: 2, requiredRescueDrivers: 2, routeCount: 1, cycleCount: 1, stationCount: 1 });
    expect(out.cycles[0]).toMatchObject({ cycleId: 'c1', stationCode: 'DAI4', inductedShipments: 70, requiredRegularDrivers: 2, requiredRescueDrivers: 2 });
  });

  test('Cairo day grouping: 23:59 local and 00:00 local are different days', () => {
    const c1 = cycle('c1', 'DAI4', volumeConfig());
    const out = scope.buildOperational({ cycles: [c1], shipments: [ship('x', 'c1', 'r1', '2026-12-13T21:59:59Z'), ship('y', 'c1', 'r1', '2026-12-13T22:00:00Z')], assignments: [], exceptions: [], dayOf: cairoDateKey });
    expect(out.summary.requiredRegularDrivers).toBe(2);
  });

  test('FIXED groups use routes with shipments that day plus the rescue pool', () => {
    const c = cycle('c2', 'DGI7', fixedConfig());
    const shipments = [ship('1', 'c2', 'r1', '2026-12-13T08:00:00Z'), ship('2', 'c2', 'r2', '2026-12-13T09:00:00Z'), ship('3', 'c2', 'r2', '2026-12-13T10:00:00Z')];
    const out = scope.buildOperational({ cycles: [c], shipments, assignments: [], exceptions: [], dayOf: cairoDateKey });
    expect(out.cycles[0]).toMatchObject({ requiredRegularDrivers: 2, requiredRescueDrivers: 3 });
  });

  test('shifts count distinct driver per cycle-day and type; completion and status counts', () => {
    const c1 = cycle('c1', 'DAI4', volumeConfig());
    const c2 = cycle('c2', 'DGI7', volumeConfig(), '2026-12-13T22:00:00.000Z');
    const shipments = [
      ship('1', 'c1', 'r1', '2026-12-13T08:00:00Z', 'DELIVERED', 'A1'),
      ship('2', 'c1', 'r2', '2026-12-13T08:00:00Z', 'RETURNED', 'A2'),
      ship('3', 'c1', 'r1', '2026-12-13T08:00:00Z', 'ASSIGNED', 'R1'),
      ship('4', 'c2', 'r9', '2026-12-14T08:00:00Z', 'DELIVERED', 'A3'),
      ship('5', 'c2', 'r9', '2026-12-14T08:00:00Z'),
    ];
    const assignments = [
      { id: 'A1', driverId: 'd1', type: 'REGULAR', returnedAt: new Date() },
      { id: 'A2', driverId: 'd1', type: 'REGULAR', returnedAt: new Date() },
      { id: 'R1', driverId: 'd1', type: 'RESCUE', returnedAt: null },
      { id: 'A3', driverId: 'd1', type: 'REGULAR', returnedAt: null },
    ];
    const out = scope.buildOperational({ cycles: [c2, c1], shipments, assignments, exceptions: [], dayOf: cairoDateKey });
    expect(out.summary).toMatchObject({
      regularDriverShiftsAssigned: 2, rescueDriverShiftsAssigned: 1, distinctRegularDrivers: 1, distinctRescueDrivers: 1,
      completedAssignments: 2, stationCount: 2, cycleCount: 2, routeCount: 3, deliverySuccessRate: 0.4,
      shipments: { INDUCTED: 1, ASSIGNED: 1, DELIVERED: 2, RETURNED: 1, UNRESOLVED: 0 },
    });
    expect(out.cycles.map((c) => [c.cycleId, c.regularDriverShiftsAssigned, c.rescueDriverShiftsAssigned])).toEqual([['c1', 1, 1], ['c2', 1, 0]]);
  });

  test('an assignment spanning two Cairo days is a shift on each day; daily reports sum to the period', () => {
    const c1 = cycle('c1', 'DAI4', volumeConfig());
    const shipments = [
      ship('1', 'c1', 'r1', '2026-12-13T08:00:00Z', 'DELIVERED', 'A1'),
      ship('2', 'c1', 'r1', '2026-12-14T08:00:00Z', 'DELIVERED', 'A1'),
      ship('3', 'c1', 'r1', '2026-12-14T09:00:00Z', 'DELIVERED', 'A2'),
      ship('4', 'c1', 'r1', '2026-12-14T09:30:00Z', 'ASSIGNED', 'R1'),
    ];
    const assignments = [
      { id: 'A1', driverId: 'd1', type: 'REGULAR', returnedAt: new Date() },
      { id: 'A2', driverId: 'd2', type: 'REGULAR', returnedAt: null },
      { id: 'R1', driverId: 'd1', type: 'RESCUE', returnedAt: null },
    ];
    const run = (list) => {
      const ids = new Set(list.map((s) => s.assignmentId));
      return scope.buildOperational({ cycles: [c1], shipments: list, assignments: assignments.filter((a) => ids.has(a.id)), exceptions: [], dayOf: cairoDateKey }).summary;
    };
    const week = run(shipments);
    const day13 = run(shipments.filter((s) => cairoDateKey(s.inductedAt) === '2026-12-13'));
    const day14 = run(shipments.filter((s) => cairoDateKey(s.inductedAt) === '2026-12-14'));
    expect(week).toMatchObject({ regularDriverShiftsAssigned: 3, rescueDriverShiftsAssigned: 1, distinctRegularDrivers: 2, distinctRescueDrivers: 1, completedAssignments: 1, requiredRegularDrivers: 2, requiredRescueDrivers: 2 });
    expect(day13).toMatchObject({ regularDriverShiftsAssigned: 1, rescueDriverShiftsAssigned: 0, distinctRegularDrivers: 1 });
    expect(day14).toMatchObject({ regularDriverShiftsAssigned: 2, rescueDriverShiftsAssigned: 1, distinctRegularDrivers: 2 });
    for (const key of ['regularDriverShiftsAssigned', 'rescueDriverShiftsAssigned', 'requiredRegularDrivers', 'requiredRescueDrivers', 'inductedShipments']) {
      expect(day13[key] + day14[key]).toBe(week[key]);
    }
  });

  test('empty scope is all zeros', () => {
    const out = scope.buildOperational({ cycles: [], shipments: [], assignments: [], exceptions: [], dayOf: cairoDateKey });
    expect(out.summary).toMatchObject({ inductedShipments: 0, cycleCount: 0, stationCount: 0, deliverySuccessRate: 0, shipments: { INDUCTED: 0, ASSIGNED: 0, DELIVERED: 0, RETURNED: 0, UNRESOLVED: 0 } });
    expect(scope.buildFinancial({ cycles: [], records: [] })).toEqual({
      summary: { totalWagesSpent: '0.00', regularRouteWages: '0.00', rescueWages: '0.00', shipmentFees: '0.00', adjustmentAmount: '0.00', recordCount: 0 },
      cycles: [],
    });
  });

  test('financial math is exact decimal and splits route, rescue, fees and adjustments', () => {
    const cycles = [cycle('c1', 'DAI4', null), cycle('c2', 'DGI7', null, '2026-12-14T22:00:00.000Z')];
    const records = [
      { cycleId: 'c1', type: 'REGULAR', routeEarnings: '800.00', shipmentIncentive: '0.10', totalAmount: '800.10', adjustments: [{ amount: '0.20' }] },
      { cycleId: 'c1', type: 'RESCUE', routeEarnings: '400.00', shipmentIncentive: '0.00', totalAmount: '400.00', adjustments: [] },
      { cycleId: 'c2', type: 'REGULAR', routeEarnings: '800.00', shipmentIncentive: '560.00', totalAmount: '1360.00', adjustments: [{ amount: '-10.01' }, { amount: '0.01' }] },
    ];
    const out = scope.buildFinancial({ cycles, records });
    expect(out.summary).toEqual({ totalWagesSpent: '2550.30', regularRouteWages: '1600.00', rescueWages: '400.00', shipmentFees: '560.10', adjustmentAmount: '-9.80', recordCount: 3 });
    expect(out.cycles.map((c) => [c.cycleId, c.stationCode, c.totalWagesSpent, c.recordCount])).toEqual([['c1', 'DAI4', '1200.30', 2], ['c2', 'DGI7', '1350.00', 1]]);
  });
});

describe('scope query parsing', () => {
  test('omitted means all; lists are normalized and deduplicated', () => {
    expect(parseScope({})).toMatchObject({ stationCodes: null, cycleIds: null, from: null, to: null, window: { start: null, end: null } });
    expect(parseScope({ stationCodes: 'dai4, DAI4,dgi7', cycleIds: 'a,b,a' })).toMatchObject({ stationCodes: ['DAI4', 'DGI7'], cycleIds: ['a', 'b'] });
  });

  test('inclusive Cairo days become a half-open UTC window', () => {
    expect(parseScope({ from: '2026-12-13', to: '2026-12-19' }).window).toEqual({ start: new Date('2026-12-12T22:00:00Z'), end: new Date('2026-12-19T22:00:00Z') });
    // DST ends 2026-10-29 24:00 (+03 -> +02) inside this week.
    expect(cairoDayWindow('2026-10-24', '2026-10-30')).toEqual({ start: new Date('2026-10-23T21:00:00Z'), end: new Date('2026-10-30T22:00:00Z') });
    // DST starts 2026-04-24 00:00 -> 01:00; that day begins at 01:00 local.
    expect(cairoDayWindow('2026-04-24', '2026-04-24')).toEqual({ start: new Date('2026-04-23T22:00:00Z'), end: new Date('2026-04-24T21:00:00Z') });
  });

  test('rejects bad input', () => {
    for (const q of [{ from: '2026-02-30' }, { from: '2026-12-13T00:00' }, { from: '2026-12-20', to: '2026-12-13' }, { stationCodes: '' }, { stationCodes: 'A,,B' }, { stationCodes: 'bad code' },
      { cycleIds: ['a', 'b'] }, { period: 'WEEKLY' }, { cycleIds: Array.from({ length: 201 }, (_, i) => `c${i}`).join(',') }]) {
      expect(status(() => parseScope(q))).toBe(400);
    }
  });
});
