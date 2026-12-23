const assert = require('node:assert/strict');
const { assertSafeEnvironment } = require('../helpers/safety');

assertSafeEnvironment();

const {
  app, prisma, request, uid, now, expectStatus, normalizeMoney, bootstrapOwner, createUser, createDriverUser, newCycle, induct, authorizeRoute,
} = require('../helpers/api');

const post = (path, headers, body) => request(app).post(path).set(headers).send(body);
const get = (path, headers) => request(app).get(path).set(headers);

function hasKeyDeep(obj, key) {
  if (obj === null || typeof obj !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return true;
  return Object.values(obj).some((v) => hasKeyDeep(v, key));
}

let owner;
let ops;
let driverA;
let driverB;
let cycleId;
let otherCycleId;
const ship = (n) => `S${n}`;

beforeAll(async () => {
  owner = await bootstrapOwner();
  ops = await createUser(owner.auth, { role: 'OPERATIONS' });
  driverA = await createDriverUser(owner.auth);
  driverB = await createDriverUser(owner.auth);
  cycleId = await newCycle(owner.auth);
  otherCycleId = await newCycle(owner.auth);
  await induct(ops.auth, cycleId, 'R1', [1, 2, 3, 4].map(ship));
  await induct(ops.auth, cycleId, 'R2', ['T1']);
  await induct(ops.auth, cycleId, 'R3', ['L1']);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('integration credentials and scoped API keys', () => {
  let stationKey;
  let stationCredentialId;

  it('only the Owner can manage credentials, and the key is shown once', async () => {
    expectStatus(await post('/api/integrations/credentials', ops.auth, { name: 'x', scopes: ['STATION_INDUCT'] }), 403);
    expectStatus(await post('/api/integrations/credentials', driverA.auth, { name: 'x', scopes: ['STATION_INDUCT'] }), 403);
    expectStatus(await post('/api/integrations/credentials', owner.auth, { name: 'bad', scopes: ['PAYROLL'] }), 400);
    expectStatus(await post('/api/integrations/credentials', owner.auth, { name: 'bad', scopes: ['STATION_INDUCT'], reason: 'nope' }), 400);
    expectStatus(await post('/api/integrations/credentials', owner.auth, { name: 'bad', scopes: ['STATION_INDUCT'], cycleIds: ['missing-cycle'] }), 400);

    const res = expectStatus(await post('/api/integrations/credentials', owner.auth, { name: 'station', scopes: ['STATION_INDUCT'], cycleIds: [cycleId] }), 201);
    assert.match(res.body.apiKey, /^rpk_[A-Za-z0-9_-]{43}$/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(hasKeyDeep(res.body.credential, 'keyHash'), false);
    stationKey = res.body.apiKey;
    stationCredentialId = res.body.credential.id;

    const list = expectStatus(await get('/api/integrations/credentials', owner.auth), 200);
    const listed = list.body.items.find((c) => c.id === stationCredentialId);
    assert.deepEqual(listed.cycleIds, [cycleId]);
    assert.equal(hasKeyDeep(list.body, 'keyHash'), false);
    assert.equal(JSON.stringify(list.body).includes(stationKey), false);
    expectStatus(await get('/api/integrations/credentials', ops.auth), 403);
  });

  it('enforces scope, cycle whitelist, header exclusivity and machine-only limits', async () => {
    const key = { 'x-api-key': stationKey };
    const event = { cycleId, routeId: 'R2', shipmentId: 'T2', sourceEventId: uid('ind'), inductedAt: now() };
    const created = expectStatus(await post('/api/station/induct-events', key, event), 201);
    expectStatus(await post('/api/station/induct-events', key, event), 200);
    const audits = await prisma.auditLog.findMany({ where: { entityType: 'Shipment', entityId: created.body.shipment.id } });
    assert.equal(audits.length, 1, 'replay must not add audit rows');
    assert.equal(audits[0].integrationCredentialId, stationCredentialId);
    assert.equal(audits[0].actorId, null);

    expectStatus(await post('/api/station/induct-events', key, { ...event, cycleId: otherCycleId, sourceEventId: uid('ind') }), 403);
    expectStatus(await post('/api/on-road/assignment-events', key, {}), 403);
    expectStatus(await post('/api/station/induct-events', { ...key, ...ops.auth }, event), 400);
    expectStatus(await post('/api/station/induct-events', { 'x-api-key': 'rpk_not-a-real-key' }, event), 401);
    expectStatus(await post(`/api/station/cycles/${cycleId}/complete-induction`, key, {}), 401);
    expectStatus(await post('/api/integrations/credentials', key, { name: 'x', scopes: ['STATION_INDUCT'] }), 401);
  });

  it('strips finance from machine responses and replays, Owner replay keeps it', async () => {
    const created = expectStatus(await post('/api/integrations/credentials', owner.auth, { name: 'onroad', scopes: ['ON_ROAD_ASSIGN'] }), 201);
    const key = { 'x-api-key': created.body.apiKey };
    const event = { cycleId, routeId: 'R3', driverId: driverB.driver.driverId, assignmentId: uid('A'), assignedShipmentIds: ['L1'], assignedAt: now(), type: 'REGULAR', sourceEventId: uid('asg') };
    const res = expectStatus(await post('/api/on-road/assignment-events', key, event), 201);
    assert.ok(res.body.assignment.id);
    assert.equal(hasKeyDeep(res.body, 'configSnapshot'), false);
    const machineReplay = expectStatus(await post('/api/on-road/assignment-events', key, event), 200);
    assert.equal(hasKeyDeep(machineReplay.body, 'configSnapshot'), false);
    const opsReplay = expectStatus(await post('/api/on-road/assignment-events', ops.auth, event), 200);
    assert.equal(hasKeyDeep(opsReplay.body, 'configSnapshot'), false);
    const ownerReplay = expectStatus(await post('/api/on-road/assignment-events', owner.auth, event), 200);
    assert.equal(ownerReplay.body.duplicate, true);
    assert.ok(ownerReplay.body.assignment.configSnapshot);
  });

  it('revocation takes effect immediately and is single-shot', async () => {
    expectStatus(await post(`/api/integrations/credentials/${stationCredentialId}/revoke`, ops.auth, {}), 403);
    expectStatus(await post(`/api/integrations/credentials/${stationCredentialId}/revoke`, owner.auth, { reason: 'rotated' }), 200);
    expectStatus(await post(`/api/integrations/credentials/${stationCredentialId}/revoke`, owner.auth, {}), 409);
    expectStatus(await post('/api/station/induct-events', { 'x-api-key': stationKey }, { cycleId, routeId: 'R2', shipmentId: 'T3', sourceEventId: uid('ind'), inductedAt: now() }), 401);
    const active = expectStatus(await get('/api/integrations/credentials', owner.auth), 200);
    assert.equal(active.body.items.some((c) => c.id === stationCredentialId), false);
    const all = expectStatus(await get('/api/integrations/credentials?includeRevoked=true', owner.auth), 200);
    assert.ok(all.body.items.find((c) => c.id === stationCredentialId).revokedAt);
  });
});

describe('route authorizations, claims, results and earnings', () => {
  let grantA;
  let grantB;
  let assignmentId;

  it('Operations grants a route without exposing the config snapshot', async () => {
    expectStatus(await authorizeRoute(driverA.auth, { cycleId, routeId: 'R1', driverId: driverA.driver.driverId }), 403);
    expectStatus(await authorizeRoute(ops.auth, { cycleId, routeId: 'R1', driverId: driverA.driver.driverId, reason: 'x' }), 400);
    expectStatus(await authorizeRoute(ops.auth, { cycleId, routeId: 'NOPE', driverId: driverA.driver.driverId }), 404);
    const res = expectStatus(await authorizeRoute(ops.auth, { cycleId, routeId: 'R1', driverId: driverA.driver.driverId }), 201);
    assert.equal(hasKeyDeep(res.body, 'configSnapshot'), false);
    assert.equal(res.body.route.routeId, 'R1');
    grantA = res.body.id;
    expectStatus(await authorizeRoute(ops.auth, { cycleId, routeId: 'R1', driverId: driverA.driver.driverId }), 409);
    grantB = expectStatus(await authorizeRoute(ops.auth, { cycleId, routeId: 'R2', driverId: driverB.driver.driverId }), 201).body.id;

    const ownerList = expectStatus(await get(`/api/assignments/route-authorizations?cycleId=${cycleId}`, owner.auth), 200);
    assert.ok(ownerList.body.items.every((g) => g.configSnapshot));
    const opsList = expectStatus(await get(`/api/assignments/route-authorizations?cycleId=${cycleId}`, ops.auth), 200);
    assert.equal(hasKeyDeep(opsList.body, 'configSnapshot'), false);
  });

  it('drivers see only their own grants and available shipments', async () => {
    const mine = expectStatus(await get('/api/driver/routes', driverA.auth), 200);
    assert.deepEqual(mine.body.items.map((g) => g.id), [grantA]);
    assert.equal(mine.body.items[0].routeId, 'R1');
    assert.equal(hasKeyDeep(mine.body, 'configSnapshot'), false);
    const shipments = expectStatus(await get(`/api/driver/routes/${grantA}/shipments`, driverA.auth), 200);
    assert.deepEqual(shipments.body.items.map((s) => s.shipmentId).sort(), ['S1', 'S2', 'S3', 'S4']);
    expectStatus(await get(`/api/driver/routes/${grantA}/shipments`, driverB.auth), 403);
    expectStatus(await get('/api/driver/routes', ops.auth), 403);
  });

  it('claims are idempotent per driver, append in order and reject conflicts', async () => {
    const claim = { routeAuthorizationId: grantA, shipmentIds: ['S1'], sourceEventId: 'claim-1' };
    const first = expectStatus(await post('/api/driver/claims', driverA.auth, claim), 201);
    assert.equal(first.body.created, true);
    assert.equal(first.body.assignment.claimMode, true);
    assert.equal(hasKeyDeep(first.body, 'configSnapshot'), false);
    assignmentId = first.body.assignment.id;

    const replay = expectStatus(await post('/api/driver/claims', driverA.auth, claim), 200);
    assert.equal(replay.body.duplicate, true);
    assert.equal(replay.body.assignment.id, assignmentId);
    expectStatus(await post('/api/driver/claims', driverA.auth, { ...claim, shipmentIds: ['S2'] }), 409);
    expectStatus(await post('/api/driver/claims', driverB.auth, claim), 403);

    // Same sourceEventId from another driver is a separate namespace, not a replay.
    const other = expectStatus(await post('/api/driver/claims', driverB.auth, { routeAuthorizationId: grantB, shipmentIds: ['T1'], sourceEventId: 'claim-1' }), 201);
    assert.notEqual(other.body.assignment.id, assignmentId);
    expectStatus(await post('/api/driver/claims', driverB.auth, { routeAuthorizationId: grantB, shipmentIds: ['S4'], sourceEventId: uid('c') }), 400);

    const append = expectStatus(await post('/api/driver/claims', driverA.auth, { routeAuthorizationId: grantA, shipmentIds: ['S3', 'S2'], sourceEventId: 'claim-2' }), 201);
    assert.equal(append.body.created, false);
    assert.equal(append.body.assignment.id, assignmentId);
    assert.deepEqual(append.body.assignment.assignedShipmentIds, ['S1', 'S2', 'S3']);
    assert.equal(append.body.assignment.assignedCount, 3);

    const taken = expectStatus(await post('/api/driver/claims', driverA.auth, { routeAuthorizationId: grantA, shipmentIds: ['S1'], sourceEventId: uid('c') }), 409);
    assert.deepEqual(taken.body.details.unavailableShipmentIds, ['S1']);
    expectStatus(await post(`/api/assignments/route-authorizations/${grantA}/revoke`, ops.auth, {}), 409);
    assert.equal(await prisma.assignmentShipment.count({ where: { assignmentId } }), 3);
  });

  it('accepts partial results, freezes claims, and finalizes payroll once', async () => {
    const path = `/api/driver/assignments/${assignmentId}/results`;
    expectStatus(await post(path, driverB.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED' }], sourceEventId: uid('r') }), 403);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'RETURNED' }], sourceEventId: uid('r') }), 400);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'LOST', reason: 'x' }], sourceEventId: uid('r') }), 400);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S4', outcome: 'DELIVERED' }], sourceEventId: uid('r') }), 400);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED', deliveredAt: '2000-01-01T00:00:00Z' }], sourceEventId: uid('r') }), 400);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED' }], sourceEventId: uid('r'), returnedAt: now() }), 400);

    const partial = expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED' }], sourceEventId: 'res-1' }), 201);
    assert.equal(partial.body.finalized, false);
    assert.equal(partial.body.pendingCount, 2);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED' }], sourceEventId: 'res-1' }), 200);
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED' }], sourceEventId: uid('r') }), 409);
    expectStatus(await post('/api/driver/claims', driverA.auth, { routeAuthorizationId: grantA, shipmentIds: ['S4'], sourceEventId: uid('c') }), 409);
    assert.equal(await prisma.payrollRecord.count({ where: { assignmentId } }), 0);

    const final = { results: [{ shipmentId: 'S2', outcome: 'DELIVERED' }, { shipmentId: 'S3', outcome: 'UNDELIVERED', reason: 'Customer unavailable' }], sourceEventId: 'res-2' };
    const done = expectStatus(await post(path, driverA.auth, final), 201);
    assert.equal(done.body.finalized, true);
    assert.deepEqual([done.body.delivered, done.body.returned, done.body.unresolved], [2, 1, 0]);
    assert.equal(normalizeMoney(done.body.payroll.totalAmount), '270.00');
    const replay = expectStatus(await post(path, driverA.auth, final), 200);
    assert.equal(replay.body.duplicate, true);
    assert.equal(await prisma.payrollRecord.count({ where: { assignmentId, period: 'DAILY' } }), 1);
    const s3 = await prisma.shipment.findFirst({ where: { cycleId, shipmentId: 'S3' } });
    assert.equal(s3.status, 'RETURNED');
    expectStatus(await post(path, driverA.auth, { results: [{ shipmentId: 'S1', outcome: 'DELIVERED' }], sourceEventId: uid('r') }), 409);
  });

  it('driver self views show own data only', async () => {
    const assignments = expectStatus(await get('/api/driver/assignments', driverA.auth), 200);
    assert.deepEqual(assignments.body.items.map((a) => a.id), [assignmentId]);
    assert.equal(hasKeyDeep(assignments.body, 'configSnapshot'), false);
    const history = expectStatus(await get('/api/driver/history', driverA.auth), 200);
    assert.equal(history.body.items[0].results.length, 3);
    const earnings = expectStatus(await get('/api/driver/earnings', driverA.auth), 200);
    assert.equal(earnings.body.driverId, driverA.driver.driverId);
    assert.equal(earnings.body.truncated, false);
    assert.equal(earnings.body.daily.length, 1);
    assert.equal(normalizeMoney(earnings.body.daily[0].netAmount), '270.00');
    assert.ok(earnings.body.daily[0].calculationBreakdown);
    assert.equal(normalizeMoney(earnings.body.cycles.find((c) => c.cycleId === cycleId).totalAmount), '270.00');
    expectStatus(await get('/api/driver/earnings?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z', driverA.auth), 400);

    const other = expectStatus(await get('/api/driver/earnings', driverB.auth), 200);
    assert.equal(other.body.daily.length, 0);
    const otherAssignments = expectStatus(await get('/api/driver/assignments', driverB.auth), 200);
    assert.equal(otherAssignments.body.items.some((a) => a.id === assignmentId), false);
  });

  it('enforces maxShipmentsPerDriver from the grant snapshot and revokes unused grants', async () => {
    const capped = await newCycle(owner.auth, { operational: { maxShipmentsPerDriver: 1 } });
    await induct(ops.auth, capped, 'M1', ['M-1', 'M-2']);
    const grant = expectStatus(await authorizeRoute(ops.auth, { cycleId: capped, routeId: 'M1', driverId: driverA.driver.driverId }), 201).body.id;
    expectStatus(await post('/api/driver/claims', driverA.auth, { routeAuthorizationId: grant, shipmentIds: ['M-1', 'M-2'], sourceEventId: uid('c') }), 409);

    const unused = expectStatus(await authorizeRoute(ops.auth, { cycleId: capped, routeId: 'M1', driverId: driverB.driver.driverId, type: 'RESCUE' }), 201).body.id;
    expectStatus(await post(`/api/assignments/route-authorizations/${unused}/revoke`, driverB.auth, {}), 403);
    expectStatus(await post(`/api/assignments/route-authorizations/${unused}/revoke`, ops.auth, { reason: 'not needed' }), 200);
    expectStatus(await post(`/api/assignments/route-authorizations/${unused}/revoke`, owner.auth, {}), 409);
    const routes = expectStatus(await get('/api/driver/routes', driverB.auth), 200);
    assert.equal(routes.body.items.some((g) => g.id === unused), false);
    expectStatus(await get(`/api/driver/routes/${unused}/shipments`, driverB.auth), 409);
    expectStatus(await authorizeRoute(ops.auth, { cycleId: capped, routeId: 'M1', driverId: driverB.driver.driverId, type: 'RESCUE' }), 409);
  });
});
