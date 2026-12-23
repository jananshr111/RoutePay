import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, ApiError, MAX_PAGE_SIZE } from '../src/api.js';
import { resetDemo, demoUser, DEMO_IDS, DEMO_PASSWORD, DEMO_WEEK_START } from '../src/demo.js';
import { createRequire } from 'node:module';
import { can, CAPABILITIES, ROLES, VIEWER_PERMISSIONS } from '../src/permissions.js';
import { cycleResources, requiredResources } from '../src/workspace.js';
import { money, number, percent, label, date, dateTime, initials, toCsv, exportCsv, addMoney, subtractMoney, multiplyMoney, compareMoney, toCents, fromCents, isMoney } from '../src/format.js';

const { cycles, payroll, assignments, users } = DEMO_IDS;
const backendPermissions = createRequire(import.meta.url)('../../src/domain/permissions.js');
const LEGACY_ROLES = ['ADMIN', 'FINANCE', 'STATION_MANAGER'];
const MONEY_KEY = /^(amount|totalAmount|baseAmount|adjustmentAmount|netAmount|routeEarnings|shipmentIncentive|remainingBudget|currency)$|wage|incentive|budget|salary|earning|payout/i;

function moneyKeys(value, path = '$', out = []) {
  if (Array.isArray(value)) value.forEach((v, i) => moneyKeys(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (MONEY_KEY.test(k)) out.push(`${path}.${k}`);
      moneyKeys(v, `${path}.${k}`, out);
    }
  }
  return out;
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body, type = 'application/json' } = (await handler(url, init, calls.length)) ?? {};
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(status === 204 ? null : text, { status, headers: { 'content-type': type } });
  };
  fn.calls = calls;
  return fn;
}

const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('aborted', 'AbortError'))));

const asUser = async (email) => {
  const { token } = await createClient({ demo: true }).request('/auth/login', { method: 'POST', body: { email, password: DEMO_PASSWORD } });
  return createClient({ demo: true, token });
};

describe('api client (mocked fetch)', () => {
  test('prefixes /api, sends bearer token and JSON body', async () => {
    const fetch = mockFetch(() => ({ status: 201, body: { ok: true } }));
    const client = createClient({ token: 'a.b.c', fetch });
    assert.deepEqual(await client.request('/drivers', { method: 'post', body: { driverId: 'DRV-1' } }), { ok: true });
    const { url, init } = fetch.calls[0];
    assert.equal(url, '/api/drivers');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer a.b.c');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(init.body, JSON.stringify({ driverId: 'DRV-1' }));
    assert.equal(init.redirect, 'error');
  });

  test('login never sends Authorization and its 401 does not call onUnauthorized', async () => {
    let unauthorized = 0;
    const fetch = mockFetch(() => ({ status: 401, body: { error: 'Invalid credentials' } }));
    const client = createClient({ token: 'old.tok.en', fetch, onUnauthorized: () => unauthorized++ });
    await assert.rejects(client.request('/auth/login', { method: 'POST', body: { email: 'x', password: 'y' } }), (e) => e instanceof ApiError && e.status === 401);
    assert.equal(fetch.calls[0].init.headers.Authorization, undefined);
    assert.equal(unauthorized, 0);
  });

  test('401 on authenticated call invokes onUnauthorized with the error', async () => {
    const seen = [];
    const client = createClient({ token: 't.o.k', fetch: mockFetch(() => ({ status: 401, body: { error: 'Invalid or expired token' } })), onUnauthorized: (e) => seen.push(e) });
    await assert.rejects(client.request('/auth/me'), { status: 401, message: 'Invalid or expired token' });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].status, 401);
  });

  test('JSON errors keep status, message, details and the full body', async () => {
    const body = { error: 'File has 1 validation error(s); nothing was imported', errorCount: 1, errors: [{ row: 2, field: 'cycleId', message: 'bad' }], applied: 0 };
    const err = await createClient({ fetch: mockFetch(() => ({ status: 422, body })) }).request('/station/import', { method: 'POST' }).catch((e) => e);
    assert.equal(err.status, 422);
    assert.equal(err.code, 'HTTP');
    assert.equal(err.message, body.error);
    assert.deepEqual(err.body, body);
    const withDetails = await createClient({ fetch: mockFetch(() => ({ status: 409, body: { error: 'x', details: { code: 'LEGACY' } } })) }).request('/a').catch((e) => e);
    assert.deepEqual(withDetails.details, { code: 'LEGACY' });
  });

  test('policy rejections surface a readable message and keep the body', async () => {
    const asString = { rejected: true, policyException: 'Route already has a regular driver' };
    const e1 = await createClient({ fetch: mockFetch(() => ({ status: 409, body: asString })) }).request('/on-road/assignment-events', { method: 'POST' }).catch((e) => e);
    assert.equal(e1.message, 'Route already has a regular driver');
    assert.deepEqual(e1.body, asString);
    const asRecord = { error: 'Assignment rejected by staffing policy', rejected: true, policyException: { id: 'ex-1', type: 'OVER_CAPACITY' } };
    const e2 = await createClient({ fetch: mockFetch(() => ({ status: 409, body: asRecord })) }).request('/on-road/assignment-events', { method: 'POST' }).catch((e) => e);
    assert.equal(e2.message, asRecord.error);
    assert.equal(e2.status, 409);
    const bare = await createClient({ fetch: mockFetch(() => ({ status: 409, body: { rejected: true, policyException: {} } })) }).request('/x', { method: 'POST' }).catch((e) => e);
    assert.equal(bare.message, 'Request failed with status 409');
  });

  test('non-JSON error falls back to a readable message; 204 returns null', async () => {
    const err = await createClient({ fetch: mockFetch(() => ({ status: 502, body: 'Bad gateway', type: 'text/plain' })) }).request('/cycles').catch((e) => e);
    assert.equal(err.status, 502);
    assert.equal(err.message, 'Bad gateway');
    assert.equal(await createClient({ fetch: mockFetch(() => ({ status: 204 })) }).request('/x', { method: 'DELETE' }), null);
  });

  test('FormData is passed through without a Content-Type override', async () => {
    const fetch = mockFetch(() => ({ body: { created: 1 } }));
    const form = new FormData();
    form.set('importApprovalId', 'abc');
    await createClient({ token: 'a.b.c', fetch }).request('/station/import', { method: 'POST', body: form, timeoutMs: 120000 });
    assert.equal(fetch.calls[0].init.body, form);
    assert.equal(fetch.calls[0].init.headers['Content-Type'], undefined);
  });

  test('rejects paths that could leave the origin or the /api prefix', async () => {
    const client = createClient({ fetch: mockFetch(() => ({ body: {} })) });
    for (const bad of ['cycles', '//evil.com/x', 'https://evil.com', '/api/cycles', '/../health', '/a/%2e%2e/b', '/a\\b', '/a#x', '/a/%2F/b']) {
      await assert.rejects(client.request(bad), { code: 'BAD_PATH' }, bad);
    }
  });

  test('external AbortSignal aborts with AbortError, not ApiError', async () => {
    const controller = new AbortController();
    const pending = createClient({ fetch: hang }).request('/cycles', { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (e) => e.name === 'AbortError');
    const pre = new AbortController();
    pre.abort();
    await assert.rejects(createClient({ fetch: hang }).request('/cycles', { signal: pre.signal }), (e) => e.name === 'AbortError');
  });

  test('timeouts surface as ApiError TIMEOUT; per-request override is validated', async () => {
    const client = createClient({ fetch: hang, timeoutMs: 5000 });
    await assert.rejects(client.request('/cycles', { timeoutMs: 20 }), { code: 'TIMEOUT' });
    await assert.rejects(createClient({ fetch: hang, timeoutMs: 20 }).request('/cycles'), { code: 'TIMEOUT' });
    for (const bad of [-1, Number.NaN, Infinity, 10 ** 9, '100']) await assert.rejects(client.request('/cycles', { timeoutMs: bad }), { code: 'BAD_REQUEST' });
    const ok = createClient({ fetch: mockFetch(() => ({ body: [] })) });
    assert.deepEqual(await ok.request('/cycles', { timeoutMs: 0 }), []);
  });

  test('network failure becomes ApiError NETWORK', async () => {
    await assert.rejects(createClient({ fetch: async () => { throw new TypeError('fetch failed'); } }).request('/cycles'), { code: 'NETWORK' });
  });

  test('list auto-paginates with limit 200 and preserves filters', async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ id: i }));
    const fetch = mockFetch((url) => {
      const q = new URL(url, 'http://x').searchParams;
      const page = Number(q.get('page'));
      const limit = Number(q.get('limit'));
      return { body: { items: all.slice((page - 1) * limit, page * limit), total: all.length, page, limit } };
    });
    const items = await createClient({ fetch }).list('/cycles/c1/shipments?status=DELIVERED&page=9');
    assert.equal(items.length, 450);
    assert.equal(fetch.calls.length, 3);
    const q = new URL(fetch.calls[0].url, 'http://x').searchParams;
    assert.equal(q.get('status'), 'DELIVERED');
    assert.equal(q.get('page'), '1');
    assert.equal(q.get('limit'), String(MAX_PAGE_SIZE));
  });

  test('list returns array endpoints as-is and refuses to truncate past maxPages', async () => {
    assert.deepEqual(await createClient({ fetch: mockFetch(() => ({ body: [{ id: 1 }] })) }).list('/auth/users'), [{ id: 1 }]);
    const endless = mockFetch(() => ({ body: { items: Array(200).fill({}), total: 10 ** 6, page: 1, limit: 200 } }));
    await assert.rejects(createClient({ fetch: endless }).list('/audit-logs', { maxPages: 3 }), { code: 'PAGINATION' });
    assert.equal(endless.calls.length, 3);
    await assert.rejects(createClient({ fetch: mockFetch(() => ({ body: { foo: 1 } })) }).list('/cycles'), { code: 'PAGINATION' });
  });

  test('demo mode never calls fetch', async () => {
    const original = globalThis.fetch;
    const boom = () => { throw new Error('network used in demo'); };
    globalThis.fetch = boom;
    try {
      resetDemo();
      const client = createClient({ demo: true, fetch: boom });
      assert.equal((await client.request('/auth/me')).id, demoUser.id);
      assert.ok((await client.list('/cycles')).length >= 3);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('demo data consistency', () => {
  beforeEach(() => resetDemo());
  const owner = () => createClient({ demo: true });

  test('owner session, cycle statuses and plain config', async () => {
    const c = owner();
    const me = await c.request('/auth/me');
    assert.equal(me.id, users.owner);
    assert.equal(me.role, 'OWNER');
    const byId = Object.fromEntries((await c.list('/cycles')).map((x) => [x.id, x.status]));
    assert.equal(byId[cycles.closed], 'CLOSED');
    assert.equal(byId[cycles.review], 'INDUCTION_COMPLETE');
    assert.equal(byId[cycles.active], 'ACTIVE');
    const config = await c.request(`/config/cycles/${cycles.review}`);
    assert.equal(config.cycleId, cycles.review);
    assert.equal(config.fixedWagePerRegularRoute, '250.00');
    assert.equal(config.incentivePerDeliveredShipment, '10.00');
    assert.equal(config.weeklyBudget, '25000.00');
    assert.ok(new Date(DEMO_WEEK_START).getTime() > 0);
  });

  test('financial and weekly report totals are exact', async () => {
    const c = owner();
    const closed = await c.request(`/reports/cycles/${cycles.closed}/financial`);
    const review = await c.request(`/reports/cycles/${cycles.review}/financial`);
    const weekly = await c.request('/reports/weekly');
    const text = JSON.stringify({ closed, review, weekly });
    for (const v of ['"2610.00"', '"2570.00"', '"40.00"', '"2825.00"', '"4000.00"', '"1175.00"', '"5435.00"']) assert.ok(text.includes(v), `missing ${v}`);
    assert.equal((await c.list(`/cycles/${cycles.review}/shipments`)).length, 267);
  });

  test('scenario payroll statuses and amounts', async () => {
    const c = owner();
    const status = async (id) => (await c.request(`/payroll/${id}`)).status;
    assert.equal(await status(payroll.locked), 'LOCKED');
    assert.equal(await status(payroll.lockedAdjusted), 'LOCKED');
    assert.equal(await status(payroll.approved), 'APPROVED');
    assert.equal(await status(payroll.underReview), 'UNDER_REVIEW');
    assert.equal(await status(payroll.calculated), 'CALCULATED');
    assert.equal(await status(payroll.calculatedRescue), 'CALCULATED');
    const approved = await c.request(`/payroll/${payroll.approved}`);
    assert.equal(approved.totalAmount, '850.00');
    assert.equal(approved.deliveredShipments, 60);
  });

  test('open exceptions in review cycle are current, not stale', async () => {
    const open = await owner().list(`/staffing/cycles/${cycles.review}/exceptions?status=OPEN`);
    assert.ok(open.every((e) => e.status === 'OPEN'));
    assert.ok(!open.some((e) => e.type === 'UNDER_STAFFED'));
    assert.ok(open.some((e) => e.details?.code === 'ROUTE_OVERSIZED'));
  });

  test('reads return clones and resetDemo restores seed state', async () => {
    const c = owner();
    const first = await c.request(`/payroll/${payroll.approved}`);
    first.totalAmount = '0.00';
    assert.equal((await c.request(`/payroll/${payroll.approved}`)).totalAmount, '850.00');
    await c.request(`/payroll/${payroll.approved}/lock`, { method: 'POST' });
    assert.equal((await c.request(`/payroll/${payroll.approved}`)).status, 'LOCKED');
    resetDemo();
    assert.equal((await c.request(`/payroll/${payroll.approved}`)).status, 'APPROVED');
  });
});

describe('demo lifecycle', () => {
  beforeEach(() => resetDemo());

  test('payroll submit -> approve -> adjust -> lock, enforcing order', async () => {
    const c = createClient({ demo: true });
    const id = payroll.calculated;
    await assert.rejects(c.request(`/payroll/${id}/approve`, { method: 'POST' }), { status: 409 });
    await assert.rejects(c.request(`/payroll/${id}/lock`, { method: 'POST' }), { status: 409 });
    const adj = { amount: '12.50', reason: 'Fuel top-up', sourceEventId: 'test-adj-1' };
    await assert.rejects(c.request(`/payroll/${id}/adjustments`, { method: 'POST', body: adj }), { status: 409 });
    assert.equal((await c.request(`/payroll/${id}/submit-for-review`, { method: 'POST' })).status, 'UNDER_REVIEW');
    assert.equal((await c.request(`/payroll/${id}/approve`, { method: 'POST' })).status, 'APPROVED');
    const added = await c.request(`/payroll/${id}/adjustments`, { method: 'POST', body: adj });
    assert.equal(added.duplicate, false);
    assert.equal(added.adjustment.amount, '12.50');
    assert.equal((await c.request(`/payroll/${id}/adjustments`, { method: 'POST', body: adj })).duplicate, true);
    await assert.rejects(c.request(`/payroll/${id}/adjustments`, { method: 'POST', body: { ...adj, amount: '13.00' } }), { status: 409 });
    assert.equal((await c.request(`/payroll/${id}/lock`, { method: 'POST' })).status, 'LOCKED');
    await assert.rejects(c.request(`/payroll/${id}/submit-for-review`, { method: 'POST' }), { status: 409 });
  });

  test('final return event calculates payroll, then the cycle closes', async () => {
    const c = createClient({ demo: true });
    const asg = (await c.list(`/cycles/${cycles.review}/assignments`)).find((a) => a.id === assignments.pendingReturn);
    await assert.rejects(c.request(`/cycles/${cycles.review}/close`, { method: 'POST', body: { reason: 'early' } }), { status: 409 });
    const results = asg.assignedShipmentIds.map((shipmentId, i) => (i < 45 ? { shipmentId, outcome: 'DELIVERED' } : { shipmentId, outcome: 'RETURNED', reason: 'Customer unavailable' }));
    const event = { cycleId: cycles.review, driverId: asg.driver.driverId, assignmentId: asg.assignmentId, assignedCount: 48, returnedAt: '2026-11-28T18:00:00+02:00', sourceEventId: 'test-return-1', results };
    const r = await c.request('/on-road/return-events', { method: 'POST', body: event });
    assert.equal(r.delivered, 45);
    assert.equal(r.returned, 3);
    assert.equal(r.payroll.totalAmount, '700.00');
    assert.equal(r.payroll.status, 'CALCULATED');
    assert.equal((await c.request('/on-road/return-events', { method: 'POST', body: event })).duplicate, true);
    const closed = await c.request(`/cycles/${cycles.review}/close`, { method: 'POST', body: { reason: 'Day complete' } });
    assert.equal(closed.status, 'CLOSED');
    await assert.rejects(c.request('/on-road/return-events', { method: 'POST', body: { ...event, sourceEventId: 'test-return-2' } }), { status: 409 });
  });

  test('wrong demo password is rejected', async () => {
    const [anyUser] = await createClient({ demo: true }).list('/auth/users');
    await assert.rejects(createClient({ demo: true }).request('/auth/login', { method: 'POST', body: { email: anyUser.email, password: 'wrong' } }), { status: 401 });
  });
});

// Accounts are discovered by role and grants so the suite does not depend on seed emails.
describe('demo roles and grants', () => {
  beforeEach(() => resetDemo());
  const allUsers = () => createClient({ demo: true }).list('/auth/users');
  const grants = (u) => [...(u.permissions ?? [])].sort();
  async function sessionFor(predicate, what) {
    const user = (await allUsers()).find((u) => u.isActive !== false && predicate(u));
    assert.ok(user, `demo seed needs ${what}`);
    return { user, client: await asUser(user.email) };
  }
  const viewerWith = (...wanted) => (u) => u.role === 'VIEWER' && JSON.stringify(grants(u)) === JSON.stringify([...wanted].sort());
  const finance = () => sessionFor(viewerWith('FINANCIAL_READ', 'PAYROLL_READ'), 'a Finance VIEWER (FINANCIAL_READ + PAYROLL_READ)');
  const operations = () => sessionFor((u) => u.role === 'OPERATIONS', 'an OPERATIONS user');
  const driver = () => sessionFor((u) => u.role === 'DRIVER' && u.driverId, 'a DRIVER linked to a driver');

  test('every demo account uses one of the four roles with backend-valid grants', async () => {
    const list = await allUsers();
    assert.deepEqual([...new Set(list.map((u) => u.role))].sort(), [...ROLES].sort());
    assert.equal(list.filter((u) => u.role === 'OWNER').length, 1, 'exactly one Owner');
    for (const u of list) {
      assert.ok(ROLES.includes(u.role), `${u.email} has retired role ${u.role}`);
      assert.notEqual(u.canApprovePayroll, true, `${u.email} keeps the retired approval flag`);
      for (const p of u.permissions ?? []) assert.ok(VIEWER_PERMISSIONS.includes(p), `${u.email}: unknown grant ${p}`);
      if (u.role !== 'VIEWER') assert.deepEqual(u.permissions ?? [], [], `${u.email}: grants only belong to VIEWERs`);
      if (u.role === 'DRIVER') assert.ok(u.driverId, `${u.email}: DRIVER needs a driver link`);
      else assert.ok(!u.driverId, `${u.email}: only DRIVERs link to a driver`);
    }
  });

  test('legacy roles and the approval flag are refused when creating users', async () => {
    const owner = createClient({ demo: true });
    const base = { email: 'legacy-check@routepay.demo', name: 'Legacy', password: 'Legacy-Password-123', reason: 'regression' };
    for (const role of LEGACY_ROLES) await assert.rejects(owner.request('/auth/users', { method: 'POST', body: { ...base, role } }), { status: 400 }, role);
    await assert.rejects(owner.request('/auth/users', { method: 'POST', body: { ...base, role: 'OWNER' } }), { status: 403 });
    await assert.rejects(owner.request('/auth/users', { method: 'POST', body: { ...base, role: 'VIEWER', viewerPermissions: ['PAYROLL_READ'], canApprovePayroll: true } }), { status: 400 });
    await assert.rejects(owner.request('/auth/users', { method: 'POST', body: { ...base, role: 'OPERATIONS', viewerPermissions: ['PAYROLL_READ'] } }), { status: 400 });
    const created = await owner.request('/auth/users', { method: 'POST', body: { ...base, role: 'VIEWER', viewerPermissions: ['AUDIT_READ'] } });
    const user = created.user ?? created;
    assert.equal(user.role, 'VIEWER');
    assert.deepEqual(user.permissions, ['AUDIT_READ']);
  });

  test('Finance viewer reads payroll and financial money but cannot change it', async () => {
    const { client } = await finance();
    assert.ok((await client.list('/payroll')).length > 0);
    assert.equal((await client.request(`/payroll/${payroll.approved}`)).totalAmount, '850.00');
    assert.ok(JSON.stringify(await client.request(`/reports/cycles/${cycles.closed}/financial`)).includes('"2610.00"'));
    for (const [path, body] of [[`/payroll/${payroll.underReview}/approve`], [`/payroll/${payroll.approved}/lock`], [`/payroll/${payroll.approved}/adjustments`, { amount: '1.00', reason: 'x', sourceEventId: 'fin-x' }], [`/payroll/${payroll.calculated}/submit-for-review`], ['/drivers', { driverId: 'DRV-FIN' }]]) {
      await assert.rejects(client.request(path, { method: 'POST', body }), { status: 403 }, path);
    }
    await assert.rejects(client.request('/drivers'), { status: 403 });
    await assert.rejects(client.request('/auth/users'), { status: 403 });
    assert.equal((await createClient({ demo: true }).request(`/payroll/${payroll.underReview}`)).status, 'UNDER_REVIEW');
  });

  test('PAYROLL_READ and FINANCIAL_READ are independent grants', async () => {
    const owner = createClient({ demo: true });
    const make = async (grant) => {
      const email = `${grant.toLowerCase()}@routepay.demo`;
      await owner.request('/auth/users', { method: 'POST', body: { email, name: grant, password: DEMO_PASSWORD, role: 'VIEWER', viewerPermissions: [grant], reason: 'grant split' } });
      return asUser(email);
    };
    const payrollOnly = await make('PAYROLL_READ');
    assert.ok((await payrollOnly.list('/payroll')).length > 0);
    await assert.rejects(payrollOnly.request(`/reports/cycles/${cycles.closed}/financial`), { status: 403 });
    await assert.rejects(payrollOnly.request('/reports/weekly'), { status: 403 });
    const financialOnly = await make('FINANCIAL_READ');
    assert.ok(JSON.stringify(await financialOnly.request('/reports/weekly')).includes('"5435.00"'));
    await assert.rejects(financialOnly.request('/payroll'), { status: 403 });
    await assert.rejects(financialOnly.request(`/payroll/${payroll.approved}`), { status: 403 });
    const configOnly = await make('CONFIG_READ');
    assert.deepEqual(moneyKeys(await configOnly.request(`/config/cycles/${cycles.review}`)), [], 'CONFIG_READ alone gets no rates or budgets');
    await assert.rejects(configOnly.request('/cycles'), { status: 403 });
    const auditOnly = await make('AUDIT_READ');
    assert.ok((await auditOnly.list('/audit-logs')).length > 0);
    await assert.rejects(auditOnly.request('/cycles'), { status: 403 });
    await assert.rejects(auditOnly.request(`/config/cycles/${cycles.review}`), { status: 403 });
  });

  test('Operations drives the payroll workflow without seeing money', async () => {
    const { client } = await operations();
    await assert.rejects(client.request('/payroll'), { status: 403 });
    await assert.rejects(client.request(`/payroll/${payroll.calculated}`), { status: 403 });
    await assert.rejects(client.request(`/reports/cycles/${cycles.review}/financial`), { status: 403 });
    await assert.rejects(client.request('/reports/weekly'), { status: 403 });
    assert.deepEqual(moneyKeys(await client.request(`/config/cycles/${cycles.review}`)), []);
    assert.deepEqual(moneyKeys(await client.list(`/cycles/${cycles.review}/assignments`)), []);
    const submitted = await client.request(`/payroll/${payroll.calculated}/submit-for-review`, { method: 'POST' });
    assert.equal(submitted.status ?? submitted.record?.status, 'UNDER_REVIEW');
    assert.deepEqual(moneyKeys(submitted), [], 'submit-for-review response must be money-free for Operations');
    await assert.rejects(client.request(`/payroll/${payroll.underReview}/approve`, { method: 'POST' }), { status: 403 });
    await assert.rejects(client.request(`/payroll/${payroll.approved}/lock`, { method: 'POST' }), { status: 403 });
    await assert.rejects(client.request(`/payroll/${payroll.approved}/adjustments`, { method: 'POST', body: { amount: '1.00', reason: 'x', sourceEventId: 'ops-x' } }), { status: 403 });
    await assert.rejects(client.request('/config/cycles', { method: 'POST', body: { name: 'nope' } }), { status: 403 });
    await assert.rejects(client.request('/auth/users'), { status: 403 });
  });

  test('only the Owner approves, locks and adjusts payroll', async () => {
    const owner = createClient({ demo: true });
    assert.equal((await owner.request(`/payroll/${payroll.underReview}/approve`, { method: 'POST' })).status, 'APPROVED');
    assert.equal((await owner.request(`/payroll/${payroll.underReview}/lock`, { method: 'POST' })).status, 'LOCKED');
  });

  test('a DRIVER sees only self-service data, including own earnings', async () => {
    const { user, client } = await driver();
    const me = await client.request('/auth/me');
    assert.equal(me.role, 'DRIVER');
    assert.equal(me.driverId, user.driverId);
    const routes = await client.request('/driver/routes');
    assert.ok(Array.isArray(routes.items));
    assert.ok(Array.isArray((await client.request('/driver/assignments')).items));
    const earnings = await client.request('/driver/earnings');
    assert.equal(earnings.currency, 'EGP');
    for (const key of ['daily', 'weekly', 'cycles']) assert.ok(Array.isArray(earnings[key]), key);
    for (const path of ['/cycles', '/drivers', '/payroll', `/payroll/${payroll.approved}`, '/reports/weekly', `/config/cycles/${cycles.review}`, '/audit-logs', '/auth/users']) {
      await assert.rejects(client.request(path), { status: 403 }, path);
    }
    await assert.rejects(client.request('/on-road/return-events', { method: 'POST', body: {} }), { status: 403 });
  });

  test('VIEWERs never write, whatever they are granted', async () => {
    const owner = createClient({ demo: true });
    await owner.request('/auth/users', { method: 'POST', body: { email: 'all-grants@routepay.demo', name: 'All grants', password: DEMO_PASSWORD, role: 'VIEWER', viewerPermissions: [...VIEWER_PERMISSIONS], reason: 'write check' } });
    const viewer = await asUser('all-grants@routepay.demo');
    for (const path of ['/drivers', '/config/cycles', `/payroll/${payroll.underReview}/approve`, `/staffing/cycles/${cycles.review}/evaluate`, '/assignments/route-authorizations', '/import-approvals']) {
      await assert.rejects(viewer.request(path, { method: 'POST', body: {} }), { status: 403 }, path);
    }
  });
});

describe('permissions', () => {
  const u = (role, permissions = [], extra = {}) => ({ role, isActive: true, permissions, ...extra });
  const capsOf = (user) => CAPABILITIES.filter((cap) => can(user, cap)).sort();
  const OPS_CAPS = ['cyclesRead', 'staffingRead', 'operationsRead', 'operationsWrite', 'driversRead', 'configRead', 'payrollCalculate', 'payrollSubmit', 'exceptionResolve'];

  test('roles and grants mirror the backend domain module', () => {
    assert.deepEqual([...ROLES], [...backendPermissions.ROLES]);
    assert.deepEqual([...VIEWER_PERMISSIONS], [...backendPermissions.VIEWER_PERMISSIONS]);
  });

  test('capabilities per role', () => {
    assert.deepEqual(capsOf(u('OWNER')), CAPABILITIES.filter((c) => c !== 'driverSelf').sort());
    assert.deepEqual(capsOf(u('OPERATIONS')), [...OPS_CAPS].sort());
    assert.deepEqual(capsOf(u('DRIVER')), ['driverSelf']);
    assert.deepEqual(capsOf(u('VIEWER')), [], 'a VIEWER with no grants can do nothing');
  });

  test('each VIEWER grant unlocks only its own reads', () => {
    const expected = {
      OPERATIONS_READ: ['cyclesRead', 'staffingRead', 'operationsRead', 'driversRead'],
      PAYROLL_READ: ['cyclesRead', 'payrollRead'],
      FINANCIAL_READ: ['cyclesRead', 'financeRead'],
      CONFIG_READ: ['configRead'],
      AUDIT_READ: ['auditRead'],
    };
    assert.deepEqual(Object.keys(expected).sort(), [...VIEWER_PERMISSIONS].sort());
    for (const [grant, caps] of Object.entries(expected)) assert.deepEqual(capsOf(u('VIEWER', [grant])), [...caps].sort(), grant);
    assert.ok(!can(u('VIEWER', ['PAYROLL_READ']), 'financeRead'), 'PAYROLL_READ must not imply FINANCIAL_READ');
    assert.ok(!can(u('VIEWER', ['FINANCIAL_READ']), 'payrollRead'), 'FINANCIAL_READ must not imply PAYROLL_READ');
  });

  test('no grant combination gives a VIEWER write, approval or driver capabilities', () => {
    const all = capsOf(u('VIEWER', [...VIEWER_PERMISSIONS]));
    for (const cap of ['operationsWrite', 'driversWrite', 'payrollCalculate', 'payrollSubmit', 'payrollApprove', 'payrollAdjust', 'owner', 'exceptionResolve', 'driverSelf']) {
      assert.ok(!all.includes(cap), cap);
    }
  });

  test('legacy roles, approval flag, stray grants, inactive users and unknowns', () => {
    for (const role of LEGACY_ROLES) assert.deepEqual(capsOf(u(role, [...VIEWER_PERMISSIONS], { canApprovePayroll: true })), [], role);
    assert.equal(can(u('OPERATIONS', [], { canApprovePayroll: true }), 'payrollApprove'), false);
    assert.equal(can(u('VIEWER', ['PAYROLL_READ'], { canApprovePayroll: true }), 'payrollApprove'), false);
    assert.deepEqual(capsOf(u('OPERATIONS', [...VIEWER_PERMISSIONS])), [...OPS_CAPS].sort(), 'grants are ignored outside VIEWER');
    assert.deepEqual(capsOf(u('DRIVER', ['PAYROLL_READ'])), ['driverSelf']);
    assert.equal(can(u('OWNER', [], { isActive: false }), 'cyclesRead'), false);
    assert.equal(can(u('VIEWER', ['AUDIT_READ'], { isActive: false }), 'auditRead'), false);
    assert.equal(can({ role: 'VIEWER', isActive: true }, 'auditRead'), false, 'missing permissions array');
    assert.equal(can(u('HACKER'), 'cyclesRead'), false);
    assert.equal(can(u('OWNER'), 'deleteEverything'), false);
    assert.equal(can(null, 'cyclesRead'), false);
  });
});

describe('workspace resource plan', () => {
  const u = (role, permissions = []) => ({ role, isActive: true, permissions });
  const CYCLE = 'c-1';
  // Backend access per path (docs/API.md): roles allowed, or VIEWER grants (any-of).
  const ACCESS = [
    [/^\/config\/cycles\/[^/]+$/, ['OWNER', 'OPERATIONS'], ['CONFIG_READ']],
    [/^\/(station\/cycles\/[^/]+\/progress|staffing\/cycles\/[^/]+\/(evaluate|exceptions)|cycles\/[^/]+\/(routes|shipments|assignments)|reports\/cycles\/[^/]+\/operational|assignments\/route-authorizations|drivers)(\?|$)/, ['OWNER', 'OPERATIONS'], ['OPERATIONS_READ']],
    [/^\/(reports\/cycles\/[^/]+\/financial|reports\/weekly)(\?|$)/, ['OWNER'], ['FINANCIAL_READ']],
    [/^\/payroll(\?|\/|$)/, ['OWNER'], ['PAYROLL_READ']],
    [/^\/audit-logs(\?|$)/, ['OWNER'], ['AUDIT_READ']],
  ];
  function allowedByBackend(user, path) {
    const rule = ACCESS.find(([re]) => re.test(path));
    assert.ok(rule, `no backend access rule known for ${path}`);
    const [, roles, grants] = rule;
    return roles.includes(user.role) || (user.role === 'VIEWER' && grants.some((g) => user.permissions.includes(g)));
  }
  const USERS = {
    owner: u('OWNER'),
    operations: u('OPERATIONS'),
    driver: u('DRIVER'),
    opsViewer: u('VIEWER', ['OPERATIONS_READ']),
    payrollViewer: u('VIEWER', ['PAYROLL_READ']),
    financialViewer: u('VIEWER', ['FINANCIAL_READ']),
    finance: u('VIEWER', ['PAYROLL_READ', 'FINANCIAL_READ']),
    configViewer: u('VIEWER', ['CONFIG_READ']),
    auditViewer: u('VIEWER', ['AUDIT_READ']),
    emptyViewer: u('VIEWER'),
  };

  test('never plans a fetch the backend would refuse', () => {
    for (const [name, user] of Object.entries(USERS)) {
      for (const [key, job] of Object.entries(cycleResources(user, CYCLE))) {
        assert.ok(allowedByBackend(user, job.path), `${name} would call ${key} ${job.path}`);
        assert.equal(typeof job.list, 'boolean', `${name}.${key}.list`);
      }
    }
  });

  test('scoped viewers fetch exactly their grant', () => {
    const keys = (user) => Object.keys(cycleResources(user, CYCLE)).sort();
    assert.deepEqual(keys(USERS.payrollViewer), ['payroll']);
    assert.deepEqual(keys(USERS.financialViewer), ['financial']);
    assert.deepEqual(keys(USERS.finance), ['financial', 'payroll']);
    assert.deepEqual(keys(USERS.configViewer), ['config']);
    assert.deepEqual(keys(USERS.auditViewer), []);
    assert.deepEqual(keys(USERS.emptyViewer), []);
    assert.deepEqual(keys(USERS.driver), [], 'drivers only use /driver/* endpoints');
    assert.ok(!keys(USERS.opsViewer).some((k) => ['financial', 'payroll', 'config'].includes(k)));
  });

  test('Operations fetches operational data and config but never money', () => {
    const jobs = cycleResources(USERS.operations, CYCLE);
    for (const key of ['config', 'progress', 'staffing', 'exceptions', 'routes', 'shipments', 'assignments', 'authorizations', 'operational']) assert.ok(jobs[key], key);
    assert.equal(jobs.financial, undefined);
    assert.equal(jobs.payroll, undefined);
    assert.ok(!Object.values(jobs).some((j) => /payroll|financial|weekly/.test(j.path)));
  });

  test('Owner plan includes financial and payroll; cycle ids are encoded', () => {
    const jobs = cycleResources(USERS.owner, 'a/b?c');
    assert.ok(jobs.financial && jobs.payroll && jobs.config && jobs.routes);
    for (const job of Object.values(jobs)) assert.ok(!job.path.includes('a/b?c') && job.path.includes(encodeURIComponent('a/b?c')), job.path);
    assert.match(jobs.payroll.path, /period=DAILY/);
    assert.deepEqual(cycleResources(USERS.owner, ''), {});
  });

  test('pages require only resources the user actually loads', () => {
    const pageCap = { overview: null, routes: 'operationsRead', station: 'operationsRead', payroll: 'payrollRead', budget: 'financeRead', drivers: 'driversRead', settings: null };
    for (const [name, user] of Object.entries(USERS)) {
      const loaded = Object.keys(cycleResources(user, CYCLE));
      for (const [page, cap] of Object.entries(pageCap)) {
        if (cap && !can(user, cap)) continue;
        const missing = requiredResources(page, user).filter((k) => !loaded.includes(k));
        assert.deepEqual(missing, [], `${name} on ${page} waits for resources it never fetches`);
      }
    }
    assert.deepEqual(requiredResources('overview', USERS.payrollViewer), []);
  });
});

describe('format', () => {
  test('money is exact cents with grouping', () => {
    assert.equal(money('2825.00'), '2,825.00');
    assert.equal(money('25000'), '25,000.00');
    assert.equal(money('-40.5'), '-40.50');
    assert.equal(money('12345678901234.99'), '12,345,678,901,234.99');
    assert.equal(money(null), '—');
    assert.equal(money('abc'), '—');
    assert.equal(money('1.005'), '—');
  });

  test('money arithmetic avoids float error', () => {
    assert.equal(addMoney('0.10', '0.20'), '0.30');
    assert.equal(subtractMoney('2610.00', '40.00'), '2570.00');
    assert.equal(multiplyMoney('10.00', 45), '450.00');
    assert.throws(() => multiplyMoney('10.00', 1.5));
    assert.equal(compareMoney('850.00', '850'), 0);
    assert.equal(compareMoney('9.99', '10.00'), -1);
    assert.equal(toCents('1.23'), 123n);
    assert.equal(fromCents(-5n), '-0.05');
    assert.ok(isMoney('1.20') && !isMoney('1.234') && !isMoney(''));
  });

  test('labels, numbers, dates in Cairo time, initials', () => {
    assert.equal(label('UNDER_REVIEW'), 'Under review');
    assert.equal(number(1234567), '1,234,567');
    assert.ok(percent(0.5).startsWith('50'));
    assert.equal(date('2026-11-28T15:30:00Z'), '28 Nov 2026');
    assert.equal(dateTime('2026-11-28T15:30:00Z'), '28 Nov 2026, 17:30');
    assert.equal(initials('Nadia El-Sayed'), 'NE');
  });

  test('CSV quotes cells and neutralises formula injection', () => {
    const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'x,y', c: -5, d: '+1', e: '@SUM', f: 'ok' }]);
    const [header, row] = csv.split(/\r?\n/);
    assert.equal(header, 'a,b,c,d,e,f');
    assert.ok(row.startsWith(`"'=HYPERLINK(""x"")"`), row);
    assert.ok(row.includes('"x,y"'));
    assert.ok(row.includes(',-5,'));
    assert.ok(row.includes(`'@SUM`));
    assert.ok(row.endsWith(',ok'));
  });

  test('exportCsv refuses to run outside a browser', () => {
    assert.throws(() => exportCsv('x.csv', [{ a: 1 }]), /only available in a browser/);
  });
});
