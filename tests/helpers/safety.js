const assert = require('node:assert/strict');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

// API suites must only ever reach the disposable PGlite started by
// scripts/test-local.js; refuse anything else before the app is loaded.
function assertSafeEnvironment() {
  assert.equal(process.env.ROUTEPAY_TEST_DATABASE, '1', 'ROUTEPAY_TEST_DATABASE=1 is required (set by the local test runner)');
  const url = process.env.DATABASE_URL;
  assert.ok(url, 'DATABASE_URL must point at a fresh, isolated local test database');
  const { hostname } = new URL(url);
  assert.ok(LOCAL_HOSTS.has(hostname), `Refusing to run integration tests against non-local host "${hostname}"`);
  assert.equal(process.env.DIRECT_URL, undefined, 'DIRECT_URL must not be set for test runs');
  assert.ok((process.env.JWT_SECRET || '').length >= 32, 'JWT_SECRET must be set and at least 32 characters');
}

module.exports = { assertSafeEnvironment };
