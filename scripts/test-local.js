#!/usr/bin/env node
// Runs the Jest suites against EMBEDDED, IN-MEMORY PGlite databases. It never
// touches Neon or any cloud database:
//  - tests/api/** files each get their own fresh PGlite (all migrations
//    applied) served on an ephemeral 127.0.0.1 port, and their own Jest
//    process, so no suite can observe another suite's rows.
//  - every other test file runs in one Jest process with no database
//    variables at all (migration tests create private in-process PGlite).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TESTS_DIR = path.join(ROOT, 'tests');
const API_DIR = path.join(TESTS_DIR, 'api');
const MIGRATIONS_DIR = path.join(ROOT, 'prisma', 'migrations');
const JEST_BIN = require.resolve('jest/bin/jest', { paths: [ROOT] });
const HOST = '127.0.0.1';
const SUITE_TIMEOUT_MS = Number.parseInt(process.env.ROUTEPAY_SUITE_TIMEOUT_MS || '900000', 10);
const DB_ENV_KEYS = ['DATABASE_URL', 'DIRECT_URL', 'SHADOW_DATABASE_URL', 'ROUTEPAY_TEST_DATABASE', 'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSERVICE'];
const log = (msg) => console.log(`[test-local] ${msg}`);

if (process.versions.bun) {
  console.error('[test-local] Bun detected: Jest and Prisma need genuine Node.js (>=20). Re-run with a native node binary.');
  process.exit(1);
}

function migrationFiles() {
  return fs.readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((name) => ({ name, file: path.join(MIGRATIONS_DIR, name, 'migration.sql') }))
    .filter((m) => fs.existsSync(m.file));
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'helpers' ? [] : walk(full);
    return e.name.endsWith('.test.js') ? [full] : [];
  });
}

function testFiles() {
  const requested = process.argv.slice(2);
  const files = requested.length ? requested.map((f) => path.resolve(f)) : walk(TESTS_DIR).sort();
  for (const f of files) {
    if (!fs.existsSync(f)) throw new Error(`test file not found: ${f}`);
    if (!path.relative(TESTS_DIR, f) || path.relative(TESTS_DIR, f).startsWith('..')) throw new Error(`test file is outside tests/: ${f}`);
  }
  return files;
}

const isApiSuite = (file) => !path.relative(API_DIR, file).startsWith('..');

function baseEnv() {
  const env = { ...process.env, NODE_ENV: 'test' };
  for (const key of DB_ENV_KEYS) delete env[key];
  return env;
}

let activeChild = null;
function runJest(files, env, label, nodeFlags = []) {
  return new Promise((resolve, reject) => {
    const args = [...nodeFlags, JEST_BIN, '--config', path.join(ROOT, 'jest.config.js'), '--runInBand', '--ci', '--runTestsByPath', ...files];
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
    activeChild = child;
    const timer = setTimeout(() => {
      log(`${label}: exceeded ${SUITE_TIMEOUT_MS} ms, killing Jest`);
      child.kill();
    }, SUITE_TIMEOUT_MS);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      activeChild = null;
      resolve(code === null ? 1 : code);
    });
  });
}

async function withPrivateDatabase(label, fn) {
  const { PGlite } = require('@electric-sql/pglite');
  const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');
  let db;
  let server;
  try {
    db = await PGlite.create();
    for (const m of migrationFiles()) {
      try {
        await db.exec(fs.readFileSync(m.file, 'utf8'));
      } catch (err) {
        throw new Error(`migration ${m.name} failed: ${err.message}`);
      }
    }
    server = new PGLiteSocketServer({ db, host: HOST });
    // pglite-socket 0.0.6 maps port 0 to 5432 in its constructor; start()
    // reads this field, so set it afterwards to get an OS-assigned port.
    server.port = 0;
    await server.start();
    const address = server.server && server.server.address();
    if (!address || address.address !== HOST || !address.port) {
      throw new Error(`socket server is not bound to ${HOST} on an ephemeral port (${JSON.stringify(address)})`);
    }
    log(`${label}: private in-memory PGlite on ${HOST}:${address.port} (loopback only, NOT Neon)`);
    return await fn(`postgresql://postgres:postgres@${HOST}:${address.port}/postgres?sslmode=disable&pgbouncer=true&connection_limit=1`);
  } finally {
    if (server) await server.stop().catch((err) => log(`${label}: socket stop failed: ${err.message}`));
    if (db) await db.close().catch((err) => log(`${label}: db close failed: ${err.message}`));
  }
}

async function main() {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      if (activeChild) activeChild.kill();
      process.exit(130);
    });
  }

  const files = testFiles();
  const apiSuites = files.filter(isApiSuite);
  const localSuites = files.filter((f) => !isApiSuite(f));
  const results = [];
  log(`Node ${process.version} at ${process.execPath}; ${localSuites.length} database-free and ${apiSuites.length} API suite(s); applying ${migrationFiles().length} migration(s) per API suite`);

  if (localSuites.length) {
    // PGlite's CommonJS build loads its filesystem bundle with a dynamic import(),
    // which Jest's vm sandbox only allows with this flag. API suites never load
    // PGlite inside Jest (the runner hosts it), so they run without it.
    const code = await runJest(localSuites, baseEnv(), 'local suites', ['--experimental-vm-modules']);
    results.push({ label: localSuites.map((f) => path.relative(ROOT, f)).join(', '), code });
  }

  for (const file of apiSuites) {
    const label = path.relative(ROOT, file);
    let code;
    try {
      code = await withPrivateDatabase(label, (url) => runJest([file], {
        ...baseEnv(),
        ROUTEPAY_TEST_DATABASE: '1',
        DATABASE_URL: url,
        JWT_SECRET: crypto.randomBytes(48).toString('base64'),
      }, label));
    } catch (err) {
      console.error(`[test-local] ${label}: ${err.stack || err.message}`);
      code = 1;
    }
    results.push({ label, code });
  }

  for (const r of results) log(`${r.code === 0 ? 'PASS' : `FAIL (exit ${r.code})`}  ${r.label}`);
  const failed = results.filter((r) => r.code !== 0).length;
  log(failed ? `${failed} of ${results.length} run(s) failed` : 'all test runs passed');
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(`[test-local] ${err.stack || err.message}`);
  process.exit(1);
});
