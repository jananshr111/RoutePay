const assert = require('node:assert/strict');
const money = require('../src/utils/money');

test('toCents returns exact BigInt cents for strings, numbers and Decimal-like values', () => {
  assert.equal(money.toCents('850.00'), 85000n);
  assert.equal(money.toCents('850'), 85000n);
  assert.equal(money.toCents('0.1'), 10n);
  assert.equal(money.toCents('-10.00'), -1000n);
  assert.equal(money.toCents(250), 25000n);
  assert.equal(money.toCents(0.1), 10n);
  assert.equal(money.toCents({ toString: () => '10000.00' }), 1000000n);
  assert.equal(typeof money.toCents('1.00'), 'bigint');
});

test('toCents rejects more than two fractional digits and malformed input', () => {
  assert.throws(() => money.toCents('1.234'));
  assert.throws(() => money.toCents(0.1 + 0.2));
  assert.throws(() => money.toCents('1e3'));
  assert.throws(() => money.toCents('abc'));
  assert.throws(() => money.toCents(''));
  assert.throws(() => money.toCents(Number.NaN));
  assert.throws(() => money.toCents(Number.POSITIVE_INFINITY));
});

test('fromCents formats BigInt cents as a fixed two-decimal string', () => {
  assert.equal(money.fromCents(85000n), '850.00');
  assert.equal(money.fromCents(5n), '0.05');
  assert.equal(money.fromCents(-1000n), '-10.00');
  assert.equal(money.fromCents(-5n), '-0.05');
  assert.equal(money.fromCents(0n), '0.00');
});

test('add is exact where binary floats drift', () => {
  assert.equal(money.add('0.10', '0.20'), '0.30');
  assert.equal(money.add('250.00', '600.00', '-10.00'), '840.00');
  assert.equal(money.add(), '0.00');
});

test('multiply uses an integer count and stays exact', () => {
  assert.equal(money.multiply('10.00', 60), '600.00');
  assert.equal(money.multiply('0.10', 3), '0.30');
  assert.equal(money.multiply('250.00', 0), '0.00');
  assert.throws(() => money.multiply('10.00', 1.5));
});

test('driver payroll example: 250 fixed + 60 delivered x 10 = 850.00', () => {
  assert.equal(money.add('250.00', money.multiply('10.00', 60)), '850.00');
});

test('values beyond Number.MAX_SAFE_INTEGER cents remain exact', () => {
  const big = '99999999999999.99';
  assert.equal(money.toCents(big), 9999999999999999n);
  assert.equal(money.fromCents(money.toCents(big)), big);
  assert.equal(money.add(big, '0.01'), '100000000000000.00');
});
