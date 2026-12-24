import {test} from 'node:test';
import assert from 'node:assert/strict';
import {UNASSIGNED, stationOf, periodRange, addDays, stationOptions, cycleOptions, selectedCycles, setStations, validateScope, scopeQuery, allScope, cycleScope, defaultScope, pruneScope, sameScope, checkOperational, checkFinancial, mergeCycleRows, cairoDate} from '../src/scope.js';

const cycles = [
  {id: 'c1', name: 'DAI4 Sat', date: '2026-12-13T08:00:00.000Z', stationCode: 'DAI4'},
  {id: 'c2', name: 'DAI4 Fri', date: '2026-12-19T08:00:00.000Z', stationCode: ' dai4 '},
  {id: 'c3', name: 'DAI3 Sat', date: '2026-12-13T08:00:00.000Z', stationCode: 'DAI3'},
  {id: 'c4', name: 'DAI4 legacy review', date: '2026-11-28T00:00:00.000Z'},
  {id: 'c,5', name: 'Odd id', date: '2026-12-01T00:00:00.000Z', stationCode: ''},
];
const scope = (stations, ids, period = {type: 'all', date: ''}) => ({stations: stations === 'all' ? {all: true, codes: []} : {all: false, codes: stations}, cycles: ids === 'all' ? {all: true, ids: []} : {all: false, ids}, period});

test('station comes only from explicit stationCode, never from the cycle name', () => {
  assert.equal(stationOf(cycles[0]), 'DAI4');
  assert.equal(stationOf(cycles[1]), 'DAI4');
  assert.equal(stationOf(cycles[3]), UNASSIGNED);
  assert.equal(stationOf(cycles[4]), UNASSIGNED);
  assert.equal(stationOf({name: 'DAI9 cycle', stationCode: null}), UNASSIGNED);
  assert.deepEqual(stationOptions(cycles), [{code: 'DAI3', count: 1}, {code: 'DAI4', count: 2}, {code: UNASSIGNED, count: 2}]);
});

test('period ranges are inclusive calendar days', () => {
  assert.deepEqual(periodRange({type: 'all'}), {from: null, to: null});
  assert.deepEqual(periodRange({type: 'daily', date: '2026-12-13'}), {from: '2026-12-13', to: '2026-12-13'});
  assert.deepEqual(periodRange({type: 'weekly', date: '2026-12-13'}), {from: '2026-12-13', to: '2026-12-19'});
  assert.deepEqual(periodRange({type: 'weekly', date: '2026-12-29'}), {from: '2026-12-29', to: '2027-01-04'});
  assert.deepEqual(periodRange({type: 'monthly', date: '2026-02'}), {from: '2026-02-01', to: '2026-02-28'});
  assert.deepEqual(periodRange({type: 'monthly', date: '2028-02-17'}), {from: '2028-02-01', to: '2028-02-29'});
  assert.deepEqual(periodRange({type: 'monthly', date: '2026-12'}), {from: '2026-12-01', to: '2026-12-31'});
  assert.equal(periodRange({type: 'weekly', date: ''}), null);
  assert.equal(periodRange({type: 'daily', date: '2026-02-30'}), null);
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('Cairo dates use the Africa/Cairo calendar day', () => {
  assert.equal(cairoDate('2026-12-12T22:30:00.000Z'), '2026-12-13');
  assert.equal(cairoDate('2026-12-12T21:30:00.000Z'), '2026-12-12');
  assert.equal(cairoDate('nope'), '');
});

test('cycles cascade from stations and narrowing stations drops hidden cycles', () => {
  assert.deepEqual(cycleOptions(scope(['DAI4'], 'all'), cycles).map(c => c.id), ['c2', 'c1']);
  const narrowed = setStations(scope('all', ['c1', 'c3']), {all: false, codes: ['DAI3']}, cycles);
  assert.deepEqual(narrowed.cycles, {all: false, ids: ['c3']});
  assert.deepEqual(selectedCycles(narrowed, cycles).map(c => c.id), ['c3']);
  const all = setStations(scope('all', 'all'), {all: false, codes: ['DAI3']}, cycles);
  assert.deepEqual(all.cycles, {all: true, ids: []});
});

test('zero selected stations or cycles never silently means all', () => {
  assert.match(validateScope(scope([], 'all'), cycles), /at least one station/);
  assert.equal(scopeQuery(scope([], 'all'), cycles), null);
  assert.match(validateScope(scope(['DAI4'], []), cycles), /at least one cycle/);
  assert.equal(scopeQuery(scope(['DAI4'], ['c3']), cycles), null);
  assert.match(validateScope(scope('all', 'all', {type: 'weekly', date: ''}), cycles), /valid start date/);
  assert.match(validateScope(scope('all', 'all', {type: 'monthly', date: 'x'}), cycles), /valid month/);
});

test('query sends comma lists only for narrowed selections and omits dates for all dates', () => {
  assert.equal(scopeQuery(allScope(), cycles), '');
  assert.equal(scopeQuery(scope(['DAI4', 'DAI3'], 'all'), cycles), 'stationCodes=DAI3,DAI4');
  assert.equal(scopeQuery(scope(['DAI4', UNASSIGNED], ['c1', 'c,5'], {type: 'weekly', date: '2026-12-13'}), cycles),
    'stationCodes=DAI4,UNASSIGNED&cycleIds=c1,c%2C5&from=2026-12-13&to=2026-12-19');
  assert.equal(scopeQuery(scope('all', ['c3'], {type: 'monthly', date: '2026-12'}), cycles), 'cycleIds=c3&from=2026-12-01&to=2026-12-31');
});

test('defaults: real workspace opens on its working cycle, demo on the latest week', () => {
  assert.deepEqual(defaultScope(cycles, {workingCycleId: 'c4'}), scope([UNASSIGNED], ['c4']));
  assert.deepEqual(defaultScope(cycles, {workingCycleId: 'missing'}), allScope());
  assert.deepEqual(defaultScope(cycles, {demo: true}), allScope({type: 'weekly', date: '2026-12-01'}));
  const demoCycles = ['2026-11-28T00:00:00Z', '2026-12-13T06:00:00Z', '2026-12-19T06:00:00Z', '2026-12-20T06:00:00Z'].map((d, i) => ({id: `d${i}`, date: d}));
  assert.deepEqual(defaultScope(demoCycles, {demo: true}), allScope({type: 'weekly', date: '2026-12-13'}));
  assert.deepEqual(defaultScope([], {demo: true}), allScope());
  assert.deepEqual(cycleScope(cycles[2]), scope(['DAI3'], ['c3']));
});

test('prune removes deleted cycles and stations; sameScope ignores order', () => {
  const pruned = pruneScope(scope(['DAI4', 'GONE'], ['c1', 'gone']), cycles);
  assert.deepEqual(pruned.stations.codes, ['DAI4']);
  assert.deepEqual(pruned.cycles.ids, ['c1']);
  assert.ok(sameScope(scope(['A', 'B'], ['1', '2']), scope(['B', 'A'], ['2', '1'])));
  assert.ok(!sameScope(scope('all', 'all'), scope('all', 'all', {type: 'daily', date: '2026-12-13'})));
});

const opSummary = {inductedShipments: 140, routeCount: 2, cycleCount: 2, stationCount: 1, requiredRegularDrivers: 2, requiredRescueDrivers: 1, regularDriverShiftsAssigned: 2,
  rescueDriverShiftsAssigned: 0, distinctRegularDrivers: 1, distinctRescueDrivers: 0, completedAssignments: 1, deliverySuccessRate: 0.5, shipments: {DELIVERED: 70, INDUCTED: 70}};
const finSummary = {totalWagesSpent: '1700.00', regularRouteWages: '1600.00', rescueWages: '0.00', shipmentFees: '112.00', adjustmentAmount: '-12.00', recordCount: 2};

test('malformed reports are errors rather than zeros', () => {
  assert.deepEqual(checkOperational({summary: opSummary, cycles: [], exceptions: {items: [{id: 'e'}]}}).exceptions, [{id: 'e'}]);
  assert.throws(() => checkOperational({summary: {...opSummary, inductedShipments: undefined}, cycles: []}), /incomplete/);
  assert.throws(() => checkOperational({summary: opSummary}), /incomplete/);
  assert.throws(() => checkOperational({summary: {...opSummary, deliverySuccessRate: 50}, cycles: []}), /delivery rate/);
  assert.equal(checkFinancial({summary: finSummary, cycles: []}).summary.totalWagesSpent, '1700.00');
  assert.throws(() => checkFinancial({summary: {...finSummary, rescueWages: 'abc'}, cycles: []}), /incomplete/);
  assert.throws(() => checkFinancial(null), /incomplete/);
});

test('cycle rows merge operational and financial data by cycleId', () => {
  const rows = mergeCycleRows({cycles: [{cycleId: 'c1', stationCode: 'DAI4', name: 'DAI4 Sat', date: '2026-12-13', inductedShipments: 70}]},
    {cycles: [{cycleId: 'c1', stationCode: 'DAI4', name: 'DAI4 Sat', date: '2026-12-13', totalWagesSpent: '800.00'}, {cycleId: 'c3', date: '2026-12-14', totalWagesSpent: '1.00'}]}, cycles);
  assert.deepEqual(rows.map(r => [r.id, r.stationCode, r.name, r.operational?.inductedShipments ?? null, r.financial.totalWagesSpent]),
    [['c3', 'DAI3', 'DAI3 Sat', null, '1.00'], ['c1', 'DAI4', 'DAI4 Sat', 70, '800.00']]);
});
