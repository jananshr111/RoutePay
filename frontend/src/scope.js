export const UNASSIGNED = 'UNASSIGNED';
export const ZONE = 'Africa/Cairo';
export const PERIODS = Object.freeze([
  ['all', 'All dates'],
  ['daily', 'Daily'],
  ['weekly', 'Weekly · 7 days'],
  ['monthly', 'Monthly'],
]);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const cairoDay = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

export function stationOf(cycle) {
  const code = typeof cycle?.stationCode === 'string' ? cycle.stationCode.trim().toUpperCase() : '';
  return code || UNASSIGNED;
}

export function cairoDate(value) {
  if (value === null || value === undefined || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? '' : cairoDay.format(d);
}

function parseDay(text) {
  if (!DAY.test(text || '')) return null;
  const [y, m, d] = text.split('-').map(Number);
  const value = new Date(Date.UTC(y, m - 1, d));
  return value.getUTCFullYear() === y && value.getUTCMonth() === m - 1 && value.getUTCDate() === d ? value : null;
}
const formatDay = d => d.toISOString().slice(0, 10);

export function isValidDay(text) {
  return parseDay(text) !== null;
}

export function addDays(text, days) {
  const d = parseDay(text);
  if (!d) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return formatDay(d);
}

// Calendar dates are Africa/Cairo days; the server applies the zone to its boundaries.
export function periodRange(period) {
  const type = period?.type || 'all';
  if (type === 'all') return { from: null, to: null };
  const value = String(period?.date || '');
  if (type === 'monthly') {
    const month = MONTH.test(value) ? value : value.slice(0, 7);
    const first = parseDay(`${month}-01`);
    if (!first) return null;
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    return { from: formatDay(first), to: formatDay(last) };
  }
  if (!parseDay(value)) return null;
  if (type === 'daily') return { from: value, to: value };
  if (type === 'weekly') return { from: value, to: addDays(value, 6) };
  return null;
}

export function stationOptions(cycles) {
  const counts = new Map();
  for (const cycle of cycles || []) counts.set(stationOf(cycle), (counts.get(stationOf(cycle)) || 0) + 1);
  return [...counts].map(([code, count]) => ({ code, count }))
    .sort((a, b) => (a.code === UNASSIGNED) - (b.code === UNASSIGNED) || a.code.localeCompare(b.code));
}

export function selectedStations(scope, cycles) {
  const codes = stationOptions(cycles).map(s => s.code);
  return scope.stations.all ? codes : codes.filter(code => scope.stations.codes.includes(code));
}

export function cycleOptions(scope, cycles) {
  const stations = new Set(selectedStations(scope, cycles));
  return (cycles || []).filter(c => stations.has(stationOf(c)))
    .sort((a, b) => stationOf(a).localeCompare(stationOf(b)) || String(b.date).localeCompare(String(a.date)) || String(a.name).localeCompare(String(b.name)));
}

export function selectedCycles(scope, cycles) {
  const options = cycleOptions(scope, cycles);
  return scope.cycles.all ? options : options.filter(c => scope.cycles.ids.includes(c.id));
}

// Narrowing stations drops cycles that no longer belong to the selection, so
// a hidden cycle can never stay in the query.
export function setStations(scope, stations, cycles) {
  const next = { ...scope, stations };
  if (next.cycles.all) return next;
  const allowed = new Set(cycleOptions(next, cycles).map(c => c.id));
  return { ...next, cycles: { all: false, ids: next.cycles.ids.filter(id => allowed.has(id)) } };
}

export function toggle(list, value, on) {
  const rest = list.filter(item => item !== value);
  return on ? [...rest, value] : rest;
}

export function validateScope(scope, cycles) {
  if (!selectedStations(scope, cycles).length) return 'Select at least one station, or choose All stations.';
  if (!selectedCycles(scope, cycles).length) return 'Select at least one cycle, or choose All cycles.';
  const range = periodRange(scope.period);
  if (!range) return scope.period.type === 'monthly' ? 'Choose a valid month.' : 'Choose a valid start date.';
  return '';
}

const list = values => values.map(encodeURIComponent).join(',');

export function scopeQuery(scope, cycles) {
  if (validateScope(scope, cycles)) return null;
  const parts = [];
  if (!scope.stations.all) parts.push(`stationCodes=${list(selectedStations(scope, cycles))}`);
  if (!scope.cycles.all) parts.push(`cycleIds=${list(selectedCycles(scope, cycles).map(c => c.id))}`);
  const { from, to } = periodRange(scope.period);
  if (from) parts.push(`from=${from}`, `to=${to}`);
  return parts.join('&');
}

export function allScope(period = { type: 'all', date: '' }) {
  return { stations: { all: true, codes: [] }, cycles: { all: true, ids: [] }, period };
}

export function cycleScope(cycle, period = { type: 'all', date: '' }) {
  if (!cycle) return allScope(period);
  return { stations: { all: false, codes: [stationOf(cycle)] }, cycles: { all: false, ids: [cycle.id] }, period };
}

// Demo opens on a seven-day window from the first cycle of its latest month so the
// station/volume samples are visible; a real workspace opens on its working cycle.
export function defaultScope(cycles, { demo = false, workingCycleId = '' } = {}) {
  if (demo) {
    const days = (cycles || []).map(c => cairoDate(c.date)).filter(Boolean).sort();
    const month = days.at(-1)?.slice(0, 7);
    const start = days.find(d => d.startsWith(month));
    return allScope(start ? { type: 'weekly', date: start } : { type: 'all', date: '' });
  }
  return cycleScope((cycles || []).find(c => c.id === workingCycleId));
}

export function pruneScope(scope, cycles) {
  const codes = new Set(stationOptions(cycles).map(s => s.code));
  const ids = new Set((cycles || []).map(c => c.id));
  return {
    ...scope,
    stations: scope.stations.all ? scope.stations : { all: false, codes: scope.stations.codes.filter(c => codes.has(c)) },
    cycles: scope.cycles.all ? scope.cycles : { all: false, ids: scope.cycles.ids.filter(id => ids.has(id)) },
  };
}

export function sameScope(a, b) {
  return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
}
function normalized(s) {
  return {
    stations: s.stations.all ? 'all' : [...s.stations.codes].sort(),
    cycles: s.cycles.all ? 'all' : [...s.cycles.ids].sort(),
    period: s.period.type === 'all' ? 'all' : `${s.period.type}:${s.period.date}`,
  };
}

const COUNT_KEYS = ['inductedShipments', 'routeCount', 'cycleCount', 'stationCount', 'requiredRegularDrivers', 'requiredRescueDrivers',
  'regularDriverShiftsAssigned', 'rescueDriverShiftsAssigned', 'distinctRegularDrivers', 'distinctRescueDrivers', 'completedAssignments'];
const MONEY_KEYS = ['totalWagesSpent', 'regularRouteWages', 'rescueWages', 'shipmentFees', 'adjustmentAmount'];
const isCount = v => Number.isSafeInteger(v) && v >= 0;
const isAmount = v => (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) && /^-?\d+(\.\d{1,2})?$/.test(String(v).trim());

// A malformed report must surface as an error, never render as zero.
export function checkOperational(body) {
  const s = body?.summary;
  if (!s || COUNT_KEYS.some(k => !isCount(s[k])) || !s.shipments || typeof s.shipments !== 'object' || !Array.isArray(body.cycles)) {
    throw new Error('The operational report response is incomplete.');
  }
  const rate = s.deliverySuccessRate;
  if (rate !== null && !(typeof rate === 'number' && rate >= 0 && rate <= 1)) throw new Error('The operational report has an invalid delivery rate.');
  return { ...body, exceptions: Array.isArray(body.exceptions) ? body.exceptions : body.exceptions?.items || [] };
}

export function checkFinancial(body) {
  const s = body?.summary;
  if (!s || MONEY_KEYS.some(k => !isAmount(s[k])) || !isCount(s.recordCount) || !Array.isArray(body.cycles)) {
    throw new Error('The financial report response is incomplete.');
  }
  return body;
}

export function mergeCycleRows(operational, financial, cycles) {
  const rows = new Map();
  const known = new Map((cycles || []).map(c => [c.id, c]));
  for (const c of operational?.cycles || []) rows.set(c.cycleId, { ...c, operational: c });
  for (const c of financial?.cycles || []) rows.set(c.cycleId, { ...rows.get(c.cycleId), ...c, operational: rows.get(c.cycleId)?.operational, financial: c });
  return [...rows.values()].map(r => ({ ...r, id: r.cycleId, name: r.name || known.get(r.cycleId)?.name || r.cycleId, stationCode: r.stationCode || stationOf(known.get(r.cycleId)) }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.stationCode).localeCompare(String(b.stationCode)));
}
