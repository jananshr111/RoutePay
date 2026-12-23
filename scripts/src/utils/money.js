// Parse base-10 money without binary floating-point arithmetic.
function toCents(amount) {
  const value = String(amount);
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) throw { status: 400, message: 'Money must be a decimal with at most two fractional digits' };
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return negative ? -cents : cents;
}
function fromCents(cents) {
  cents = BigInt(cents);
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}
function multiply(amount, factor) {
  if (!Number.isSafeInteger(factor) || factor < 0) throw { status: 400, message: 'Money multiplier must be a non-negative integer' };
  return fromCents(toCents(amount) * BigInt(factor));
}
function add(...amounts) { return fromCents(amounts.reduce((sum, amount) => sum + toCents(amount), 0n)); }
module.exports = { toCents, fromCents, multiply, add };
