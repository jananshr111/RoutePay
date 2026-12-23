const assert = require('node:assert/strict');
const { assertSafeEnvironment } = require('../helpers/safety');

assertSafeEnvironment();

const { Prisma } = require('@prisma/client');
const {
  app, prisma, request, uid, now, expectStatus, normalizeMoney, bootstrapOwner, createUser, createDriver, createDriverUser, newCycle, induct, authorizeRoute,
} = require('../helpers/api');

const post = (path, headers, body) => request(app).post(path).set(headers).send(body);
const get = (path, headers) => request(app).get(path).set(headers);
const MONEY_KEYS = ['totalWagesSpent', 'regularRouteWages', 'rescueWages', 'shipmentFees', 'adjustmentAmount', 'totalAmount', 'routeEarnings', 'shipmentIncentive'];
const VOLUME = { staffingMode: 'VOLUME', maxShipmentsPerDriver: 70, minShipmentsPerDriver: 0, rescueDriversPerRegularDrivers: 4, multiDriverPerRoute: true, regularDriversPerRoute: undefined, maxRescueDrivers: undefined };

function hasKeyDeep(obj, key) {
  if (obj === null || typeof obj !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return true;
  return Object.values(obj).some((v) => hasKeyDeep(v, key));
}

async function inductAt(headers, cycleId, routeId, shipmentId, inductedAt) {
  expectStatus(await post('/api/station/induct-events', headers, { cycleId, routeId, shipmentId, sourceEventId: uid('ind'), inductedAt }), [200, 201]);
}

async function assign(headers, { cycleId, routeId, driver, shipments, assignedAt, type = 'REGULAR' }, status = 201) {
  const assignmentId = uid('ASG');
  const res = expectStatus(await post('/api/on-road/assignment-events', headers, {
    cycleId, routeId, driverId: driver.driverId, assignmentId, type, assignedShipmentIds: shipments, assignedAt, sourceEventId: uid('asg'),
  }), status);
  return { assignmentId, res };
}

async function returnAll(headers, { cycleId, driver, assignmentId, shipments }) {
  expectStatus(await post('/api/on-road/return-events', headers, {
    cycleId, driverId: driver.driverId, assignmentId, assignedCount: shipments.length,
    results: shipments.map((shipmentId) => ({ shipmentId, outcome: 'DELIVERED', reason: null })),
    returnedAt: now(), sourceEventId: uid('ret'),
  }), [200, 201]);
  return prisma.payrollRecord.findFirst({ where: { period: 'DAILY', assignment: { cycleId, assignmentId } } });
}

const range = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const qs = (q) => new URLSearchParams(q).toString();

let owner;
let ops;
let viewerOps;
let viewerFin;
let driverUser;
let volumeCycle;
let fixedCycle;
let laterCycle;
let dstCycle;
let d1;
let d2;
let d1Record;
let d2Record;

// Cairo (UTC+2 in December): 2026-12-13 is [2026-12-12T22:00Z, 2026-12-13T22:00Z).
beforeAll(async () => {
  owner = await bootstrapOwner();
  ops = await createUser(owner.auth, { role: 'OPERATIONS' });
  viewerOps = await createUser(owner.auth, { role: 'VIEWER', viewerPermissions: ['OPERATIONS_READ'] });
  viewerFin = await createUser(owner.auth, { role: 'VIEWER', viewerPermissions: ['FINANCIAL_READ'] });
  driverUser = await createDriverUser(owner.auth);
  d1 = await createDriver(owner.auth);
  d2 = await createDriver(owner.auth);

  volumeCycle = await newCycle(owner.auth, { date: '2026-12-13', stationCode: ' dai4 ', operational: VOLUME });
  fixedCycle = await newCycle(owner.auth, { date: '2026-12-14', stationCode: 'DGI7' });
  laterCycle = await newCycle(owner.auth, { date: '2026-12-25', stationCode: 'DAI4' });
  dstCycle = await newCycle(owner.auth, { date: '2026-04-24', stationCode: 'DSTX' });

  for (const id of range('A', 71)) await inductAt(ops.auth, volumeCycle, 'R1', id, '2026-12-13T08:00:00.000Z');
  await inductAt(ops.auth, volumeCycle, 'R2', 'LATE13', '2026-12-13T21:59:59.000Z');
  await inductAt(ops.auth, volumeCycle, 'R1', 'EARLY14', '2026-12-13T22:00:00.000Z');
  await inductAt(ops.auth, fixedCycle, 'R1', 'F1', '2026-12-14T08:00:00.000Z');
  await inductAt(ops.auth, fixedCycle, 'R2', 'F2', '2026-12-14T09:00:00.000Z');
  // Egypt DST 2026: starts 2026-04-24 00:00 (+02 -> +03), ends after 2026-10-29 (25-hour day).
  await inductAt(ops.auth, dstCycle, 'R1', 'APR23', '2026-04-23T21:59:59.000Z');
  await inductAt(ops.auth, dstCycle, 'R1', 'APR24', '2026-04-23T22:00:00.000Z');
  await inductAt(ops.auth, dstCycle, 'R1', 'OCT28', '2026-10-28T20:59:59.000Z');
  await inductAt(ops.auth, dstCycle, 'R1', 'OCT29a', '2026-10-28T21:00:00.000Z');
  await inductAt(ops.auth, dstCycle, 'R1', 'OCT29b', '2026-10-29T21:59:59.000Z');
  await inductAt(ops.auth, dstCycle, 'R1', 'OCT30', '2026-10-29T22:00:00.000Z');

  // d1 holds one shipment from each Cairo day: one assignment, two shifts.
  const a1 = await assign(ops.auth, { cycleId: volumeCycle, routeId: 'R1', driver: d1, shipments: ['A71', 'EARLY14'], assignedAt: '2026-12-14T09:00:00.000Z' });
  const a2 = await assign(ops.auth, { cycleId: volumeCycle, routeId: 'R1', driver: d2, shipments: range('A', 70), assignedAt: '2026-12-13T10:00:00.000Z' });
  d1Record = await returnAll(ops.auth, { cycleId: volumeCycle, driver: d1, assignmentId: a1.assignmentId, shipments: ['A71', 'EARLY14'] });
  d2Record = await returnAll(ops.auth, { cycleId: volumeCycle, driver: d2, assignmentId: a2.assignmentId, shipments: range('A', 70) });
  assert.ok(d1Record && d2Record, 'returns must create DAILY payroll records');

  expectStatus(await post(`/api/payroll/${d1Record.id}/submit-for-review`, owner.auth, {}), 200);
  expectStatus(await post(`/api/payroll/${d1Record.id}/approve`, owner.auth, {}), 200);
  const adj = { amount: '12.35', reason: 'fuel', sourceEventId: uid('adj') };
  expectStatus(await post(`/api/payroll/${d1Record.id}/adjustments`, owner.auth, adj), 201);
  expectStatus(await post(`/api/payroll/${d1Record.id}/adjustments`, owner.auth, adj), [200, 201]);
  expectStatus(await post(`/api/payroll/${d1Record.id}/adjustments`, owner.auth, { amount: '-0.02', reason: 'rounding', sourceEventId: uid('adj') }), 201);

  // A DRAFT row is not a recorded wage and must never be counted.
  const trapDriver = await createDriver(owner.auth);
  const trap = await assign(ops.auth, { cycleId: dstCycle, routeId: 'R1', driver: trapDriver, shipments: ['OCT30'], assignedAt: '2026-10-30T08:00:00.000Z' });
  const trapAssignment = await prisma.assignment.findFirst({ where: { cycleId: dstCycle, assignmentId: trap.assignmentId } });
  await prisma.payrollRecord.create({
    data: {
      driverId: trapDriver.id, cycleId: dstCycle, assignmentId: trapAssignment.id, period: 'DAILY', type: 'REGULAR', status: 'DRAFT',
      periodStart: new Date('2026-12-12T22:00:00.000Z'), periodEnd: new Date('2026-12-13T22:00:00.000Z'),
      routeEarnings: '99999.00', totalAmount: '99999.00',
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

const operational = (q, auth = owner.auth) => get(`/api/reports/scope/operational?${qs(q)}`, auth);
const financial = (q, auth = owner.auth) => get(`/api/reports/scope/financial?${qs(q)}`, auth);

describe('station code on cycles', () => {
  it('create normalizes, defaults to UNASSIGNED and rejects bad codes; GET config exposes it top-level', async () => {
    const cfg = expectStatus(await get(`/api/config/cycles/${volumeCycle}`, owner.auth), 200);
    assert.equal(cfg.body.stationCode, 'DAI4');
    assert.equal(cfg.body.staffingMode, 'VOLUME');
    const plain = await newCycle(owner.auth);
    assert.equal((await prisma.cycle.findUnique({ where: { id: plain } })).stationCode, 'UNASSIGNED');
    const bad = await post('/api/config/cycles', owner.auth, { name: uid('c'), date: '2026-12-13', stationCode: 'A B', operational: {}, financial: {} });
    expectStatus(bad, 400);
  });

  it('new VOLUME config without maxShipmentsPerDriver defaults to 70', async () => {
    const id = await newCycle(owner.auth, { stationCode: 'DAI4', operational: { ...VOLUME, maxShipmentsPerDriver: undefined } });
    const cfg = expectStatus(await get(`/api/config/cycles/${id}`, owner.auth), 200);
    assert.equal(cfg.body.maxShipmentsPerDriver, 70);
  });

  it('PATCH sets stationCode with history while open; frozen once work exists', async () => {
    const id = await newCycle(owner.auth);
    const res = expectStatus(await request(app).patch(`/api/config/cycles/${id}`).set(owner.auth).send({ changes: { stationCode: 'dex5' }, reason: 'station mapped' }), 200);
    assert.equal(res.body.config.stationCode, 'DEX5');
    const history = expectStatus(await get(`/api/config/cycles/${id}/history`, owner.auth), 200);
    assert.ok(JSON.stringify(history.body).includes('cycle.stationCode'));
    const frozen = await request(app).patch(`/api/config/cycles/${volumeCycle}`).set(owner.auth).send({ changes: { stationCode: 'DRO5' }, reason: 'remap' });
    assert.ok([400, 409].includes(frozen.status), `expected rejection, got ${frozen.status}`);
    assert.equal((await prisma.cycle.findUnique({ where: { id: volumeCycle } })).stationCode, 'DAI4');
    expectStatus(await request(app).patch(`/api/config/cycles/${id}`).set(owner.auth).send({ changes: { stationCode: '-bad' }, reason: 'x' }), 400);
  });

  it('GET /api/cycles filters by normalized stationCodes', async () => {
    const res = expectStatus(await get('/api/cycles?stationCodes=dgi7', owner.auth), 200);
    const items = res.body.items ?? res.body;
    assert.deepEqual(items.map((c) => c.id), [fixedCycle]);
    expectStatus(await get('/api/cycles?stationCodes=DAI4,', owner.auth), 400);
  });
});

describe('VOLUME per-driver shipment cap', () => {
  it('legacy assignment events reject a driver above maxShipmentsPerDriver across the cycle', async () => {
    const { res } = await assign(ops.auth, { cycleId: volumeCycle, routeId: 'R2', driver: d2, shipments: ['LATE13'], assignedAt: '2026-12-14T10:00:00.000Z' }, 409);
    assert.deepEqual(res.body.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 70, current: 70, requested: 1 }]);
  });

  it('driver claims enforce the cap per assignment and across the driver\'s grants in the cycle', async () => {
    const cycleId = await newCycle(owner.auth, { stationCode: 'DRO5', operational: { ...VOLUME, maxShipmentsPerDriver: 2 } });
    await induct(ops.auth, cycleId, 'R1', ['C1', 'C2', 'C3']);
    await induct(ops.auth, cycleId, 'R2', ['K1']);
    const grant = (routeId) => authorizeRoute(ops.auth, { cycleId, routeId, driverId: driverUser.driver.driverId });
    const g1 = expectStatus(await grant('R1'), 201).body.id;
    const g2 = expectStatus(await grant('R2'), 201).body.id;
    expectStatus(await post('/api/driver/claims', driverUser.auth, { routeAuthorizationId: g1, shipmentIds: ['C1', 'C2', 'C3'], sourceEventId: uid('c') }), 409);
    expectStatus(await post('/api/driver/claims', driverUser.auth, { routeAuthorizationId: g1, shipmentIds: ['C1', 'C2'], sourceEventId: uid('c') }), 201);
    const over = expectStatus(await post('/api/driver/claims', driverUser.auth, { routeAuthorizationId: g2, shipmentIds: ['K1'], sourceEventId: uid('c') }), 409);
    assert.deepEqual(over.body.details, [{ code: 'VOLUME_DRIVER_SHIPMENT_LIMIT', max: 2, current: 2, requested: 1 }]);
  });
});

describe('scope operational report', () => {
  it('VOLUME requirement is ceil(volume/70) per Cairo day, rescue ceil(regular/4); FIXED per cycle-day', async () => {
    const day13 = expectStatus(await operational({ stationCodes: 'DAI4', from: '2026-12-13', to: '2026-12-13' }), 200).body;
    assert.equal(day13.summary.inductedShipments, 72);
    assert.equal(day13.summary.requiredRegularDrivers, 2);
    assert.equal(day13.summary.requiredRescueDrivers, 1);
    const day14 = expectStatus(await operational({ stationCodes: 'DAI4', from: '2026-12-14', to: '2026-12-14' }), 200).body;
    assert.equal(day14.summary.inductedShipments, 1);
    assert.deepEqual([day14.summary.requiredRegularDrivers, day14.summary.requiredRescueDrivers], [1, 1]);
    const fixed = expectStatus(await operational({ cycleIds: fixedCycle }), 200).body;
    assert.deepEqual([fixed.summary.requiredRegularDrivers, fixed.summary.requiredRescueDrivers], [2, 4]);
  });

  it('weekly shifts and requirements equal the sum of daily reports, with a shared multi-day assignment', async () => {
    const days = ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'];
    const week = expectStatus(await operational({ stationCodes: 'DAI4', from: days[0], to: days[6] }), 200).body.summary;
    const daily = [];
    for (const d of days) daily.push(expectStatus(await operational({ stationCodes: 'DAI4', from: d, to: d }), 200).body.summary);
    for (const key of ['inductedShipments', 'requiredRegularDrivers', 'requiredRescueDrivers', 'regularDriverShiftsAssigned', 'rescueDriverShiftsAssigned']) {
      assert.equal(daily.reduce((n, s) => n + s[key], 0), week[key], key);
    }
    // d2 on the 13th; d1 on the 13th and the 14th (one assignment).
    assert.equal(week.regularDriverShiftsAssigned, 3);
    assert.equal(daily[0].regularDriverShiftsAssigned, 2);
    assert.equal(daily[1].regularDriverShiftsAssigned, 1);
    assert.equal(week.distinctRegularDrivers, 2);
    assert.equal(week.completedAssignments, 2);
    assert.deepEqual([week.requiredRegularDrivers, week.requiredRescueDrivers], [3, 2]);
  });

  it('Cairo day boundaries are half-open, including across DST changes', async () => {
    const one = async (from, to) => expectStatus(await operational({ stationCodes: 'DSTX', from, to }), 200).body.summary.inductedShipments;
    assert.equal(await one('2026-04-23', '2026-04-23'), 1);
    assert.equal(await one('2026-04-24', '2026-04-24'), 1);
    assert.equal(await one('2026-10-28', '2026-10-28'), 1);
    assert.equal(await one('2026-10-29', '2026-10-29'), 2);
    assert.equal(await one('2026-10-30', '2026-10-30'), 1);
    assert.equal(await one('2026-04-23', '2026-10-30'), 6);
  });

  it('stationCodes and cycleIds intersect; period keeps cycles dated in it or active in it', async () => {
    const both = expectStatus(await operational({ stationCodes: 'dai4, DGI7' }), 200).body;
    assert.ok([volumeCycle, fixedCycle, laterCycle].every((id) => both.cycles.some((c) => c.cycleId === id)));
    assert.equal(both.cycles.some((c) => c.cycleId === dstCycle), false);
    const none = expectStatus(await operational({ stationCodes: 'DAI4', cycleIds: fixedCycle }), 200).body;
    assert.equal(none.cycles.length, 0);
    assert.equal(none.summary.inductedShipments, 0);
    const week = expectStatus(await operational({ stationCodes: 'DAI4', from: '2026-12-13', to: '2026-12-19' }), 200).body;
    assert.equal(week.cycles.some((c) => c.cycleId === laterCycle), false);
    assert.equal(week.cycles.some((c) => c.cycleId === volumeCycle), true);
    const later = expectStatus(await operational({ cycleIds: laterCycle, from: '2026-12-25', to: '2026-12-25' }), 200).body;
    assert.deepEqual(later.cycles.map((c) => c.cycleId), [laterCycle]);
    const empty = expectStatus(await operational({ stationCodes: 'DAI4', from: '2027-01-01', to: '2027-01-07' }), 200).body;
    assert.equal(empty.summary.inductedShipments, 0);
    assert.equal(empty.cycles.length, 0);
  });

  it('rejects malformed scopes with 400', async () => {
    const unknown = expectStatus(await operational({ cycleIds: `${volumeCycle},nope-cycle` }), 400);
    assert.deepEqual(unknown.body.details.cycleIds, ['nope-cycle']);
    expectStatus(await operational({ stationCodes: 'DAI4,' }), 400);
    expectStatus(await operational({ stationCodes: 'A B' }), 400);
    expectStatus(await operational({ from: '2026-02-30' }), 400);
    expectStatus(await operational({ from: '2026-12-14', to: '2026-12-13' }), 400);
    expectStatus(await operational({ station: 'DAI4' }), 400);
    expectStatus(await financial({ stationCodes: ',' }), 400);
  });
});

describe('scope financial report', () => {
  it('sums exact recorded DAILY wages with each adjustment once; DRAFT rows and weekly summaries excluded', async () => {
    const rows = await prisma.payrollRecord.findMany({ where: { cycleId: volumeCycle, period: 'DAILY', status: { not: 'DRAFT' } }, include: { adjustments: true } });
    assert.equal(rows.length, 2);
    const adjustments = rows.flatMap((r) => r.adjustments);
    assert.equal(adjustments.length, 2);
    const sum = (list, key) => list.reduce((n, r) => n.plus(r[key]), new Prisma.Decimal(0));
    const expectedAdj = sum(adjustments, 'amount');
    assert.equal(expectedAdj.toFixed(2), '12.33');

    const res = expectStatus(await financial({ cycleIds: volumeCycle }), 200).body;
    assert.equal(res.summary.recordCount, 2);
    assert.equal(res.summary.adjustmentAmount, '12.33');
    assert.equal(res.summary.totalWagesSpent, sum(rows, 'totalAmount').plus(expectedAdj).toFixed(2));
    assert.equal(res.summary.regularRouteWages, sum(rows, 'routeEarnings').toFixed(2));
    assert.equal(res.summary.shipmentFees, sum(rows, 'shipmentIncentive').toFixed(2));
    assert.equal(res.summary.rescueWages, '0.00');
    assert.equal(res.cycles[0].stationCode, 'DAI4');
  });

  it('filters records by half-open Cairo periodStart days', async () => {
    const day13 = expectStatus(await financial({ stationCodes: 'DAI4', from: '2026-12-13', to: '2026-12-13' }), 200).body.summary;
    assert.equal(day13.recordCount, 1);
    assert.equal(day13.totalWagesSpent, normalizeMoney(d2Record.totalAmount.toFixed(2)));
    const day14 = expectStatus(await financial({ stationCodes: 'DAI4', from: '2026-12-14', to: '2026-12-14' }), 200).body.summary;
    assert.equal(day14.recordCount, 1);
    assert.equal(day14.adjustmentAmount, '12.33');
    assert.equal(day14.totalWagesSpent, new Prisma.Decimal(d1Record.totalAmount).plus('12.33').toFixed(2));
    const none = expectStatus(await financial({ stationCodes: 'DGI7' }), 200).body.summary;
    assert.equal(none.totalWagesSpent, '0.00');
    const draftOnly = expectStatus(await financial({ cycleIds: dstCycle }), 200).body.summary;
    assert.deepEqual([draftOnly.recordCount, draftOnly.totalWagesSpent], [0, '0.00']);
    assert.equal(await prisma.payrollRecord.count({ where: { cycleId: dstCycle, status: 'DRAFT' } }), 1);
  });
});

describe('scope report permissions', () => {
  it('operational needs OPERATIONS_READ/OPERATIONS and never carries money; financial needs FINANCIAL_READ', async () => {
    const q = { stationCodes: 'DAI4' };
    for (const who of [ops, viewerOps]) {
      const res = expectStatus(await operational(q, who.auth), 200);
      for (const key of MONEY_KEYS) assert.equal(hasKeyDeep(res.body, key), false, key);
      assert.equal(hasKeyDeep(res.body, 'configSnapshot'), false);
      expectStatus(await financial(q, who.auth), 403);
    }
    expectStatus(await operational(q, viewerFin.auth), 403);
    expectStatus(await financial(q, viewerFin.auth), 200);
    expectStatus(await operational(q, driverUser.auth), 403);
    expectStatus(await financial(q, driverUser.auth), 403);
    expectStatus(await request(app).get('/api/reports/scope/operational'), 401);
    const ownerOp = expectStatus(await operational(q), 200);
    for (const key of MONEY_KEYS) assert.equal(hasKeyDeep(ownerOp.body, key), false, key);
  });
});
