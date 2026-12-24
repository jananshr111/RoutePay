const EMPTY = '—';
const ZONE = 'Africa/Cairo';
const MONEY_PATTERN = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

export function isMoney(value) {
  return (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) && MONEY_PATTERN.test(String(value).trim());
}

export function toCents(value) {
  const match = MONEY_PATTERN.exec(String(value ?? '').trim());
  if (!match) throw new TypeError(`Invalid money value: ${value}`);
  const [, sign, whole, fraction = ''] = match;
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return sign && cents !== 0n ? -cents : cents;
}

export function fromCents(cents) {
  const value = BigInt(cents);
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

export function addMoney(...amounts) {
  return fromCents(amounts.reduce((sum, amount) => sum + toCents(amount), 0n));
}

export function subtractMoney(a, b) {
  return fromCents(toCents(a) - toCents(b));
}

export function multiplyMoney(amount, factor) {
  if (!Number.isSafeInteger(factor)) throw new TypeError('Money can only be multiplied by an integer');
  return fromCents(toCents(amount) * BigInt(factor));
}

export function compareMoney(a, b) {
  const diff = toCents(a) - toCents(b);
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
}

function group(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function money(value) {
  if (value === null || value === undefined || value === '' || !isMoney(value)) return EMPTY;
  const canonical = fromCents(toCents(value));
  const negative = canonical.startsWith('-');
  const [whole, fraction] = canonical.replace('-', '').split('.');
  return `${negative ? '-' : ''}${group(whole)}.${fraction}`;
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function number(n) {
  if (n === null || n === undefined || n === '') return EMPTY;
  const value = typeof n === 'bigint' ? n : Number(n);
  if (typeof value === 'number' && !Number.isFinite(value)) return EMPTY;
  return numberFormat.format(value);
}

export function percent(ratio, digits = 1) {
  if (ratio === null || ratio === undefined || ratio === '' || !Number.isFinite(Number(ratio))) return EMPTY;
  return `${(Number(ratio) * 100).toFixed(digits)}%`;
}

export function label(value) {
  if (value === null || value === undefined || value === '') return EMPTY;
  const words = String(value).replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, day: '2-digit', month: 'short', year: 'numeric' });
const dateTimeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function date(value) {
  const d = toDate(value);
  return d ? dateFormat.format(d) : EMPTY;
}

export function dateTime(value) {
  const d = toDate(value);
  return d ? dateTimeFormat.format(d) : EMPTY;
}

export function initials(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const letters = parts.length === 1 ? [parts[0]] : [parts[0], parts[parts.length - 1]];
  return letters.map((p) => [...p][0].toUpperCase()).join('');
}

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Spreadsheet apps execute cells starting with these characters as formulas;
  // plain numbers (including negative money) stay numeric.
  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function normalizeColumns(rows, columns) {
  if (columns && columns.length) return columns.map((c) => (typeof c === 'string' ? { key: c, label: c } : { key: c.key, label: c.label ?? c.key }));
  const keys = [];
  for (const row of rows) for (const key of Object.keys(row ?? {})) if (!keys.includes(key)) keys.push(key);
  return keys.map((key) => ({ key, label: key }));
}

export function toCsv(rows, columns) {
  const list = Array.isArray(rows) ? rows : [];
  const cols = normalizeColumns(list, columns);
  const lines = [cols.map((c) => csvCell(c.label)).join(',')];
  for (const row of list) {
    lines.push(cols.map((c) => csvCell(typeof c.key === 'function' ? c.key(row) : row?.[c.key])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function exportCsv(filename, rows, columns) {
  if (typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    throw new Error('exportCsv is only available in a browser');
  }
  const safeName = String(filename || 'export').replace(/[^\w.-]+/g, '_').replace(/\.csv$/i, '') + '.csv';
  // BOM keeps Arabic driver names readable when Excel opens the file.
  const blob = new Blob(['\uFEFF', toCsv(rows, columns)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Some browsers start the download asynchronously; revoking too early cancels it.
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return safeName;
}
