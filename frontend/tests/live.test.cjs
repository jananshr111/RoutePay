'use strict';
// Live UI E2E: real Express + in-memory PGlite behind a Vite proxy, driven in Edge.
// Run with native Node 22: node --test --test-concurrency=1 tests/live.test.cjs
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startStack } = require('./helpers/live-stack.cjs');

if (process.versions.bun) {
  console.error('live.test.cjs needs genuine Node.js (node:test + Prisma), not Bun.');
  process.exit(1);
}

const PASSWORD = 'Live-Ui-Password-123!';
const RUN = crypto.randomBytes(3).toString('hex');
const EMAIL = (role) => `${role.toLowerCase()}-${RUN}@routepay.test`;
const CYCLE_NAME = `LIVE-${RUN} morning`;
const STATION = `LIVE-${RUN}`.toUpperCase();
const ROUTE = `R-${RUN}`;
const SHIPMENTS = [1, 2, 3].map((n) => `SHP-${RUN}-${n}`);
const DRIVER_ID = `DRV-${RUN}`;
const DRIVER_NAME = `Live Driver ${RUN}`;
const DRIVER2_ID = `DRV2-${RUN}`;
const ADJUSTMENT = '-15.50';
const WAGE_EDITED = '260.00';
const PAY = '280.00'; // edited 260 route wage + 2 delivered x 10
const NET = '264.50';
const REMAINING = '4735.50';

// Accounts: key -> role and VIEWER grants. OWNER is seeded directly; OPERATIONS is created through the Team UI.
const ACCOUNTS = {
  OWNER: { role: 'OWNER' },
  OPERATIONS: { role: 'OPERATIONS' },
  DRIVER: { role: 'DRIVER' },
  DRIVER2: { role: 'DRIVER' },
  FINANCE: { role: 'VIEWER', grants: ['FINANCIAL_READ', 'PAYROLL_READ'] },
  PAYROLL_VIEWER: { role: 'VIEWER', grants: ['PAYROLL_READ'] },
  FINANCIAL_VIEWER: { role: 'VIEWER', grants: ['FINANCIAL_READ'] },
  CONFIG_VIEWER: { role: 'VIEWER', grants: ['CONFIG_READ'] },
  AUDIT_VIEWER: { role: 'VIEWER', grants: ['AUDIT_READ'] },
};

const NAV = {
  OWNER: ['Overview', 'Routes & staffing', 'Station induction', 'Drivers', 'Payroll', 'Budget & reports', 'Administration', 'Data imports'],
  OPERATIONS: ['Overview', 'Routes & staffing', 'Station induction', 'Drivers', 'Administration', 'Data imports'],
  FINANCE: ['Overview', 'Payroll', 'Budget & reports'],
  PAYROLL_VIEWER: ['Overview', 'Payroll'],
  FINANCIAL_VIEWER: ['Overview', 'Budget & reports'],
  CONFIG_VIEWER: ['Overview', 'Administration'],
  AUDIT_VIEWER: ['Overview', 'Administration'],
  DRIVER: ['My workspace'],
};

// Exact UI strings that are still settling in other agents' files live here.
const SEL = {
  driverHeading: 'Your route. Your progress.',
  driverTabs: [/^My routes/, /^Assignments & results/, /^Earnings & history/],
  rulesTab: 'Cycle rules',
  teamTab: 'Team',
  auditTab: 'Audit',
  auditHeading: 'Audit log',
  createUserHeading: 'Create user',
  saveUser: 'Save user',
  saveRules: 'Save rules',
  auditReason: 'Audit reason (required)',
  manualCycle: 'Cycle ID (UUID)',
  loadConfig: 'Load config',
};

// Endpoints each session may call besides /api/auth/*; anything else is an ungranted call.
const ALLOWED_CALLS = {
  DRIVER: [/^\/api\/driver\//],
  PAYROLL_VIEWER: [/^\/api\/cycles$/, /^\/api\/payroll(\/|$)/],
  FINANCIAL_VIEWER: [/^\/api\/cycles$/, /^\/api\/reports\/(cycles\/[^/]+\/financial|weekly|scope\/financial)$/],
  FINANCE: [/^\/api\/cycles$/, /^\/api\/payroll(\/|$)/, /^\/api\/reports\/(cycles\/[^/]+\/financial|weekly|scope\/financial)$/],
  CONFIG_VIEWER: [/^\/api\/config\/cycles\/[^/]+$/],
  AUDIT_VIEWER: [/^\/api\/audit-logs$/],
};
const OPS_FORBIDDEN = /^\/api\/(payroll(\/(?!calculate$|roll-up-weekly$|[^/]+\/submit-for-review$)|$)|reports\/cycles\/[^/]+\/financial|reports\/weekly|reports\/scope\/financial|auth\/users|audit-logs|import-approvals|integrations|config\/cycles\/[^/]+\/(history|versions))/;

let stack;
const tokens = {};
const ids = {};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fieldRe = (label) => new RegExp(`^${escapeRe(label)}(?!\\w)`);

async function api(method, path, { token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${stack.apiOrigin}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

function expectStatus(res, allowed, what) {
  const list = [].concat(allowed);
  assert.ok(list.includes(res.status), `${what}: expected ${list.join('/')} got ${res.status} ${JSON.stringify(res.body)}`);
}

async function apiLogin(key) {
  const res = await api('POST', '/auth/login', { body: { email: EMAIL(key), password: PASSWORD } });
  expectStatus(res, 200, `API login ${key}`);
  tokens[key] = res.body.token;
}

async function createAccount(key, extra = {}) {
  const { role, grants } = ACCOUNTS[key];
  const body = { email: EMAIL(key), password: PASSWORD, name: `Live ${key}`, role, reason: 'live UI test account', ...extra };
  if (grants) body.viewerPermissions = grants;
  const res = await api('POST', '/auth/users', { token: tokens.OWNER, body });
  expectStatus(res, 201, `create ${key}`);
  ids[key] = res.body?.user?.id ?? res.body?.id;
  await apiLogin(key);
}

let isFinancialKey;
function financialPaths(value, path = '$', out = []) {
  if (Array.isArray(value)) value.forEach((v, i) => financialPaths(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (isFinancialKey(k) && typeof v !== 'boolean') out.push(`${path}.${k}`);
      else financialPaths(v, `${path}.${k}`, out);
    }
  }
  return out;
}

function money(v) {
  const n = Math.round(Number(v) * 100);
  assert.ok(Number.isFinite(n), `not money: ${v}`);
  return (n / 100).toFixed(2);
}

// One browser context per role session; records every network call and error.
async function openSession(role, { captureBodies = false } = {}) {
  const context = await stack.browser.newContext({ baseURL: stack.baseURL, viewport: { width: 1440, height: 1000 } });
  const session = { role, context, apiCalls: [], failures: [], external: [], errors: [], bodies: [] };
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(stack.baseURL) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    session.external.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  session.page = page;
  page.on('pageerror', (err) => session.errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') session.errors.push(`console: ${msg.text()}`); });
  page.on('response', (res) => {
    const url = new URL(res.url());
    if (!url.pathname.startsWith('/api/')) return;
    const entry = `${res.request().method()} ${url.pathname}${url.search} -> ${res.status()}`;
    session.apiCalls.push({ method: res.request().method(), path: url.pathname, status: res.status(), entry });
    if (res.status() >= 400) session.failures.push(entry);
    if (captureBodies && (res.headers()['content-type'] || '').includes('json')) {
      session.bodies.push(res.json().then((body) => ({ entry, body }), () => ({ entry, body: null })));
    }
  });
  await page.goto('/');
  await page.getByLabel('Email address').fill(EMAIL(role));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in to workspace' }).click();
  await page.locator('nav[aria-label="Main navigation"]').waitFor();
  return session;
}

async function moneyLeaks(session) {
  const leaks = [];
  for (const { entry, body } of await Promise.all(session.bodies)) {
    const found = financialPaths(body);
    if (found.length) leaks.push(`${entry}: ${found.slice(0, 5).join(', ')}`);
  }
  return leaks;
}

function ungrantedCalls(session, allowed) {
  return session.apiCalls.filter((c) => !c.path.startsWith('/api/auth/') && !allowed.some((re) => re.test(c.path))).map((c) => c.entry);
}

async function closeSession(session, { allowFailures = [] } = {}) {
  try {
    await Promise.all(session.bodies);
    const unexpected = session.failures.filter((f) => !allowFailures.some((re) => re.test(f)));
    assert.deepEqual(unexpected, [], `${session.role}: unexpected failing API calls`);
    assert.ok(session.apiCalls.some((c) => c.path === '/api/auth/login' && c.status === 200), `${session.role}: UI login must hit the live API`);
    assert.deepEqual(session.external, [], `${session.role}: requests left the local Vite origin`);
    assert.deepEqual(session.errors, [], `${session.role}: browser errors`);
  } finally {
    await session.context.close();
  }
}

async function navLabels(page) {
  return (await page.locator('nav[aria-label="Main navigation"] button').allInnerTexts()).map((t) => t.trim());
}

const HEADINGS = {
  Overview: 'Your operation, in focus.',
  'Routes & staffing': 'Every route. The right capacity.',
  'Station induction': 'Start at the station.',
  Drivers: 'The people behind the routes.',
  Payroll: 'Accurate pay. Clear approvals.',
  'Budget & reports': 'Stay inside the plan.',
  Administration: 'Rules that keep things moving.',
  'Data imports': 'Bring your operation together.',
  'My workspace': SEL.driverHeading,
};

async function goTo(page, label) {
  const button = page.locator('nav[aria-label="Main navigation"]').getByRole('button', { name: label, exact: true });
  await button.click();
  await page.getByRole('heading', { level: 1, name: HEADINGS[label], exact: true }).waitFor();
  assert.equal(await button.getAttribute('aria-current'), 'page');
  await waitIdle(page);
  assert.equal(await page.locator('.notice.error[role="alert"]').count(), 0, `${label} shows an error notice`);
}

async function waitIdle(page) {
  await page.getByText('Bringing your operation into focus…').waitFor({ state: 'detached' });
  await page.waitForFunction(() => !document.querySelector('.refresh-button')?.disabled);
}

async function noButtons(scope, names, what) {
  for (const name of names) assert.equal(await scope.getByRole('button', { name, exact: true }).count(), 0, `${what}: unexpected "${name}" button`);
}

async function settingsTab(page, name) {
  await page.getByRole('tab', { name, exact: true }).click();
  assert.equal(await page.getByRole('tab', { name, exact: true }).getAttribute('aria-selected'), 'true');
}

function dialog(page) {
  return page.getByRole('dialog');
}

async function fill(page, label, value) {
  await dialog(page).getByLabel(fieldRe(label)).fill(value);
}

async function submitDialog(page, name, { expectResult = false } = {}) {
  const d = dialog(page);
  await d.getByRole('button', { name, exact: true }).click();
  if (expectResult) {
    await d.getByText('Request completed.', { exact: false }).waitFor();
    const json = JSON.parse(await d.locator('pre.json-view').innerText());
    await d.getByRole('button', { name: 'Done' }).click();
    await d.waitFor({ state: 'detached' });
    await waitIdle(page);
    return json;
  }
  const outcome = await Promise.race([
    d.waitFor({ state: 'detached' }).then(() => null),
    d.getByRole('alert').waitFor().then(async () => d.getByRole('alert').innerText()),
  ]);
  assert.equal(outcome, null, `dialog "${name}" showed an error: ${outcome}`);
  await waitIdle(page);
  return null;
}

async function payrollRow(page) {
  return page.locator('table.data-table tbody tr').filter({ hasText: DRIVER_NAME });
}

describe('RoutePay live UI against the real API', { concurrency: false }, () => {
  before(async () => {
    stack = await startStack();
    ({ isFinancialKey } = stack.backendRequire('./src/domain/permissions'));
    const bcrypt = stack.backendRequire('bcryptjs');
    assert.equal(await stack.prisma.user.count(), 0, 'live UI tests need a fresh database');
    await stack.prisma.user.create({ data: { email: EMAIL('OWNER'), passwordHash: await bcrypt.hash(PASSWORD, 10), name: 'Live Owner', role: 'OWNER' } });
    await apiLogin('OWNER');
    for (const key of ['FINANCE', 'PAYROLL_VIEWER', 'FINANCIAL_VIEWER', 'CONFIG_VIEWER', 'AUDIT_VIEWER']) await createAccount(key);
  });

  after(async () => {
    if (stack) await stack.stop();
  });

  it('rejects a wrong password in the UI without leaving the login page', async () => {
    const context = await stack.browser.newContext({ baseURL: stack.baseURL });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.getByLabel('Email address').fill(EMAIL('OWNER'));
      await page.getByLabel('Password').fill('wrong-password');
      await page.getByRole('button', { name: 'Sign in to workspace' }).click();
      await page.getByRole('alert').waitFor();
      assert.equal(await page.locator('nav[aria-label="Main navigation"]').count(), 0);
    } finally {
      await context.close();
    }
  });

  it('Owner creates a cycle and drivers, edits rules and manages users through the UI', async () => {
    const s = await openSession('OWNER');
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.OWNER);
      await page.getByText('Your first cycle starts here').waitFor();

      await page.getByRole('button', { name: 'New cycle' }).click();
      const field = (label) => dialog(page).getByLabel(fieldRe(label));
      await fill(page, 'Cycle name', CYCLE_NAME);
      await fill(page, 'Setup reason', 'live UI e2e cycle');
      assert.equal(await field('Station code').inputValue(), '', 'station code has no implicit default');
      assert.equal(await field('Staffing calculation').inputValue(), 'VOLUME');
      assert.equal(await field('Maximum shipments per driver').inputValue(), '70');
      assert.equal(await field('Regular drivers per rescue driver').inputValue(), '4');
      assert.equal(await field('Route allocation').count(), 0, 'automatic headcount always allows several drivers per route');
      await field('Staffing calculation').selectOption('FIXED');
      assert.equal(await field('Route allocation').inputValue(), 'false', 'legacy fixed staffing keeps one regular driver per route');
      await field('Staffing calculation').selectOption('VOLUME');
      assert.equal(await field('Route allocation').count(), 0);
      assert.equal(await field('Maximum shipments per driver').inputValue(), '70');
      assert.equal(await field('Regular drivers per rescue driver').inputValue(), '4');
      assert.equal(await field('Regular route wage (EGP)').inputValue(), '250.00');
      assert.equal(await field('Delivered shipment incentive (EGP)').inputValue(), '10.00');
      assert.equal(await field('Fixed rescue wage (EGP)').inputValue(), '100.00');
      await fill(page, 'Cycle budget (EGP)', '5000.00');
      await dialog(page).getByRole('button', { name: 'Create cycle', exact: true }).click();
      assert.equal(await field('Station code').evaluate((el) => el.validity.valueMissing), true, 'station code is required');
      assert.equal(s.apiCalls.filter((c) => c.method === 'POST' && c.path === '/api/config/cycles').length, 0, 'no cycle is created without a station code');
      await fill(page, 'Station code', ` ${STATION.toLowerCase()} `);
      await submitDialog(page, 'Create cycle');

      await page.locator('.working-cycle-note strong', { hasText: CYCLE_NAME }).waitFor();
      const cycles = await api('GET', '/cycles', { token: tokens.OWNER });
      expectStatus(cycles, 200, 'list cycles');
      const cycle = cycles.body.items.find((c) => c.name === CYCLE_NAME);
      assert.ok(cycle, 'cycle created via UI must exist in the API');
      assert.equal(cycle.stationCode, STATION, 'station code is trimmed and upper-cased');
      ids.cycle = cycle.id;
      const created = await api('GET', `/config/cycles/${ids.cycle}`, { token: tokens.OWNER });
      expectStatus(created, 200, 'new cycle config');
      assert.equal(created.body.staffingMode, 'VOLUME');
      assert.equal(created.body.maxShipmentsPerDriver, 70);
      assert.equal(created.body.rescueDriversPerRegularDrivers, 4);
      assert.equal(created.body.multiDriverPerRoute, true);
      await goTo(page, 'Routes & staffing');
      assert.equal(await page.getByLabel('Working cycle').inputValue(), cycle.id, 'the new cycle becomes the working cycle');

      await goTo(page, 'Drivers');
      for (const [driverId, name] of [[DRIVER_ID, DRIVER_NAME], [DRIVER2_ID, `${DRIVER_NAME} two`]]) {
        await page.getByRole('button', { name: 'Add driver' }).click();
        await fill(page, 'External driver ID', driverId);
        await fill(page, 'Full name', name);
        await submitDialog(page, 'Save changes');
        await page.locator('table.data-table').getByText(driverId, { exact: true }).waitFor();
      }
      const drivers = await api('GET', '/drivers?limit=200', { token: tokens.OWNER });
      ids.driver = drivers.body.items.find((d) => d.driverId === DRIVER_ID).id;
      ids.driver2 = drivers.body.items.find((d) => d.driverId === DRIVER2_ID).id;

      await goTo(page, 'Administration');
      await settingsTab(page, SEL.rulesTab);
      const wage = page.getByLabel('Fixed wage per regular route (EGP)');
      assert.equal(money(await wage.inputValue()), '250.00');
      await wage.fill(WAGE_EDITED);
      await page.getByLabel(SEL.auditReason).first().fill('live UI wage update');
      await page.getByRole('button', { name: SEL.saveRules, exact: true }).click();
      await page.getByText(/Published version/).waitFor();
      await waitIdle(page);
      const config = await api('GET', `/config/cycles/${ids.cycle}`, { token: tokens.OWNER });
      expectStatus(config, 200, 'cycle config');
      assert.equal(money(config.body.fixedWagePerRegularRoute), WAGE_EDITED);
      assert.equal(money(config.body.incentivePerDeliveredShipment), '10.00');
      assert.equal(money(config.body.cycleBudget), '5000.00');
      assert.equal(config.body.stationCode, STATION, 'a wage edit leaves the station unchanged');
      assert.equal(config.body.staffingMode, 'VOLUME');
      assert.equal(config.body.maxShipmentsPerDriver, 70);
      const versions = await api('GET', `/config/cycles/${ids.cycle}/versions`, { token: tokens.OWNER });
      assert.deepEqual(versions.body.map((v) => v.status), ['PUBLISHED', 'PUBLISHED'], 'the rules edit publishes version 2');

      await settingsTab(page, SEL.teamTab);
      const create = page.locator('form', { has: page.getByRole('heading', { name: SEL.createUserHeading, exact: true }) });
      const createUser = async (key, role, extra) => {
        await create.getByLabel('Email', { exact: true }).fill(EMAIL(key));
        await create.getByLabel('Name', { exact: true }).fill(`Live ${key}`);
        await create.getByLabel('Role', { exact: true }).selectOption(role);
        await create.getByLabel('Password', { exact: true }).fill(PASSWORD);
        if (extra) await extra();
        await create.getByLabel(SEL.auditReason).fill(`live UI create ${key}`);
        await create.getByRole('button', { name: SEL.createUserHeading, exact: true }).click();
        await page.locator('table tbody tr', { hasText: EMAIL(key) }).waitFor();
        assert.equal(await create.getByRole('alert').count(), 0, `create ${key} shows an error`);
      };
      await createUser('OPERATIONS', 'OPERATIONS');
      await createUser('DRIVER', 'DRIVER', () => create.getByLabel('Linked driver').selectOption(ids.driver));

      await page.getByRole('button', { name: `Edit ${EMAIL('OPERATIONS')}` }).click();
      const editor = page.locator('form', { has: page.getByRole('button', { name: SEL.saveUser }) });
      await editor.getByLabel('Name', { exact: true }).fill('Live Operations Lead');
      await editor.getByLabel(SEL.auditReason).fill('live UI rename');
      await editor.getByRole('button', { name: SEL.saveUser, exact: true }).click();
      await page.locator('table tbody tr', { hasText: 'Live Operations Lead' }).waitFor();

      for (const label of NAV.OWNER.slice(1)) await goTo(page, label);
    } finally {
      await closeSession(s);
    }
    const users = await api('GET', '/auth/users', { token: tokens.OWNER });
    const byEmail = Object.fromEntries(users.body.map((u) => [u.email, u]));
    assert.equal(byEmail[EMAIL('OPERATIONS')].role, 'OPERATIONS');
    assert.equal(byEmail[EMAIL('OPERATIONS')].name, 'Live Operations Lead');
    assert.equal(byEmail[EMAIL('DRIVER')].role, 'DRIVER');
    assert.equal(byEmail[EMAIL('DRIVER')].driverId, ids.driver);
    assert.ok(users.body.every((u) => ['OWNER', 'OPERATIONS', 'DRIVER', 'VIEWER'].includes(u.role) && u.canApprovePayroll !== true));
    ids.OPERATIONS = byEmail[EMAIL('OPERATIONS')].id;
    await apiLogin('OPERATIONS');
    await apiLogin('DRIVER');
    await createAccount('DRIVER2', { driverId: ids.driver2 });
    const audits = await stack.prisma.auditLog.findMany({ where: { entityId: ids.OPERATIONS } });
    assert.ok(audits.length >= 2, 'UI user create and update are audited');
  });

  it('Operations inducts shipments and authorizes the driver without any financial data', async () => {
    assert.ok(ids.cycle, 'needs the UI-created cycle');
    const s = await openSession('OPERATIONS', { captureBodies: true });
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.OPERATIONS);
      assert.equal(await page.getByRole('button', { name: 'New cycle' }).count(), 0, 'only the Owner may create cycles');

      await goTo(page, 'Station induction');
      for (const shipmentId of SHIPMENTS) {
        await page.locator('.induction-summary').getByRole('button', { name: 'Induct shipment' }).click();
        await fill(page, 'Shipment ID', shipmentId);
        await fill(page, 'External route ID', ROUTE);
        await submitDialog(page, 'Induct shipment');
      }
      const register = page.locator('table.data-table tbody');
      for (const shipmentId of SHIPMENTS) {
        await register.locator('tr', { hasText: shipmentId }).getByText('Inducted', { exact: true }).waitFor();
      }

      await goTo(page, 'Routes & staffing');
      await page.locator('table.data-table tbody tr', { hasText: ROUTE }).waitFor();
      await page.getByRole('button', { name: 'Authorize driver', exact: true }).click();
      const d = dialog(page);
      assert.equal(await d.getByLabel(fieldRe('Route')).inputValue(), ROUTE);
      await d.getByLabel(fieldRe('Active driver')).selectOption({ value: DRIVER_ID });
      await submitDialog(page, 'Authorize driver');
      await page.getByRole('button', { name: /^Authorizations/ }).click();
      await page.locator('table.data-table tbody tr').filter({ has: page.getByRole('cell', { name: DRIVER_NAME, exact: true }) }).waitFor();

      await goTo(page, 'Administration');
      await settingsTab(page, SEL.rulesTab);
      assert.equal(await page.getByLabel('Max shipments per driver').inputValue(), '70');
      assert.equal(await page.getByLabel('Staffing calculation').inputValue(), 'VOLUME');
      assert.equal(await page.getByLabel('Fixed wage per regular route (EGP)').count(), 0, 'Operations must not see rates');
      await noButtons(page, [SEL.saveRules, 'Save as draft'], 'Operations rules');
      assert.equal(await page.getByRole('tab', { name: SEL.teamTab }).count(), 0);

      for (const label of NAV.OPERATIONS.slice(1)) await goTo(page, label);
      // Leaving Overview aborts its in-flight report, so come back and let it finish before checking the call.
      await goTo(page, 'Overview');
      await page.locator('.facts-band[aria-busy="false"]').waitFor();
      const text = await page.locator('body').innerText();
      for (const amount of [WAGE_EDITED, '5000.00']) assert.ok(!text.includes(amount), `Operations UI shows ${amount}`);
      const forbidden = s.apiCalls.filter((c) => OPS_FORBIDDEN.test(c.path));
      assert.deepEqual(forbidden.map((c) => c.entry), [], 'Operations UI must not call finance/owner endpoints');
      assert.ok(s.apiCalls.some((c) => c.path === '/api/reports/scope/operational' && c.status === 200), 'Operations Overview reads the scoped operational report');
      assert.deepEqual(await moneyLeaks(s), [], 'Operations responses must carry no financial keys');
    } finally {
      await closeSession(s);
    }
    const auths = await api('GET', `/assignments/route-authorizations?cycleId=${ids.cycle}`, { token: tokens.OPERATIONS });
    expectStatus(auths, 200, 'list authorizations');
    const auth = auths.body.items.find((a) => a.driverId === ids.driver);
    assert.ok(auth, 'authorization created via UI must exist');
    ids.authorization = auth.id;
    const frozen = await api('PATCH', `/config/cycles/${ids.cycle}`, { token: tokens.OWNER, body: { changes: { maxRescueDrivers: 5 }, reason: 'after authorization' } });
    expectStatus(frozen, 409, 'config is frozen once a driver is authorized');
  });

  it('the Driver claims shipments, reports outcomes and sees only their own earnings', async () => {
    assert.ok(ids.authorization, 'needs the UI-created route authorization');
    const s = await openSession('DRIVER');
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.DRIVER);
      await page.getByRole('heading', { level: 1, name: SEL.driverHeading }).waitFor();
      const tab = (re) => page.getByRole('tablist', { name: 'Driver workspace' }).getByRole('tab', { name: re });
      for (const re of SEL.driverTabs) await tab(re).waitFor();
      assert.equal(await page.getByLabel('Working cycle').count(), 0, 'drivers have no cycle picker');

      await tab(SEL.driverTabs[0]).click();
      await page.locator(`tr[data-route-id="${ROUTE}"]`).getByRole('button', { name: `Claim shipments on ${ROUTE}` }).click();
      const claim = dialog(page);
      for (const id of SHIPMENTS) await claim.getByRole('checkbox', { name: id, exact: true }).check();
      await claim.getByRole('button', { name: `Claim ${SHIPMENTS.length} selected` }).click();
      await claim.waitFor({ state: 'detached' });

      await tab(SEL.driverTabs[1]).click();
      const assignmentId = `RA-${ids.authorization}`;
      await page.locator(`tr[data-assignment-id="${assignmentId}"]`).getByRole('button', { name: `Report results for ${assignmentId}` }).click();
      const report = dialog(page);
      const outcomes = { [SHIPMENTS[0]]: 'DELIVERED', [SHIPMENTS[1]]: 'DELIVERED', [SHIPMENTS[2]]: 'RETURNED' };
      for (const [id, outcome] of Object.entries(outcomes)) await report.getByLabel(`Outcome for ${id}`, { exact: true }).selectOption(outcome);
      await report.getByLabel(`Reason for ${SHIPMENTS[2]}`, { exact: true }).fill('CUSTOMER_UNAVAILABLE');
      await report.getByRole('button', { name: `Submit ${SHIPMENTS.length} results` }).click();
      await report.waitFor({ state: 'detached' });

      await tab(SEL.driverTabs[2]).click();
      await page.locator('.driver-workspace table', { hasText: 'Daily pay records' }).getByText(PAY, { exact: true }).first().waitFor();

      assert.deepEqual(ungrantedCalls(s, ALLOWED_CALLS.DRIVER), [], 'Driver UI must call only /api/driver/*');
      const writes = s.apiCalls.filter((c) => c.method === 'POST' && c.path !== '/api/auth/login').map((c) => c.path);
      assert.ok(writes.includes('/api/driver/claims'), 'claim went through the UI');
      assert.ok(writes.some((p) => /^\/api\/driver\/assignments\/[^/]+\/results$/.test(p)), 'results went through the UI');
    } finally {
      await closeSession(s);
    }

    const asgs = await api('GET', '/driver/assignments', { token: tokens.DRIVER });
    const assignment = asgs.body.items.find((a) => a.assignmentId === `RA-${ids.authorization}`);
    assert.ok(assignment?.returnedAt, 'the final result batch finalizes the claim assignment');
    ids.assignment = assignment.id;
    const shipments = await api('GET', `/cycles/${ids.cycle}/shipments?limit=200`, { token: tokens.OPERATIONS });
    const status = Object.fromEntries(shipments.body.items.map((x) => [x.shipmentId, x.status]));
    assert.deepEqual(SHIPMENTS.map((x) => status[x]), ['DELIVERED', 'DELIVERED', 'RETURNED']);
    const earnings = await api('GET', '/driver/earnings', { token: tokens.DRIVER });
    expectStatus(earnings, 200, 'own earnings');
    assert.deepEqual(earnings.body.daily.map((r) => money(r.totalAmount)), [PAY], 'edited wage 260 + 2 x 10');
    ids.payroll = earnings.body.daily[0].id;
    const other = await api('GET', '/driver/earnings', { token: tokens.DRIVER2 });
    assert.deepEqual(other.body.daily, [], 'another driver sees none of this pay');
    expectStatus(await api('GET', `/driver/routes/${ids.authorization}/shipments`, { token: tokens.DRIVER2 }), 403, 'other driver grant');
    expectStatus(await api('POST', `/driver/assignments/${ids.assignment}/results`, { token: tokens.DRIVER2, body: { results: [{ shipmentId: SHIPMENTS[0], outcome: 'DELIVERED' }], sourceEventId: `x-${RUN}` } }), 403, 'other driver results');
  });

  it('Operations prepares payroll for review and rolls up the week without seeing amounts', async () => {
    assert.ok(ids.payroll, 'needs the payroll created by the final result');
    const s = await openSession('OPERATIONS', { captureBodies: true });
    try {
      const { page } = s;
      await goTo(page, 'Routes & staffing');
      await page.getByRole('button', { name: /^Assignments/ }).click();
      const row = page.locator('table.data-table tbody tr', { hasText: DRIVER_ID });
      await row.getByRole('button', { name: 'Prepare for review', exact: true }).click();
      const prepared = await submitDialog(page, 'Prepare for review', { expectResult: true });
      assert.equal(prepared.status, 'UNDER_REVIEW');
      assert.deepEqual(financialPaths(prepared), [], 'prepare-for-review result is money-free');

      await page.getByRole('button', { name: /^Assignments/ }).click();
      await row.getByRole('button', { name: 'Roll up weekly', exact: true }).click();
      await submitDialog(page, 'Confirm');
      assert.deepEqual(await moneyLeaks(s), [], 'Operations payroll responses must carry no financial keys');
      assert.deepEqual(s.apiCalls.filter((c) => OPS_FORBIDDEN.test(c.path)).map((c) => c.entry), []);
    } finally {
      await closeSession(s);
    }
    const record = await api('GET', `/payroll/${ids.payroll}`, { token: tokens.OWNER });
    assert.equal(record.body.status, 'UNDER_REVIEW');
    assert.equal(money(record.body.totalAmount), PAY);
    ids.underReview = true;
  });

  it('a PAYROLL_READ-only Viewer sees pay but no financial reports and no actions', async () => {
    assert.ok(ids.underReview, 'needs the payroll prepared for review');
    const s = await openSession('PAYROLL_VIEWER');
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.PAYROLL_VIEWER);
      await goTo(page, 'Payroll');
      const row = await payrollRow(page);
      await row.getByText('Under review', { exact: true }).waitFor();
      assert.match(await row.innerText(), new RegExp(escapeRe(PAY)));
      await noButtons(row, ['Approve', 'Lock', 'Adjust', 'Submit for review'], 'payroll viewer row');
      await goTo(page, 'Overview');
      assert.deepEqual(ungrantedCalls(s, ALLOWED_CALLS.PAYROLL_VIEWER), [], 'PAYROLL_READ viewer made ungranted calls');
      assert.equal(s.apiCalls.filter((c) => c.method !== 'GET' && c.path !== '/api/auth/login').length, 0);
    } finally {
      await closeSession(s);
    }
  });

  it('a FINANCIAL_READ-only Viewer sees the budget but never fetches payroll', async () => {
    assert.ok(ids.payroll, 'needs the payroll created by the final result');
    const s = await openSession('FINANCIAL_VIEWER');
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.FINANCIAL_VIEWER);
      await goTo(page, 'Budget & reports');
      await page.locator('.budget-primary').getByText('a 5,000.00 budget').waitFor();
      assert.match(await page.locator('.budget-amount').innerText(), /^(0\.00|280\.00)$/);
      await goTo(page, 'Overview');
      assert.deepEqual(ungrantedCalls(s, ALLOWED_CALLS.FINANCIAL_VIEWER), [], 'FINANCIAL_READ viewer made ungranted calls');
    } finally {
      await closeSession(s);
    }
  });

  it('Owner approves, locks and adjusts the record; the live API reflects it', async () => {
    assert.ok(ids.underReview, 'needs the payroll prepared for review');
    const s = await openSession('OWNER');
    try {
      const { page } = s;
      await goTo(page, 'Payroll');
      const row = await payrollRow(page);
      await row.getByRole('button', { name: 'Approve', exact: true }).click();
      await submitDialog(page, 'Approve payroll');
      await row.getByText('Approved', { exact: true }).waitFor();

      await row.getByRole('button', { name: 'Lock', exact: true }).click();
      await submitDialog(page, 'Lock record');
      await row.getByText('Locked', { exact: true }).waitFor();

      await row.getByRole('button', { name: 'Adjust', exact: true }).click();
      await fill(page, 'Adjustment amount (EGP)', ADJUSTMENT);
      await fill(page, 'Reason', 'damaged parcel deduction');
      await submitDialog(page, 'Save changes');
      assert.match(await row.innerText(), new RegExp(escapeRe(PAY)), 'base earnings stay unchanged after an adjustment');

      await row.locator('button.person-button').click();
      const sheet = dialog(page);
      await sheet.getByText('damaged parcel deduction').waitFor();
      assert.match(await sheet.locator('.adjustment-row').innerText(), /15\.50/);
      await sheet.getByRole('button', { name: 'Close panel' }).click();

      await goTo(page, 'Budget & reports');
      await page.locator('.budget-amount').getByText(NET).waitFor();
    } finally {
      await closeSession(s);
    }

    const record = await api('GET', `/payroll/${ids.payroll}`, { token: tokens.OWNER });
    expectStatus(record, 200, 'payroll detail');
    assert.equal(record.body.status, 'LOCKED');
    assert.equal(money(record.body.totalAmount), PAY);
    assert.deepEqual(record.body.adjustments.map((a) => money(a.amount)), [ADJUSTMENT]);
    const row = await stack.prisma.payrollRecord.findUnique({ where: { id: ids.payroll } });
    const owner = await stack.prisma.user.findUnique({ where: { email: EMAIL('OWNER') } });
    assert.equal(row.approvedById, owner.id);
    const financial = await api('GET', `/reports/cycles/${ids.cycle}/financial`, { token: tokens.FINANCE });
    expectStatus(financial, 200, 'financial report');
    assert.equal(money(financial.body.totalAmount), NET);
    assert.equal(money(financial.body.remainingBudget), REMAINING);
    const scoped = await api('GET', `/reports/scope/financial?stationCodes=${STATION}&cycleIds=${ids.cycle}`, { token: tokens.FINANCE });
    expectStatus(scoped, 200, 'scoped financial report');
    assert.deepEqual(
      ['totalWagesSpent', 'regularRouteWages', 'rescueWages', 'shipmentFees', 'adjustmentAmount'].map((k) => money(scoped.body.summary[k])),
      [NET, WAGE_EDITED, '0.00', '20.00', ADJUSTMENT],
      'the scoped report agrees with the cycle report: wage + fees + adjustment, no weekly summary added');
    assert.equal(scoped.body.summary.recordCount, 1);
    const earnings = await api('GET', '/driver/earnings', { token: tokens.DRIVER });
    assert.equal(money(earnings.body.daily[0].netAmount), NET, 'the driver sees the adjusted net pay');
    ids.locked = true;
  });

  it('a Finance Viewer (PAYROLL_READ + FINANCIAL_READ) reads both, changes nothing', async () => {
    assert.ok(ids.locked, 'needs the locked, adjusted payroll');
    const s = await openSession('FINANCE');
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.FINANCE);
      await goTo(page, 'Payroll');
      const row = await payrollRow(page);
      await row.getByText('Locked', { exact: true }).waitFor();
      await noButtons(row, ['Approve', 'Lock', 'Adjust', 'Submit for review'], 'finance row');
      await goTo(page, 'Budget & reports');
      await page.locator('.budget-amount').getByText(NET).waitFor();
      await goTo(page, 'Overview');
      await page.locator('.metric', { hasText: 'Total wages spent · EGP' }).locator('strong').getByText(NET, { exact: true }).waitFor();
      assert.deepEqual(ungrantedCalls(s, ALLOWED_CALLS.FINANCE), []);
      assert.equal(s.apiCalls.filter((c) => c.method !== 'GET' && c.path !== '/api/auth/login').length, 0);
    } finally {
      await closeSession(s);
    }
  });

  it('an AUDIT_READ-only Viewer sees the audit log and makes no ungranted calls', async () => {
    const s = await openSession('AUDIT_VIEWER');
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.AUDIT_VIEWER);
      await goTo(page, 'Administration');
      await page.getByRole('heading', { name: SEL.auditHeading, exact: true }).waitFor();
      assert.deepEqual((await page.getByRole('tab').allInnerTexts()).map((t) => t.trim()), [SEL.auditTab]);
      await page.getByText(/Redacted \(needs/).first().waitFor();
      await goTo(page, 'Overview');
      assert.deepEqual(ungrantedCalls(s, ALLOWED_CALLS.AUDIT_VIEWER), [], 'AUDIT_READ viewer made ungranted calls');
    } finally {
      await closeSession(s);
    }
  });

  it('a CONFIG_READ-only Viewer loads a cycle by ID and sees operational rules only', async () => {
    const s = await openSession('CONFIG_VIEWER', { captureBodies: true });
    try {
      const { page } = s;
      assert.deepEqual(await navLabels(page), NAV.CONFIG_VIEWER);
      await goTo(page, 'Administration');
      await page.getByLabel(SEL.manualCycle).fill(ids.cycle);
      await page.getByRole('button', { name: SEL.loadConfig, exact: true }).click();
      await page.getByLabel('Max shipments per driver').waitFor();
      assert.equal(await page.getByLabel('Fixed wage per regular route (EGP)').count(), 0);
      await noButtons(page, [SEL.saveRules, 'Save as draft'], 'config viewer');
      assert.ok(!(await page.locator('body').innerText()).includes(WAGE_EDITED));
      assert.deepEqual(ungrantedCalls(s, ALLOWED_CALLS.CONFIG_VIEWER), [], 'CONFIG_READ viewer made ungranted calls');
      assert.deepEqual(await moneyLeaks(s), []);
    } finally {
      await closeSession(s);
    }
  });

  it('Owner issues a STATION import approval; Operations uploads a CSV whose report survives refresh and retries as duplicates', async () => {
    assert.ok(ids.cycle, 'needs the UI-created cycle');
    const pad = (n) => String(n).padStart(2, '0');
    const t = new Date(Date.now() + 24 * 3600 * 1000);
    const expiresLocal = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
    const owner = await openSession('OWNER');
    try {
      const { page } = owner;
      await goTo(page, 'Data imports');
      const approvals = page.locator('section[aria-labelledby="approvals-title"]');
      await approvals.getByLabel('Kind').selectOption('STATION');
      await approvals.getByLabel('Expires at').fill(expiresLocal);
      await approvals.getByLabel(SEL.auditReason).fill(`live UI station import ${RUN}`);
      await approvals.getByRole('button', { name: 'Issue approval' }).click();
      const row = approvals.locator('tbody tr', { hasText: `live UI station import ${RUN}` });
      await row.getByText('ACTIVE', { exact: true }).waitFor();
      ids.approval = (await row.locator('td.mono').first().innerText()).trim();
      assert.equal(await approvals.getByRole('alert').count(), 0);
    } finally {
      await closeSession(owner);
    }
    const approval = await stack.prisma.importApproval.findUnique({ where: { id: ids.approval } });
    assert.ok(approval, 'approval issued via UI must exist');
    assert.equal(approval.kind, 'STATION');
    assert.ok(approval.expiresAt > new Date(), 'approval must expire in the future');

    const route = `RI-${RUN}`;
    const imported = [1, 2, 3].map((n) => `IMP-${RUN}-${n}`);
    const csv = ['shipmentId,routeId,cycleId,inductedAt,sourceEventId',
      ...imported.map((id) => `${id},${route},${ids.cycle},${new Date().toISOString()},station-${id}`)].join('\n') + '\n';
    const fileName = `station-${RUN}.csv`;
    const file = { name: fileName, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') };
    const before = await stack.prisma.shipment.count({ where: { cycleId: ids.cycle } });

    const ops = await openSession('OPERATIONS');
    try {
      const { page } = ops;
      await goTo(page, 'Data imports');
      const uploader = page.locator('section[aria-labelledby="upload-title"]');
      const report = uploader.locator('.notice', { hasText: fileName });
      const upload = async () => {
        await uploader.getByLabel('Import kind').selectOption('STATION');
        await uploader.getByLabel('Import approval ID').fill(ids.approval);
        await uploader.getByLabel('File (.csv or .xlsx, max 5 MB)').setInputFiles(file);
        await uploader.getByRole('button', { name: 'Upload', exact: true }).click();
        await report.waitFor();
        await waitIdle(page);
        return (await report.innerText()).replace(/\s+/g, ' ');
      };

      const first = await upload();
      assert.match(first, /3 rows, 0 blank ignored, 3 events: 3 created, 0 duplicates, 0 rejected, 0 failed/);
      await page.getByRole('button', { name: 'Refresh workspace' }).click();
      await waitIdle(page);
      assert.match((await report.innerText()).replace(/\s+/g, ' '), /3 created, 0 duplicates/, 'import report must survive a workspace refresh');

      const retry = await upload();
      assert.match(retry, /3 events: 0 created, 3 duplicates, 0 rejected, 0 failed/);
      assert.equal(await uploader.getByRole('alert').count(), 0);

      await goTo(page, 'Station induction');
      for (const id of imported) {
        await page.locator('table.data-table tbody tr', { hasText: id }).getByText('Inducted', { exact: true }).waitFor();
      }
      const uploads = ops.apiCalls.filter((c) => c.path === '/api/station/import');
      assert.equal(uploads.length, 2, 'exactly two upload requests (no auto-retry)');
      assert.ok(uploads.every((c) => c.status >= 200 && c.status < 300), uploads.map((c) => c.entry).join('; '));
      assert.equal(ops.apiCalls.filter((c) => c.path.startsWith('/api/import-approvals')).length, 0, 'Operations must not list approvals');
    } finally {
      await closeSession(ops);
    }

    const shipments = await api('GET', `/cycles/${ids.cycle}/shipments?limit=200`, { token: tokens.OPERATIONS });
    expectStatus(shipments, 200, 'list shipments');
    const byId = Object.fromEntries(shipments.body.items.map((x) => [x.shipmentId, x]));
    assert.equal(shipments.body.items.length, before + 3, 'exactly three new shipments after upload + retry');
    assert.deepEqual(imported.map((id) => byId[id]?.status), ['INDUCTED', 'INDUCTED', 'INDUCTED']);
    const routes = await api('GET', `/cycles/${ids.cycle}/routes`, { token: tokens.OPERATIONS });
    const importedRoute = routes.body.items.find((r) => r.routeId === route);
    assert.ok(importedRoute, 'import should auto-create its route');
    assert.ok(imported.every((id) => byId[id].routeId === importedRoute.id));
    const audits = await stack.prisma.auditLog.findMany({ where: { entityId: ids.approval } });
    const actions = audits.map((a) => a.action);
    assert.equal(actions.filter((a) => a === 'IMPORT_APPROVED').length, 1);
    assert.equal(actions.filter((a) => a === 'IMPORT_STATION_STARTED').length, 2);
    assert.equal(actions.filter((a) => a === 'IMPORT_STATION_COMPLETED').length, 2);
  });

  it('the live API enforces the four-role model that the UI hides', async () => {
    const adjust = { amount: '-1.00', reason: 'x', sourceEventId: `x-${RUN}` };
    const cases = [
      ['OPERATIONS', 'GET', `/reports/cycles/${ids.cycle}/financial`],
      ['OPERATIONS', 'GET', '/reports/weekly'],
      ['OPERATIONS', 'GET', '/reports/scope/financial'],
      ['OPERATIONS', 'GET', `/reports/scope/financial?stationCodes=${STATION}`],
      ['OPERATIONS', 'GET', '/payroll'],
      ['OPERATIONS', 'GET', `/payroll/${ids.payroll}`],
      ['OPERATIONS', 'POST', `/payroll/${ids.payroll}/approve`],
      ['OPERATIONS', 'POST', `/payroll/${ids.payroll}/adjustments`, adjust],
      ['OPERATIONS', 'POST', '/config/cycles', { name: 'nope' }],
      ['OPERATIONS', 'POST', '/drivers', { driverId: `X-${RUN}` }],
      ['OPERATIONS', 'GET', '/auth/users'],
      ['OPERATIONS', 'GET', '/driver/routes'],
      ['FINANCE', 'POST', `/payroll/${ids.payroll}/approve`],
      ['FINANCE', 'POST', `/payroll/${ids.payroll}/lock`],
      ['FINANCE', 'POST', `/payroll/${ids.payroll}/adjustments`, adjust],
      ['FINANCE', 'POST', '/station/induct-events', { cycleId: ids.cycle, routeId: ROUTE, shipmentId: `X-${RUN}`, sourceEventId: `x-${RUN}`, inductedAt: new Date().toISOString() }],
      ['FINANCE', 'GET', '/drivers'],
      ['FINANCE', 'GET', '/auth/users'],
      ['PAYROLL_VIEWER', 'GET', `/reports/cycles/${ids.cycle}/financial`],
      ['PAYROLL_VIEWER', 'GET', '/reports/weekly'],
      ['PAYROLL_VIEWER', 'GET', '/reports/scope/financial'],
      ['PAYROLL_VIEWER', 'GET', '/reports/scope/operational'],
      ['FINANCIAL_VIEWER', 'GET', '/reports/scope/operational'],
      ['CONFIG_VIEWER', 'GET', '/reports/scope/operational'],
      ['AUDIT_VIEWER', 'GET', '/reports/scope/financial'],
      ['FINANCIAL_VIEWER', 'GET', '/payroll'],
      ['FINANCIAL_VIEWER', 'GET', `/payroll/${ids.payroll}`],
      ['CONFIG_VIEWER', 'GET', '/cycles'],
      ['CONFIG_VIEWER', 'GET', `/config/cycles/${ids.cycle}/history`],
      ['CONFIG_VIEWER', 'GET', '/audit-logs'],
      ['AUDIT_VIEWER', 'GET', '/cycles'],
      ['AUDIT_VIEWER', 'GET', `/config/cycles/${ids.cycle}`],
      ['AUDIT_VIEWER', 'GET', '/payroll'],
      ['DRIVER', 'GET', '/cycles'],
      ['DRIVER', 'GET', '/payroll'],
      ['DRIVER', 'GET', '/drivers'],
      ['DRIVER', 'GET', '/reports/scope/operational'],
      ['DRIVER', 'GET', '/reports/scope/financial'],
      ['DRIVER', 'POST', '/on-road/return-events', {}],
      ['DRIVER', 'POST', '/assignments/route-authorizations', { cycleId: ids.cycle, routeId: ROUTE, driverId: DRIVER2_ID }],
    ];
    for (const [key, method, path, body] of cases) {
      expectStatus(await api(method, path, { token: tokens[key], body }), 403, `${key} ${method} ${path}`);
    }
    for (const path of ['/reports/scope/operational', `/reports/scope/operational?stationCodes=${STATION}`]) {
      const ops = await api('GET', path, { token: tokens.OPERATIONS });
      expectStatus(ops, 200, `OPERATIONS ${path}`);
      assert.deepEqual(financialPaths(ops.body), [], `OPERATIONS ${path} carries no financial keys`);
    }
    expectStatus(await api('GET', '/reports/scope/financial'), 401, 'anonymous scoped financial');
    const cyclesBefore = await stack.prisma.cycle.count();
    const badStation = {
      name: `bad station ${RUN}`, date: '2026-11-04', stationCode: 'bad code!', reason: 'malformed station check',
      operational: { staffingMode: 'VOLUME', multiDriverPerRoute: true, maxShipmentsPerDriver: 70, rescueDriversPerRegularDrivers: 4, minShipmentsPerDriver: 1, regularDriversPerRoute: 1, maxRescueDrivers: 0 },
      financial: { fixedWagePerRegularRoute: '250.00', incentivePerDeliveredShipment: '10.00', fixedRescueWage: '100.00', currency: 'EGP' },
    };
    expectStatus(await api('POST', '/config/cycles', { token: tokens.OWNER, body: badStation }), 400, 'malformed station code');
    expectStatus(await api('POST', '/config/cycles', { token: tokens.OWNER, body: { ...badStation, stationCode: 'OK1', operational: { ...badStation.operational, multiDriverPerRoute: false } } }), 400, 'VOLUME requires multiple drivers per route');
    expectStatus(await api('POST', '/config/cycles', { token: tokens.OPERATIONS, body: { ...badStation, stationCode: 'OK1' } }), 403, 'Operations cannot create a station cycle');
    assert.equal(await stack.prisma.cycle.count(), cyclesBefore, 'rejected cycle creations leave no cycle behind');
    const configOnly = await api('GET', `/config/cycles/${ids.cycle}`, { token: tokens.CONFIG_VIEWER });
    expectStatus(configOnly, 200, 'CONFIG_READ config');
    assert.deepEqual(financialPaths(configOnly.body), [], 'CONFIG_READ alone gets no rates');
    for (const role of ['ADMIN', 'FINANCE', 'STATION_MANAGER']) {
      expectStatus(await api('POST', '/auth/users', { token: tokens.OWNER, body: { email: `legacy-${role.toLowerCase()}-${RUN}@routepay.test`, password: PASSWORD, name: role, role, reason: 'legacy check' } }), 400, `legacy role ${role}`);
    }
    expectStatus(await api('POST', '/auth/users', { token: tokens.OWNER, body: { email: `approver-${RUN}@routepay.test`, password: PASSWORD, name: 'x', role: 'VIEWER', viewerPermissions: ['PAYROLL_READ'], canApprovePayroll: true, reason: 'legacy check' } }), 400, 'canApprovePayroll');
    expectStatus(await api('GET', '/payroll'), 401, 'anonymous payroll');
    assert.equal(await stack.prisma.payrollAdjustment.count(), 1, 'forbidden calls must not add adjustments');
    assert.equal(await stack.prisma.driver.count(), 2, 'forbidden calls must not add drivers');
    assert.equal(await stack.prisma.routeAuthorization.count(), 1, 'forbidden calls must not add authorizations');
  });
});
