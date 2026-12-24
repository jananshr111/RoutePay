const { toCents, fromCents } = require('./money');
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function text(value, name, options = 200) {
  const max = typeof options === 'object' ? options.max ?? 200 : options;
  if (options.optional && (value === null || value === undefined)) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, `${name} must be a non-empty string of at most ${max} characters`);
  return value.trim();
}
function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) fail(400, `${name} must be an object`);
  return value;
}
function integer(value, name, min = 0, max = 2147483647) {
  if (typeof min === 'object') { max = min.max ?? max; min = min.min ?? 0; }
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, `${name} must be an integer between ${min} and ${max}`);
  return value;
}
function timestamp(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) fail(400, `${name} must be an ISO timestamp with explicit timezone`);
  const { DateTime } = require('luxon');
  const parsed = DateTime.fromISO(value, { setZone: true });
  if (!parsed.isValid) fail(400, `${name} is invalid`);
  return parsed.toJSDate();
}
function money(value, name, allowNegative = false, precision = 12) {
  if (value === undefined || value === null || !['string', 'number'].includes(typeof value)) fail(400, `${name} is required`);
  let cents; try { cents = toCents(value); } catch { fail(400, `${name} must have at most two decimal places`); }
  if ((!allowNegative && cents < 0n) || cents >= 10n ** BigInt(precision) || cents <= -(10n ** BigInt(precision))) fail(400, `${name} is outside its allowed decimal range`);
  return fromCents(cents);
}
function page(query) {
  const p = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  integer(p, 'page', 1, 1000000); integer(limit, 'limit', 1, 200);
  return { page: p, limit, skip: (p - 1) * limit };
}
module.exports = { fail, text, object, integer, timestamp, money, page };
