const assert = require('node:assert/strict');
const { assertSafeEnvironment } = require('../helpers/safety');

assertSafeEnvironment();

const request = require('supertest');
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const prisma = require('../../src/config/prisma');
const app = require('../../src/app');
const stationService = require('../../src/services/stationIntegrationService');

const PASSWORD = 'Test-Password-123!';
const RUN = Date.now().toString(36);
const DAY = '2026-11-23T00:00:00.000Z';

const OPERATIONAL = {
  regularDriversPerRoute: 1,
  minShipmentsPerDriver: 1,
  maxShipmentsPerDriver: 100,
  maxRescueDrivers: 4,
  multiDriverPerRoute: false,
};
const FINANCIAL = {
  fixedWagePerRegularRoute: '250.00',
  incentivePerDeliveredShipment: '10.00',
  fixedRescueWage: '100.00',
  rescueDeliveryIncentive: '0.00',
  cycleBudget: '10000.00',
  currency: 'EGP',
};

// Former ADMIN maps to OPERATIONS; former FINANCE and STATION_MANAGER are
// read-only VIEWERs whose access depends on explicit grants.
const STAFF = {
  OPERATIONS: { role: 'OPERATIONS' },
  FINANCE_VIEWER: { role: 'VIEWER', viewerPermissions: ['FINANCIAL_READ', 'PAYROLL_READ'] },
  OPS_VIEWER: { role: 'VIEWER', viewerPermissions: ['OPERATIONS_READ'] },
};
const NON_OWNERS = Object.keys(STAFF);

const tokens = {};
const users = {};
let seq = 0;
const uid = (prefix) => `${prefix}-${RUN}-${++seq}`;
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));

function normalizeMoney(value) {
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(String(value));
  assert.ok(match, `not a decimal money value: ${value}`);
  const frac = (match[3] || '').padEnd(2, '0');
  assert.ok(/^0*$/.test(frac.slice(2)), `more than 2 significant decimals: ${value}`);
  const isZero = BigInt(match[2]) === 0n && !/[1-9]/.test(frac);
  return `${match[1] && !isZero ? '-' : ''}${BigInt(match[2])}.${frac.slice(0, 2)}`;
}

function findDeep(obj, key) {
  if (obj === null || typeof obj !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const v of Object.values(obj)) {
    const found = findDeep(v, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function idOf(body, key) {
  return body?.[key]?.id ?? body?.record?.id ?? body?.id;
}

function auth(role) {
  return { Authorization: `Bearer ${tokens[role]}` };
}

function expectStatus(res, allowed) {
  const list = Array.isArray(allowed) ? allowed : [allowed];
  assert.ok(list.includes(res.status), `expected ${list.join('/')} got ${res.status}: ${JSON.stringify(res.body)}`);
}

function toCsv(rows) {
  const headers = Object.keys(rows[0]);
  return [headers.join(','), ...rows.map((r) => headers.map((h) => r[h]).join(','))].join('\n');
}

function login(email, password = PASSWORD) {
  return request(app).post('/api/auth/login').send({ email, password });
}

function createCycle(role, { operational = {}, financial = {}, ...rest } = {}) {
  return request(app)
    .post('/api/config/cycles')
    .set(auth(role))
    .send({
      name: uid('cycle'),
      date: DAY,
      operational: { ...OPERATIONAL, ...operational },
      financial: { ...FINANCIAL, ...financial },
      ...rest,
    });
}

async function newCycle(overrides) {
  const res = await createCycle('OWNER', overrides);
  expectStatus(res, 201);
  const id = idOf(res.body, 'cycle');
  assert.ok(id, 'cycle id missing from create response');
  return id;
}

function induct(cycleId, routeId, shipmentId, sourceEventId = uid('ind')) {
  return request(app)
    .post('/api/station/induct-events')
    .set(auth('OPERATIONS'))
    .send({ cycleId, routeId, shipmentId, sourceEventId, inductedAt: DAY });
}

async function inductMany(cycleId, routeId, shipmentIds) {
  for (const shipmentId of shipmentIds) {
    expectStatus(await induct(cycleId, routeId, shipmentId), [200, 201]);
  }
}

async function createDriver(driverId = uid('DRV'), role = 'OWNER') {
  const res = await request(app).post('/api/drivers').set(auth(role)).send({ driverId, name: `Driver ${driverId}` });
  expectStatus(res, 201);
  return { driverId, id: idOf(res.body, 'driver') };
}

function assignment(cycleId, routeId, driverId, assignedShipmentIds, extra = {}) {
  return request(app)
    .post('/api/on-road/assignment-events')
    .set(auth('OPERATIONS'))
    .send({
      cycleId,
      routeId,
      driverId,
      assignmentId: uid('ASG'),
      type: 'REGULAR',
      assignedShipmentIds,
      assignedAt: DAY,
      sourceEventId: uid('asg-evt'),
      ...extra,
    });
}

function returnEvent(body, role = 'OPERATIONS') {
  return request(app).post('/api/on-road/return-events').set(auth(role)).send(body);
}

function payrollForAssignment(cycleId, assignmentId) {
  return prisma.payrollRecord.findFirst({ where: { period: 'DAILY', assignment: { cycleId, assignmentId } } });
}

describe('RoutePay backend integration', () => {
  beforeAll(async () => {
    assert.equal(await prisma.user.count(), 0, 'integration suite requires a fresh database with no users');
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('owner bootstrap and authentication', () => {
    it('creates the single Owner directly and the SQL unique index rejects a second OWNER', async () => {
      users.OWNER = await prisma.user.create({
        data: {
          email: `owner-${RUN}@routepay.test`,
          passwordHash: await bcrypt.hash(PASSWORD, 10),
          name: 'Owner',
          role: 'OWNER',
        },
      });
      await assert.rejects(
        prisma.user.create({
          data: {
            email: `owner2-${RUN}@routepay.test`,
            passwordHash: await bcrypt.hash(PASSWORD, 10),
            name: 'Second Owner',
            role: 'OWNER',
          },
        })
      );
      assert.equal(await prisma.user.count({ where: { role: 'OWNER' } }), 1);
    });

    it('logs in the Owner and rejects a wrong password', async () => {
      const bad = await login(users.OWNER.email, 'wrong-password');
      expectStatus(bad, 401);
      assert.equal(bad.body.token, undefined);

      const res = await login(users.OWNER.email);
      expectStatus(res, 200);
      assert.ok(res.body.token);
      assert.equal(res.body.user.role, 'OWNER');
      tokens.OWNER = res.body.token;
    });

    it('lets only the Owner create staff users for every staff role', async () => {
      for (const [key, spec] of Object.entries(STAFF)) {
        const email = `${key.toLowerCase()}-${RUN}@routepay.test`;
        const res = await request(app)
          .post('/api/auth/users')
          .set(auth('OWNER'))
          .send({ email, password: PASSWORD, name: key, ...spec, reason: 'onboard staff' });
        expectStatus(res, 201);
        const id = idOf(res.body, 'user');
        assert.ok(id);
        assert.equal(JSON.stringify(res.body).includes('passwordHash'), false, 'password hash must not leak');
        users[key] = { id, email };
      }

      for (const legacyRole of ['ADMIN', 'FINANCE', 'STATION_MANAGER']) {
        const legacy = await request(app)
          .post('/api/auth/users')
          .set(auth('OWNER'))
          .send({ email: `${legacyRole.toLowerCase()}-${RUN}@routepay.test`, password: PASSWORD, name: legacyRole, role: legacyRole, reason: 'x' });
        expectStatus(legacy, 400);
      }

      tokens.OPERATIONS = (await login(users.OPERATIONS.email)).body.token;
      const byOperations = await request(app)
        .post('/api/auth/users')
        .set(auth('OPERATIONS'))
        .send({ email: `nope-${RUN}@routepay.test`, password: PASSWORD, name: 'Nope', role: 'OPERATIONS', reason: 'x' });
      expectStatus(byOperations, 403);

      const ownerRole = await request(app)
        .post('/api/auth/users')
        .set(auth('OWNER'))
        .send({ email: `owner3-${RUN}@routepay.test`, password: PASSWORD, name: 'Owner 3', role: 'OWNER', reason: 'x' });
      expectStatus(ownerRole, [400, 403, 409]);

      const anonymous = await request(app)
        .post('/api/auth/users')
        .send({ email: `anon-${RUN}@routepay.test`, password: PASSWORD, name: 'Anon', role: 'OPERATIONS', reason: 'x' });
      expectStatus(anonymous, 401);
      assert.equal(await prisma.user.count(), 1 + NON_OWNERS.length);
    });

    it('logs in every staff role and returns that role', async () => {
      for (const [key, spec] of Object.entries(STAFF)) {
        const res = await login(users[key].email);
        expectStatus(res, 200);
        assert.equal(res.body.user.role, spec.role);
        assert.deepEqual([...(res.body.user.permissions || [])].sort(), [...(spec.viewerPermissions || [])].sort());
        tokens[key] = res.body.token;
      }
    });

    it('only the Owner may PATCH users', async () => {
      for (const key of NON_OWNERS) {
        const res = await request(app)
          .patch(`/api/auth/users/${users.OPS_VIEWER.id}`)
          .set(auth(key))
          .send({ viewerPermissions: ['OPERATIONS_READ', 'FINANCIAL_READ'], reason: 'self escalation' });
        expectStatus(res, 403);
      }
      const grants = await prisma.viewerPermission.findMany({ where: { userId: users.OPS_VIEWER.id } });
      assert.deepEqual(grants.map((g) => g.permission), ['OPERATIONS_READ']);

      const noReason = await request(app)
        .patch(`/api/auth/users/${users.OPS_VIEWER.id}`)
        .set(auth('OWNER'))
        .send({ name: 'No Reason' });
      expectStatus(noReason, 400);
    });

    it('payroll approval can never be delegated: canApprovePayroll true is rejected for every role', async () => {
      for (const spec of Object.values(STAFF)) {
        const grant = await request(app)
          .post('/api/auth/users')
          .set(auth('OWNER'))
          .send({ email: `grant-${spec.role}-${uid('u')}@routepay.test`, password: PASSWORD, name: 'Grant', ...spec, canApprovePayroll: true, reason: 'x' });
        expectStatus(grant, 400);
      }
      const patch = await request(app)
        .patch(`/api/auth/users/${users.FINANCE_VIEWER.id}`)
        .set(auth('OWNER'))
        .send({ canApprovePayroll: true, reason: 'approver' });
      expectStatus(patch, 400);

      const email = `legacy-flag-${RUN}@routepay.test`;
      const created = await request(app)
        .post('/api/auth/users')
        .set(auth('OWNER'))
        .send({ email, password: PASSWORD, name: 'Legacy Flag', role: 'VIEWER', viewerPermissions: ['PAYROLL_READ'], canApprovePayroll: false, reason: 'legacy client' });
      expectStatus(created, 201);
      const row = await prisma.user.findUnique({ where: { email } });
      assert.equal(row.canApprovePayroll, false);
      assert.equal(await prisma.user.count({ where: { canApprovePayroll: true } }), 0);
    });

    it('deactivating a user revokes their existing JWT', async () => {
      const email = `temp-${RUN}@routepay.test`;
      const created = await request(app)
        .post('/api/auth/users')
        .set(auth('OWNER'))
        .send({ email, password: PASSWORD, name: 'Temp', role: 'OPERATIONS', reason: 'temporary' });
      expectStatus(created, 201);
      const tempId = idOf(created.body, 'user');
      const bearer = `Bearer ${(await login(email)).body.token}`;

      expectStatus(await request(app).get('/api/drivers').set('Authorization', bearer), 200);
      const deactivate = await request(app)
        .patch(`/api/auth/users/${tempId}`)
        .set(auth('OWNER'))
        .send({ isActive: false, reason: 'left company' });
      expectStatus(deactivate, 200);

      expectStatus(await request(app).get('/api/drivers').set('Authorization', bearer), 401);
      expectStatus(await login(email), [401, 403]);
    });

    it('changing a password revokes existing bearer tokens', async () => {
      const email = `pw-${RUN}@routepay.test`;
      const created = await request(app)
        .post('/api/auth/users')
        .set(auth('OWNER'))
        .send({ email, password: PASSWORD, name: 'Password Rotation', role: 'OPERATIONS', reason: 'password test' });
      expectStatus(created, 201);
      const userId = idOf(created.body, 'user');
      const oldBearer = `Bearer ${(await login(email)).body.token}`;
      expectStatus(await request(app).get('/api/drivers').set('Authorization', oldBearer), 200);

      const newPassword = 'Rotated-Password-456!';
      const change = await request(app)
        .patch(`/api/auth/users/${userId}`)
        .set(auth('OWNER'))
        .send({ password: newPassword, reason: 'credential rotation' });
      expectStatus(change, 200);
      assert.equal(JSON.stringify(change.body).includes('passwordHash'), false);

      expectStatus(await request(app).get('/api/drivers').set('Authorization', oldBearer), 401);
      expectStatus(await login(email), 401);
      const fresh = await login(email, newPassword);
      expectStatus(fresh, 200);
      expectStatus(await request(app).get('/api/drivers').set('Authorization', `Bearer ${fresh.body.token}`), 200);
      expectStatus(await request(app).get('/api/drivers').set(auth('OPERATIONS')), 200);
    });
  });

  describe('driver profiles', () => {
    it('supports CRUD for OWNER, read-only for OPERATIONS and OPERATIONS_READ viewers, soft-deactivates on DELETE', async () => {
      const driverId = uid('DRV');
      for (const key of NON_OWNERS) {
        expectStatus(await request(app).post('/api/drivers').set(auth(key)).send({ driverId, name: 'Ali' }), 403);
      }
      const created = await request(app).post('/api/drivers').set(auth('OWNER')).send({ driverId, name: 'Ali' });
      expectStatus(created, 201);
      const id = idOf(created.body, 'driver');
      assert.ok(id);

      expectStatus(await request(app).post('/api/drivers').set(auth('OWNER')).send({ driverId, name: 'Dup' }), 409);

      for (const role of ['OWNER', 'OPERATIONS', 'OPS_VIEWER']) {
        const list = await request(app).get('/api/drivers').set(auth(role));
        expectStatus(list, 200);
        assert.ok(JSON.stringify(list.body).includes(driverId));
        const one = await request(app).get(`/api/drivers/${id}`).set(auth(role));
        expectStatus(one, 200);
        assert.equal(findDeep(one.body, 'driverId'), driverId);
      }
      expectStatus(await request(app).get('/api/drivers').set(auth('FINANCE_VIEWER')), 403);

      const patched = await request(app).patch(`/api/drivers/${id}`).set(auth('OWNER')).send({ name: 'Ali Updated' });
      expectStatus(patched, 200);
      assert.equal(findDeep(patched.body, 'name'), 'Ali Updated');

      for (const key of NON_OWNERS) {
        expectStatus(await request(app).patch(`/api/drivers/${id}`).set(auth(key)).send({ name: 'x' }), 403);
        expectStatus(await request(app).delete(`/api/drivers/${id}`).set(auth(key)), 403);
      }

      expectStatus(await request(app).delete(`/api/drivers/${id}`).set(auth('OWNER')), 200);
      const row = await prisma.driver.findUnique({ where: { id } });
      assert.ok(row, 'DELETE must soft-deactivate, not hard-delete');
      assert.equal(row.isActive, false);
    });
  });

  describe('owner cycle configuration', () => {
    it('creates a cycle without maxTotalCapacity and one with it', async () => {
      const cycleId = await newCycle();
      const config = await prisma.cycleConfig.findUnique({ where: { cycleId } });
      assert.equal(config.regularDriversPerRoute, 1);
      assert.equal(config.minShipmentsPerDriver, 1);
      assert.equal(config.maxShipmentsPerDriver, 100);
      assert.equal(config.maxRescueDrivers, 4);
      assert.equal(config.multiDriverPerRoute, false);
      assert.equal(normalizeMoney(config.fixedWagePerRegularRoute), '250.00');
      assert.equal(normalizeMoney(config.incentivePerDeliveredShipment), '10.00');
      assert.equal(normalizeMoney(config.fixedRescueWage), '100.00');
      assert.equal(normalizeMoney(config.rescueDeliveryIncentive), '0.00');
      assert.equal(normalizeMoney(config.cycleBudget), '10000.00');
      assert.equal(config.currency, 'EGP');

      const capped = await newCycle({ operational: { maxTotalCapacity: 500 } });
      assert.equal((await prisma.cycleConfig.findUnique({ where: { cycleId: capped } })).maxTotalCapacity, 500);
    });

    it('rejects unknown fields at any level with 400 and creates nothing', async () => {
      const before = await prisma.cycle.count();
      expectStatus(await createCycle('OWNER', { bogus: true }), 400);
      expectStatus(await createCycle('OWNER', { operational: { bogusOp: 1 } }), 400);
      expectStatus(await createCycle('OWNER', { financial: { bogusFin: '1.00' } }), 400);
      expectStatus(await createCycle('OWNER', { financial: { fixedWagePerRegularRoute: '250.001' } }), 400);
      assert.equal(await prisma.cycle.count(), before);
    });

    it('forbids non-owners from creating cycles', async () => {
      for (const role of NON_OWNERS) {
        expectStatus(await createCycle(role), 403);
      }
    });

    it('records creation history and tracks owner edits; non-owner edits are 403', async () => {
      const cycleId = await newCycle();
      const historyOf = async () => {
        const res = await request(app).get(`/api/config/cycles/${cycleId}/history`).set(auth('OWNER'));
        expectStatus(res, 200);
        return Array.isArray(res.body) ? res.body : res.body.history;
      };
      const initial = await historyOf();
      assert.ok(initial.length > 0, 'cycle creation must write history rows');

      const reason = `raise cap ${RUN}`;
      const edit = await request(app)
        .patch(`/api/config/cycles/${cycleId}`)
        .set(auth('OWNER'))
        .send({ changes: { maxShipmentsPerDriver: 90 }, reason });
      expectStatus(edit, 200);
      const updated = await historyOf();
      assert.ok(updated.length > initial.length);
      const row = updated.find((h) => h.fieldName === 'maxShipmentsPerDriver' && h.reason === reason);
      assert.ok(row, 'edit history row missing');
      assert.equal(String(row.previousValue), '100');
      assert.equal(String(row.newValue), '90');
      assert.ok(row.changedById);

      for (const role of NON_OWNERS) {
        const res = await request(app)
          .patch(`/api/config/cycles/${cycleId}`)
          .set(auth(role))
          .send({ changes: { maxShipmentsPerDriver: 80 }, reason: 'nope' });
        expectStatus(res, 403);
      }
      const unknown = await request(app)
        .patch(`/api/config/cycles/${cycleId}`)
        .set(auth('OWNER'))
        .send({ changes: { bogus: 1 }, reason: 'bad' });
      expectStatus(unknown, 400);
      assert.equal((await prisma.cycleConfig.findUnique({ where: { cycleId } })).maxShipmentsPerDriver, 90);
    });
  });

  describe('station induct, assignment, return and payroll lifecycle', () => {
    const ctx = {};
    const payrollOf = (body) => body?.record ?? body?.payroll ?? body;

    it('ingests induct events idempotently with external route ids', async () => {
      ctx.cycleId = await newCycle();
      ctx.route = uid('RT');
      ctx.otherRoute = uid('RT');
      ctx.shipments = range(70, () => uid('SHP'));
      ctx.otherShipments = range(2, () => uid('SHP'));

      const firstEvent = uid('ind');
      const concurrent = await Promise.all([
        induct(ctx.cycleId, ctx.route, ctx.shipments[0], firstEvent),
        induct(ctx.cycleId, ctx.route, ctx.shipments[0], firstEvent),
      ]);
      concurrent.forEach((res) => expectStatus(res, [200, 201]));
      expectStatus(await induct(ctx.cycleId, ctx.route, ctx.shipments[0], firstEvent), [200, 201]);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 1);

      const conflict = await induct(ctx.cycleId, ctx.otherRoute, ctx.shipments[0], firstEvent);
      expectStatus(conflict, 409);
      const missingRoute = await request(app)
        .post('/api/station/induct-events')
        .set(auth('OPERATIONS'))
        .send({ cycleId: ctx.cycleId, shipmentId: uid('SHP'), sourceEventId: uid('ind'), inductedAt: DAY });
      expectStatus(missingRoute, 400);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 1);

      await inductMany(ctx.cycleId, ctx.route, ctx.shipments.slice(1));
      await inductMany(ctx.cycleId, ctx.otherRoute, ctx.otherShipments);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 72);
      const route = await prisma.route.findFirst({ where: { cycleId: ctx.cycleId, routeId: ctx.route } });
      assert.equal(route.shipmentCount, 70);
    });

    it('rejects induct events whose cycleId is not a UUID', async () => {
      expectStatus(await induct('not-a-uuid', ctx.route, uid('SHP')), [400, 404]);
    });

    it('stops accepting new induct events after complete-induction', async () => {
      const res = await request(app)
        .post(`/api/station/cycles/${ctx.cycleId}/complete-induction`)
        .set(auth('OPERATIONS'));
      expectStatus(res, 200);
      expectStatus(await induct(ctx.cycleId, ctx.route, uid('SHP')), 409);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 72);
    });

    it('validates assignment events before creating anything', async () => {
      ctx.driver = await createDriver();
      ctx.otherDriver = await createDriver();
      const before = await prisma.assignment.count();

      expectStatus(await assignment(ctx.cycleId, ctx.route, uid('NO-DRV'), ctx.shipments), 404);
      expectStatus(
        await assignment(ctx.cycleId, ctx.route, ctx.driver.driverId, [...ctx.shipments.slice(0, 69), uid('GHOST')]),
        400
      );
      expectStatus(
        await assignment(ctx.cycleId, ctx.route, ctx.driver.driverId, [...ctx.shipments.slice(0, 69), ctx.otherShipments[0]]),
        400
      );
      expectStatus(await assignment(ctx.cycleId, uid('NO-RT'), ctx.driver.driverId, ctx.shipments), [400, 404]);
      expectStatus(await assignment(ctx.cycleId, ctx.route, ctx.driver.driverId, []), 400);
      assert.equal(await prisma.assignment.count(), before);
    });

    it('creates the regular assignment for 70 inducted shipments', async () => {
      ctx.assignmentExt = uid('ASG');
      ctx.assignmentBody = {
        cycleId: ctx.cycleId,
        routeId: ctx.route,
        driverId: ctx.driver.driverId,
        assignmentId: ctx.assignmentExt,
        type: 'REGULAR',
        assignedShipmentIds: ctx.shipments,
        assignedAt: DAY,
        sourceEventId: uid('asg-evt'),
      };
      const res = await request(app).post('/api/on-road/assignment-events').set(auth('OPERATIONS')).send(ctx.assignmentBody);
      expectStatus(res, 201);
      const row = await prisma.assignment.findFirst({ where: { cycleId: ctx.cycleId, assignmentId: ctx.assignmentExt } });
      assert.ok(row);
      assert.equal(row.assignedCount, 70);
      ctx.assignmentInternalId = row.id;

      expectStatus(await request(app).post('/api/on-road/assignment-events').set(auth('OPERATIONS')).send(ctx.assignmentBody), [200, 201]);
      const changed = { ...ctx.assignmentBody, assignedShipmentIds: ctx.shipments.slice(0, 69) };
      expectStatus(await request(app).post('/api/on-road/assignment-events').set(auth('OPERATIONS')).send(changed), 409);
      const replayNewKey = { ...ctx.assignmentBody, sourceEventId: uid('asg-evt') };
      const replayRes = await request(app).post('/api/on-road/assignment-events').set(auth('OPERATIONS')).send(replayNewKey);
      expectStatus(replayRes, [200, 201]);
      assert.equal(replayRes.body.duplicate, true);
      const conflictNewKey = { ...changed, sourceEventId: uid('asg-evt') };
      expectStatus(await request(app).post('/api/on-road/assignment-events').set(auth('OPERATIONS')).send(conflictNewKey), 409);
      assert.equal(await prisma.assignment.count({ where: { cycleId: ctx.cycleId } }), 1);
    });

    it('rejects config edits once assignments exist (409)', async () => {
      const res = await request(app)
        .patch(`/api/config/cycles/${ctx.cycleId}`)
        .set(auth('OWNER'))
        .send({ changes: { fixedWagePerRegularRoute: '300.00' }, reason: 'late change' });
      expectStatus(res, 409);
      const config = await prisma.cycleConfig.findUnique({ where: { cycleId: ctx.cycleId } });
      assert.equal(normalizeMoney(config.fixedWagePerRegularRoute), '250.00');
    });

    const results = () => [
      ...ctx.shipments.slice(0, 60).map((shipmentId) => ({ shipmentId, outcome: 'DELIVERED', reason: null })),
      ...ctx.shipments.slice(60).map((shipmentId) => ({ shipmentId, outcome: 'RETURNED', reason: 'CUSTOMER_UNAVAILABLE' })),
    ];
    const validReturn = (overrides = {}) => ({
      cycleId: ctx.cycleId,
      driverId: ctx.driver.driverId,
      assignmentId: ctx.assignmentExt,
      assignedCount: 70,
      results: results(),
      returnedAt: '2026-11-23T18:00:00.000Z',
      sourceEventId: ctx.returnEventId,
      ...overrides,
    });

    async function snapshot() {
      const a = await prisma.assignment.findUnique({ where: { id: ctx.assignmentInternalId } });
      const statuses = await prisma.shipment.findMany({
        where: { cycleId: ctx.cycleId },
        select: { id: true, status: true },
        orderBy: { id: 'asc' },
      });
      return JSON.stringify({
        deliveryResults: await prisma.deliveryResult.count(),
        payroll: await prisma.payrollRecord.count(),
        returnedAt: a.returnedAt,
        deliveredCount: a.deliveredCount,
        returnedCount: a.returnedCount,
        statuses,
      });
    }

    it('rejects invalid return events with 400/404/409 and no partial mutation', async () => {
      ctx.returnEventId = uid('ret');
      const before = await snapshot();
      const bad = [
        validReturn({ results: results().slice(0, 69) }),
        validReturn({ results: results().map((r, i) => (i === 0 ? { ...r, outcome: 'LOST' } : r)) }),
        validReturn({ results: results().map((r, i) => (i === 0 ? { ...r, shipmentId: uid('GHOST') } : r)) }),
        validReturn({ results: [...results().slice(0, 69), results()[0]] }),
        validReturn({ driverId: ctx.otherDriver.driverId }),
        validReturn({ driverId: uid('NO-DRV') }),
        validReturn({ assignedCount: 71 }),
        validReturn({ assignmentId: uid('NO-ASG') }),
      ];
      for (const body of bad) {
        const res = await returnEvent(body);
        expectStatus(res, [400, 404, 409]);
        assert.equal(await snapshot(), before, `mutation after rejected return (${res.status})`);
      }
    });

    it('auto-calculates payroll on return: 250 + 60 x 10 = 850.00', async () => {
      const res = await returnEvent(validReturn());
      expectStatus(res, [200, 201]);
      assert.equal(res.body.payroll, undefined, 'Operations must not receive payroll amounts');
      assert.equal(JSON.stringify(res.body).includes('850'), false);
      const record = await payrollForAssignment(ctx.cycleId, ctx.assignmentExt);
      assert.ok(record, 'return must create the DAILY payroll record');
      assert.equal(normalizeMoney(record.totalAmount), '850.00');
      ctx.payrollId = record.id;

      const ownerView = await request(app).get(`/api/payroll/${ctx.payrollId}`).set(auth('OWNER'));
      expectStatus(ownerView, 200);
      assert.equal(normalizeMoney(payrollOf(ownerView.body).totalAmount), '850.00');

      const a = await prisma.assignment.findUnique({ where: { id: ctx.assignmentInternalId } });
      assert.equal(a.deliveredCount, 60);
      assert.equal(a.returnedCount, 10);
      assert.equal(await prisma.deliveryResult.count({ where: { assignmentId: ctx.assignmentInternalId } }), 70);
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 1);
    });

    it('replaying the same return event does not duplicate payroll', async () => {
      const res = await returnEvent(validReturn());
      expectStatus(res, [200, 201]);
      assert.equal(res.body.duplicate, true);
      assert.equal(res.body.payroll, undefined);
      assert.equal((await payrollForAssignment(ctx.cycleId, ctx.assignmentExt)).id, ctx.payrollId);
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 1);
      assert.equal(await prisma.deliveryResult.count({ where: { assignmentId: ctx.assignmentInternalId } }), 70);
    });

    it('a conflicting body under the same sourceEventId is 409', async () => {
      const conflicting = results().map((r, i) => (i === 60 ? { ...r, outcome: 'DELIVERED', reason: null } : r));
      expectStatus(await returnEvent(validReturn({ results: conflicting })), 409);
      assert.equal((await prisma.assignment.findUnique({ where: { id: ctx.assignmentInternalId } })).deliveredCount, 60);
    });

    it('a new return event for an already completed assignment is 409', async () => {
      expectStatus(await returnEvent(validReturn({ sourceEventId: uid('ret') })), 409);
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 1);
    });

    it('a completed assignment is immutable even through direct SQL', async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe('UPDATE "Assignment" SET "deliveredCount" = 70 WHERE id = $1', ctx.assignmentInternalId)
      );
      assert.equal((await prisma.assignment.findUnique({ where: { id: ctx.assignmentInternalId } })).deliveredCount, 60);
    });

    it('calculate by internal assignment id is idempotent', async () => {
      for (const role of ['OWNER', 'OPERATIONS']) {
        const res = await request(app)
          .post('/api/payroll/calculate')
          .set(auth(role))
          .send({ assignmentId: ctx.assignmentInternalId });
        expectStatus(res, [200, 201]);
        const record = payrollOf(res.body);
        assert.equal(record.id, ctx.payrollId);
        if (role === 'OWNER') assert.equal(normalizeMoney(record.totalAmount), '850.00');
        else assert.equal(record.totalAmount, undefined, 'Operations sees the record without amounts');
      }
      for (const key of ['FINANCE_VIEWER', 'OPS_VIEWER']) {
        expectStatus(await request(app).post('/api/payroll/calculate').set(auth(key)).send({ assignmentId: ctx.assignmentInternalId }), 403);
      }
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 1);
    });

    it('only the Owner approves and locks payroll; no grant can delegate it', async () => {
      const weeklyStatus = async () => {
        const summaries = await prisma.weeklyPayrollSummary.findMany({ where: { driverId: ctx.driverInternalId } });
        assert.equal(summaries.length, 1);
        const entry = summaries[0].breakdown.dailyRecords.find((r) => r.id === ctx.payrollId);
        assert.ok(entry, 'weekly summary must list the daily record');
        return entry.status;
      };
      ctx.driverInternalId = (await prisma.driver.findUnique({ where: { driverId: ctx.driver.driverId } })).id;

      expectStatus(await request(app).post(`/api/payroll/${ctx.payrollId}/submit-for-review`).set(auth('OPERATIONS')), 200);
      assert.equal(await weeklyStatus(), 'UNDER_REVIEW');

      for (const key of NON_OWNERS) {
        expectStatus(await request(app).post(`/api/payroll/${ctx.payrollId}/approve`).set(auth(key)), 403);
      }
      const grant = await request(app)
        .patch(`/api/auth/users/${users.FINANCE_VIEWER.id}`)
        .set(auth('OWNER'))
        .send({ canApprovePayroll: true, reason: 'approval delegate' });
      expectStatus(grant, 400);
      expectStatus(await request(app).post(`/api/payroll/${ctx.payrollId}/approve`).set(auth('FINANCE_VIEWER')), 403);
      assert.equal(await weeklyStatus(), 'UNDER_REVIEW');

      expectStatus(await request(app).post(`/api/payroll/${ctx.payrollId}/approve`).set(auth('OWNER')), 200);
      assert.equal(await weeklyStatus(), 'APPROVED');
      for (const key of NON_OWNERS) {
        expectStatus(await request(app).post(`/api/payroll/${ctx.payrollId}/lock`).set(auth(key)), 403);
      }
      assert.equal(await weeklyStatus(), 'APPROVED');
      expectStatus(await request(app).post(`/api/payroll/${ctx.payrollId}/lock`).set(auth('OWNER')), 200);
      assert.equal(await weeklyStatus(), 'LOCKED');

      const row = await prisma.payrollRecord.findUnique({ where: { id: ctx.payrollId } });
      assert.equal(row.status, 'LOCKED');
      assert.equal(row.approvedById, users.OWNER.id);
    });

    it('a locked payroll record rejects direct SQL mutation', async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe('UPDATE "PayrollRecord" SET "totalAmount" = 1 WHERE id = $1', ctx.payrollId)
      );
      await assert.rejects(prisma.$executeRawUnsafe('DELETE FROM "PayrollRecord" WHERE id = $1', ctx.payrollId));
      const row = await prisma.payrollRecord.findUnique({ where: { id: ctx.payrollId } });
      assert.equal(normalizeMoney(row.totalAmount), '850.00');
      assert.equal(row.status, 'LOCKED');
    });

    it('recalculating a locked record leaves it unchanged', async () => {
      const before = await prisma.payrollRecord.findUnique({ where: { id: ctx.payrollId } });
      const res = await request(app)
        .post('/api/payroll/calculate')
        .set(auth('OPERATIONS'))
        .send({ assignmentId: ctx.assignmentInternalId });
      expectStatus(res, [200, 201, 409]);
      const after = await prisma.payrollRecord.findUnique({ where: { id: ctx.payrollId } });
      assert.equal(after.status, 'LOCKED');
      assert.equal(normalizeMoney(after.totalAmount), '850.00');
      assert.equal(after.updatedAt.getTime(), before.updatedAt.getTime());
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 1);
    });

    it('adjustments need sourceEventId, keep the exact amount and are idempotent', async () => {
      const url = `/api/payroll/${ctx.payrollId}/adjustments`;
      const post = (body, role = 'OWNER') => request(app).post(url).set(auth(role)).send(body);
      for (const key of NON_OWNERS) {
        expectStatus(await post({ amount: '-10.00', reason: 'damaged parcel', sourceEventId: uid('adj') }, key), 403);
      }
      assert.equal(await prisma.payrollAdjustment.count({ where: { payrollRecordId: ctx.payrollId } }), 0);
      expectStatus(await post({ amount: '-10.00', reason: 'damaged parcel' }), 400);
      expectStatus(await post({ amount: '-10.001', reason: 'x', sourceEventId: uid('adj') }), 400);
      expectStatus(await post({ amount: '-10.00', sourceEventId: uid('adj') }), 400);

      const body = { amount: '-10.00', reason: 'damaged parcel', sourceEventId: uid('adj') };
      expectStatus(await post(body), 201);
      expectStatus(await post(body), [200, 201]);
      expectStatus(await post({ ...body, amount: '-20.00' }), 409);

      const adjustments = await prisma.payrollAdjustment.findMany({ where: { payrollRecordId: ctx.payrollId } });
      assert.equal(adjustments.length, 1);
      assert.equal(normalizeMoney(adjustments[0].amount), '-10.00');
      const record = await prisma.payrollRecord.findUnique({ where: { id: ctx.payrollId } });
      assert.equal(normalizeMoney(record.totalAmount), '850.00');
    });

    it('weekly roll-up writes one WeeklyPayrollSummary and no extra payroll rows', async () => {
      const driver = await prisma.driver.findUnique({ where: { driverId: ctx.driver.driverId } });
      const payrollBefore = await prisma.payrollRecord.count();
      for (let i = 0; i < 2; i++) {
        const res = await request(app)
          .post('/api/payroll/roll-up-weekly')
          .set(auth('OWNER'))
          .send({ driverId: driver.id, cycleId: ctx.cycleId });
        expectStatus(res, [200, 201]);
      }
      assert.equal(await prisma.weeklyPayrollSummary.count({ where: { driverId: driver.id } }), 1);
      assert.equal(await prisma.payrollRecord.count(), payrollBefore);
    });

    it('serves financial and operational reports with role scoping', async () => {
      const financial = `/api/reports/cycles/${ctx.cycleId}/financial`;
      const operational = `/api/reports/cycles/${ctx.cycleId}/operational`;

      for (const role of ['OWNER', 'FINANCE_VIEWER']) {
        const res = await request(app).get(financial).set(auth(role));
        expectStatus(res, 200);
        assert.equal(normalizeMoney(res.body.baseAmount), '850.00');
        assert.equal(normalizeMoney(res.body.adjustmentAmount), '-10.00');
        assert.equal(normalizeMoney(res.body.totalAmount), '840.00');
        assert.equal(normalizeMoney(res.body.cycleBudget), '10000.00');
        assert.equal(normalizeMoney(res.body.remainingBudget), '9160.00');
        assert.equal(res.body.budgetExceeded, false);
        assert.equal(res.body.payrollRecords, 1);
      }
      expectStatus(await request(app).get(financial).set(auth('OPERATIONS')), 403);
      expectStatus(await request(app).get(financial).set(auth('OPS_VIEWER')), 403);
      expectStatus(await request(app).get(financial), 401);
      expectStatus(await request(app).get(operational).set(auth('FINANCE_VIEWER')), 403);

      for (const role of ['OWNER', 'OPERATIONS', 'OPS_VIEWER']) {
        const res = await request(app).get(operational).set(auth(role));
        expectStatus(res, 200);
        assert.equal(res.body.totalRoutes, 2);
        assert.equal(res.body.totalShipments, 72);
        assert.equal(res.body.actualRegularDrivers, 1);
        assert.equal(res.body.completedAssignments, 1);
        assert.equal(res.body.shipments.DELIVERED, 60);
        assert.equal(res.body.shipments.RETURNED, 10);
      }
    });
  });

  describe('route planning and staffing', () => {
    function rescueExceptions(body) {
      const ex = findDeep(body, 'exceptions') || {};
      return [...(ex.created || []), ...(ex.updated || [])].filter((e) => e.type === 'RESCUE_LIMIT_EXCEEDED');
    }

    it('evaluates 11 routes x 70 shipments: 11 regular, 4 rescue, capacity 15', async () => {
      const cycleId = await newCycle();
      for (let r = 0; r < 11; r++) {
        const route = uid('RT');
        const ids = range(70, () => uid('SHP'));
        if (r === 0) {
          await inductMany(cycleId, route, ids);
          continue;
        }
        for (const shipmentId of ids) {
          await stationService.ingestInductEvent({ cycleId, routeId: route, shipmentId, sourceEventId: uid('ind'), inductedAt: DAY }, users.OPERATIONS.id);
        }
      }
      assert.equal(await prisma.shipment.count({ where: { cycleId } }), 770);

      const res = await request(app).post(`/api/staffing/cycles/${cycleId}/evaluate`).set(auth('OPERATIONS'));
      expectStatus(res, 200);
      assert.equal(findDeep(res.body, 'requiredRegularDrivers'), 11);
      assert.equal(findDeep(res.body, 'maxRescueDrivers'), 4);
      assert.equal(findDeep(res.body, 'maxDriverCapacity'), 15);
    });

    it('flags 6 rescue drivers on a shared route as 2 over the limit and rejects overlapping shipments', async () => {
      const cycleId = await newCycle({ operational: { multiDriverPerRoute: true, regularDriversPerRoute: 1 } });
      const route = uid('RT');
      const parcels = range(8, () => uid('SHP'));
      await inductMany(cycleId, route, parcels);

      const regular = await createDriver();
      expectStatus(await assignment(cycleId, route, regular.driverId, [parcels[0]]), 201);
      const rescuers = [];
      for (let i = 1; i <= 6; i++) {
        const d = await createDriver();
        rescuers.push(d);
        expectStatus(await assignment(cycleId, route, d.driverId, [parcels[i]], { type: 'RESCUE' }), 201);
      }

      const before = await prisma.assignment.count({ where: { cycleId } });
      const overlap = await assignment(cycleId, route, rescuers[0].driverId, [parcels[0], parcels[7]], { type: 'RESCUE' });
      expectStatus(overlap, 409);
      assert.equal(await prisma.assignment.count({ where: { cycleId } }), before);

      const res = await request(app).post(`/api/staffing/cycles/${cycleId}/evaluate`).set(auth('OPERATIONS'));
      expectStatus(res, 200);
      assert.equal(findDeep(res.body, 'totalRescueAssigned'), 6);

      const flagged = rescueExceptions(res.body);
      assert.ok(flagged.length >= 1, `expected RESCUE_LIMIT_EXCEEDED in created/updated: ${JSON.stringify(res.body)}`);
      const statesExcess = flagged.some((e) => Number(findDeep(e.details, 'excess')) === 2 || /\b2\b/.test(e.description || ''));
      assert.ok(statesExcess, `exception should state an excess of 2: ${JSON.stringify(flagged)}`);
    });
  });

  describe('authorized CSV/XLSX station import', () => {
    const ctx = {};

    function approval(body = {}, role = 'OWNER') {
      return request(app)
        .post('/api/import-approvals')
        .set(auth(role))
        .send({ kind: 'STATION', reason: 'no direct station feed', expiresAt: '2099-01-01T00:00:00.000Z', ...body });
    }

    function rowsFor(n) {
      return range(n, () => ({
        cycleId: ctx.cycleId,
        routeId: ctx.route,
        shipmentId: uid('SHP'),
        sourceEventId: uid('imp'),
        inductedAt: DAY,
      }));
    }

    function upload(approvalId, buffer, filename) {
      const req = request(app).post('/api/station/import').set(auth('OPERATIONS'));
      if (approvalId) req.field('importApprovalId', approvalId);
      return req.attach('file', buffer, filename);
    }

    it('rejects uploads without a valid approval', async () => {
      ctx.cycleId = await newCycle();
      ctx.route = uid('RT');
      const csv = Buffer.from(toCsv(rowsFor(2)));

      expectStatus(await upload(null, csv, 'induct.csv'), [400, 403]);
      expectStatus(await upload('00000000-0000-4000-8000-000000000000', csv, 'induct.csv'), [400, 403, 404]);

      const expired = await approval({ expiresAt: '2020-01-01T00:00:00.000Z' });
      if (expired.status === 201) {
        expectStatus(await upload(idOf(expired.body, 'approval'), csv, 'induct.csv'), [400, 403, 409]);
      } else {
        expectStatus(expired, 400);
      }

      for (const key of NON_OWNERS) expectStatus(await approval({}, key), 403);
      expectStatus(await approval({ kind: 'BOGUS' }), 400);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 0);
    });

    it('imports CSV rows with an approval', async () => {
      const appr = await approval();
      expectStatus(appr, 201);
      const res = await upload(idOf(appr.body, 'approval'), Buffer.from(toCsv(rowsFor(3))), 'induct.csv');
      expectStatus(res, [200, 201]);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 3);
    });

    it('imports XLSX rows with an approval', async () => {
      const appr = await approval();
      expectStatus(appr, 201);
      const rows = rowsFor(2);
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('induct');
      const headers = Object.keys(rows[0]);
      sheet.addRow(headers);
      rows.forEach((r) => sheet.addRow(headers.map((h) => r[h])));
      const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

      const res = await upload(idOf(appr.body, 'approval'), buffer, 'induct.xlsx');
      expectStatus(res, [200, 201]);
      assert.equal(await prisma.shipment.count({ where: { cycleId: ctx.cycleId } }), 5);
    });
  });

  describe('rescue wage calculation', () => {
    async function runAssignment(cycleId, route, shipmentIds, type, outcomes, times = {}) {
      const driver = await createDriver();
      const assignmentId = uid('ASG');
      const assignedAt = times.assignedAt || DAY;
      expectStatus(await assignment(cycleId, route, driver.driverId, shipmentIds, { type, assignmentId, assignedAt }), 201);
      const res = await returnEvent({
        cycleId,
        driverId: driver.driverId,
        assignmentId,
        assignedCount: shipmentIds.length,
        results: shipmentIds.map((shipmentId, i) => ({
          shipmentId,
          outcome: outcomes[i],
          reason: outcomes[i] === 'DELIVERED' ? null : 'CUSTOMER_UNAVAILABLE',
        })),
        returnedAt: times.returnedAt || '2026-11-23T18:00:00.000Z',
        sourceEventId: uid('ret'),
      });
      expectStatus(res, [200, 201]);
      assert.equal(res.body.payroll, undefined, 'Operations must not receive payroll amounts');
      const payroll = await payrollForAssignment(cycleId, assignmentId);
      assert.ok(payroll, 'return must create payroll');
      return { driver, payroll };
    }

    it('pays a rescue driver the fixed rescue wage plus the rescue incentive, never the route wage', async () => {
      const cycleId = await newCycle({
        operational: { multiDriverPerRoute: true },
        financial: { rescueDeliveryIncentive: '2.50' },
      });
      const route = uid('RT');
      const parcels = range(5, () => uid('SHP'));
      await inductMany(cycleId, route, parcels);

      const regular = await runAssignment(cycleId, route, parcels.slice(0, 2), 'REGULAR', ['DELIVERED', 'UNRESOLVED']);
      assert.equal(normalizeMoney(regular.payroll.totalAmount), '260.00');

      const rescue = await runAssignment(cycleId, route, parcels.slice(2), 'RESCUE', ['DELIVERED', 'DELIVERED', 'RETURNED']);
      const record = await prisma.payrollRecord.findUnique({ where: { id: rescue.payroll.id } });
      assert.equal(record.type, 'RESCUE');
      assert.equal(record.payableRoutes, 0);
      assert.equal(record.deliveredShipments, 2);
      assert.equal(normalizeMoney(record.routeEarnings), '100.00');
      assert.equal(normalizeMoney(record.shipmentIncentive), '5.00');
      assert.equal(normalizeMoney(record.totalAmount), '105.00');

      const report = await request(app).get(`/api/reports/cycles/${cycleId}/financial`).set(auth('FINANCE_VIEWER'));
      expectStatus(report, 200);
      assert.equal(normalizeMoney(report.body.baseAmount), '365.00');
      assert.equal(normalizeMoney(report.body.totalAmount), '365.00');
      assert.equal(report.body.payableRegularRoutes, 1);
      assert.equal(report.body.deliveredShipments, 3);
      assert.equal(normalizeMoney(report.body.remainingBudget), '9635.00');
      assert.equal(report.body.budgetExceeded, false);
    });

    it('pays only the fixed rescue wage when no rescue incentive is configured', async () => {
      const cycleId = await newCycle({
        operational: { multiDriverPerRoute: true },
        financial: { rescueDeliveryIncentive: null },
      });
      const route = uid('RT');
      const parcels = range(4, () => uid('SHP'));
      await inductMany(cycleId, route, parcels);

      await runAssignment(cycleId, route, [parcels[0]], 'REGULAR', ['DELIVERED']);
      const rescue = await runAssignment(cycleId, route, parcels.slice(1), 'RESCUE', ['DELIVERED', 'DELIVERED', 'DELIVERED']);
      assert.equal(normalizeMoney(rescue.payroll.totalAmount), '100.00');
      const record = await prisma.payrollRecord.findUnique({ where: { id: rescue.payroll.id } });
      assert.equal(normalizeMoney(record.shipmentIncentive), '0.00');
      assert.equal(record.payableRoutes, 0);
    });

    describe('weekly budget reporting uses the actual work week, not the cycle date', () => {
      const ctx = {};

      it('books payroll in the Cairo week of the work, while the cycle date sits in the previous week', async () => {
        ctx.cycleId = await newCycle({
          date: '2026-11-29',
          financial: { cycleBudget: null, weeklyBudget: '300.00' },
        });
        const route = uid('RT');
        const parcels = range(10, () => uid('SHP'));
        await inductMany(ctx.cycleId, route, parcels);

        const { driver, payroll } = await runAssignment(ctx.cycleId, route, parcels, 'REGULAR', parcels.map(() => 'DELIVERED'), {
          assignedAt: '2026-11-30T08:00:00.000Z',
          returnedAt: '2026-11-30T16:00:00.000Z',
        });
        assert.equal(normalizeMoney(payroll.totalAmount), '350.00');
        ctx.payrollId = payroll.id;

        const record = await prisma.payrollRecord.findUnique({ where: { id: payroll.id } });
        assert.equal(record.periodStart.toISOString(), '2026-11-29T22:00:00.000Z');

        const internal = await prisma.driver.findUnique({ where: { driverId: driver.driverId } });
        expectStatus(
          await request(app).post('/api/payroll/roll-up-weekly').set(auth('OWNER')).send({ driverId: internal.id, cycleId: ctx.cycleId }),
          [200, 201]
        );
        const summaries = await prisma.weeklyPayrollSummary.findMany({ where: { driverId: internal.id } });
        assert.equal(summaries.length, 1);
        assert.equal(summaries[0].weekStart.toISOString(), '2026-11-29T22:00:00.000Z');
      });

      it('reports the work week as over its weekly budget', async () => {
        const res = await request(app)
          .get('/api/reports/weekly')
          .query({ weekStart: '2026-11-30T00:00:00+02:00' })
          .set(auth('FINANCE_VIEWER'));
        expectStatus(res, 200);
        assert.equal(new Date(res.body.weekStart).toISOString(), '2026-11-29T22:00:00.000Z');
        const limit = res.body.limits.find((l) => l.cycleId === ctx.cycleId);
        assert.ok(limit, 'cycle with work in this week must appear in limits');
        assert.equal(normalizeMoney(limit.budget), '300.00');
        assert.equal(normalizeMoney(limit.totalAmount), '350.00');
        assert.equal(normalizeMoney(limit.remaining), '-50.00');
        assert.equal(limit.exceeded, true);
        assert.equal(res.body.weeklyBudgetScope, 'PER_CYCLE');
      });

      it('does not charge the cycle-date week for work done the following week', async () => {
        const res = await request(app)
          .get('/api/reports/weekly')
          .query({ weekStart: '2026-11-23T12:00:00+02:00' })
          .set(auth('FINANCE_VIEWER'));
        expectStatus(res, 200);
        const limit = res.body.limits.find((l) => l.cycleId === ctx.cycleId);
        assert.ok(limit, 'cycle dated in this week should still list its budget');
        assert.equal(normalizeMoney(limit.totalAmount), '0.00');
        assert.equal(normalizeMoney(limit.remaining), '300.00');
        assert.equal(limit.exceeded, false);
        assert.ok(!JSON.stringify(res.body).includes(ctx.payrollId));
      });

      it('restricts the weekly report to the Owner and FINANCIAL_READ viewers', async () => {
        expectStatus(await request(app).get('/api/reports/weekly').set(auth('OWNER')), 200);
        expectStatus(await request(app).get('/api/reports/weekly').set(auth('FINANCE_VIEWER')), 200);
        expectStatus(await request(app).get('/api/reports/weekly').set(auth('OPS_VIEWER')), 403);
        expectStatus(await request(app).get('/api/reports/weekly').set(auth('OPERATIONS')), 403);
        expectStatus(await request(app).get('/api/reports/weekly').query({ weekStart: '2026-11-30' }).set(auth('FINANCE_VIEWER')), 400);
      });
    });
  });

  describe('missing or malformed request bodies are 400', () => {
    const someId = '00000000-0000-4000-8000-000000000000';
    const endpoints = () => [
      ['post', '/api/auth/login', null],
      ['post', '/api/auth/users', 'OWNER'],
      ['patch', `/api/auth/users/${users.OPERATIONS.id}`, 'OWNER'],
      ['post', '/api/config/cycles', 'OWNER'],
      ['patch', `/api/config/cycles/${someId}`, 'OWNER'],
      ['post', '/api/drivers', 'OWNER'],
      ['post', '/api/import-approvals', 'OWNER'],
      ['post', `/api/import-approvals/${someId}/revoke`, 'OWNER'],
      ['post', `/api/cycles/${someId}/close`, 'OWNER'],
      ['post', '/api/station/induct-events', 'OPERATIONS'],
      ['post', '/api/on-road/assignment-events', 'OPERATIONS'],
      ['post', '/api/on-road/return-events', 'OPERATIONS'],
      ['post', '/api/payroll/calculate', 'OPERATIONS'],
      ['post', '/api/payroll/roll-up-weekly', 'OWNER'],
      ['post', `/api/payroll/${someId}/adjustments`, 'OWNER'],
    ];

    function call(method, url, role) {
      const req = request(app)[method](url);
      return role ? req.set(auth(role)) : req;
    }

    it('rejects requests with no body', async () => {
      for (const [method, url, role] of endpoints()) {
        const res = await call(method, url, role);
        assert.equal(res.status, 400, `${method.toUpperCase()} ${url} without body -> ${res.status}: ${JSON.stringify(res.body)}`);
      }
    });

    it('rejects JSON arrays and malformed JSON', async () => {
      for (const [method, url, role] of endpoints()) {
        const arr = await call(method, url, role).set('Content-Type', 'application/json').send('[]');
        assert.equal(arr.status, 400, `${method.toUpperCase()} ${url} with [] -> ${arr.status}`);
        const bad = await call(method, url, role).set('Content-Type', 'application/json').send('{"oops":');
        assert.equal(bad.status, 400, `${method.toUpperCase()} ${url} with malformed JSON -> ${bad.status}`);
      }
    });

    it('rejects an empty driver PATCH', async () => {
      const { id } = await createDriver();
      expectStatus(await request(app).patch(`/api/drivers/${id}`).set(auth('OWNER')), 400);
      expectStatus(await request(app).patch(`/api/drivers/${id}`).set(auth('OWNER')).send({}), 400);
    });
  });

  describe('legacy config snapshot assignments', () => {
    const ctx = {};

    it('commits final results without payroll and raises one manual-review exception', async () => {
      ctx.cycleId = await newCycle();
      const routeExt = uid('RT');
      ctx.shipments = range(3, () => uid('SHP'));
      await inductMany(ctx.cycleId, routeExt, ctx.shipments);
      ctx.driver = await createDriver();
      ctx.assignmentExt = uid('ASG');

      const [config, route, driver, shipmentRows] = await Promise.all([
        prisma.cycleConfig.findUnique({ where: { cycleId: ctx.cycleId } }),
        prisma.route.findFirst({ where: { cycleId: ctx.cycleId, routeId: routeExt } }),
        prisma.driver.findUnique({ where: { driverId: ctx.driver.driverId } }),
        prisma.shipment.findMany({ where: { cycleId: ctx.cycleId } }),
      ]);
      const snapshot = { ...JSON.parse(JSON.stringify(config)), configVersion: config.version ?? 1, legacySnapshot: true };
      const legacy = await prisma.$transaction(async (tx) => {
        const created = await tx.assignment.create({
          data: {
            assignmentId: ctx.assignmentExt,
            cycleId: ctx.cycleId,
            routeId: route.id,
            driverId: driver.id,
            type: 'REGULAR',
            assignedShipmentIds: [...ctx.shipments].sort(),
            assignedCount: 3,
            assignedAt: new Date(DAY),
            sourceEventId: uid('legacy-asg'),
            configSnapshot: snapshot,
            allocations: { create: shipmentRows.map((s) => ({ shipmentId: s.id })) },
          },
        });
        await tx.shipment.updateMany({ where: { id: { in: shipmentRows.map((s) => s.id) } }, data: { status: 'ASSIGNED' } });
        return created;
      });
      ctx.assignmentInternalId = legacy.id;

      ctx.returnBody = {
        cycleId: ctx.cycleId,
        driverId: ctx.driver.driverId,
        assignmentId: ctx.assignmentExt,
        assignedCount: 3,
        results: [
          { shipmentId: ctx.shipments[0], outcome: 'DELIVERED', reason: null },
          { shipmentId: ctx.shipments[1], outcome: 'DELIVERED', reason: null },
          { shipmentId: ctx.shipments[2], outcome: 'RETURNED', reason: 'CUSTOMER_UNAVAILABLE' },
        ],
        returnedAt: '2026-11-23T18:00:00.000Z',
        sourceEventId: uid('ret'),
      };
      const res = await returnEvent(ctx.returnBody, 'OWNER');
      expectStatus(res, [200, 201]);
      assert.equal(res.body.payroll, null, 'the Owner sees that no payroll was calculated');

      const a = await prisma.assignment.findUnique({ where: { id: legacy.id } });
      assert.equal(a.returnedAt.toISOString(), '2026-11-23T18:00:00.000Z');
      assert.equal(a.deliveredCount, 2);
      assert.equal(a.returnedCount, 1);
      const statuses = Object.fromEntries(
        (await prisma.shipment.findMany({ where: { cycleId: ctx.cycleId } })).map((s) => [s.shipmentId, s.status])
      );
      assert.deepEqual(statuses, { [ctx.shipments[0]]: 'DELIVERED', [ctx.shipments[1]]: 'DELIVERED', [ctx.shipments[2]]: 'RETURNED' });
      assert.equal(await prisma.deliveryResult.count({ where: { assignmentId: legacy.id } }), 3);
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: legacy.id, period: 'DAILY' } }), 0);

      const exceptions = await prisma.operationalException.findMany({ where: { cycleId: ctx.cycleId, type: 'OTHER' } });
      assert.equal(exceptions.length, 1);
      assert.equal(exceptions[0].details.code, 'LEGACY_PAYROLL_REVIEW_REQUIRED');
      assert.equal(exceptions[0].details.assignmentId, legacy.id);
      assert.match(exceptions[0].fingerprint, /^[0-9a-f]{32,}$/i);
      assert.ok(!exceptions[0].fingerprint.includes(legacy.id), 'fingerprint must be hashed, not the raw id');
      ctx.exception = exceptions[0];
    });

    it('replaying the legacy return is a duplicate with no extra rows', async () => {
      const res = await returnEvent(ctx.returnBody);
      expectStatus(res, [200, 201]);
      assert.equal(res.body.duplicate, true);
      assert.equal(await prisma.deliveryResult.count({ where: { assignmentId: ctx.assignmentInternalId } }), 3);
      const exceptions = await prisma.operationalException.findMany({ where: { cycleId: ctx.cycleId, type: 'OTHER' } });
      assert.equal(exceptions.length, 1);
      assert.equal(exceptions[0].id, ctx.exception.id);
      assert.equal(exceptions[0].fingerprint, ctx.exception.fingerprint);
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 0);
    });

    it('explicit calculate for the legacy assignment is 422', async () => {
      const res = await request(app)
        .post('/api/payroll/calculate')
        .set(auth('OPERATIONS'))
        .send({ assignmentId: ctx.assignmentInternalId });
      expectStatus(res, 422);
      assert.equal(await prisma.payrollRecord.count({ where: { assignmentId: ctx.assignmentInternalId } }), 0);
    });

    it('the cycle can still complete induction and close despite the manual-payroll exception', async () => {
      expectStatus(
        await request(app).post(`/api/station/cycles/${ctx.cycleId}/complete-induction`).set(auth('OPERATIONS')),
        200
      );
      const close = await request(app)
        .post(`/api/cycles/${ctx.cycleId}/close`)
        .set(auth('OWNER'))
        .send({ reason: 'legacy payroll handled manually' });
      expectStatus(close, 200);
      assert.equal((await prisma.cycle.findUnique({ where: { id: ctx.cycleId } })).status, 'CLOSED');
    });
  });

  describe('per-result idempotency keys', () => {
    it('does not collide when event and shipment ids contain the delimiter', async () => {
      const cycleId = await newCycle({ operational: { multiDriverPerRoute: true } });
      const route = uid('RT');
      const p = uid('EVT');
      const q = uid('SHP');
      const pairs = [
        { sourceEventId: `${p}-A:B`, shipmentId: `C-${q}` },
        { sourceEventId: `${p}-A`, shipmentId: `B:C-${q}` },
      ];
      assert.equal(`${pairs[0].sourceEventId}:${pairs[0].shipmentId}`, `${pairs[1].sourceEventId}:${pairs[1].shipmentId}`);
      await inductMany(cycleId, route, pairs.map((x) => x.shipmentId));

      const payrollIds = [];
      for (const [i, pair] of pairs.entries()) {
        const driver = await createDriver();
        const assignmentId = uid('ASG');
        expectStatus(
          await assignment(cycleId, route, driver.driverId, [pair.shipmentId], { assignmentId, type: i === 0 ? 'REGULAR' : 'RESCUE' }),
          201
        );
        const res = await returnEvent({
          cycleId,
          driverId: driver.driverId,
          assignmentId,
          assignedCount: 1,
          results: [{ shipmentId: pair.shipmentId, outcome: 'DELIVERED', reason: null }],
          returnedAt: '2026-11-23T18:00:00.000Z',
          sourceEventId: pair.sourceEventId,
        });
        expectStatus(res, [200, 201]);
        assert.notEqual(res.body.duplicate, true);
        const payroll = await payrollForAssignment(cycleId, assignmentId);
        assert.ok(payroll?.id, 'each return must produce its own payroll');
        payrollIds.push(payroll.id);
      }

      assert.notEqual(payrollIds[0], payrollIds[1]);
      const records = await prisma.payrollRecord.findMany({ where: { id: { in: payrollIds } } });
      assert.deepEqual(records.map((r) => normalizeMoney(r.totalAmount)).sort(), ['100.00', '260.00']);
      const shipments = await prisma.shipment.findMany({ where: { cycleId } });
      assert.equal(shipments.length, 2);
      assert.ok(shipments.every((s) => s.status === 'DELIVERED'));
      assert.equal(await prisma.deliveryResult.count({ where: { shipmentId: { in: shipments.map((s) => s.id) } } }), 2);
    });
  });

  describe('rate limiting', () => {
    it('does not throttle a normal number of logins', async () => {
      for (let i = 0; i < 5; i++) {
        expectStatus(await login(users.OPERATIONS.email), 200);
      }
    });
  });
});
