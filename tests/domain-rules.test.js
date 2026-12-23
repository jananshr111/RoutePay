const { Prisma } = require('@prisma/client');
const rules = require('../src/domain/rulesEngine');

const OPERATIONAL = { regularDriversPerRoute: 1, minShipmentsPerDriver: 10, maxShipmentsPerDriver: 100, maxRescueDrivers: 2 };
const FINANCIAL = { fixedWagePerRegularRoute: '250.00', incentivePerDeliveredShipment: '10.00', fixedRescueWage: '100.00' };
const config = (overrides = {}) => ({ ...rules.buildInitialConfig(OPERATIONAL, FINANCIAL), version: 1, ...overrides });
const status = (fn) => { try { fn(); } catch (e) { return e.status; } return 'no error'; };

describe('Decimal money math', () => {
  test('sums exactly where binary floats drift', () => {
    expect(rules.sumMoney('0.10', '0.20')).toBe('0.30');
    expect(rules.sumMoney('250.00', '600.00', '-10.00')).toBe('840.00');
    expect(rules.sumMoney()).toBe('0.00');
    expect(rules.subtractMoney('10000.00', '840.00')).toBe('9160.00');
    expect(rules.sumMoney('-10.00', '10.00')).toBe('0.00');
  });

  test('accepts Prisma.Decimal, strings and safe numbers; rejects >2dp and junk', () => {
    expect(rules.toMoney(new Prisma.Decimal('12.5'))).toBe('12.50');
    expect(rules.toMoney(250)).toBe('250.00');
    expect(rules.toMoney(' 7 ')).toBe('7.00');
    for (const bad of ['1.234', 0.1 + 0.2, '1e3', 'abc', '', null, new Prisma.Decimal('1.001')]) {
      expect(status(() => rules.toMoney(bad))).toBe(400);
    }
  });

  test('stays exact beyond Number.MAX_SAFE_INTEGER cents', () => {
    expect(rules.sumMoney('99999999999999.99', '0.01')).toBe('100000000000000.00');
  });

  test('multiplies only by non-negative integer counts', () => {
    expect(rules.multiplyMoney('10.00', 60)).toBe('600.00');
    expect(rules.multiplyMoney('0.10', 3)).toBe('0.30');
    expect(status(() => rules.multiplyMoney('10.00', 1.5))).toBe(400);
    expect(status(() => rules.multiplyMoney('10.00', -1))).toBe(400);
  });

  test('assertFits mirrors Decimal(p,2) column limits with 422', () => {
    expect(rules.assertFits('9999999999.99', 'x', 12)).toBe('9999999999.99');
    expect(status(() => rules.assertFits('10000000000.00', 'x', 12))).toBe(422);
    expect(status(() => rules.assertFits('-10000000000.00', 'x', 12))).toBe(422);
    expect(rules.assertFits('999999999999.99', 'x', 14)).toBe('999999999999.99');
  });

  test('budgetPosition reports remaining and exceeded', () => {
    expect(rules.budgetPosition(null, '5.00')).toEqual({ budget: null, remaining: null, exceeded: false });
    expect(rules.budgetPosition(new Prisma.Decimal('100'), '100.01')).toEqual({ budget: '100.00', remaining: '-0.01', exceeded: true });
  });
});

describe('payroll formulas', () => {
  const snapshot = (extra = {}) => ({ id: 'a1', configSnapshot: { ...FINANCIAL, currency: 'EGP', configVersion: 3, ...extra } });

  test('regular: 250 fixed + 60 delivered x 10 = 850.00', () => {
    const snap = rules.readSnapshot(snapshot());
    const pay = rules.computePay({ type: 'REGULAR', deliveredCount: 60 }, snap);
    expect(pay).toMatchObject({ payableRoutes: 1, routeEarnings: '250.00', shipmentIncentive: '600.00', totalAmount: '850.00' });
  });

  test('rescue: one fixed rescue wage, incentive only when configured', () => {
    const without = rules.computePay({ type: 'RESCUE', deliveredCount: 40 }, rules.readSnapshot(snapshot()));
    expect(without).toMatchObject({ payableRoutes: 0, routeEarnings: '100.00', shipmentIncentive: '0.00', totalAmount: '100.00' });
    const withIncentive = rules.computePay({ type: 'RESCUE', deliveredCount: 40 }, rules.readSnapshot(snapshot({ rescueDeliveryIncentive: '2.50' })));
    expect(withIncentive.totalAmount).toBe('200.00');
  });

  test('snapshot validation rejects legacy, missing, negative and oversized rates', () => {
    expect(status(() => rules.readSnapshot({ id: 'a', configSnapshot: null }))).toBe(422);
    expect(status(() => rules.readSnapshot(snapshot({ legacySnapshot: true })))).toBe(422);
    expect(status(() => rules.readSnapshot(snapshot({ fixedRescueWage: null })))).toBe(422);
    expect(status(() => rules.readSnapshot(snapshot({ configVersion: null })))).toBe(422);
    expect(status(() => rules.readSnapshot(snapshot({ fixedWagePerRegularRoute: '-1.00' })))).toBe(422);
    expect(status(() => rules.readSnapshot(snapshot({ fixedWagePerRegularRoute: '1.005' })))).toBe(422);
    expect(status(() => rules.readSnapshot(snapshot({ fixedWagePerRegularRoute: '10000000000.00' })))).toBe(422);
  });

  test('final results must reconcile per shipment', () => {
    const ids = ['S1', 'S2', 'S3'];
    const base = {
      id: 'a', assignedCount: 3, deliveredCount: 2, returnedCount: 1, unresolvedCount: 0, returnedAt: new Date(),
      allocations: ids.map((shipmentId) => ({ shipment: { shipmentId } })),
      deliveryResults: ids.map((shipmentId, i) => ({ outcome: i < 2 ? 'DELIVERED' : 'RETURNED', shipment: { shipmentId } })),
    };
    expect(() => rules.assertFinalResults(base)).not.toThrow();
    expect(status(() => rules.assertFinalResults({ ...base, returnedAt: null }))).toBe(409);
    expect(status(() => rules.assertFinalResults({ ...base, deliveredCount: 3 }))).toBe(409);
    expect(status(() => rules.assertFinalResults({ ...base, deliveryResults: base.deliveryResults.slice(0, 2) }))).toBe(409);
  });

  test('summaries use DAILY totals plus adjustments once, never double counting', () => {
    const records = [
      { id: 'p1', cycleId: 'c1', periodStart: new Date('2026-12-07T00:00:00Z'), type: 'REGULAR', status: 'LOCKED', currency: 'EGP', totalAmount: new Prisma.Decimal('850'), routeEarnings: '250.00', shipmentIncentive: '600.00', payableRoutes: 1, deliveredShipments: 60, adjustments: [{ amount: new Prisma.Decimal('-10') }] },
      { id: 'p2', cycleId: 'c1', periodStart: new Date('2026-12-08T00:00:00Z'), type: 'RESCUE', status: 'CALCULATED', currency: 'EGP', totalAmount: '100.00', routeEarnings: '100.00', shipmentIncentive: '0.00', payableRoutes: 0, deliveredShipments: 5, adjustments: [] },
    ];
    const cycle = rules.buildCycleSummaryData(records, { driverId: 'd', cycleId: 'c1' });
    expect(cycle).toMatchObject({ baseAmount: '950.00', adjustmentAmount: '-10.00', totalAmount: '940.00', currency: 'EGP' });
    expect(cycle.breakdown).toMatchObject({ payable: false, dailyRecordCount: 2, adjustmentCount: 1, payableRoutes: 1, statusCounts: { LOCKED: 1, CALCULATED: 1 } });
    const weekly = rules.buildWeeklySummaryData(records, { driverId: 'd', weekStart: new Date('2026-12-06T22:00:00Z'), weekEnd: new Date() });
    expect(weekly.totalAmount).toBe(cycle.totalAmount);
    expect(rules.payrollTotals(records)).toMatchObject({ totalAmount: '940.00', statusTotals: { LOCKED: '850.00', CALCULATED: '100.00', APPROVED: '0.00' } });
    expect(status(() => rules.buildCycleSummaryData([records[0], { ...records[1], currency: 'USD' }], { driverId: 'd', cycleId: 'c1' }))).toBe(409);
  });

  test('operational payroll view hides every money field', () => {
    const view = rules.payrollOperationalView({ id: 'p', status: 'CALCULATED', totalAmount: '1', routeEarnings: '1', shipmentIncentive: '1', calculationBreakdown: {}, currency: 'EGP' });
    expect(view).toEqual({ id: 'p', status: 'CALCULATED' });
  });
});

describe('config consistency', () => {
  test('defaults fill optional fields; money normalizes to 2dp strings', () => {
    const c = rules.buildInitialConfig(OPERATIONAL, { ...FINANCIAL, incentivePerDeliveredShipment: 10, cycleBudget: '10000' });
    expect(c).toMatchObject({ multiDriverPerRoute: false, maxTotalCapacity: null, incentivePerDeliveredShipment: '10.00', cycleBudget: '10000.00', currency: 'EGP', maxDriversPerRoute: null });
  });

  test.each([
    ['missing required field', { regularDriversPerRoute: undefined }, {}],
    ['min above max', { minShipmentsPerDriver: 200 }, {}],
    ['strict route with 2 regular drivers', { regularDriversPerRoute: 2 }, {}],
    ['capacity below one route + rescue', { maxTotalCapacity: 2 }, {}],
    ['maxDriversPerRoute below regular', { multiDriverPerRoute: true, regularDriversPerRoute: 2, maxDriversPerRoute: 1 }, {}],
    ['target above derived capacity', { shipmentTargetPerRoute: 101 }, {}],
    ['target above explicit capacity', { routeShipmentCapacity: 50, shipmentTargetPerRoute: 51 }, {}],
    ['cycle budget above weekly', {}, { cycleBudget: '200.00', weeklyBudget: '100.00' }],
    ['non-EGP currency', {}, { currency: 'USD' }],
    ['more than 2 decimals', {}, { fixedRescueWage: '1.001' }],
    ['negative rate', {}, { fixedRescueWage: '-1.00' }],
    ['zero limit', { maxConcurrentRoutesPerDriver: 0 }, {}],
  ])('rejects %s with 400', (_, op, fin) => {
    const operational = { ...OPERATIONAL, ...op };
    Object.keys(operational).forEach((k) => operational[k] === undefined && delete operational[k]);
    expect(status(() => rules.buildInitialConfig(operational, { ...FINANCIAL, ...fin }))).toBe(400);
  });

  test('capacity floor scales with route count', () => {
    const c = config({ maxTotalCapacity: 4 });
    expect(() => rules.validateConfigConsistency(c, 2)).not.toThrow();
    expect(status(() => rules.validateConfigConsistency(c, 3))).toBe(400);
  });

  test('planConfigChange diffs canonically and skips equal values', () => {
    const cycle = { name: 'C', date: new Date('2026-12-06T22:00:00Z') };
    const current = { ...config(), fixedWagePerRegularRoute: new Prisma.Decimal('250') };
    const plan = rules.planConfigChange({ cycle, config: current }, { fixedWagePerRegularRoute: '250.00', maxShipmentsPerDriver: 90, name: 'C2' });
    expect(plan.history).toEqual([
      { fieldName: 'maxShipmentsPerDriver', previousValue: '100', newValue: '90' },
      { fieldName: 'cycle.name', previousValue: 'C', newValue: 'C2' },
    ]);
    expect(plan.configData).toEqual({ maxShipmentsPerDriver: 90 });
    expect(plan.proposedCycle.name).toBe('C2');
    expect(plan.proposedConfig.fixedWagePerRegularRoute).toBe('250.00');
  });

  test('version snapshot envelope matches the migration baseline shape', () => {
    const snap = rules.versionSnapshot({
      cycle: { name: 'C', date: new Date('2026-12-06T22:00:00Z') },
      config: { ...config(), weeklyBudget: new Prisma.Decimal('500') },
      baseVersion: 2,
      changes: { date: new Date('2026-12-07T22:00:00Z'), maxRescueDrivers: 3 },
    });
    expect(Object.keys(snap).sort()).toEqual(['baseVersion', 'changes', 'config', 'cycle']);
    expect(Object.keys(snap.config).sort()).toEqual([...rules.CONFIG_FIELDS].sort());
    expect(snap.config.weeklyBudget).toBe('500.00');
    expect(snap.cycle).toEqual({ name: 'C', date: '2026-12-06T22:00:00.000Z', stationCode: 'UNASSIGNED' });
    expect(snap.changes).toEqual({ date: '2026-12-07T22:00:00.000Z', maxRescueDrivers: 3 });
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
  });

  test('future versions cannot be published; effectiveFrom gates config', () => {
    const now = new Date('2026-12-06T10:00:00Z');
    expect(() => rules.assertPublishableAt(new Date('2026-12-06T10:00:00Z'), now)).not.toThrow();
    expect(status(() => rules.assertPublishableAt(new Date('2026-12-06T10:00:01Z'), now))).toBe(409);
    expect(rules.isConfigEffective({ effectiveFrom: new Date('2026-12-06T09:00:00Z') }, now)).toBe(true);
    expect(status(() => rules.assertConfigEffective({ version: 2, effectiveFrom: new Date('2026-12-07T00:00:00Z') }, now))).toBe(409);
  });

  test('operational config projection never includes financial fields', () => {
    const view = rules.projectConfig({ id: 'x', ...config(), effectiveFrom: new Date() }, { includeFinancial: false });
    for (const field of rules.FINANCIAL_FIELDS) expect(view).not.toHaveProperty(field);
    expect(view).toHaveProperty('maxConcurrentRoutesPerDriver');
    expect(rules.projectConfig(config(), { includeFinancial: true })).toHaveProperty('fixedWagePerRegularRoute');
  });

  test('assignment snapshot keeps the legacy shape plus configVersion', () => {
    const snap = rules.buildAssignmentSnapshot({ ...config({ version: 4 }), fixedWagePerRegularRoute: new Prisma.Decimal('250'), effectiveFrom: new Date('2026-12-06T00:00:00Z') });
    expect(snap).toMatchObject({ configVersion: 4, version: 4, fixedWagePerRegularRoute: '250', effectiveFrom: '2026-12-06T00:00:00.000Z' });
    expect(rules.readSnapshot({ id: 'a', configSnapshot: snap }).rates.fixedWagePerRegularRoute).toBe('250.00');
  });
});

describe('assignment policy limits', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  const evaluate = (cfg, extra = {}) => rules.evaluateAssignmentPolicy({ config: { ...config(), effectiveFrom: new Date('2026-12-06T00:00:00Z'), ...cfg }, routeId: 'r1', driverId: 'd1', type: 'REGULAR', now, ...extra });
  const codes = (result) => result.violations.map((v) => v.code);

  test('allows a first regular driver on an effective config', () => {
    expect(evaluate({})).toEqual({ allowed: true, violations: [] });
  });

  test('rejects not-yet-effective config', () => {
    expect(codes(evaluate({ effectiveFrom: new Date('2026-12-07T00:00:00Z') }))).toEqual(['CONFIG_NOT_EFFECTIVE']);
  });

  test('strict route rejects a second regular driver but not a rescue', () => {
    const routeAssignments = [{ type: 'REGULAR', driverId: 'd0', routeId: 'r1' }];
    expect(codes(evaluate({}, { routeAssignments }))).toEqual(['SINGLE_REGULAR_DRIVER']);
    expect(evaluate({}, { routeAssignments, type: 'RESCUE' }).allowed).toBe(true);
    expect(evaluate({ multiDriverPerRoute: true, regularDriversPerRoute: 2 }, { routeAssignments }).allowed).toBe(true);
  });

  test('maxDriversPerRoute counts distinct drivers including the new one', () => {
    const routeAssignments = [{ type: 'RESCUE', driverId: 'd0' }, { type: 'RESCUE', driverId: 'd0' }];
    expect(evaluate({ maxDriversPerRoute: 2 }, { routeAssignments }).allowed).toBe(true);
    expect(codes(evaluate({ maxDriversPerRoute: 1 }, { routeAssignments }))).toEqual(['ROUTE_DRIVER_LIMIT']);
    expect(evaluate({ maxDriversPerRoute: 1 }, { routeAssignments: [{ type: 'RESCUE', driverId: 'd1' }], type: 'RESCUE' }).allowed).toBe(true);
  });

  test('maxConcurrentRoutesPerDriver ignores returned assignments and the same route', () => {
    const driverAssignments = [{ routeId: 'r2', returnedAt: null }, { routeId: 'r3', returnedAt: new Date() }];
    expect(codes(evaluate({ maxConcurrentRoutesPerDriver: 1 }, { driverAssignments }))).toEqual(['DRIVER_ROUTE_LIMIT']);
    expect(evaluate({ maxConcurrentRoutesPerDriver: 2 }, { driverAssignments }).allowed).toBe(true);
    expect(evaluate({ maxConcurrentRoutesPerDriver: 1 }, { driverAssignments: [{ routeId: 'r1', returnedAt: null }] }).allowed).toBe(true);
  });
});

describe('staffing capacity report', () => {
  const cycle = { id: 'c1', status: 'ACTIVE' };
  const route = (id, shipmentCount) => ({ id, routeId: `RT-${id}`, shipmentCount });
  const assignment = (id, driverId, routeId, type = 'REGULAR', extra = {}) => ({ id, assignmentId: `A-${id}`, driverId, routeId, type, assignedCount: 50, unresolvedCount: 0, assignedAt: new Date('2026-12-06T08:00:00Z'), returnedAt: null, ...extra });
  const codesOf = (r) => r.findings.map((f) => f.details.code).sort();

  test('derives route and driver capacity exactly as before', () => {
    const { report, findings } = rules.buildStaffingReport(cycle, config(), [route('r1', 80), route('r2', 90)], [assignment('1', 'd1', 'r1'), assignment('2', 'd2', 'r2')]);
    expect(report).toMatchObject({ routeCapacity: 100, routeCapacitySource: 'DERIVED', requiredRegularDrivers: 2, maxDriverCapacity: 4, maxDriverCapacitySource: 'DERIVED', totalAssigned: 2 });
    expect(findings).toEqual([]);
  });

  test('flags oversized routes, understaffing, and explicit route capacity', () => {
    expect(codesOf(rules.buildStaffingReport(cycle, config(), [route('r1', 120)], []))).toEqual(['ROUTE_OVERSIZED', 'ROUTE_UNDER_STAFFED']);
    const explicit = rules.buildStaffingReport(cycle, config({ routeShipmentCapacity: 60 }), [route('r1', 70)], [assignment('1', 'd1', 'r1')]);
    expect(explicit.report).toMatchObject({ routeCapacity: 60, routeCapacitySource: 'CONFIG' });
    expect(codesOf(explicit)).toEqual(['ROUTE_OVERSIZED']);
  });

  test('flags rescue, total capacity, per-route and concurrent-route limits', () => {
    const cfg = config({ maxRescueDrivers: 1, maxDriversPerRoute: 2, maxConcurrentRoutesPerDriver: 1 });
    const result = rules.buildStaffingReport(cycle, cfg, [route('r1', 50), route('r2', 50)], [
      assignment('1', 'd1', 'r1'),
      assignment('2', 'd2', 'r2'),
      assignment('3', 'd3', 'r1', 'RESCUE'),
      assignment('4', 'd4', 'r1', 'RESCUE'),
      assignment('5', 'd1', 'r2', 'RESCUE', { assignedCount: 10 }),
    ]);
    expect(codesOf(result)).toEqual(['CYCLE_RESCUE_LIMIT', 'CYCLE_TOTAL_CAPACITY', 'DRIVER_ROUTE_LIMIT', 'ROUTE_DRIVER_LIMIT']);
    const rescue = result.findings.find((f) => f.details.code === 'CYCLE_RESCUE_LIMIT');
    expect(rescue.details).toMatchObject({ allowed: 1, actual: 3, excess: 2 });
  });

  test('flags assignment min/max and aggregate driver workload', () => {
    const result = rules.buildStaffingReport(cycle, config({ multiDriverPerRoute: true }), [route('r1', 100), route('r2', 100)], [
      assignment('1', 'd1', 'r1', 'REGULAR', { assignedCount: 101 }),
      assignment('2', 'd2', 'r2', 'REGULAR', { assignedCount: 60 }),
      assignment('3', 'd2', 'r1', 'RESCUE', { assignedCount: 60, returnedAt: new Date() }),
      assignment('4', 'd3', 'r2', 'RESCUE', { assignedCount: 5, unresolvedCount: 2 }),
    ]);
    expect(codesOf(result)).toEqual(['ASSIGNMENT_ABOVE_MAX', 'ASSIGNMENT_BELOW_MIN', 'ASSIGNMENT_UNRESOLVED', 'DRIVER_WORKLOAD_EXCEEDED']);
  });

  test('explicit total capacity below requirement is reported, fingerprints are stable', () => {
    const cfg = config({ maxTotalCapacity: 3 });
    const routes = [route('r1', 10), route('r2', 10), route('r3', 10)];
    const first = rules.buildStaffingReport(cycle, cfg, routes, []);
    expect(codesOf(first)).toContain('CONFIG_CAPACITY_BELOW_REQUIREMENT');
    const again = rules.buildStaffingReport(cycle, cfg, routes.map((r) => ({ ...r, shipmentCount: 20 })), []);
    expect(again.findings.map((f) => f.fingerprint).sort()).toEqual(first.findings.map((f) => f.fingerprint).sort());
  });

  test('requires a valid config', () => {
    expect(status(() => rules.buildStaffingReport(cycle, null, [], []))).toBe(400);
    expect(status(() => rules.buildStaffingReport(cycle, { ...config(), maxShipmentsPerDriver: '100' }, [], []))).toBe(422);
  });
});
