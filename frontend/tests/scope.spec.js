import {test, expect} from '@playwright/test';
import {homedir} from 'node:os';
import {join} from 'node:path';

const SHOTS = process.env.ROUTEPAY_SHOT_DIR || join(homedir(), '.aki', 'tmp', 'routepay-scope');

const json = (route, status, body) => route.fulfill({status, contentType: 'application/json', body: JSON.stringify(body)});
const list = items => ({items, total: items.length, page: 1, limit: 200});
const user = (role, permissions = []) => ({id: `u-${role}`, email: `${role.toLowerCase()}@test.local`, name: `${role} Tester`, role, isActive: true, canApprovePayroll: false, driverId: null, permissions});
const CYCLES = [
  {id: 'c-dai4-19', name: 'DAI4 Friday', date: '2026-12-19T08:00:00.000Z', status: 'ACTIVE', stationCode: 'DAI4'},
  {id: 'c-dai3-13', name: 'DAI3 Sunday', date: '2026-12-13T08:00:00.000Z', status: 'ACTIVE', stationCode: 'DAI3'},
  {id: 'c-dai4-13', name: 'DAI4 Sunday', date: '2026-12-13T08:00:00.000Z', status: 'ACTIVE', stationCode: 'DAI4'},
  {id: 'c-legacy', name: 'DAI4 legacy review', date: '2026-11-28T00:00:00.000Z', status: 'INDUCTION_COMPLETE'},
];
const opRow = (c, n) => ({cycleId: c.id, stationCode: c.stationCode || 'UNASSIGNED', name: c.name, date: c.date, inductedShipments: n, requiredRegularDrivers: Math.ceil(n / 70), requiredRescueDrivers: 1, regularDriverShiftsAssigned: 1, rescueDriverShiftsAssigned: 0});
function operational(ids, inducted = 141) {
  const rows = CYCLES.filter(c => ids.includes(c.id)).map(c => opRow(c, inducted));
  return {summary: {inductedShipments: inducted * rows.length, routeCount: 2 * rows.length, cycleCount: rows.length, stationCount: new Set(rows.map(r => r.stationCode)).size,
    requiredRegularDrivers: rows.reduce((n, r) => n + r.requiredRegularDrivers, 0), requiredRescueDrivers: rows.length, regularDriverShiftsAssigned: rows.length, rescueDriverShiftsAssigned: 0,
    distinctRegularDrivers: 1, distinctRescueDrivers: 0, completedAssignments: 1, deliverySuccessRate: 0.5, shipments: {INDUCTED: 10, ASSIGNED: 0, DELIVERED: 20, RETURNED: 0, UNRESOLVED: 0}},
  cycles: rows, exceptions: [{id: 'e1', cycleId: rows[0]?.cycleId, type: 'UNDER_STAFFED', status: 'OPEN', description: 'Route R-1 needs another regular driver'}]};
}
const financial = ids => ({summary: {totalWagesSpent: '1723.45', regularRouteWages: '1600.00', rescueWages: '20.00', shipmentFees: '115.45', adjustmentAmount: '-12.00', recordCount: 3},
  cycles: CYCLES.filter(c => ids.includes(c.id)).map(c => ({cycleId: c.id, stationCode: c.stationCode || 'UNASSIGNED', name: c.name, date: c.date, totalWagesSpent: '861.72', regularRouteWages: '800.00', rescueWages: '10.00', shipmentFees: '57.72', adjustmentAmount: '-6.00', recordCount: 1}))});
const idsFor = params => {
  const stations = params.get('stationCodes')?.split(','), cycles = params.get('cycleIds')?.split(',');
  return CYCLES.filter(c => (!stations || stations.includes(c.stationCode || 'UNASSIGNED')) && (!cycles || cycles.includes(c.id))).map(c => c.id);
};

async function install(page, role, permissions = [], over = {}) {
  const api = {calls: [], scope: [], over};
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace(/^\/api/, ''), method = route.request().method();
    api.calls.push(`${method} ${path}`);
    if (path.startsWith('/reports/scope/')) api.scope.push(`${path.split('/').pop()}?${url.searchParams}`);
    if (api.over[path]) return api.over[path](route, url.searchParams, api);
    if (method === 'POST' && path === '/auth/login') return json(route, 200, {token: 'tok.en.value', user: user(role, permissions)});
    if (path === '/cycles') return json(route, 200, list(CYCLES));
    if (path === '/reports/scope/operational') return json(route, 200, operational(idsFor(url.searchParams)));
    if (path === '/reports/scope/financial') return json(route, 200, financial(idsFor(url.searchParams)));
    if (/^\/cycles\/[^/]+\/(routes|shipments|assignments)$/.test(path) || ['/drivers', '/payroll', '/assignments/route-authorizations'].includes(path)) return json(route, 200, list([]));
    if (/^\/staffing\/cycles\/[^/]+\/exceptions$/.test(path)) return json(route, 200, list([]));
    if (/^\/staffing\/cycles\/[^/]+\/evaluate$/.test(path)) return json(route, 200, {requiredRegularDrivers: 1, totalRegularAssigned: 0, totalRescueAssigned: 0, maxRescueDrivers: 4, totalAssigned: 0, routes: [], issues: [], status: 'OK'});
    if (/^\/station\/cycles\/[^/]+\/progress$/.test(path)) return json(route, 200, {status: 'ACTIVE', routeCount: 0, totalShipments: 0});
    if (/^\/reports\/cycles\/[^/]+\/operational$/.test(path)) return json(route, 200, {deliverySuccessRate: 0, completedAssignments: 0, shipments: {}});
    if (/^\/reports\/cycles\/[^/]+\/financial$/.test(path)) return json(route, 200, {totalAmount: '0.00', cycleBudget: null});
    if (/^\/config\/cycles\/[^/]+$/.test(path)) return json(route, 200, {id: 'cfg', version: 1, maxShipmentsPerDriver: 70, regularDriversPerRoute: 1});
    return json(route, 404, {error: `Unmocked ${method} ${path}`});
  });
  return api;
}
async function login(page, role = 'OWNER') {
  await page.goto('/');
  await page.getByLabel('Email address').fill(`${role.toLowerCase()}@test.local`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', {name: 'Sign in to workspace'}).click();
}
const filters = page => page.getByRole('form', {name: 'Overview filters'});
const open = (page, name) => filters(page).locator('summary', {hasText: name}).click();
const apply = page => filters(page).getByRole('button', {name: 'Apply filters'});
function watch(page) { const errors = []; page.on('pageerror', e => errors.push(e.message)); return errors; }

test('owner overview starts on the working cycle and applies all stations for a Cairo week', async ({page}) => {
  const errors = watch(page); const api = await install(page, 'OWNER'); await login(page);
  await expect(page.getByRole('heading', {name: 'Delivery momentum'})).toBeVisible();
  expect(api.scope).toEqual(['operational?stationCodes=DAI4&cycleIds=c-dai4-19', 'financial?stationCodes=DAI4&cycleIds=c-dai4-19']);
  await expect(page.getByText('Total wages spent · EGP')).toBeVisible();
  await expect(page.getByText('Recorded payroll · not payment confirmation', {exact: true})).toBeVisible();
  for (const [name, value] of [['Regular route wages', '1,600.00'], ['Rescue wages', '20.00'], ['Delivered-shipment fees', '115.45'], ['Adjustments', '-12.00']]) {
    await expect(page.locator('dt', {hasText: new RegExp(`^${name}$`)}).locator('xpath=following-sibling::dd[1]')).toHaveText(`EGP ${value}`);
  }
  await expect(page.getByText('Unique regular drivers (by Operations)')).toBeVisible();
  await expect(page.getByText('Route R-1 needs another regular driver')).toBeVisible();
  await expect(apply(page)).toBeDisabled();

  await open(page, 'Stations'); await filters(page).getByRole('checkbox', {name: 'All stations'}).check();
  await open(page, 'Cycles'); await filters(page).getByRole('checkbox', {name: 'All cycles in selected stations'}).check();
  await filters(page).getByLabel('Period').selectOption('weekly');
  await filters(page).getByLabel('Week starts').fill('2026-12-13');
  await expect(filters(page).getByText('13 Dec 2026 – 19 Dec 2026', {exact: false})).toBeVisible();
  await expect(filters(page).getByText('Not applied yet', {exact: false})).toBeVisible();
  expect(api.scope).toHaveLength(2);
  await apply(page).click();
  await expect(page.getByRole('table', {name: 'Cycles in the selected scope'}).getByRole('row')).toHaveCount(5);
  expect(api.scope.slice(2)).toEqual(['operational?from=2026-12-13&to=2026-12-19', 'financial?from=2026-12-13&to=2026-12-19']);
  await expect(page.getByRole('cell', {name: 'Unassigned', exact: true})).toBeVisible();
  await page.screenshot({path: join(SHOTS, 'overview-desktop.png'), fullPage: true});
  expect(errors).toEqual([]);
});

test('monthly period covers the full month and explicit multi-cycle selection sends comma lists', async ({page}) => {
  const api = await install(page, 'OWNER'); await login(page);
  await expect(page.getByRole('heading', {name: 'Delivery momentum'})).toBeVisible();
  await open(page, 'Stations'); await filters(page).getByRole('checkbox', {name: /^DAI3/}).check();
  await open(page, 'Cycles'); await filters(page).getByRole('checkbox', {name: /^DAI3 Sunday/}).check();
  await filters(page).getByLabel('Period').selectOption('monthly');
  await filters(page).getByLabel('Month').fill('2026-12');
  await apply(page).click();
  await expect.poll(() => api.scope.at(-1)).toBe('financial?stationCodes=DAI3,DAI4&cycleIds=c-dai3-13,c-dai4-19&from=2026-12-01&to=2026-12-31'.replace(/,/g, '%2C'));
});

test('zero selected stations or cycles blocks Apply instead of meaning all', async ({page}) => {
  const api = await install(page, 'OWNER'); await login(page);
  await expect(page.getByRole('heading', {name: 'Delivery momentum'})).toBeVisible();
  await open(page, 'Stations'); await filters(page).getByRole('checkbox', {name: /^DAI4/}).uncheck();
  await expect(filters(page).getByRole('alert')).toHaveText('Select at least one station, or choose All stations.');
  await expect(apply(page)).toBeDisabled();
  await filters(page).getByRole('checkbox', {name: /^DAI4/}).check();
  await open(page, 'Cycles'); await filters(page).getByRole('checkbox', {name: /^DAI4 Friday/}).uncheck();
  await expect(filters(page).getByRole('alert')).toHaveText('Select at least one cycle, or choose All cycles.');
  await expect(apply(page)).toBeDisabled();
  expect(api.scope).toHaveLength(2);
});

test('report errors and malformed responses show errors, never zero figures', async ({page}) => {
  const api = await install(page, 'OWNER', [], {
    '/reports/scope/operational': route => json(route, 500, {error: 'reporting store down'}),
    '/reports/scope/financial': route => json(route, 200, {summary: {totalWagesSpent: '0.00'}, cycles: []}),
  });
  await login(page);
  await expect(page.getByRole('alert').filter({hasText: 'reporting store down'})).toBeVisible();
  await expect(page.getByRole('alert').filter({hasText: 'The financial report response is incomplete.'})).toBeVisible();
  await expect(page.getByText('Inducted shipments')).toHaveCount(0);
  await expect(page.getByText('Total wages spent · EGP')).toHaveCount(0);
  delete api.over['/reports/scope/operational']; delete api.over['/reports/scope/financial'];
  await page.getByRole('button', {name: 'Refresh workspace'}).click();
  await expect(page.getByText('Total wages spent · EGP')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a slow earlier scope response cannot overwrite the newer applied scope', async ({page}) => {
  const api = await install(page, 'OWNER', [], {
    '/reports/scope/operational': async (route, params) => {
      if (params.get('cycleIds')) { await new Promise(r => setTimeout(r, 1500)); return json(route, 200, operational(idsFor(params), 999)).catch(() => {}); }
      return json(route, 200, operational(idsFor(params), 7));
    },
  });
  await login(page);
  await open(page, 'Stations'); await filters(page).getByRole('checkbox', {name: 'All stations'}).check();
  await open(page, 'Cycles'); await filters(page).getByRole('checkbox', {name: 'All cycles in selected stations'}).check();
  await apply(page).click();
  await expect(page.locator('.metric', {hasText: 'Inducted shipments'}).locator('strong')).toHaveText('28');
  await page.waitForTimeout(1700);
  await expect(page.locator('.metric', {hasText: 'Inducted shipments'}).locator('strong')).toHaveText('28');
  expect(api.scope).toContain('operational?');
});

test('empty scope shows an explicit empty state', async ({page}) => {
  await install(page, 'OWNER', [], {
    '/reports/scope/operational': route => json(route, 200, {...operational([]), exceptions: []}),
    '/reports/scope/financial': route => json(route, 200, financial([])),
  });
  await login(page);
  await expect(page.getByRole('heading', {name: 'No cycles in this scope'})).toBeVisible();
  await expect(page.getByText('Inducted shipments')).toHaveCount(0);
});

test('one empty report cannot hide the other report failing', async ({page}) => {
  await install(page, 'OWNER', [], {
    '/reports/scope/operational': route => json(route, 200, {...operational([]), exceptions: []}),
    '/reports/scope/financial': route => json(route, 500, {error: 'payroll ledger down'}),
  });
  await login(page);
  await expect(page.getByRole('alert').filter({hasText: 'payroll ledger down'})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'No cycles in this scope'})).toHaveCount(0);
  await expect(page.getByText('Total wages spent · EGP')).toHaveCount(0);
});

test('a new scope never shows the previous scope totals while loading', async ({page}) => {
  await install(page, 'OWNER', [], {
    '/reports/scope/operational': async (route, params) => {
      if (!params.get('cycleIds')) await new Promise(r => setTimeout(r, 1200));
      return json(route, 200, operational(idsFor(params))).catch(() => {});
    },
  });
  await login(page);
  const inducted = page.locator('.metric', {hasText: 'Inducted shipments'}).locator('strong');
  await expect(inducted).toHaveText('141');
  await open(page, 'Stations'); await filters(page).getByRole('checkbox', {name: 'All stations'}).check();
  await open(page, 'Cycles'); await filters(page).getByRole('checkbox', {name: 'All cycles in selected stations'}).check();
  await apply(page).click();
  await expect(page.getByRole('status').filter({hasText: 'Loading operational report'})).toBeVisible();
  await expect(inducted).toHaveCount(0);
  await expect(inducted).toHaveText('564');
});

test('a failed refresh of the same scope keeps its last figures with a stale warning', async ({page}) => {
  const api = await install(page, 'OWNER'); await login(page);
  const inducted = page.locator('.metric', {hasText: 'Inducted shipments'}).locator('strong');
  await expect(inducted).toHaveText('141');
  api.over['/reports/scope/operational'] = route => json(route, 503, {error: 'temporarily unavailable'});
  await page.getByRole('button', {name: 'Refresh workspace'}).click();
  await expect(page.getByRole('alert').filter({hasText: 'Operational report could not be refreshed.'})).toContainText('temporarily unavailable');
  await expect(inducted).toHaveText('141');
});

for (const [name, summary, heading, gap] of [
  ['regular met but rescue short', {requiredRegularDrivers: 2, regularDriverShiftsAssigned: 2, requiredRescueDrivers: 1, rescueDriverShiftsAssigned: 0}, 'A little more cover.', '1 more rescue driver shift needed.'],
  ['regular and rescue met', {requiredRegularDrivers: 2, regularDriverShiftsAssigned: 2, requiredRescueDrivers: 1, rescueDriverShiftsAssigned: 1}, 'Ready for the road.', null],
]) {
  test(`staffing headline: ${name}`, async ({page}) => {
    await install(page, 'OWNER', [], {'/reports/scope/operational': (route, params) => { const body = operational(idsFor(params)); return json(route, 200, {...body, summary: {...body.summary, ...summary}}); }});
    await login(page);
    await expect(page.getByRole('heading', {name: heading})).toBeVisible();
    if (gap) await expect(page.getByText(gap)).toBeVisible(); else await expect(page.locator('.staffing-gap')).toHaveCount(0);
  });
}

test('cycle drilldown opens one working cycle on Routes', async ({page}) => {
  await install(page, 'OWNER'); await login(page);
  await open(page, 'Stations'); await filters(page).getByRole('checkbox', {name: 'All stations'}).check();
  await open(page, 'Cycles'); await filters(page).getByRole('checkbox', {name: 'All cycles in selected stations'}).check();
  await apply(page).click();
  await page.getByRole('button', {name: 'Open routes for DAI3 Sunday'}).click();
  await expect(page.getByRole('navigation', {name: 'Main navigation'}).getByRole('button', {name: 'Routes & staffing'})).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Working cycle')).toHaveValue('c-dai3-13');
  await expect(page.getByRole('form', {name: 'Overview filters'})).toHaveCount(0);
});

for (const [grant, expected] of [
  ['OPERATIONS_READ', ['operational']],
  ['FINANCIAL_READ', ['financial']],
  ['PAYROLL_READ', []],
]) {
  test(`${grant}-only viewer fetches only granted scope reports`, async ({page}) => {
    const errors = watch(page); const api = await install(page, 'VIEWER', [grant]); await login(page, 'VIEWER');
    await expect(page.getByRole('heading', {name: 'Read what you need. Keep decisions clear.'})).toBeVisible();
    if (expected.length) await expect.poll(() => api.scope.length).toBe(1);
    await page.waitForTimeout(300);
    expect(api.scope.map(s => s.split('?')[0])).toEqual(expected);
    if (grant === 'FINANCIAL_READ') {
      await expect(page.getByText('Total wages spent · EGP')).toBeVisible();
      expect(api.calls.filter(c => /operational|staffing|station|routes|shipments|assignments|drivers/.test(c))).toEqual([]);
    }
    if (grant === 'PAYROLL_READ') await expect(page.getByRole('form', {name: 'Overview filters'})).toHaveCount(0);
    if (grant === 'OPERATIONS_READ') { await expect(page.getByText('Total wages spent · EGP')).toHaveCount(0); expect(api.calls.some(c => c.includes('financial') || c.includes('/payroll'))).toBe(false); }
    expect(errors).toEqual([]);
  });
}

test('filters stay inside a mobile viewport', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await install(page, 'OWNER'); await login(page);
  await expect(page.getByRole('heading', {name: 'Delivery momentum'})).toBeVisible();
  await open(page, 'Cycles');
  await expect(filters(page).getByRole('checkbox', {name: 'All cycles in selected stations'})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path: join(SHOTS, 'overview-mobile.png'), fullPage: true});
});
