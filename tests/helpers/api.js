// HTTP fixtures for tests/api suites. Load only after assertSafeEnvironment().
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const prisma = require('../../src/config/prisma');
const app = require('../../src/app');

const PASSWORD = 'Test-Password-123!';
const RUN = Date.now().toString(36);
let seq = 0;
const uid = (prefix) => `${prefix}-${RUN}-${++seq}`;
const now = () => new Date().toISOString();

const OPERATIONAL = {
  regularDriversPerRoute: 1,
  minShipmentsPerDriver: 1,
  maxShipmentsPerDriver: 100,
  maxRescueDrivers: 4,
  multiDriverPerRoute: true,
};
const FINANCIAL = {
  fixedWagePerRegularRoute: '250.00',
  incentivePerDeliveredShipment: '10.00',
  fixedRescueWage: '100.00',
  rescueDeliveryIncentive: '0.00',
  cycleBudget: '10000.00',
  currency: 'EGP',
};

function expectStatus(res, allowed) {
  const list = [].concat(allowed);
  assert.ok(list.includes(res.status), `${res.req?.method} ${res.req?.path}: expected ${list.join('/')} got ${res.status}: ${JSON.stringify(res.body)}`);
  return res;
}

function normalizeMoney(value) {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(String(value));
  assert.ok(match, `not a decimal money value: ${value}`);
  const frac = (match[3] || '').padEnd(2, '0');
  assert.ok(/^0*$/.test(frac.slice(2)), `more than 2 significant decimals: ${value}`);
  const isZero = BigInt(match[2]) === 0n && !/[1-9]/.test(frac);
  return `${match[1] && !isZero ? '-' : ''}${BigInt(match[2])}.${frac.slice(0, 2)}`;
}

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function login(email, password = PASSWORD) {
  const res = expectStatus(await request(app).post('/api/auth/login').send({ email, password }), 200);
  return bearer(res.body.token);
}

async function bootstrapOwner() {
  assert.equal(await prisma.user.count(), 0, 'API suites require a fresh private database');
  const owner = await prisma.user.create({
    data: { email: `owner-${RUN}@routepay.test`, passwordHash: await bcrypt.hash(PASSWORD, 4), name: 'Owner', role: 'OWNER' },
  });
  return { id: owner.id, email: owner.email, auth: await login(owner.email) };
}

async function createUser(ownerAuth, spec) {
  const email = `${uid(spec.role.toLowerCase())}@routepay.test`;
  const res = expectStatus(
    await request(app).post('/api/auth/users').set(ownerAuth).send({ email, password: PASSWORD, name: spec.role, reason: 'test fixture', ...spec }),
    201
  );
  const id = res.body?.user?.id ?? res.body?.id;
  assert.ok(id, `user id missing: ${JSON.stringify(res.body)}`);
  return { id, email, auth: await login(email) };
}

async function createDriver(ownerAuth, driverId = uid('DRV')) {
  const res = expectStatus(await request(app).post('/api/drivers').set(ownerAuth).send({ driverId, name: `Driver ${driverId}` }), 201);
  return { driverId, id: res.body?.driver?.id ?? res.body.id };
}

async function createDriverUser(ownerAuth) {
  const driver = await createDriver(ownerAuth);
  const user = await createUser(ownerAuth, { role: 'DRIVER', driverId: driver.id });
  return { ...user, driver };
}

async function newCycle(ownerAuth, { operational = {}, financial = {}, ...rest } = {}) {
  const res = expectStatus(
    await request(app).post('/api/config/cycles').set(ownerAuth).send({
      name: uid('cycle'),
      date: now().slice(0, 10),
      operational: { ...OPERATIONAL, ...operational },
      financial: { ...FINANCIAL, ...financial },
      ...rest,
    }),
    201
  );
  return res.body.cycle.id;
}

async function induct(headers, cycleId, routeId, shipmentIds) {
  for (const shipmentId of shipmentIds) {
    expectStatus(
      await request(app).post('/api/station/induct-events').set(headers).send({ cycleId, routeId, shipmentId, sourceEventId: uid('ind'), inductedAt: now() }),
      [200, 201]
    );
  }
}

async function authorizeRoute(headers, body) {
  return request(app).post('/api/assignments/route-authorizations').set(headers).send(body);
}

module.exports = {
  app, prisma, request, PASSWORD, RUN, uid, now, OPERATIONAL, FINANCIAL,
  expectStatus, normalizeMoney, bearer, login, bootstrapOwner, createUser, createDriver, createDriverUser, newCycle, induct, authorizeRoute,
};
