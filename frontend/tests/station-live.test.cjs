'use strict';
// Live station/period E2E: real Express + Prisma + in-memory PGlite behind a Vite proxy, driven in Edge.
// Run with native Node 22+: node --test --test-concurrency=1 tests/station-live.test.cjs
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startStack } = require('./helpers/live-stack.cjs');

if (process.versions.bun) {
  console.error('station-live.test.cjs needs genuine Node.js (node:test + Prisma), not Bun.');
  process.exit(1);
}

const PASSWORD = 'Station-Live-Password-123!';
const RUN = crypto.randomBytes(3).toString('hex');
const EMAIL = (key) => `${key.toLowerCase()}-${RUN}@routepay.test`;
const ZONE = 'Africa/Cairo';
const ADJUSTMENT = '-15.50';

// Cycles: station, Cairo date, staffing and rates, plus [Cairo induction time, count, route].
// A1 overrides the 250/10/100 defaults to prove rates stay Owner-chosen per cycle.
const CYCLES = {
  A1: { station: ' alx1 ', date: '2026-11-04', mode: 'VOLUME', rates: { fixedWagePerRegularRoute: '800.00', incentivePerDeliveredShipment: '8.00', fixedRescueWage: '300.00', rescueDeliveryIncentive: '5.00' },
    shipments: [['2026-11-04T08:00:00', 281, 'R1'], ['2026-11-03T23:59:59', 1, 'R1']] },
  A2: { station: 'ALX1', date: '2026-11-10', mode: 'VOLUME', shipments: [['2026-11-10T23:59:59', 70, 'R1'], ['2026-11-11T00:00:00', 1, 'R1']] },
  C1: { station: 'CAI2', date: '2026-11-07', mode: 'VOLUME', shipments: [['2026-11-07T07:00:00', 71, 'R1']] },
  C0: { station: 'CAI2', date: '2026-11-11', mode: 'VOLUME', shipments: [['2026-11-11T09:00:00', 5, 'R1']] },
  C9: { station: 'CAI2', date: '2026-10-31', mode: 'VOLUME', shipments: [['2026-10-31T09:00:00', 3, 'R1']] },
  // No station and no staffing mode: the API's legacy defaults (UNASSIGNED, FIXED) apply.
  L: { station: undefined, date: '2026-11-05', mode: undefined, shipments: [['2026-11-05T09:00:00', 2, 'R1'], ['2026-11-05T09:30:00', 1, 'R2']] },
};
const NAME = (key) => `${RUN} ${key} cycle`;

// Assignments recorded through the On-Road API; each final return creates one real DAILY payroll record.
const WORK = [
  { key: 'a1-reg', cycle: 'A1', driver: 'D1', type: 'REGULAR', route: 'R1', take: [0, 3], at: '2026-11-04T09:00:00', back: '2026-11-04T18:00:00', outcomes: ['DELIVERED', 'DELIVERED', 'RETURNED'], pay: '816.00' },
  { key: 'a1-res', cycle: 'A1', driver: 'D2', type: 'RESCUE', route: 'R1', take: [3, 5], at: '2026-11-04T12:00:00', back: '2026-11-04T19:00:00', outcomes: ['DELIVERED', 'DELIVERED'], pay: '310.00' },
  { key: 'a2-reg', cycle: 'A2', driver: 'D1', type: 'REGULAR', route: 'R1', take: [0, 2], at: '2026-11-10T23:30:00', back: '2026-11-10T23:50:00', outcomes: ['DELIVERED', 'DELIVERED'], pay: '270.00' },
  { key: 'a2-late', cycle: 'A2', driver: 'D2', type: 'REGULAR', route: 'R1', take: [70, 71], at: '2026-11-11T00:30:00', back: '2026-11-11T08:00:00', outcomes: ['DELIVERED'], pay: '260.00' },
  { key: 'c1-reg', cycle: 'C1', driver: 'D3', type: 'REGULAR', route: 'R1', take: [0, 4], at: '2026-11-07T10:00:00', back: '2026-11-07T17:00:00', outcomes: ['DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED'], pay: '290.00' },
  { key: 'c0-reg', cycle: 'C0', driver: 'D1', type: 'REGULAR', route: 'R1', take: [0, 1], at: '2026-11-11T10:00:00', back: '2026-11-11T16:00:00', outcomes: ['DELIVERED'], pay: '260.00' },
  { key: 'c9-reg', cycle: 'C9', driver: 'D2', type: 'REGULAR', route: 'R1', take: [0, 1], at: '2026-10-31T10:00:00', back: '2026-10-31T16:00:00', outcomes: ['DELIVERED'], pay: '260.00' },
  { key: 'l-reg', cycle: 'L', driver: 'D3', type: 'REGULAR', route: 'R1', take: [0, 1], at: '2026-11-05T10:00:00', back: '2026-11-05T16:00:00', outcomes: ['DELIVERED'], pay: '260.00' },
];

// Hand-computed expectations. Requirements are per (cycle, Cairo induction day) and summed:
// VOLUME regular = ceil(n / 70), rescue = ceil(regular / 4); FIXED = routes x 1 and maxRescueDrivers (2).
// A1: Nov 3 (1 -> 1/1), Nov 4 (281 -> 5/2). A2: Nov 10 (70 -> 1/1), Nov 11 (1 -> 1/1).
// C1: Nov 7 (71 -> 2/1). C0: Nov 11 (5 -> 1/1). C9: Oct 31 (3 -> 1/1). L: Nov 5 (2 routes -> 2/2).
// The open DRAFT-trap assignment adds one A1 Nov 3 regular shift and one ASSIGNED shipment outside the Nov 4-10 week.
const SCOPES = [
  { name: 'one station, user-chosen week (Wed..Tue inclusive)', query: 'stationCodes=ALX1&from=2026-11-04&to=2026-11-10',
    ops: { inductedShipments: 351, cycleCount: 2, stationCount: 1, requiredRegularDrivers: 6, requiredRescueDrivers: 3, regularDriverShiftsAssigned: 2, rescueDriverShiftsAssigned: 1 },
    fin: { totalWagesSpent: '1396.00', regularRouteWages: '1050.00', rescueWages: '300.00', shipmentFees: '46.00', adjustmentAmount: '0.00', recordCount: 3 },
    cycles: ['A1', 'A2'] },
  { name: 'two stations, same week', query: 'stationCodes=ALX1,CAI2&from=2026-11-04&to=2026-11-10',
    ops: { inductedShipments: 422, cycleCount: 3, stationCount: 2, requiredRegularDrivers: 8, requiredRescueDrivers: 4, regularDriverShiftsAssigned: 3, rescueDriverShiftsAssigned: 1 },
    fin: { totalWagesSpent: '1670.50', regularRouteWages: '1300.00', rescueWages: '300.00', shipmentFees: '86.00', adjustmentAmount: '-15.50', recordCount: 4 },
    cycles: ['A1', 'A2', 'C1'] },
  { name: 'all stations, same week', query: 'from=2026-11-04&to=2026-11-10',
    ops: { inductedShipments: 425, cycleCount: 4, stationCount: 3, requiredRegularDrivers: 10, requiredRescueDrivers: 6, regularDriverShiftsAssigned: 4, rescueDriverShiftsAssigned: 1, distinctRegularDrivers: 2, distinctRescueDrivers: 1 },
    fin: { totalWagesSpent: '1930.50', regularRouteWages: '1550.00', rescueWages: '300.00', shipmentFees: '96.00', adjustmentAmount: '-15.50', recordCount: 5 },
    cycles: ['A1', 'A2', 'C1', 'L'], shipments: { INDUCTED: 413, ASSIGNED: 0, DELIVERED: 11, RETURNED: 1, UNRESOLVED: 0 } },
  { name: 'week starting Thursday shifts the window, not Mon-Sun', query: 'from=2026-11-05&to=2026-11-11',
    ops: { inductedShipments: 150, cycleCount: 4, requiredRegularDrivers: 7, requiredRescueDrivers: 6, regularDriverShiftsAssigned: 5, rescueDriverShiftsAssigned: 0 },
    fin: { totalWagesSpent: '1324.50', regularRouteWages: '1250.00', rescueWages: '0.00', shipmentFees: '90.00', adjustmentAmount: '-15.50', recordCount: 5 },
    cycles: ['A2', 'C0', 'C1', 'L'] },
  { name: 'cycle subset across stations', cycleKeys: ['A1', 'C1'], query: 'stationCodes=ALX1,CAI2&from=2026-11-04&to=2026-11-10',
    ops: { inductedShipments: 352, cycleCount: 2, requiredRegularDrivers: 7, requiredRescueDrivers: 3, regularDriverShiftsAssigned: 2, rescueDriverShiftsAssigned: 1 },
    fin: { totalWagesSpent: '1400.50', regularRouteWages: '1050.00', rescueWages: '300.00', shipmentFees: '66.00', adjustmentAmount: '-15.50', recordCount: 3 },
    cycles: ['A1', 'C1'] },
  { name: 'monthly November (Cairo calendar month)', query: 'from=2026-11-01&to=2026-11-30',
    ops: { inductedShipments: 432, cycleCount: 5, stationCount: 3, requiredRegularDrivers: 13, requiredRescueDrivers: 9, regularDriverShiftsAssigned: 7, rescueDriverShiftsAssigned: 1 },
    fin: { totalWagesSpent: '2450.50', regularRouteWages: '2050.00', rescueWages: '300.00', shipmentFees: '116.00', adjustmentAmount: '-15.50', recordCount: 7 },
    cycles: ['A1', 'A2', 'C0', 'C1', 'L'], perCycle: { A1: { requiredRegularDrivers: 6, requiredRescueDrivers: 3, inductedShipments: 282 }, A2: { requiredRegularDrivers: 2, requiredRescueDrivers: 2, regularDriverShiftsAssigned: 2 } } },
  { name: 'daily: ceil(281/70)=5 regular, ceil(5/4)=2 rescue', query: 'from=2026-11-04&to=2026-11-04',
    ops: { inductedShipments: 281, cycleCount: 1, requiredRegularDrivers: 5, requiredRescueDrivers: 2, regularDriverShiftsAssigned: 1, rescueDriverShiftsAssigned: 1 },
    fin: { totalWagesSpent: '1126.00', regularRouteWages: '800.00', rescueWages: '300.00', shipmentFees: '26.00', adjustmentAmount: '0.00', recordCount: 2 },
    cycles: ['A1'], finCycles: ['A1'] },
  { name: 'daily: a 23:59:59 Cairo shipment lands on its own day', query: 'from=2026-11-03&to=2026-11-03',
    ops: { inductedShipments: 1, cycleCount: 1, requiredRegularDrivers: 1, requiredRescueDrivers: 1, regularDriverShiftsAssigned: 1, rescueDriverShiftsAssigned: 0 },
    fin: { totalWagesSpent: '0.00', regularRouteWages: '0.00', rescueWages: '0.00', shipmentFees: '0.00', adjustmentAmount: '0.00', recordCount: 0 },
    cycles: ['A1'], finCycles: [] },
  { name: 'all dates sums every day group, never re-ceils', query: '',
    ops: { inductedShipments: 435, cycleCount: 6, stationCount: 3, requiredRegularDrivers: 14, requiredRescueDrivers: 10, regularDriverShiftsAssigned: 8, rescueDriverShiftsAssigned: 1 },
    fin: { totalWagesSpent: '2710.50', regularRouteWages: '2300.00', rescueWages: '300.00', shipmentFees: '126.00', adjustmentAmount: '-15.50', recordCount: 8 },
    cycles: ['A1', 'A2', 'C0', 'C1', 'C9', 'L'] },
];

let stack;
let DateTime;
let isFinancialKey;
const tokens = {};
const ids = { cycles: {}, shipments: {}, payroll: {}, drivers: {} };
const cairo = (local) => DateTime.fromISO(local, { zone: ZONE }).toUTC().toISO();
const cairoDay = (when) => DateTime.fromJSDate(new Date(when)).setZone(ZONE).toISODate();
const cycleId = (key) => ids.cycles[key];
const sortKeys = (keys) => keys.map(cycleId).sort();
const pad3 = (n) => String(n).padStart(3, '0');
const count = (n) => Number(n).toLocaleString('en-US');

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

function money(v) {
  const n = Math.round(Number(v) * 100);
  assert.ok(Number.isFinite(n), `not money: ${v}`);
  return (n / 100).toFixed(2);
}
const grouped = (amount) => money(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function moneyKeys(value, path = '$', out = []) {
  if (Array.isArray(value)) value.forEach((v, i) => moneyKeys(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (isFinancialKey(k) && typeof v !== 'boolean') out.push(`${path}.${k}`);
      else moneyKeys(v, `${path}.${k}`, out);
    }
  }
  return out;
}

async function login(key) {
  const res = await api('POST', '/auth/login', { body: { email: EMAIL(key), password: PASSWORD } });
  expectStatus(res, 200, `login ${key}`);
  tokens[key] = res.body.token;
}

function scopeQuery(scope) {
  if (!scope.cycleKeys) return scope.query;
  const parts = scope.query.split('&');
  const at = parts.findIndex((p) => !p.startsWith('stationCodes='));
  parts.splice(at < 0 ? parts.length : at, 0, `cycleIds=${scope.cycleKeys.map(cycleId).join(',')}`);
  return parts.join('&');
}

async function report(kind, query, key = 'OWNER') {
  const res = await api('GET', `/reports/scope/${kind}${query ? `?${query}` : ''}`, { token: tokens[key] });
  expectStatus(res, 200, `${kind} report ${query}`);
  return res.body;
}

async function createCycle(key) {
  const c = CYCLES[key];
  const operational = { minShipmentsPerDriver: 1, maxShipmentsPerDriver: 70,
    ...(c.mode === 'VOLUME' ? { staffingMode: 'VOLUME', multiDriverPerRoute: true, rescueDriversPerRegularDrivers: 4 } : { regularDriversPerRoute: 1, maxRescueDrivers: 2, multiDriverPerRoute: false }) };
  const financial = { fixedWagePerRegularRoute: '250.00', incentivePerDeliveredShipment: '10.00', fixedRescueWage: '100.00', rescueDeliveryIncentive: '10.00', currency: 'EGP', ...c.rates };
  const body = { name: NAME(key), date: c.date, operational, financial, reason: 'station live test cycle' };
  if (c.station !== undefined) body.stationCode = c.station;
  const res = await api('POST', '/config/cycles', { token: tokens.OWNER, body });
  expectStatus(res, [200, 201], `create cycle ${key}`);
  ids.cycles[key] = res.body?.cycle?.id ?? res.body?.id;
  assert.ok(ids.cycles[key], `cycle id for ${key}: ${JSON.stringify(res.body)}`);
}

async function induct(key) {
  const list = [];
  let n = 0;
  for (const [local, total, route] of CYCLES[key].shipments) {
    for (let i = 0; i < total; i += 1) {
      const shipmentId = `${RUN}-${key}-${pad3(++n)}`;
      const res = await api('POST', '/station/induct-events', { token: tokens.OPERATIONS, body: { cycleId: cycleId(key), routeId: `${key}-${route}`, shipmentId, sourceEventId: `induct-${shipmentId}`, inductedAt: cairo(local) } });
      expectStatus(res, [200, 201], `induct ${shipmentId}`);
      list.push(shipmentId);
    }
  }
  ids.shipments[key] = list;
}

async function work(w) {
  const shipments = ids.shipments[w.cycle].slice(...w.take);
  assert.equal(shipments.length, w.outcomes.length, `${w.key} fixture`);
  const assignmentId = `${RUN}-${w.key}`;
  const driverId = `${RUN}-${w.driver}`;
  const assigned = await api('POST', '/on-road/assignment-events', { token: tokens.OPERATIONS, body: {
    cycleId: cycleId(w.cycle), routeId: `${w.cycle}-${w.route}`, driverId, assignmentId, assignedShipmentIds: shipments,
    assignedAt: cairo(w.at), type: w.type, sourceEventId: `assign-${assignmentId}` } });
  expectStatus(assigned, [200, 201], `assign ${w.key}`);
  assert.ok(!assigned.body?.rejected, `${w.key} rejected: ${JSON.stringify(assigned.body)}`);
  const returned = await api('POST', '/on-road/return-events', { token: tokens.OPERATIONS, body: {
    cycleId: cycleId(w.cycle), driverId, assignmentId, assignedCount: shipments.length, returnedAt: cairo(w.back), sourceEventId: `return-${assignmentId}`,
    results: shipments.map((shipmentId, i) => ({ shipmentId, outcome: w.outcomes[i], reason: w.outcomes[i] === 'DELIVERED' ? null : 'CUSTOMER_UNAVAILABLE' })) } });
  expectStatus(returned, [200, 201], `return ${w.key}`);
  const record = await stack.prisma.payrollRecord.findFirst({ where: { assignment: { assignmentId }, period: 'DAILY' } });
  assert.ok(record, `${w.key}: DAILY payroll record`);
  assert.equal(money(record.totalAmount), w.pay, `${w.key}: exact daily pay`);
  assert.equal(cairoDay(record.periodStart), w.at.slice(0, 10), `${w.key}: period starts on the Cairo work day`);
  ids.payroll[w.key] = record.id;
}

function checkSummary(body, scope, kind) {
  const expected = kind === 'financial' ? scope.fin : scope.ops;
  for (const [k, v] of Object.entries(expected)) {
    const actual = typeof v === 'string' ? money(body.summary[k]) : body.summary[k];
    assert.equal(actual, v, `${scope.name} ${kind}.${k}`);
  }
  const keys = kind === 'financial' && scope.finCycles ? scope.finCycles : scope.cycles;
  assert.deepEqual(body.cycles.map((c) => c.cycleId).sort(), sortKeys(keys), `${scope.name} ${kind} cycles`);
}

async function openSession(key, { captureBodies = false } = {}) {
  const context = await stack.browser.newContext({ baseURL: stack.baseURL, viewport: { width: 1440, height: 1000 } });
  const session = { key, context, apiCalls: [], failures: [], external: [], errors: [], bodies: [] };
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
    session.apiCalls.push({ method: res.request().method(), path: url.pathname, search: url.search.slice(1), status: res.status(), entry });
    if (res.status() >= 400) session.failures.push(entry);
    if (captureBodies && (res.headers()['content-type'] || '').includes('json')) {
      session.bodies.push(res.json().then((body) => ({ entry, body }), () => ({ entry, body: null })));
    }
  });
  await page.goto('/');
  await page.getByLabel('Email address').fill(EMAIL(key));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in to workspace' }).click();
  await page.locator('nav[aria-label="Main navigation"]').waitFor();
  return session;
}

async function closeSession(session) {
  try {
    await Promise.all(session.bodies);
    assert.deepEqual(session.failures, [], `${session.key}: failing API calls`);
    assert.deepEqual(session.external, [], `${session.key}: requests left the local Vite origin`);
    assert.deepEqual(session.errors, [], `${session.key}: browser errors`);
  } finally {
    await session.context.close();
  }
}

const writes = (session) => session.apiCalls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/api/auth/')).map((c) => c.entry);
const scopeCalls = (session, kind) => session.apiCalls.filter((c) => c.path === `/api/reports/scope/${kind}`);

const HEADINGS = { Overview: 'Your operation, in focus.', 'Routes & staffing': 'Every route. The right capacity.', 'Station induction': 'Start at the station.' };

async function waitIdle(page) {
  await page.getByText('Bringing your operation into focus…').waitFor({ state: 'detached' });
  await page.waitForFunction(() => !document.querySelector('.refresh-button')?.disabled);
}

async function goTo(page, label) {
  await page.locator('nav[aria-label="Main navigation"]').getByRole('button', { name: label, exact: true }).click();
  await page.getByRole('heading', { level: 1, name: HEADINGS[label], exact: true }).waitFor();
  await waitIdle(page);
  assert.equal(await page.locator('.notice.error[role="alert"]').count(), 0, `${label} shows an error notice`);
}

const filters = (page) => page.locator('form[aria-label="Overview filters"]');

async function waitReports(page) {
  await page.locator('.facts-band[aria-busy="false"]').waitFor();
  await waitIdle(page);
  assert.equal(await page.locator('.notice.error[role="alert"]').count(), 0, 'Overview shows a report error');
}

async function dropdown(page, legend) {
  const d = filters(page).locator('details.scope-dropdown').filter({ has: page.locator('summary small', { hasText: new RegExp(`^${legend}$`) }) });
  assert.equal(await d.count(), 1, `${legend} dropdown`);
  if ((await d.getAttribute('open')) === null) await d.locator('summary').click();
  return d;
}

async function setCheck(page, legend, label, on) {
  const box = (await dropdown(page, legend)).locator('label.scope-check').filter({ has: page.locator('span', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).locator('input[type="checkbox"]');
  assert.equal(await box.count(), 1, `${legend} option ${label}`);
  await box.setChecked(on);
}

async function optionLabels(page, legend) {
  return (await (await dropdown(page, legend)).locator('.scope-option-list label.scope-check > span').allInnerTexts()).map((t) => t.trim());
}

async function checkedLabels(page, legend) {
  const d = await dropdown(page, legend);
  const out = [];
  for (const row of await d.locator('.scope-option-list label.scope-check').all()) {
    if (await row.locator('input').isChecked()) out.push((await row.locator('> span').innerText()).trim());
  }
  return out;
}

async function setPeriod(page, type, value) {
  await filters(page).getByLabel('Period', { exact: true }).selectOption(type);
  const input = { monthly: 'Month', weekly: 'Week starts', daily: 'Day' }[type];
  if (input) await filters(page).getByLabel(input, { exact: true }).fill(value);
}

const status = (page) => filters(page).locator('.scope-status').innerText();

async function apply(page, session, expectedQuery) {
  const before = session.apiCalls.length;
  await filters(page).getByRole('button', { name: 'Apply filters', exact: true }).click();
  await page.waitForFunction(() => !/Not applied yet/.test(document.querySelector('form[aria-label="Overview filters"] .scope-status')?.textContent || ''));
  await waitReports(page);
  const calls = session.apiCalls.slice(before).filter((c) => c.path.startsWith('/api/reports/scope/'));
  assert.ok(calls.length > 0, `apply ${expectedQuery}: no scope report call`);
  for (const c of calls) assert.equal(c.search, expectedQuery, `apply: ${c.entry}`);
}

async function metric(page, title) {
  const m = page.locator('.facts-band .metric').filter({ has: page.locator('.metric-label', { hasText: title }) });
  if (!(await m.count())) return null;
  return (await m.locator('strong').innerText()).trim();
}

async function breakdownNames(page) {
  const panel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Cycle breakdown', exact: true }) });
  if (!(await panel.count())) return [];
  return (await panel.locator('tbody tr td:first-child').allInnerTexts()).map((t) => t.trim()).sort();
}

async function financialPanel(page) {
  const panel = page.locator('section.scope-financial');
  if (!(await panel.count())) return null;
  const dts = (await panel.locator('dt').allInnerTexts()).map((t) => t.trim());
  const dds = (await panel.locator('dd').allInnerTexts()).map((t) => t.trim());
  return Object.fromEntries(dts.map((t, i) => [t, dds[i]]));
}

async function expectUi(page, scope, { ops = true, fin = true } = {}) {
  const o = scope.ops;
  if (ops) {
    assert.equal(await metric(page, 'Inducted shipments'), count(o.inductedShipments), `${scope.name}: inducted metric`);
    assert.equal(await metric(page, 'Regular driver shifts'), `${o.regularDriverShiftsAssigned} / ${o.requiredRegularDrivers}`, `${scope.name}: regular shifts`);
    assert.equal(await metric(page, 'Rescue driver shifts'), `${o.rescueDriverShiftsAssigned} / ${o.requiredRescueDrivers}`, `${scope.name}: rescue shifts`);
  } else {
    assert.equal(await metric(page, 'Inducted shipments'), null, `${scope.name}: no operational metrics`);
  }
  const panel = await financialPanel(page);
  if (fin) {
    const f = scope.fin;
    assert.equal(await metric(page, 'Total wages spent · EGP'), grouped(f.totalWagesSpent), `${scope.name}: wages metric`);
    assert.deepEqual(panel, {
      'Regular route wages': `EGP ${grouped(f.regularRouteWages)}`, 'Rescue wages': `EGP ${grouped(f.rescueWages)}`,
      'Delivered-shipment fees': `EGP ${grouped(f.shipmentFees)}`, Adjustments: `EGP ${grouped(f.adjustmentAmount)}`,
      'Total wages spent': `EGP ${grouped(f.totalWagesSpent)}`,
    }, `${scope.name}: financial breakdown`);
  } else {
    assert.equal(await metric(page, 'Total wages spent · EGP'), null, `${scope.name}: no wages metric`);
    assert.equal(panel, null, `${scope.name}: no financial panel`);
  }
  const keys = new Set([...(ops ? scope.cycles : []), ...(fin ? scope.finCycles ?? scope.cycles : [])]);
  assert.deepEqual(await breakdownNames(page), [...keys].map(NAME).sort(), `${scope.name}: cycle breakdown`);
}

const byName = (prefix) => SCOPES.find((s) => s.name.startsWith(prefix));

describe('RoutePay station/period scope against the real API', { concurrency: false }, () => {
  before(async () => {
    stack = await startStack();
    DateTime = stack.backendRequire('luxon').DateTime;
    ({ isFinancialKey } = stack.backendRequire('./src/domain/permissions'));
    const bcrypt = stack.backendRequire('bcryptjs');
    assert.equal(await stack.prisma.user.count(), 0, 'station live tests need a fresh database');
    await stack.prisma.user.create({ data: { email: EMAIL('OWNER'), passwordHash: await bcrypt.hash(PASSWORD, 10), name: 'Station Owner', role: 'OWNER' } });
    await login('OWNER');
    const accounts = { OPERATIONS: { role: 'OPERATIONS' }, FINANCE: { role: 'VIEWER', viewerPermissions: ['FINANCIAL_READ', 'PAYROLL_READ'] }, FIN_ONLY: { role: 'VIEWER', viewerPermissions: ['FINANCIAL_READ'] } };
    for (const [key, extra] of Object.entries(accounts)) {
      expectStatus(await api('POST', '/auth/users', { token: tokens.OWNER, body: { email: EMAIL(key), password: PASSWORD, name: `Station ${key}`, reason: 'station live account', ...extra } }), 201, `create ${key}`);
      await login(key);
    }
    for (const d of ['D1', 'D2', 'D3']) {
      const res = await api('POST', '/drivers', { token: tokens.OWNER, body: { driverId: `${RUN}-${d}`, name: `Station driver ${d}` } });
      expectStatus(res, [200, 201], `driver ${d}`);
      ids.drivers[d] = res.body?.driver?.id ?? res.body?.id;
    }
    for (const key of Object.keys(CYCLES)) await createCycle(key);
    for (const key of Object.keys(CYCLES)) await induct(key);
    for (const w of WORK) await work(w);

    const c1 = ids.payroll['c1-reg'];
    expectStatus(await api('POST', `/payroll/${c1}/submit-for-review`, { token: tokens.OPERATIONS, body: {} }), 200, 'submit C1');
    expectStatus(await api('POST', `/payroll/${c1}/approve`, { token: tokens.OWNER, body: {} }), 200, 'approve C1');
    expectStatus(await api('POST', `/payroll/${c1}/lock`, { token: tokens.OWNER, body: {} }), 200, 'lock C1');
    expectStatus(await api('POST', `/payroll/${c1}/adjustments`, { token: tokens.OWNER, body: { amount: ADJUSTMENT, reason: 'station live deduction', sourceEventId: `adj-${RUN}` } }), 201, 'adjust C1');

    // A DRAFT daily row inside every November window: reports must never count it. Each DAILY row needs its own
    // assignment, so the trap rides on a real, still-open A1 assignment of the Nov 3 shipment (one extra Nov 3 shift).
    const trapId = `${RUN}-a1-trap`;
    const trap = await api('POST', '/on-road/assignment-events', { token: tokens.OPERATIONS, body: {
      cycleId: cycleId('A1'), routeId: 'A1-R1', driverId: `${RUN}-D3`, assignmentId: trapId, assignedShipmentIds: [ids.shipments.A1[281]],
      assignedAt: cairo('2026-11-04T01:00:00'), type: 'REGULAR', sourceEventId: `assign-${trapId}` } });
    expectStatus(trap, [200, 201], 'trap assignment');
    assert.ok(!trap.body?.rejected, `trap rejected: ${JSON.stringify(trap.body)}`);
    const start = DateTime.fromISO('2026-11-04', { zone: ZONE }).startOf('day');
    const host = await stack.prisma.assignment.findFirst({ where: { assignmentId: trapId } });
    await stack.prisma.payrollRecord.create({ data: { driverId: ids.drivers.D3, cycleId: cycleId('A1'), assignmentId: host.id, period: 'DAILY', periodStart: start.toJSDate(), periodEnd: start.endOf('day').toJSDate(), type: 'REGULAR', routeEarnings: '999.99', totalAmount: '999.99', status: 'DRAFT' } });

    for (const [d, key] of [['D1', 'A1'], ['D2', 'A1'], ['D3', 'C1']]) {
      expectStatus(await api('POST', '/payroll/roll-up-weekly', { token: tokens.OWNER, body: { driverId: ids.drivers[d], cycleId: cycleId(key) } }), 200, `weekly roll-up ${d}`);
    }
  });

  after(async () => {
    if (stack) await stack.stop();
  });

  it('normalizes station codes, keeps legacy defaults and per-cycle staffing/rates', async () => {
    const list = await api('GET', '/cycles', { token: tokens.OWNER });
    expectStatus(list, 200, 'list cycles');
    const items = list.body.items ?? list.body;
    const station = Object.fromEntries(Object.keys(CYCLES).map((k) => [k, items.find((c) => c.id === cycleId(k))?.stationCode]));
    assert.deepEqual(station, { A1: 'ALX1', A2: 'ALX1', C1: 'CAI2', C0: 'CAI2', C9: 'CAI2', L: 'UNASSIGNED' });
    for (const key of Object.keys(CYCLES)) {
      const cfg = await api('GET', `/config/cycles/${cycleId(key)}`, { token: tokens.OWNER });
      expectStatus(cfg, 200, `config ${key}`);
      const flat = JSON.stringify(cfg.body);
      const op = cfg.body.config?.operational ?? cfg.body.operational ?? cfg.body.config ?? cfg.body;
      const mode = op.staffingMode ?? (flat.match(/"staffingMode":"(\w+)"/) || [])[1];
      assert.equal(mode, key === 'L' ? 'FIXED' : 'VOLUME', `${key} staffing mode`);
      if (key !== 'L') {
        assert.match(flat, /"maxShipmentsPerDriver":70\b/, `${key} 70 cap`);
        assert.match(flat, /"rescueDriversPerRegularDrivers":4\b/, `${key} 1 rescue per 4 regular`);
      }
    }
    const a1 = JSON.stringify((await api('GET', `/config/cycles/${cycleId('A1')}`, { token: tokens.OWNER })).body);
    assert.match(a1, /"fixedWagePerRegularRoute":"?800(\.00?)?"?/);
    assert.match(a1, /"incentivePerDeliveredShipment":"?8(\.00?)?"?/);
    const c1 = JSON.stringify((await api('GET', `/config/cycles/${cycleId('C1')}`, { token: tokens.OWNER })).body);
    assert.match(c1, /"fixedWagePerRegularRoute":"?250(\.00?)?"?/);
    const alx = await api('GET', '/cycles?stationCodes=ALX1', { token: tokens.OWNER });
    expectStatus(alx, 200, 'cycles by station');
    assert.deepEqual((alx.body.items ?? alx.body).map((c) => c.id).sort(), sortKeys(['A1', 'A2']));
  });

  it('reports exact shipments, shifts and wages for every station/cycle/period scope', async () => {
    const weekly = await stack.prisma.weeklyPayrollSummary.findMany();
    assert.ok(weekly.length >= 3, 'weekly summaries exist and must not be double counted');
    for (const scope of SCOPES) {
      const q = scopeQuery(scope);
      const ops = await report('operational', q);
      const fin = await report('financial', q);
      checkSummary(ops, scope, 'operational');
      checkSummary(fin, scope, 'financial');
      const s = fin.summary;
      for (const k of ['totalWagesSpent', 'regularRouteWages', 'rescueWages', 'shipmentFees', 'adjustmentAmount']) assert.match(String(s[k]), /^-?\d+\.\d{2}$/, `${scope.name}: ${k} 2dp string`);
      assert.equal(money(Number(s.regularRouteWages) + Number(s.rescueWages) + Number(s.shipmentFees) + Number(s.adjustmentAmount)), money(s.totalWagesSpent), `${scope.name}: parts add up`);
      if (scope.shipments) assert.deepEqual(ops.summary.shipments, scope.shipments, `${scope.name}: shipment statuses`);
      for (const [key, exp] of Object.entries(scope.perCycle || {})) {
        const row = ops.cycles.find((c) => c.cycleId === cycleId(key));
        for (const [k, v] of Object.entries(exp)) assert.equal(row?.[k], v, `${scope.name} ${key}.${k}`);
      }
    }
    const all = await report('financial', '');
    const perCycle = Object.fromEntries(all.cycles.map((c) => [c.cycleId, money(c.totalWagesSpent)]));
    assert.deepEqual({ A1: perCycle[cycleId('A1')], A2: perCycle[cycleId('A2')], C1: perCycle[cycleId('C1')], L: perCycle[cycleId('L')] },
      { A1: '1126.00', A2: '530.00', C1: '274.50', L: '260.00' });
    const none = await report('financial', 'stationCodes=ZZZ9');
    assert.deepEqual(none.cycles, []);
    assert.equal(money(none.summary.totalWagesSpent), '0.00');
    const noneOps = await report('operational', 'stationCodes=ZZZ9');
    assert.equal(noneOps.summary.inductedShipments, 0);
  });

  it('rejects malformed scope queries and enforces report permissions', async () => {
    const bad = ['from=2026-11-10&to=2026-11-04', 'from=2026-02-30', 'from=11/04/2026', 'stationCodes=', 'stationCodes=bad%20code', 'cycleIds=', `cycleIds=${crypto.randomUUID()}`, 'week=2026-11-04'];
    for (const q of bad) {
      for (const kind of ['operational', 'financial']) {
        expectStatus(await api('GET', `/reports/scope/${kind}?${q}`, { token: tokens.OWNER }), 400, `${kind} ${q}`);
      }
    }
    expectStatus(await api('GET', '/reports/scope/financial', { token: tokens.OPERATIONS }), 403, 'OPS financial');
    expectStatus(await api('GET', '/reports/scope/operational', { token: tokens.FIN_ONLY }), 403, 'FIN_ONLY operational');
    expectStatus(await api('GET', '/reports/scope/operational'), 401, 'anonymous operational');
    expectStatus(await api('GET', '/reports/scope/financial'), 401, 'anonymous financial');
    const ops = await report('operational', '', 'OPERATIONS');
    assert.deepEqual(moneyKeys(ops), [], 'Operations scope report carries no money');
  });

  it('Owner cascades stations -> cycles -> period in the browser and sees exact figures', async () => {
    const s = await openSession('OWNER');
    try {
      const { page } = s;
      await waitReports(page);
      assert.match(await page.locator('.working-cycle-note strong').innerText(), new RegExp(`^${NAME('C0')}`));
      assert.equal(await metric(page, 'Inducted shipments'), '5');
      assert.equal(await metric(page, 'Total wages spent · EGP'), '260.00');

      await filters(page).getByRole('button', { name: 'Select all' }).click();
      await setCheck(page, 'Stations', 'All stations', false);
      assert.deepEqual(await optionLabels(page, 'Stations'), ['ALX1', 'CAI2', 'Unassigned station']);
      await setCheck(page, 'Stations', 'CAI2', false);
      await setCheck(page, 'Stations', 'Unassigned station', false);
      assert.deepEqual((await optionLabels(page, 'Cycles')).sort(), ['A1', 'A2'].map(NAME).sort());
      await setPeriod(page, 'weekly', '2026-11-04');
      const pending = await status(page);
      assert.match(pending, /^1 station · 2 cycles · .* · Africa\/Cairo · Not applied yet$/);
      await apply(page, s, 'stationCodes=ALX1&from=2026-11-04&to=2026-11-10');
      await expectUi(page, byName('one station'));

      await setCheck(page, 'Stations', 'CAI2', true);
      assert.equal((await optionLabels(page, 'Cycles')).length, 5);
      await apply(page, s, 'stationCodes=ALX1,CAI2&from=2026-11-04&to=2026-11-10');
      await expectUi(page, byName('two stations'));

      await setCheck(page, 'Cycles', 'All cycles in selected stations', false);
      for (const key of ['A2', 'C0', 'C9']) await setCheck(page, 'Cycles', NAME(key), false);
      const subset = byName('cycle subset');
      await apply(page, s, scopeQuery(subset));
      await expectUi(page, subset);

      await setCheck(page, 'Stations', 'ALX1', false);
      assert.deepEqual(await checkedLabels(page, 'Cycles'), [NAME('C1')]);
      await apply(page, s, `stationCodes=CAI2&cycleIds=${cycleId('C1')}&from=2026-11-04&to=2026-11-10`);
      assert.equal(await metric(page, 'Inducted shipments'), '71');
      assert.equal(await metric(page, 'Regular driver shifts'), '1 / 2');
      assert.equal(await metric(page, 'Rescue driver shifts'), '0 / 1');
      assert.equal(await metric(page, 'Total wages spent · EGP'), '274.50');

      await filters(page).getByRole('button', { name: 'Select all' }).click();
      await setPeriod(page, 'monthly', '2026-11');
      await apply(page, s, 'from=2026-11-01&to=2026-11-30');
      await expectUi(page, byName('monthly'));
      await setPeriod(page, 'daily', '2026-11-04');
      await apply(page, s, 'from=2026-11-04&to=2026-11-04');
      await expectUi(page, byName('daily: ceil'));
      await setPeriod(page, 'weekly', '2026-11-05');
      await apply(page, s, 'from=2026-11-05&to=2026-11-11');
      await expectUi(page, byName('week starting Thursday'));
      await setPeriod(page, 'all');
      await apply(page, s, '');
      await expectUi(page, byName('all dates'));
      assert.deepEqual(writes(s), [], 'Overview filtering must not write');
    } finally {
      await closeSession(s);
    }
  });

  it('keeps actions on one working cycle while the Overview spans many', async () => {
    const before = Object.fromEntries(Object.keys(CYCLES).map((k) => [k, ids.shipments[k].length]));
    const s = await openSession('OWNER');
    try {
      const { page } = s;
      await waitReports(page);
      await filters(page).getByRole('button', { name: 'Select all' }).click();
      await setPeriod(page, 'monthly', '2026-11');
      await apply(page, s, 'from=2026-11-01&to=2026-11-30');
      for (const name of ['Induct shipment', 'Assign driver', 'Approve', 'Lock']) {
        assert.equal(await page.locator('main').getByRole('button', { name, exact: true }).count(), 0, `Overview has no "${name}" action`);
      }
      await page.getByRole('button', { name: `Open routes for ${NAME('C1')}`, exact: true }).click();
      await page.getByRole('heading', { level: 1, name: HEADINGS['Routes & staffing'], exact: true }).waitFor();
      await waitIdle(page);
      const picker = page.getByLabel('Working cycle', { exact: true });
      assert.equal(await picker.inputValue(), cycleId('C1'));
      assert.equal(await picker.getAttribute('multiple'), null);
      await goTo(page, 'Station induction');
      assert.equal(await page.getByLabel('Working cycle', { exact: true }).inputValue(), cycleId('C1'));
      await page.locator('.induction-summary').getByRole('button', { name: 'Induct shipment' }).click();
      const d = page.getByRole('dialog');
      await d.getByLabel(/^Shipment ID/).fill(`${RUN}-WC-1`);
      await d.getByLabel(/^External route ID/).fill('C1-R1');
      await d.getByRole('button', { name: 'Induct shipment', exact: true }).click();
      await d.waitFor({ state: 'detached' });
      await waitIdle(page);
      await goTo(page, 'Overview');
      await waitReports(page);
      assert.match(await page.locator('.working-cycle-note strong').innerText(), new RegExp(`^${NAME('C1')}`));
      assert.match(await status(page), /^3 stations · 6 cycles · /);
      assert.deepEqual(writes(s).map((e) => e.replace(/ -> \d+$/, '')), ['POST /api/station/induct-events']);
    } finally {
      await closeSession(s);
    }
    const rows = await stack.prisma.shipment.findMany({ where: { shipmentId: `${RUN}-WC-1` } });
    assert.deepEqual(rows.map((r) => r.cycleId), [cycleId('C1')]);
    for (const [k, n] of Object.entries(before)) {
      assert.equal(await stack.prisma.shipment.count({ where: { cycleId: cycleId(k) } }), n + (k === 'C1' ? 1 : 0), `${k} shipment count`);
    }
  });

  it('Operations and financial-only viewers see only their half of the same scope', async () => {
    const scope = byName('one station');
    const choose = async (s) => {
      const { page } = s;
      await waitReports(page);
      await filters(page).getByRole('button', { name: 'Select all' }).click();
      await setCheck(page, 'Stations', 'All stations', false);
      await setCheck(page, 'Stations', 'CAI2', false);
      await setCheck(page, 'Stations', 'Unassigned station', false);
      await setPeriod(page, 'weekly', '2026-11-04');
      await apply(page, s, scope.query);
    };
    const ops = await openSession('OPERATIONS', { captureBodies: true });
    try {
      await choose(ops);
      await expectUi(ops.page, scope, { fin: false });
      assert.equal(scopeCalls(ops, 'financial').length, 0, 'Operations never asks for the financial report');
      const leaks = [];
      for (const { entry, body } of await Promise.all(ops.bodies)) { const found = moneyKeys(body); if (found.length) leaks.push(`${entry}: ${found.slice(0, 5).join(', ')}`); }
      assert.deepEqual(leaks, [], 'Operations responses carry no money');
    } finally {
      await closeSession(ops);
    }
    const fin = await openSession('FIN_ONLY');
    try {
      await choose(fin);
      await expectUi(fin.page, { ...scope, finCycles: scope.cycles }, { ops: false });
      assert.equal(scopeCalls(fin, 'operational').length, 0, 'financial-only viewer never asks for the operational report');
      assert.deepEqual(writes(fin), [], 'viewer made no writes');
    } finally {
      await closeSession(fin);
    }
  });
});
