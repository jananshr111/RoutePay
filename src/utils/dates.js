const { DateTime } = require('luxon');
const ZONE = 'Africa/Cairo';
function local(date) {
  const d = date instanceof Date ? DateTime.fromJSDate(date, { zone: ZONE }) : DateTime.fromISO(String(date), { zone: ZONE });
  if (!d.isValid) throw { status: 400, message: 'Invalid date' };
  return d;
}
function dayBounds(date) { const d = local(date).startOf('day'); return { start: d.toJSDate(), end: d.endOf('day').toJSDate() }; }
function weekBounds(date) { const d = local(date).startOf('week'); return { start: d.toJSDate(), end: d.endOf('week').toJSDate() }; }
module.exports = { dayBounds, weekBounds, ZONE };
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
function cairoDateKey(date) { return DateTime.fromJSDate(new Date(date), { zone: ZONE }).toISODate(); }
// Inclusive Cairo calendar days as a half-open instant window [start, end).
function cairoDayWindow(from, to) {
  return {
    start: from ? DateTime.fromISO(from, { zone: ZONE }).startOf('day').toJSDate() : null,
    end: to ? DateTime.fromISO(to, { zone: ZONE }).plus({ days: 1 }).startOf('day').toJSDate() : null,
  };
}
function isCalendarDay(value) {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false;
  const d = DateTime.fromISO(value, { zone: ZONE });
  return d.isValid && d.toISODate() === value;
}
module.exports.cairoDateKey = cairoDateKey;
module.exports.cairoDayWindow = cairoDayWindow;
module.exports.isCalendarDay = isCalendarDay;
