import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
let server, d;

before(async () => {
  server = await createServer({ root, configFile: false, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false } });
  d = await server.ssrLoadModule('/src/DriverWorkspace.jsx');
});
after(() => server?.close());

const ids = n => Array.from({ length: n }, (_, i) => `SHP-${String(i).padStart(4, '0')}`);
const delivered = list => Object.fromEntries(list.map(id => [id, { outcome: 'DELIVERED' }]));

describe('buildResultsBody', () => {
  it('accepts exactly 500 shipments and rejects 501 or none', () => {
    assert.equal(d.MAX_BATCH, 500);
    const five = ids(500);
    const ok = d.buildResultsBody(delivered(five), new Set(five), 'evt-1');
    assert.equal(ok.errors, undefined);
    assert.equal(ok.body.results.length, 500);
    assert.equal(ok.body.sourceEventId, 'evt-1');
    const over = ids(501);
    assert.deepEqual(d.buildResultsBody(delivered(over), new Set(over), 'evt-2').errors, ['A batch can hold at most 500 shipments.']);
    assert.deepEqual(d.buildResultsBody({}, new Set(), 'evt-3').errors, ['Select at least one shipment.']);
  });

  it('requires an outcome and a non-blank reason for returned or unresolved', () => {
    const rows = { A: {}, B: { outcome: 'RETURNED', reason: '   ' }, C: { outcome: 'UNRESOLVED' }, D: { outcome: 'BOGUS', reason: 'x' } };
    const { errors, body } = d.buildResultsBody(rows, ['A', 'B', 'C', 'D'], 'evt');
    assert.equal(body, undefined);
    assert.equal(errors.length, 4);
    for (const [i, id] of ['A', 'B', 'C', 'D'].entries()) assert.match(errors[i], new RegExp(`^${id}: `));
    assert.match(errors[0], /choose an outcome/);
    assert.match(errors[1], /reason is required/);
    assert.match(errors[2], /reason is required/);
    assert.match(errors[3], /choose an outcome/);
  });

  it('trims reasons, omits empty ones, sorts by shipment and caps reasons at 1000 chars', () => {
    const rows = { Z: { outcome: 'RETURNED', reason: '  Customer refused  ' }, A: { outcome: 'DELIVERED', reason: '  ' } };
    assert.deepEqual(d.buildResultsBody(rows, new Set(['Z', 'A']), 'evt').body, {
      results: [{ shipmentId: 'A', outcome: 'DELIVERED' }, { shipmentId: 'Z', outcome: 'RETURNED', reason: 'Customer refused' }],
      sourceEventId: 'evt',
    });
    assert.equal(d.buildResultsBody({ A: { outcome: 'UNRESOLVED', reason: 'x'.repeat(1000) } }, ['A'], 'e').errors, undefined);
    assert.deepEqual(d.buildResultsBody({ A: { outcome: 'UNRESOLVED', reason: 'x'.repeat(1001) } }, ['A'], 'e').errors, ['A: reason is longer than 1000 characters.']);
  });
});

describe('earnings money', () => {
  it('sums in exact cents', () => {
    assert.equal(d.sumMoney(['0.10', '0.20']), '0.30');
    assert.equal(d.sumMoney(Array(10).fill('0.10')), '1.00');
    assert.equal(d.sumMoney(['9007199254740991.99', '0.01']), '9007199254740992.00');
    assert.equal(d.sumMoney([null, undefined]), '0.00');
    assert.equal(d.sumMoney(['1.005']), null);
    assert.equal(d.sumMoney(['abc']), null);
  });

  it('totals daily rows with adjustments', () => {
    const daily = [
      { totalAmount: '280.00', adjustmentAmount: '-15.50', netAmount: '264.50', deliveredShipments: 2 },
      { totalAmount: '0.10', adjustmentAmount: '0.20', netAmount: '0.30', deliveredShipments: '3' },
    ];
    assert.deepEqual(d.earningsTotals({ daily }), { base: '280.10', adjustments: '-15.30', net: '264.80', records: 2, delivered: 5 });
    assert.deepEqual(d.earningsTotals(undefined), { base: '0.00', adjustments: '0.00', net: '0.00', records: 0, delivered: 0 });
  });
});

describe('Cairo date filters', () => {
  it('bounds whole Cairo days in winter and summer time', () => {
    assert.equal(d.cairoBound('2026-12-20'), '2026-12-20T00:00:00.000+02:00');
    assert.equal(d.cairoBound('2026-12-20', true), '2026-12-20T23:59:59.999+02:00');
    assert.equal(d.cairoBound('2026-07-15'), '2026-07-15T00:00:00.000+03:00');
    assert.equal(Date.parse(d.cairoBound('2026-07-15', true)) - Date.parse(d.cairoBound('2026-07-15')), 86_399_999);
    for (const bad of ['', undefined, '2026-7-15', '15/07/2026']) assert.equal(d.cairoBound(bad), '');
  });

  it('builds an encoded earnings query and drops invalid dates', () => {
    assert.equal(d.earningsQuery({}), '/driver/earnings');
    assert.equal(d.earningsQuery({ from: 'nope', to: '' }), '/driver/earnings');
    const q = d.earningsQuery({ from: '2026-12-01', to: '2026-12-20' });
    assert.equal(q, '/driver/earnings?from=2026-12-01T00%3A00%3A00.000%2B02%3A00&to=2026-12-20T23%3A59%3A59.999%2B02%3A00');
    const params = new URL(q, 'http://x').searchParams;
    assert.equal(params.get('from'), '2026-12-01T00:00:00.000+02:00');
    assert.equal(d.earningsQuery({ to: '2026-12-20' }), '/driver/earnings?to=2026-12-20T23%3A59%3A59.999%2B02%3A00');
  });
});

describe('remaining shipments', () => {
  const assignment = { assignedShipmentIds: ['S1', 'S2', 'S3', 'S4'], results: [{ shipment: { shipmentId: 'S1' } }, { shipmentId: 'S2' }, {}] };

  it('excludes results from the API and results confirmed this session', () => {
    const known = d.reportedIds(assignment, ['S3']);
    assert.deepEqual([...known].sort(), ['S1', 'S2', 'S3']);
    assert.deepEqual(d.remainingShipments(assignment, known), ['S4']);
    assert.deepEqual(d.remainingShipments(assignment, d.reportedIds({ deliveryResults: [{ shipmentId: 'S4' }] })), ['S1', 'S2', 'S3']);
  });

  it('is empty once returned or when nothing is assigned', () => {
    assert.deepEqual(d.remainingShipments({ ...assignment, returnedAt: '2026-12-20T10:00:00Z' }, new Set()), []);
    assert.deepEqual(d.remainingShipments(undefined, new Set()), []);
    assert.deepEqual([...d.reportedIds(undefined)], []);
  });

  it('only open claim-mode assignments can report', () => {
    const open = { claimMode: true, returnedAt: null, cycle: { status: 'OPEN' } };
    assert.equal(d.canReport(open), true);
    assert.equal(d.canReport({ ...open, claimMode: false }), false);
    assert.equal(d.canReport({ ...open, returnedAt: '2026-12-20T10:00:00Z' }), false);
    assert.equal(d.canReport({ ...open, cycle: { status: 'CLOSED' } }), false);
    assert.equal(d.canReport(null), false);
  });
});
