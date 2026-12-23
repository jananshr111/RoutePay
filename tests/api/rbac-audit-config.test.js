const assert = require('node:assert/strict');
const { assertSafeEnvironment } = require('../helpers/safety');

assertSafeEnvironment();

const {
  app, prisma, request, uid, now, FINANCIAL,
  expectStatus, normalizeMoney, bootstrapOwner, createUser, createDriver, createDriverUser, newCycle, induct, authorizeRoute,
} = require('../helpers/api');

const FINANCIAL_FIELDS = ['fixedWagePerRegularRoute', 'incentivePerDeliveredShipment', 'fixedRescueWage', 'rescueDeliveryIncentive', 'weeklyBudget', 'cycleBudget', 'currency'];
const VIEWERS = {
  none: [],
  ops: ['OPERATIONS_READ'],
  payroll: ['PAYROLL_READ'],
  financial: ['FINANCIAL_READ'],
  config: ['CONFIG_READ'],
  configFinancial: ['CONFIG_READ', 'FINANCIAL_READ'],
  audit: ['AUDIT_READ'],
  auditFinancial: ['AUDIT_READ', 'FINANCIAL_READ'],
  auditPayroll: ['AUDIT_READ', 'PAYROLL_READ'],
  auditFull: ['AUDIT_READ', 'FINANCIAL_READ', 'PAYROLL_READ'],
  all: ['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ', 'CONFIG_READ', 'AUDIT_READ'],
};

const p = {};
const viewer = {};
const as = (who) => (who.auth ? who.auth : who);
const get = (url, who) => request(app).get(url).set(as(who));
const post = (url, who, body = {}) => request(app).post(url).set(as(who)).send(body);

function hasFinancialKey(value) {
  if (Array.isArray(value)) return value.some(hasFinancialKey);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([k, v]) => FINANCIAL_FIELDS.includes(k) || hasFinancialKey(v));
}

async function auditEntries(who) {
  const items = [];
  for (let page = 1; ; page++) {
    const res = expectStatus(await get(`/api/audit-logs?page=${page}&limit=200`, who), 200);
    items.push(...res.body.items);
    if (items.length >= res.body.total || res.body.items.length === 0) return items;
  }
}

describe('RBAC, config versions and audit redaction', () => {
  beforeAll(async () => {
    p.owner = await bootstrapOwner();
    p.ops = await createUser(p.owner.auth, { role: 'OPERATIONS' });
    p.driver = await createDriverUser(p.owner.auth);
    for (const [name, viewerPermissions] of Object.entries(VIEWERS)) {
      viewer[name] = await createUser(p.owner.auth, { role: 'VIEWER', viewerPermissions });
    }
    p.cycleId = await newCycle(p.owner.auth);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('four-role write policy', () => {
    it('no VIEWER can mutate anything, even with every read grant', async () => {
      const writes = [
        ['/api/config/cycles', {}],
        [`/api/config/cycles/${p.cycleId}/versions`, { changes: { maxShipmentsPerDriver: 50 }, reason: 'x' }],
        ['/api/drivers', { driverId: uid('DRV'), name: 'x' }],
        ['/api/station/induct-events', { cycleId: p.cycleId, routeId: 'R', shipmentId: uid('S'), sourceEventId: uid('e'), inductedAt: now() }],
        ['/api/payroll/calculate', { assignmentId: 'x' }],
        ['/api/payroll/roll-up-weekly', {}],
        ['/api/assignments/route-authorizations', { cycleId: p.cycleId, routeId: 'R', driverId: p.driver.driver.driverId }],
        ['/api/integrations/credentials', { name: 'x', scopes: ['STATION_INDUCT'] }],
        ['/api/auth/users', { email: 'x@x', password: 'x', name: 'x', role: 'VIEWER', reason: 'x' }],
      ];
      for (const [url, body] of writes) {
        for (const name of ['all', 'none']) expectStatus(await post(url, viewer[name], body), 403);
      }
      const res = await request(app).patch(`/api/config/cycles/${p.cycleId}`).set(viewer.all.auth).send({ changes: { maxShipmentsPerDriver: 50 }, reason: 'x' });
      expectStatus(res, 403);
    });

    it('OPERATIONS cannot touch owner-only financial, config, user, credential or audit surfaces', async () => {
      expectStatus(await post(`/api/config/cycles/${p.cycleId}/versions`, p.ops, { changes: { maxShipmentsPerDriver: 50 }, reason: 'x' }), 403);
      expectStatus(await post(`/api/config/cycles/${p.cycleId}/versions/1/publish`, p.ops, { reason: 'x' }), 403);
      expectStatus(await get(`/api/config/cycles/${p.cycleId}/versions`, p.ops), 403);
      expectStatus(await get(`/api/config/cycles/${p.cycleId}/history`, p.ops), 403);
      expectStatus(await post('/api/integrations/credentials', p.ops, { name: 'x', scopes: ['STATION_INDUCT'] }), 403);
      expectStatus(await get('/api/integrations/credentials', p.ops), 403);
      expectStatus(await get('/api/auth/users', p.ops), 403);
      expectStatus(await get('/api/audit-logs', p.ops), 403);
      expectStatus(await get('/api/payroll', p.ops), 403);
      expectStatus(await get('/api/reports/weekly', p.ops), 403);
      expectStatus(await get(`/api/reports/cycles/${p.cycleId}/financial`, p.ops), 403);
    });

    it('DRIVER accounts are confined to /api/driver/*', async () => {
      for (const url of ['/api/drivers', '/api/payroll', '/api/reports/weekly', `/api/config/cycles/${p.cycleId}`, '/api/audit-logs', '/api/cycles', '/api/auth/users']) {
        expectStatus(await get(url, p.driver), 403);
      }
      expectStatus(await post('/api/station/induct-events', p.driver, { cycleId: p.cycleId, routeId: 'R', shipmentId: uid('S'), sourceEventId: uid('e'), inductedAt: now() }), 403);
      expectStatus(await post('/api/drivers', p.driver, { driverId: uid('DRV') }), 403);
      expectStatus(await get('/api/driver/routes', p.driver), 200);
      for (const who of [p.owner, p.ops, viewer.all]) expectStatus(await get('/api/driver/routes', who), 403);
    });

    it('each VIEWER read depends on its own grant', async () => {
      const matrix = [
        ['/api/drivers', 'ops'],
        [`/api/reports/cycles/${p.cycleId}/operational`, 'ops'],
        ['/api/payroll', 'payroll'],
        [`/api/reports/cycles/${p.cycleId}/financial`, 'financial'],
        ['/api/reports/weekly', 'financial'],
        [`/api/config/cycles/${p.cycleId}`, 'config'],
        ['/api/audit-logs', 'audit'],
      ];
      for (const [url, allowed] of matrix) {
        for (const name of ['none', 'ops', 'payroll', 'financial', 'config', 'audit']) {
          expectStatus(await get(url, viewer[name]), name === allowed ? 200 : 403);
        }
        expectStatus(await get(url, viewer.all), 200);
        expectStatus(await get(url, p.owner), 200);
      }
    });

    it('a VIEWER grant change takes effect only through a fresh login', async () => {
      const temp = await createUser(p.owner.auth, { role: 'VIEWER', viewerPermissions: ['OPERATIONS_READ'] });
      expectStatus(await get('/api/drivers', temp), 200);
      expectStatus(
        await request(app).patch(`/api/auth/users/${temp.id}`).set(p.owner.auth).send({ viewerPermissions: ['PAYROLL_READ'], reason: 'reassigned' }),
        200
      );
      expectStatus(await get('/api/drivers', temp), 401);
      const { login } = require('../helpers/api');
      const fresh = await login(temp.email);
      expectStatus(await get('/api/drivers', fresh), 403);
      expectStatus(await get('/api/payroll', fresh), 200);
      expectStatus(
        await request(app).patch(`/api/auth/users/${temp.id}`).set(p.owner.auth).send({ viewerPermissions: ['PAYROLL_WRITE'], reason: 'x' }),
        400
      );
    });
  });

  describe('cycle config visibility', () => {
    it('strips financial fields for OPERATIONS and CONFIG_READ-only viewers', async () => {
      const owner = expectStatus(await get(`/api/config/cycles/${p.cycleId}`, p.owner), 200).body;
      assert.equal(normalizeMoney(owner.fixedWagePerRegularRoute), '250.00');
      assert.equal(normalizeMoney(owner.cycleBudget), '10000.00');
      assert.equal(owner.maxShipmentsPerDriver, 100);

      const full = expectStatus(await get(`/api/config/cycles/${p.cycleId}`, viewer.configFinancial), 200).body;
      assert.equal(normalizeMoney(full.fixedWagePerRegularRoute), '250.00');
      assert.equal(full.currency, 'EGP');

      for (const who of [p.ops, viewer.config]) {
        const body = expectStatus(await get(`/api/config/cycles/${p.cycleId}`, who), 200).body;
        assert.equal(body.maxShipmentsPerDriver, 100);
        assert.equal(hasFinancialKey(body), false, `financial fields leaked: ${JSON.stringify(body)}`);
        assert.equal(JSON.stringify(body).includes('250'), false);
      }
      expectStatus(await get(`/api/config/cycles/${p.cycleId}`, viewer.financial), 403);
    });
  });

  describe('configuration versions', () => {
    const ctx = {};
    const versionsUrl = () => `/api/config/cycles/${ctx.cycleId}/versions`;
    const draft = (changes, extra = {}) => post(versionsUrl(), p.owner, { changes, reason: `draft ${uid('r')}`, ...extra });
    const publish = (version, reason = 'publish') => post(`${versionsUrl()}/${version}/publish`, p.owner, { reason });
    const current = async () => expectStatus(await get(`/api/config/cycles/${ctx.cycleId}`, p.owner), 200).body;

    beforeAll(async () => {
      ctx.cycleId = await newCycle(p.owner.auth);
    });

    it('creates a published baseline version with the cycle', async () => {
      const list = expectStatus(await get(versionsUrl(), p.owner), 200).body;
      const items = Array.isArray(list) ? list : list.items;
      assert.equal(items.length, 1);
      assert.equal(items[0].version, 1);
      assert.equal(items[0].status, 'PUBLISHED');
      assert.ok(items[0].publishedAt);
    });

    it('a draft is not active until it is published', async () => {
      const res = expectStatus(await draft({ fixedWagePerRegularRoute: '300.00' }, { effectiveFrom: now() }), 201);
      assert.equal(res.body.status, 'DRAFT');
      assert.equal(res.body.version, 2);
      assert.equal(res.body.publishedAt, null);

      const before = await current();
      assert.equal(before.version, 1);
      assert.equal(normalizeMoney(before.fixedWagePerRegularRoute), '250.00');

      const published = expectStatus(await publish(2, 'raise wage to 300'), 200).body;
      assert.equal(published.version.status, 'PUBLISHED');
      const after = await current();
      assert.equal(after.version, 2);
      assert.equal(normalizeMoney(after.fixedWagePerRegularRoute), '300.00');

      const history = expectStatus(await get(`/api/config/cycles/${ctx.cycleId}/history`, p.owner), 200).body;
      const rows = Array.isArray(history) ? history : history.history;
      const row = rows.find((h) => h.fieldName === 'fixedWagePerRegularRoute' && h.reason === 'raise wage to 300');
      assert.ok(row, 'publish must write a ConfigHistory row');
      assert.equal(normalizeMoney(row.previousValue), '250.00');
      assert.equal(normalizeMoney(row.newValue), '300.00');
    });

    it('rejects stale, repeated, empty and malformed drafts', async () => {
      const a = expectStatus(await draft({ maxShipmentsPerDriver: 80 }), 201).body.version;
      const b = expectStatus(await draft({ maxShipmentsPerDriver: 70 }), 201).body.version;
      expectStatus(await publish(b), 200);
      expectStatus(await publish(a), 409);
      expectStatus(await publish(b), 409);
      expectStatus(await publish(999), 404);
      expectStatus(await publish('abc'), 400);
      assert.equal((await current()).maxShipmentsPerDriver, 70);

      expectStatus(await draft({ maxShipmentsPerDriver: 70 }), 400);
      expectStatus(await draft({ bogus: 1 }), 400);
      expectStatus(await draft({ fixedWagePerRegularRoute: '1.001' }), 400);
      expectStatus(await post(versionsUrl(), p.owner, { changes: { maxShipmentsPerDriver: 60 } }), 400);
      expectStatus(await post(`${versionsUrl()}/${a}/publish`, p.owner, {}), 400);

      const list = expectStatus(await get(versionsUrl(), p.owner), 200).body;
      const items = Array.isArray(list) ? list : list.items;
      const byVersion = Object.fromEntries(items.map((v) => [v.version, v.status]));
      assert.equal(byVersion[a], 'DRAFT');
      assert.equal(byVersion[b], 'PUBLISHED');
    });

    it('published versions are immutable at the database level', async () => {
      const config = await prisma.cycleConfig.findUnique({ where: { cycleId: ctx.cycleId } });
      const v1 = await prisma.configurationVersion.findFirst({ where: { cycleConfigId: config.id, version: 1 } });
      await assert.rejects(prisma.configurationVersion.update({ where: { id: v1.id }, data: { reason: 'rewrite' } }), /immutable/i);
      await assert.rejects(prisma.configurationVersion.delete({ where: { id: v1.id } }), /cannot be deleted/i);
      const snapshot = (await prisma.configurationVersion.findUnique({ where: { id: v1.id } })).snapshot;
      assert.equal(normalizeMoney(snapshot.config.fixedWagePerRegularRoute), '250.00');
    });

    it('freezes the configuration once a route authorization exists', async () => {
      const route = uid('RT');
      await induct(p.ops.auth, ctx.cycleId, route, [uid('SHP')]);
      expectStatus(await authorizeRoute(p.ops.auth, { cycleId: ctx.cycleId, routeId: route, driverId: p.driver.driver.driverId }), 201);
      expectStatus(await draft({ maxShipmentsPerDriver: 55 }), 409);
      const res = await request(app).patch(`/api/config/cycles/${ctx.cycleId}`).set(p.owner.auth).send({ changes: { maxShipmentsPerDriver: 55 }, reason: 'late' });
      expectStatus(res, 409);
      assert.equal((await current()).maxShipmentsPerDriver, 70);
    });
  });

  describe('audit log redaction', () => {
    const ctx = {};

    beforeAll(async () => {
      ctx.cycleId = await newCycle(p.owner.auth);
      expectStatus(await post(`/api/config/cycles/${ctx.cycleId}/versions`, p.owner, { changes: { fixedWagePerRegularRoute: '275.00' }, reason: 'wage 275 approved' }), 201);
      expectStatus(await post(`/api/config/cycles/${ctx.cycleId}/versions/2/publish`, p.owner, { reason: 'publish wage 275' }), 200);

      const route = uid('RT');
      const shipments = [uid('SHP'), uid('SHP')];
      await induct(p.ops.auth, ctx.cycleId, route, shipments);
      const driver = await createDriver(p.owner.auth);
      const assignmentId = uid('ASG');
      expectStatus(await post('/api/on-road/assignment-events', p.ops, {
        cycleId: ctx.cycleId, routeId: route, driverId: driver.driverId, assignmentId, type: 'REGULAR',
        assignedShipmentIds: shipments, assignedAt: now(), sourceEventId: uid('asg'),
      }), 201);
      expectStatus(await post('/api/on-road/return-events', p.ops, {
        cycleId: ctx.cycleId, driverId: driver.driverId, assignmentId, assignedCount: 2,
        results: shipments.map((shipmentId) => ({ shipmentId, outcome: 'DELIVERED', reason: null })),
        returnedAt: now(), sourceEventId: uid('ret'),
      }), [200, 201]);
      const record = await prisma.payrollRecord.findFirst({ where: { assignment: { cycleId: ctx.cycleId, assignmentId } } });
      assert.equal(normalizeMoney(record.totalAmount), '295.00');
      expectStatus(await post(`/api/payroll/${record.id}/submit-for-review`, p.owner), 200);
      expectStatus(await post(`/api/payroll/${record.id}/approve`, p.owner), 200);

      ctx.driver = await createDriver(p.owner.auth);
      expectStatus(await request(app).patch(`/api/drivers/${ctx.driver.id}`).set(p.owner.auth).send({ name: 'Renamed Driver', reason: 'name typo' }), 200);
      expectStatus(await post('/api/integrations/credentials', p.owner, { name: 'audit station', scopes: ['STATION_INDUCT'] }), 201);

      ctx.owner = await auditEntries(p.owner);
      ctx.find = (items, action, extra = () => true) => items.filter((e) => e.action === action && extra(e));
    });

    it('OWNER sees financial entries verbatim, including config wage before/after and reason', async () => {
      const [published] = ctx.find(ctx.owner, 'CONFIG_VERSION_PUBLISHED', (e) => e.reason === 'publish wage 275');
      assert.ok(published, 'CONFIG_VERSION_PUBLISHED entry missing');
      assert.ok(JSON.stringify(published.after).includes('fixedWagePerRegularRoute'));
      assert.notEqual(published.before, null);
      assert.equal(published.redacted, undefined);
      assert.ok(ctx.find(ctx.owner, 'PAYROLL_APPROVED').length >= 1);
      assert.ok(ctx.find(ctx.owner, 'PAYROLL_CALCULATED').length >= 1);
    });

    function assertRedacted(items, missing) {
      const targets = [
        ...ctx.find(items, 'CONFIG_VERSION_PUBLISHED'),
        ...ctx.find(items, 'CONFIG_VERSION_DRAFTED'),
        ...ctx.find(items, 'PAYROLL_APPROVED'),
        ...ctx.find(items, 'PAYROLL_CALCULATED'),
        ...items.filter((e) => e.entityType === 'ConfigHistory' || e.entityType === 'CycleConfig'),
      ];
      assert.ok(targets.length >= 4, `expected financial audit entries, got ${targets.length}`);
      for (const e of targets) {
        assert.equal(e.redacted, true, `${e.action} must be redacted`);
        assert.equal(e.before, null);
        assert.equal(e.after, null);
        assert.equal(e.reason, null);
        assert.deepEqual([...e.redactedRequires].sort(), [...missing].sort());
        assert.ok(e.id && e.action && e.entityType && e.createdAt, 'metadata must survive redaction');
      }
      assert.equal(JSON.stringify(targets).includes('275'), false, 'wage leaked through redacted entries');
    }

    it('AUDIT_READ alone gets metadata only for config and payroll entries', async () => {
      assertRedacted(await auditEntries(viewer.audit), ['FINANCIAL_READ', 'PAYROLL_READ']);
    });

    it('FINANCIAL_READ or PAYROLL_READ alone is still not enough', async () => {
      assertRedacted(await auditEntries(viewer.auditFinancial), ['PAYROLL_READ']);
      assertRedacted(await auditEntries(viewer.auditPayroll), ['FINANCIAL_READ']);
    });

    it('AUDIT_READ + FINANCIAL_READ + PAYROLL_READ sees full financial content', async () => {
      const items = await auditEntries(viewer.auditFull);
      const [published] = ctx.find(items, 'CONFIG_VERSION_PUBLISHED', (e) => e.reason === 'publish wage 275');
      assert.ok(published);
      assert.equal(published.redacted, undefined);
      assert.ok(JSON.stringify(published.after).includes('fixedWagePerRegularRoute'));
      assert.ok(ctx.find(items, 'PAYROLL_APPROVED').every((e) => !e.redacted));
    });

    it('non-financial entries pass through for AUDIT_READ, without secrets', async () => {
      const items = await auditEntries(viewer.audit);
      const [updated] = ctx.find(items, 'DRIVER_UPDATED', (e) => e.entityId === ctx.driver.id);
      assert.ok(updated, 'DRIVER_UPDATED entry missing');
      assert.equal(updated.redacted, undefined);
      assert.equal(updated.reason, 'name typo');
      assert.equal(updated.after.name, 'Renamed Driver');
      assert.ok(updated.before);

      // The assignment audit carries only identifiers and counts, so it is not financial.
      const [assigned] = ctx.find(items, 'ON_ROAD_ASSIGNMENT_EVENT');
      assert.ok(assigned);
      assert.equal(assigned.redacted, undefined);
      assert.equal(assigned.after.assignedCount, 2);
      assert.equal(hasFinancialKey(assigned.after), false);

      const [credential] = ctx.find(items, 'INTEGRATION_CREDENTIAL_CREATED');
      assert.ok(credential);
      assert.equal(/hash|secret|token|password|apikey/i.test(JSON.stringify([credential.before, credential.after])), false, JSON.stringify(credential));
      for (const e of items) {
        if (e.entityType === 'User') assert.equal(JSON.stringify(e).includes('passwordHash'), false);
      }
    });

    it('requires AUDIT_READ: other viewers, OPERATIONS and DRIVER get 403', async () => {
      for (const who of [viewer.none, viewer.ops, viewer.payroll, viewer.financial, viewer.config, p.ops, p.driver]) {
        expectStatus(await get('/api/audit-logs', who), 403);
      }
      expectStatus(await request(app).get('/api/audit-logs'), 401);
    });

    it('keeps the {items,total,page,limit} pagination shape', async () => {
      for (const who of [p.owner, viewer.audit]) {
        const res = expectStatus(await get('/api/audit-logs?page=2&limit=3', who), 200);
        assert.deepEqual(Object.keys(res.body).sort(), ['items', 'limit', 'page', 'total']);
        assert.equal(res.body.page, 2);
        assert.equal(res.body.limit, 3);
        assert.ok(res.body.items.length <= 3);
        assert.ok(res.body.total >= ctx.owner.length);
      }
      expectStatus(await get('/api/audit-logs?limit=500', p.owner), 400);
    });
  });
});
