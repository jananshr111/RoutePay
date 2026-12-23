import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../src/api.js';
import { resetDemo, DEMO_IDS, DEMO_PASSWORD } from '../src/demo.js';

const { cycles } = DEMO_IDS;
const LEGACY = [cycles.closed, cycles.review, cycles.active, cycles.claims];
const MONEY_KEY = /^(amount|totalAmount|baseAmount|adjustmentAmount|netAmount|routeEarnings|shipmentIncentive|currency)$|wage|incentive|budget|salary|earning|payout|fee/i;
const EMAIL = {
  operations: 'rania.fawzy@routepay.demo',
  stationViewer: 'dina.ashraf@routepay.demo',
  financialViewer: 'khaled.youssef@routepay.demo',
  finance: 'walid.mansour@routepay.demo',
  payrollViewer: 'nour.ali@routepay.demo',
  configViewer: 'mona.hassan@routepay.demo',
  driver: 'ahmed.mostafa@routepay.demo',
  tarek: 'tarek.nabil@routepay.demo',
};

const owner = createClient({ demo: true });
const asUser = async (email) => {
  const { token } = await owner.request('/auth/login', { method: 'POST', body: { email, password: DEMO_PASSWORD } });
  return createClient({ demo: true, token });
};
const ops = (q = '') => owner.request(`/reports/scope/operational${q}`);
const fin = (q = '') => owner.request(`/reports/scope/financial${q}`);
const ids = (rows) => rows.map((r) => r.cycleId).sort();

function moneyKeys(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => moneyKeys(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (MONEY_KEY.test(k)) out.push(k); moneyKeys(v, out); }
  return out;
}

const fixedCycle = (overrides = {}) => ({
  name: 'Scope test', date: '2027-01-05',
  operational: { regularDriversPerRoute: 1, minShipmentsPerDriver: 0, maxShipmentsPerDriver: 10, maxRescueDrivers: 1, multiDriverPerRoute: false },
  financial: { fixedWagePerRegularRoute: '100.00', incentivePerDeliveredShipment: '1.00', fixedRescueWage: '50.00' },
  ...overrides,
});
const volumeCycle = (operational = {}, extra = {}) => fixedCycle({ stationCode: 'DAI5', operational: { staffingMode: 'VOLUME', maxShipmentsPerDriver: 70, rescueDriversPerRegularDrivers: 4, multiDriverPerRoute: true, minShipmentsPerDriver: 0, ...operational }, ...extra });

async function induct(cycleId, routeId, count, prefix, inductedAt = '2026-12-20T07:00:00+02:00') {
  const out = [];
  for (let i = 1; i <= count; i++) {
    const shipmentId = `${prefix}-${i}`;
    await owner.request('/station/induct-events', { method: 'POST', body: { shipmentId, routeId, cycleId, inductedAt, sourceEventId: `t-${prefix}-${i}` } });
    out.push(shipmentId);
  }
  return out;
}
const assign = (cycleId, routeId, driverId, shipments, type = 'REGULAR') => owner.request('/on-road/assignment-events', {
  method: 'POST', body: { cycleId, routeId, driverId, assignmentId: `T-${routeId}-${driverId}-${type}`, assignedShipmentIds: shipments, assignedAt: '2026-12-20T08:00:00+02:00', type, sourceEventId: `t-asg-${cycleId}-${routeId}-${driverId}-${type}` },
});
const shipmentIdsOf = async (cycleId, routeLabel) => {
  const routes = await owner.list(`/cycles/${cycleId}/routes`);
  const route = routes.find((r) => r.routeId === routeLabel);
  return (await owner.list(`/cycles/${cycleId}/shipments?status=INDUCTED`)).filter((s) => s.routeId === route.id).map((s) => s.shipmentId);
};

beforeEach(() => resetDemo());

describe('seeded stations and staffing modes', () => {
  test('legacy cycles are explicit DAI4 and stay FIXED; December samples are VOLUME across DAI3/DAI4', async () => {
    for (const id of LEGACY) {
      const config = await owner.request(`/config/cycles/${id}`);
      assert.equal(config.stationCode, 'DAI4', id);
      assert.equal(config.staffingMode, 'FIXED', id);
      assert.equal(config.rescueDriversPerRegularDrivers, 4, id);
    }
    for (const [id, station] of [[cycles.volume, 'DAI4'], [cycles.dai3Volume, 'DAI3'], [cycles.dai3Overnight, 'DAI3'], [cycles.volumeOpen, 'DAI4']]) {
      const config = await owner.request(`/config/cycles/${id}`);
      assert.deepEqual([config.stationCode, config.staffingMode, config.maxShipmentsPerDriver, config.rescueDriversPerRegularDrivers, config.multiDriverPerRoute], [station, 'VOLUME', 70, 4, true], id);
    }
  });

  test('GET /cycles filters by station codes (normalized) for every cycle reader', async () => {
    assert.deepEqual((await owner.list('/cycles?stationCodes=dai3')).map((c) => c.id).sort(), [cycles.dai3Volume, cycles.dai3Overnight].sort());
    assert.equal((await owner.list('/cycles?stationCodes=DAI4')).length, 6);
    assert.equal((await owner.list('/cycles?stationCodes=DAI3,DAI4')).length, 8);
    const payrollOnly = await asUser(EMAIL.payrollViewer);
    assert.ok((await payrollOnly.list('/cycles?stationCodes=DAI3')).every((c) => c.stationCode === 'DAI3'));
    await assert.rejects(owner.request('/cycles?stationCodes='), { status: 400 });
  });

  test('legacy FIXED staffing report is unchanged by volume support', async () => {
    const s = await owner.request(`/staffing/cycles/${cycles.review}/evaluate`);
    assert.equal(s.staffingMode, 'FIXED');
    assert.equal(s.totalInductedShipments, 267);
    assert.equal(s.requiredRegularDrivers, 4, '4 routes x 1, not ceil(267/70)');
    assert.equal(s.maxRescueDrivers, 2);
    assert.equal(s.requiredRescueDrivers, 2);
    assert.equal(s.routeCapacity, 80);
    assert.equal(s.routeCapacitySource, 'DERIVED');
    assert.ok(s.findings.some((f) => f.details.code === 'ROUTE_OVERSIZED'), 'R-103 85 > 80 still flagged');
  });

  test('VOLUME staffing: 267 shipments need 4 regular + 1 rescue; routes sized by volume and unbounded', async () => {
    const s = await owner.request(`/staffing/cycles/${cycles.volume}/evaluate`);
    assert.equal(s.staffingMode, 'VOLUME');
    assert.equal(s.totalInductedShipments, 267);
    assert.equal(s.requiredRegularDrivers, 4);
    assert.equal(s.requiredRescueDrivers, 1);
    assert.equal(s.maxRescueDrivers, 1, 'rescue limit is the computed requirement');
    assert.equal(s.routeCapacity, null);
    assert.deepEqual(s.routeDetails.map((r) => [r.routeId, r.shipmentCount, r.requiredRegularDrivers, r.regularDrivers, r.routeCapacity]), [['R-301', 140, 2, 2, null], ['R-302', 70, 1, 1, null], ['R-303', 57, 1, 1, null]]);
    assert.deepEqual([s.totalRegularAssigned, s.totalRescueAssigned], [4, 1]);
    assert.ok(!s.findings.some((f) => ['ROUTE_UNDER_STAFFED', 'ROUTE_OVERSIZED', 'CYCLE_RESCUE_LIMIT', 'CYCLE_TOTAL_CAPACITY'].includes(f.details.code)));
    const progress = await owner.request(`/station/cycles/${cycles.volume}/progress`);
    assert.deepEqual([progress.stationCode, progress.requiredRegularDrivers, progress.requiredRescueDrivers, progress.maxDriverCapacity], ['DAI4', 4, 1, 5]);
    const report = await owner.request(`/reports/cycles/${cycles.volume}/operational`);
    assert.deepEqual([report.stationCode, report.requiredRegularDrivers, report.requiredRescueDrivers], ['DAI4', 4, 1]);
  });

  test('VOLUME requirements sum per Cairo induction day instead of ceil(whole volume)', async () => {
    const s = await owner.request(`/staffing/cycles/${cycles.dai3Overnight}/evaluate`);
    assert.equal(s.totalInductedShipments, 40);
    assert.equal(s.requiredRegularDrivers, 2, '38 on 19 Dec + 2 after Cairo midnight on 20 Dec');
    assert.equal(s.requiredRescueDrivers, 2);
    const dai3 = await owner.request(`/staffing/cycles/${cycles.dai3Volume}/evaluate`);
    assert.ok(dai3.findings.some((f) => f.details.code === 'ROUTE_UNDER_STAFFED' && f.details.externalRouteId === 'R-402'));
  });
});

describe('config: station code and staffing fields', () => {
  test('omitted fields default to UNASSIGNED / FIXED / ratio 4 for legacy API callers', async () => {
    const { cycle, config, version } = await owner.request('/config/cycles', { method: 'POST', body: fixedCycle() });
    assert.equal(cycle.stationCode, 'UNASSIGNED');
    assert.deepEqual([config.stationCode, config.staffingMode, config.rescueDriversPerRegularDrivers], ['UNASSIGNED', 'FIXED', 4]);
    assert.equal(version.snapshot.cycle.stationCode, 'UNASSIGNED');
    assert.equal(version.snapshot.config.staffingMode, 'FIXED');
    const history = await owner.request(`/config/cycles/${cycle.id}/history`);
    assert.ok(history.some((h) => h.fieldName === 'cycle.stationCode' && h.newValue === 'UNASSIGNED'));
    assert.ok(history.some((h) => h.fieldName === 'staffingMode' && h.newValue === 'FIXED'));
  });

  test('new UI VOLUME payload: station normalized, regular/rescue caps default, snapshot carries fields', async () => {
    const { cycle, config, version } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle({}, { stationCode: '  dai5 ' }) });
    assert.equal(cycle.stationCode, 'DAI5');
    assert.deepEqual([config.staffingMode, config.maxShipmentsPerDriver, config.rescueDriversPerRegularDrivers, config.regularDriversPerRoute, config.maxRescueDrivers, config.multiDriverPerRoute], ['VOLUME', 70, 4, 1, 0, true]);
    assert.equal(version.snapshot.config.rescueDriversPerRegularDrivers, 4);
    assert.equal(version.snapshot.cycle.stationCode, 'DAI5');
    const audit = (await owner.list('/audit-logs')).find((a) => a.entityId === version.id);
    assert.equal(audit.action, 'CYCLE_CONFIG_CREATED');
  });

  test('explicit VOLUME without maxShipmentsPerDriver defaults to 70; FIXED still requires it', async () => {
    const { maxShipmentsPerDriver, ...operational } = volumeCycle().operational;
    const { config } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle({}, { operational: { ...operational, minShipmentsPerDriver: 0 } }) });
    assert.deepEqual([config.staffingMode, config.maxShipmentsPerDriver, config.rescueDriversPerRegularDrivers], ['VOLUME', 70, 4]);
    const { maxShipmentsPerDriver: _drop, ...fixedOps } = fixedCycle().operational;
    await assert.rejects(owner.request('/config/cycles', { method: 'POST', body: fixedCycle({ operational: fixedOps }) }), { status: 400 });
  });

  test('validation: station code, staffing mode, ratio, VOLUME multi-driver and capacity rules', async () => {
    for (const body of [
      fixedCycle({ stationCode: 'D A' }), fixedCycle({ stationCode: '' }), fixedCycle({ stationCode: 7 }), fixedCycle({ stationCode: 'X'.repeat(33) }),
      volumeCycle({ staffingMode: 'AUTO' }), volumeCycle({ rescueDriversPerRegularDrivers: 0 }), volumeCycle({ rescueDriversPerRegularDrivers: 1.5 }),
      volumeCycle({ multiDriverPerRoute: false }), volumeCycle({ shipmentTargetPerRoute: 120, routeShipmentCapacity: 100 }),
    ]) await assert.rejects(owner.request('/config/cycles', { method: 'POST', body }), { status: 400 }, JSON.stringify(body));
    const unbounded = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle({ shipmentTargetPerRoute: 500, maxTotalCapacity: 1 }) });
    assert.equal(unbounded.config.shipmentTargetPerRoute, 500, 'VOLUME routes are unbounded unless routeShipmentCapacity is explicit');
    await assert.rejects(owner.request('/config/cycles', { method: 'POST', body: fixedCycle({ operational: { ...fixedCycle().operational, shipmentTargetPerRoute: 11 } }) }), { status: 400 }, 'FIXED keeps derived capacity');
  });

  test('stationCode PATCH is versioned, audited and in the response config; frozen cycles refuse it', async () => {
    const { cycle } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle() });
    const res = await owner.request(`/config/cycles/${cycle.id}`, { method: 'PATCH', body: { changes: { stationCode: 'dai3', rescueDriversPerRegularDrivers: 5 }, reason: 'Moved to DAI3' } });
    assert.deepEqual(res.changed.sort(), ['cycle.stationCode', 'rescueDriversPerRegularDrivers']);
    assert.deepEqual([res.cycle.stationCode, res.config.stationCode, res.config.rescueDriversPerRegularDrivers, res.version.version], ['DAI3', 'DAI3', 5, 2]);
    assert.deepEqual(res.version.snapshot.changes, { stationCode: 'DAI3', rescueDriversPerRegularDrivers: 5 });
    const history = await owner.request(`/config/cycles/${cycle.id}/history`);
    assert.ok(history.some((h) => h.fieldName === 'cycle.stationCode' && h.previousValue === 'DAI5' && h.newValue === 'DAI3' && h.reason === 'Moved to DAI3'));
    assert.equal((await owner.list('/audit-logs')).find((a) => a.entityId === res.version.id).action, 'CONFIG_VERSION_PUBLISHED');
    for (const id of [cycles.review, cycles.closed, cycles.volume, cycles.claims]) {
      await assert.rejects(owner.request(`/config/cycles/${id}`, { method: 'PATCH', body: { changes: { stationCode: 'DAI9' }, reason: 'x' } }), { status: 409 }, id);
      assert.equal((await owner.request(`/config/cycles/${id}`)).stationCode, 'DAI4', id);
    }
    await assert.rejects(owner.request(`/config/cycles/${cycle.id}`, { method: 'PATCH', body: { changes: { stationCode: 'bad code' }, reason: 'x' } }), { status: 400 });
  });

  test('stationCode drafts publish through the normal version flow', async () => {
    const draft = await owner.request(`/config/cycles/${cycles.active}/versions`, { method: 'POST', body: { changes: { stationCode: 'DAI9' }, reason: 'Relabel station' } });
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.snapshot.cycle.stationCode, 'DAI9');
    assert.equal((await owner.request(`/config/cycles/${cycles.active}`)).stationCode, 'DAI4', 'drafts do not change the live station');
    const published = await owner.request(`/config/cycles/${cycles.active}/versions/${draft.version}/publish`, { method: 'POST', body: { reason: 'Approved relabel' } });
    assert.equal(published.config.stationCode, 'DAI9');
  });

  test('config projection: station and staffing fields are operational, never money', async () => {
    for (const email of [EMAIL.configViewer, EMAIL.operations]) {
      const config = await (await asUser(email)).request(`/config/cycles/${cycles.volume}`);
      assert.deepEqual([config.stationCode, config.staffingMode, config.rescueDriversPerRegularDrivers], ['DAI4', 'VOLUME', 4], email);
      assert.equal(config.fixedWagePerRegularRoute, undefined, email);
    }
  });
});

describe('VOLUME assignment enforcement', () => {
  test('one driver cannot exceed 70 shipments per cycle across routes (legacy event)', async () => {
    const cycleId = cycles.volumeOpen;
    const r301 = await shipmentIdsOf(cycleId, 'R-301');
    const r302 = await induct(cycleId, 'R-302', 5, 'V302');
    assert.equal((await assign(cycleId, 'R-301', 'DRV-1005', r301.slice(0, 70))).assignment.assignedCount, 70);
    const err = await assign(cycleId, 'R-302', 'DRV-1005', r302.slice(0, 1)).catch((e) => e);
    assert.equal(err.status, 409);
    assert.equal(err.message, 'Driver would carry 71 shipments in this cycle, exceeding maxShipmentsPerDriver 70');
    assert.deepEqual(err.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 70, requested: 1 }]);
    const rescueErr = await assign(cycleId, 'R-301', 'DRV-1005', r301.slice(70, 71), 'RESCUE').catch((e) => e);
    assert.equal(rescueErr.status, 409, 'rescue shipments count toward the same per-driver total');
    assert.deepEqual(rescueErr.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 70, requested: 1 }]);
    const single = await assign(cycleId, 'R-302', 'DRV-1004', r302).catch((e) => e);
    assert.equal(single.assignment.assignedCount, 5, 'other drivers are unaffected');
    assert.equal((await owner.list(`/cycles/${cycleId}/assignments`)).length, 2, 'rejected assignments leave no state');
  });

  test('a single VOLUME assignment above 70 is rejected', async () => {
    const { cycle } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle() });
    const ids = await induct(cycle.id, 'R-1', 71, 'BIG');
    const err = await assign(cycle.id, 'R-1', 'DRV-1005', ids).catch((e) => e);
    assert.equal(err.status, 409);
    assert.equal(err.message, 'Driver would carry 71 shipments in this cycle, exceeding maxShipmentsPerDriver 70');
    assert.deepEqual(err.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 0, requested: 71 }]);
  });

  test('FIXED cycles keep legacy behaviour: per-driver totals are only a staffing finding', async () => {
    const { cycle } = await owner.request('/config/cycles', { method: 'POST', body: fixedCycle() });
    const a = await induct(cycle.id, 'R-1', 8, 'FA');
    const b = await induct(cycle.id, 'R-2', 8, 'FB');
    await assign(cycle.id, 'R-1', 'DRV-1005', a);
    const second = await assign(cycle.id, 'R-2', 'DRV-1005', b);
    assert.equal(second.assignment.assignedCount, 8);
    const s = await owner.request(`/staffing/cycles/${cycle.id}/evaluate`);
    assert.ok(s.findings.some((f) => f.details.code === 'DRIVER_WORKLOAD_EXCEEDED'));
    assert.equal(s.requiredRegularDrivers, 2);
  });

  test('VOLUME driver claims count shipments already assigned to that driver in the cycle', async () => {
    const cycleId = cycles.volumeOpen;
    const r301 = await shipmentIdsOf(cycleId, 'R-301');
    await assign(cycleId, 'R-301', 'DRV-2002', r301.slice(0, 60));
    const r302 = await induct(cycleId, 'R-302', 15, 'CL');
    const grant = await owner.request('/assignments/route-authorizations', { method: 'POST', body: { cycleId, routeId: 'R-302', driverId: 'DRV-2002' } });
    const tarek = await asUser(EMAIL.tarek);
    const over = await tarek.request('/driver/claims', { method: 'POST', body: { routeAuthorizationId: grant.id, shipmentIds: r302.slice(0, 11), sourceEventId: 'claim-over' } }).catch((e) => e);
    assert.equal(over.status, 409);
    assert.equal(over.message, 'Driver would carry 71 shipments in this cycle, exceeding maxShipmentsPerDriver 70');
    assert.deepEqual(over.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 60, requested: 11 }]);
    const okClaim = await tarek.request('/driver/claims', { method: 'POST', body: { routeAuthorizationId: grant.id, shipmentIds: r302.slice(0, 10), sourceEventId: 'claim-ok' } });
    assert.equal(okClaim.assignment.assignedCount, 10);
    const again = await tarek.request('/driver/claims', { method: 'POST', body: { routeAuthorizationId: grant.id, shipmentIds: r302.slice(10, 11), sourceEventId: 'claim-again' } }).catch((e) => e);
    assert.equal(again.status, 409);
    assert.equal(again.message, 'Driver would carry 71 shipments in this cycle, exceeding maxShipmentsPerDriver 70');
    assert.deepEqual(again.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 70, requested: 1 }], 'current includes this grant\'s earlier claims');
    assert.equal((await owner.list(`/cycles/${cycleId}/assignments`)).find((a) => a.routeAuthorizationId === grant.id).assignedCount, 10);
  });

  test('per-assignment claim cap is checked first and stays a plain 409', async () => {
    const { cycle } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle() });
    const ids = await induct(cycle.id, 'R-1', 71, 'PA');
    const grant = await owner.request('/assignments/route-authorizations', { method: 'POST', body: { cycleId: cycle.id, routeId: 'R-1', driverId: 'DRV-2002' } });
    const tarek = await asUser(EMAIL.tarek);
    const err = await tarek.request('/driver/claims', { method: 'POST', body: { routeAuthorizationId: grant.id, shipmentIds: ids, sourceEventId: 'claim-71' } }).catch((e) => e);
    assert.equal(err.status, 409);
    assert.equal(err.message, 'Claim would exceed maxShipmentsPerDriver 70');
    assert.equal(err.details, null, 'no volume details on the per-assignment cap');
  });
});

describe('GET /reports/scope/operational', () => {
  test('daily 13 Dec across DAI3 + DAI4: exact counts and shift totals', async () => {
    const r = await ops('?from=2026-12-13&to=2026-12-13');
    assert.deepEqual(r.summary, {
      inductedShipments: 347, routeCount: 5, cycleCount: 2, stationCount: 2,
      requiredRegularDrivers: 6, requiredRescueDrivers: 2, regularDriverShiftsAssigned: 5, rescueDriverShiftsAssigned: 1,
      distinctRegularDrivers: 5, distinctRescueDrivers: 1, completedAssignments: 6, deliverySuccessRate: 314 / 347,
      shipments: { INDUCTED: 20, ASSIGNED: 0, DELIVERED: 314, RETURNED: 12, UNRESOLVED: 1 },
    });
    assert.deepEqual(r.cycles, [
      { cycleId: cycles.dai3Volume, stationCode: 'DAI3', name: 'DAI3 2026-12-13', date: '2026-12-12T22:00:00.000Z', inductedShipments: 80, requiredRegularDrivers: 2, requiredRescueDrivers: 1, regularDriverShiftsAssigned: 1, rescueDriverShiftsAssigned: 0 },
      { cycleId: cycles.volume, stationCode: 'DAI4', name: 'DAI4 2026-12-13', date: '2026-12-12T22:00:00.000Z', inductedShipments: 267, requiredRegularDrivers: 4, requiredRescueDrivers: 1, regularDriverShiftsAssigned: 4, rescueDriverShiftsAssigned: 1 },
    ]);
    assert.ok(r.exceptions.length > 0);
    assert.ok(r.exceptions.every((e) => [cycles.dai3Volume, cycles.volume].includes(e.cycleId) && e.type && e.status));
    assert.ok(r.exceptions.some((e) => e.cycleId === cycles.dai3Volume && e.details.code === 'ROUTE_UNDER_STAFFED'));
  });

  test('Cairo calendar boundaries: shipments after local midnight belong to the next day', async () => {
    const d19 = await ops('?stationCodes=DAI3&from=2026-12-19&to=2026-12-19');
    assert.deepEqual([d19.summary.inductedShipments, d19.summary.requiredRegularDrivers, d19.summary.requiredRescueDrivers, ids(d19.cycles)], [38, 1, 1, [cycles.dai3Overnight]]);
    const d20 = await ops('?from=2026-12-20&to=2026-12-20');
    assert.deepEqual(d20.cycles.map((c) => [c.cycleId, c.inductedShipments, c.requiredRegularDrivers, c.requiredRescueDrivers]), [[cycles.dai3Overnight, 2, 1, 1], [cycles.volumeOpen, 75, 2, 1]]);
    assert.equal(d20.summary.inductedShipments, 77);
  });

  test('weekly window (Mon 14 - Sun 20 Dec) sums per-day shifts, not ceil(week volume / 70)', async () => {
    const r = await ops('?from=2026-12-14&to=2026-12-20');
    assert.deepEqual(ids(r.cycles), [cycles.dai3Overnight, cycles.volumeOpen].sort());
    assert.deepEqual([r.summary.inductedShipments, r.summary.requiredRegularDrivers, r.summary.requiredRescueDrivers, r.summary.routeCount, r.summary.stationCount], [115, 4, 3, 3, 2]);
    assert.equal(Math.ceil(115 / 70), 2, 'whole-week ceil would understate the requirement');
    assert.deepEqual([r.summary.regularDriverShiftsAssigned, r.summary.completedAssignments, r.summary.deliverySuccessRate], [0, 0, 0]);
  });

  test('monthly windows separate the December volume samples from the November FIXED fixtures', async () => {
    const dec = await ops('?from=2026-12-01&to=2026-12-31');
    assert.deepEqual([dec.summary.cycleCount, dec.summary.stationCount, dec.summary.inductedShipments, dec.summary.requiredRegularDrivers, dec.summary.requiredRescueDrivers], [4, 2, 462, 10, 5]);
    const nov = await ops('?from=2026-11-01&to=2026-11-30');
    assert.deepEqual(ids(nov.cycles), [...LEGACY].sort());
    assert.deepEqual([nov.summary.stationCount, nov.summary.inductedShipments, nov.summary.requiredRegularDrivers, nov.summary.requiredRescueDrivers], [1, 598, 11, 8], 'FIXED: routes x 1 and maxRescueDrivers 2 per cycle-day');
    const review = nov.cycles.find((c) => c.cycleId === cycles.review);
    assert.deepEqual([review.inductedShipments, review.requiredRegularDrivers, review.requiredRescueDrivers, review.regularDriverShiftsAssigned, review.rescueDriverShiftsAssigned], [267, 4, 2, 4, 1]);
  });

  test('station and cycle filters (intersection), all dates by default', async () => {
    const all = await ops();
    assert.equal(all.summary.cycleCount, 8);
    assert.equal(all.summary.inductedShipments, 598 + 462);
    const dai3 = await ops('?stationCodes=dai3');
    assert.deepEqual(ids(dai3.cycles), [cycles.dai3Volume, cycles.dai3Overnight].sort());
    const picked = await ops(`?cycleIds=${cycles.volume},${cycles.dai3Overnight}`);
    assert.deepEqual([picked.summary.inductedShipments, picked.summary.requiredRegularDrivers, picked.summary.requiredRescueDrivers], [307, 6, 3]);
    const both = await ops(`?stationCodes=DAI3&cycleIds=${cycles.volume},${cycles.dai3Overnight}`);
    assert.deepEqual(ids(both.cycles), [cycles.dai3Overnight]);
    const empty = await ops('?stationCodes=NOPE');
    assert.deepEqual([empty.summary.cycleCount, empty.summary.deliverySuccessRate, empty.cycles, empty.exceptions], [0, 0, [], []]);
  });

  test('a windowed cycle with no inductions is still listed when its date is in range', async () => {
    const { cycle } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle({}, { date: '2026-12-21' }) });
    const r = await ops('?from=2026-12-21&to=2026-12-21');
    assert.deepEqual(r.cycles.map((c) => [c.cycleId, c.stationCode, c.inductedShipments, c.requiredRegularDrivers]), [[cycle.id, 'DAI5', 0, 0]]);
  });

  test('a multi-day assignment is a shift on every induction day it touches; daily shifts sum to weekly', async () => {
    const { cycle } = await owner.request('/config/cycles', { method: 'POST', body: volumeCycle({}, { date: '2026-12-21' }) });
    const late = await induct(cycle.id, 'R-1', 3, 'MD21', '2026-12-21T23:00:00+02:00');
    const early = await induct(cycle.id, 'R-1', 2, 'MD22', '2026-12-22T00:30:00+02:00');
    const shared = [...late, ...early];
    const { assignment } = await assign(cycle.id, 'R-1', 'DRV-1005', shared);
    await owner.request('/on-road/return-events', { method: 'POST', body: { cycleId: cycle.id, driverId: 'DRV-1005', assignmentId: assignment.assignmentId, assignedCount: 5, returnedAt: '2026-12-20T12:00:00+02:00', sourceEventId: 'md-return', results: shared.map((shipmentId) => ({ shipmentId, outcome: 'DELIVERED' })) } });
    const q = `?cycleIds=${cycle.id}`;
    const d21 = (await ops(`${q}&from=2026-12-21&to=2026-12-21`)).summary;
    const d22 = (await ops(`${q}&from=2026-12-22&to=2026-12-22`)).summary;
    const week = (await ops(`${q}&from=2026-12-21&to=2026-12-27`)).summary;
    assert.deepEqual([d21.inductedShipments, d21.regularDriverShiftsAssigned, d21.requiredRegularDrivers, d21.completedAssignments, d21.distinctRegularDrivers], [3, 1, 1, 1, 1]);
    assert.deepEqual([d22.inductedShipments, d22.regularDriverShiftsAssigned, d22.requiredRegularDrivers, d22.completedAssignments, d22.distinctRegularDrivers], [2, 1, 1, 1, 1]);
    assert.equal(week.regularDriverShiftsAssigned, d21.regularDriverShiftsAssigned + d22.regularDriverShiftsAssigned);
    assert.equal(week.requiredRegularDrivers, d21.requiredRegularDrivers + d22.requiredRegularDrivers);
    assert.deepEqual([week.inductedShipments, week.regularDriverShiftsAssigned, week.requiredRegularDrivers, week.requiredRescueDrivers, week.completedAssignments, week.distinctRegularDrivers], [5, 2, 2, 2, 1, 1]);
    assert.equal((await ops(q)).cycles[0].regularDriverShiftsAssigned, 2);
  });

  test('legacy FIXED daily requirements and shifts are unchanged', async () => {
    const expected = { [cycles.closed]: [195, 3, 2, 3, 0], [cycles.review]: [267, 4, 2, 4, 1], [cycles.active]: [80, 2, 2, 0, 0], [cycles.claims]: [56, 2, 2, 1, 0] };
    for (const [id, day] of [[cycles.closed, '2026-11-27'], [cycles.review, '2026-11-28'], [cycles.active, '2026-11-29'], [cycles.claims, '2026-11-30']]) {
      const r = await ops(`?from=${day}&to=${day}`);
      const row = r.cycles.find((c) => c.cycleId === id);
      assert.deepEqual([row.inductedShipments, row.requiredRegularDrivers, row.requiredRescueDrivers, row.regularDriverShiftsAssigned, row.rescueDriverShiftsAssigned], expected[id], id);
    }
  });

  test('response carries no money for any reader', async () => {
    assert.deepEqual(moneyKeys(await ops()), []);
  });
});

describe('GET /reports/scope/financial', () => {
  test('daily 13 Dec: exact cents per station-cycle, adjustments attached, no weekly duplication', async () => {
    const r = await fin('?from=2026-12-13&to=2026-12-13');
    assert.deepEqual(r.summary, { totalWagesSpent: '6927.50', regularRouteWages: '4000.00', rescueWages: '400.00', shipmentFees: '2492.00', adjustmentAmount: '35.50', recordCount: 6 });
    assert.deepEqual(r.cycles, [
      { cycleId: cycles.dai3Volume, stationCode: 'DAI3', name: 'DAI3 2026-12-13', date: '2026-12-12T22:00:00.000Z', totalWagesSpent: '1264.00', regularRouteWages: '800.00', rescueWages: '0.00', shipmentFees: '464.00', adjustmentAmount: '0.00', recordCount: 1 },
      { cycleId: cycles.volume, stationCode: 'DAI4', name: 'DAI4 2026-12-13', date: '2026-12-12T22:00:00.000Z', totalWagesSpent: '5663.50', regularRouteWages: '3200.00', rescueWages: '400.00', shipmentFees: '2028.00', adjustmentAmount: '35.50', recordCount: 5 },
    ]);
    const daily = (await owner.list('/payroll?period=DAILY')).filter((p) => [cycles.volume, cycles.dai3Volume].includes(p.cycleId));
    assert.equal(daily.length, 6);
    assert.ok((await owner.list('/payroll/weekly')).length > 0, 'weekly summaries exist but are not added');
  });

  test('November month equals the legacy weekly report; legacy cycle totals unchanged', async () => {
    const nov = await fin('?from=2026-11-01&to=2026-11-30');
    const weekly = await owner.request('/reports/weekly');
    assert.equal(nov.summary.totalWagesSpent, '5435.00');
    assert.equal(nov.summary.totalWagesSpent, weekly.totalAmount);
    assert.equal(nov.summary.adjustmentAmount, weekly.adjustmentAmount);
    assert.equal(nov.summary.recordCount, weekly.payrollRecords);
    assert.equal(nov.cycles.find((c) => c.cycleId === cycles.closed).totalWagesSpent, (await owner.request(`/reports/cycles/${cycles.closed}/financial`)).totalAmount);
    assert.equal(nov.cycles.find((c) => c.cycleId === cycles.closed).totalWagesSpent, '2610.00');
    for (const c of nov.cycles) assert.equal(c.totalWagesSpent, (await owner.request(`/reports/cycles/${c.cycleId}/financial`)).totalAmount, c.cycleId);
  });

  test('windows, stations and all dates add up exactly', async () => {
    const week = await fin('?from=2026-12-14&to=2026-12-20');
    assert.deepEqual(week.summary, { totalWagesSpent: '0.00', regularRouteWages: '0.00', rescueWages: '0.00', shipmentFees: '0.00', adjustmentAmount: '0.00', recordCount: 0 });
    assert.deepEqual(ids(week.cycles), [cycles.dai3Overnight, cycles.volumeOpen].sort());
    assert.equal((await fin('?stationCodes=DAI3&from=2026-12-01&to=2026-12-31')).summary.totalWagesSpent, '1264.00');
    assert.equal((await fin('?stationCodes=DAI4&from=2026-12-01&to=2026-12-31')).summary.totalWagesSpent, '5663.50');
    const all = await fin();
    assert.equal(all.summary.totalWagesSpent, '12362.50');
    assert.equal(all.cycles.length, 8);
    assert.equal((await fin(`?cycleIds=${cycles.volume}`)).summary.totalWagesSpent, '5663.50');
  });

  test('new adjustments are included and records follow periodStart', async () => {
    const pay = (await owner.list('/payroll?period=DAILY')).find((p) => p.cycleId === cycles.dai3Volume);
    await owner.request(`/payroll/${pay.id}/submit-for-review`, { method: 'POST' });
    await owner.request(`/payroll/${pay.id}/approve`, { method: 'POST' });
    await owner.request(`/payroll/${pay.id}/adjustments`, { method: 'POST', body: { amount: '-0.01', reason: 'Rounding correction', sourceEventId: 'scope-adj-1' } });
    const r = await fin('?stationCodes=DAI3');
    assert.deepEqual([r.summary.totalWagesSpent, r.summary.adjustmentAmount], ['1263.99', '-0.01']);
  });
});

describe('scope report access and validation', () => {
  test('operational: Owner, Operations and OPERATIONS_READ viewers only', async () => {
    for (const email of [EMAIL.operations, EMAIL.stationViewer]) assert.ok((await (await asUser(email)).request('/reports/scope/operational')).summary, email);
    for (const email of [EMAIL.financialViewer, EMAIL.payrollViewer, EMAIL.configViewer, EMAIL.driver]) {
      await assert.rejects((await asUser(email)).request('/reports/scope/operational'), { status: 403 }, email);
    }
  });

  test('financial: Owner and FINANCIAL_READ viewers only; Operations never sees money', async () => {
    for (const email of [EMAIL.financialViewer, EMAIL.finance]) assert.equal((await (await asUser(email)).request('/reports/scope/financial?from=2026-12-13&to=2026-12-13')).summary.totalWagesSpent, '6927.50', email);
    for (const email of [EMAIL.operations, EMAIL.stationViewer, EMAIL.payrollViewer, EMAIL.configViewer, EMAIL.driver]) {
      await assert.rejects((await asUser(email)).request('/reports/scope/financial'), { status: 403 }, email);
    }
  });

  test('bad queries are 400 and never fall back to a wider scope', async () => {
    for (const q of ['?from=2026-13-01', '?from=2026-02-30', '?from=2026-12-1', '?to=2026-12-13T00:00:00Z', '?from=', '?from=2026-12-20&to=2026-12-13', '?stationCodes=', '?stationCodes=DAI3,', '?stationCodes=bad%20code', '?cycleIds=', '?cycleIds=nope', `?cycleIds=${cycles.volume},nope`, '?station=DAI3', '?weekStart=2026-12-14']) {
      await assert.rejects(ops(q), { status: 400 }, `operational ${q}`);
      await assert.rejects(fin(q), { status: 400 }, `financial ${q}`);
    }
  });
});
