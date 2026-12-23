'use strict';
// Boots an isolated live stack for UI tests: in-memory PGlite + pglite-socket,
// the real Express app, a Vite dev server proxying /api to it, and Edge via
// Playwright. Nothing here reads .env files or reaches a non-loopback host.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');

const FRONTEND = path.resolve(__dirname, '..', '..');
const BACKEND = path.resolve(FRONTEND, '..');
const HOST = '127.0.0.1';
const RESERVED_PORTS = new Set([3000, 4173, 5173, 5432]);
// Mirrors routepay/scripts/test-local.js: nothing inherited may point Prisma or libpq elsewhere.
const DB_ENV_KEYS = ['DATABASE_URL', 'DIRECT_URL', 'SHADOW_DATABASE_URL', 'ROUTEPAY_TEST_DATABASE', 'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSERVICE'];
const EXPECTED_ROLES = ['DRIVER', 'OPERATIONS', 'OWNER', 'VIEWER'];
const EDGE_CANDIDATES = [
  process.env.ROUTEPAY_LIVE_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

const backendRequire = (id) => require(require.resolve(id, { paths: [BACKEND] }));
const frontendRequire = (id) => require(require.resolve(id, { paths: [FRONTEND] }));

function log(msg) {
  console.log(`[live-stack] ${msg}`);
}

function migrationSql() {
  const dir = path.join(BACKEND, 'prisma', 'migrations');
  const dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const missing = dirs.filter((name) => !fs.existsSync(path.join(dir, name, 'migration.sql')));
  if (missing.length) throw new Error(`migration folder(s) without migration.sql: ${missing.join(', ')}`);
  if (!dirs.length) throw new Error(`no migrations found in ${dir}`);
  return dirs.map((name) => ({ name, file: path.join(dir, name, 'migration.sql') }));
}

async function assertSchemaCurrent(db) {
  const { rows } = await db.query(`SELECT unnest(enum_range(NULL::"Role"))::text AS role`);
  const roles = rows.map((r) => r.role).sort();
  if (JSON.stringify(roles) !== JSON.stringify(EXPECTED_ROLES)) throw new Error(`Role enum is ${roles.join(', ')}; expected ${EXPECTED_ROLES.join(', ')}`);
  const { rows: tables } = await db.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('ViewerPermission', 'ConfigurationVersion', 'RouteAuthorization')`);
  if (tables[0].n !== 3) throw new Error('modular_rules tables are missing after applying migrations');
}

function assertDatabaseEnv(expectedUrl) {
  if (process.env.DATABASE_URL !== expectedUrl) throw new Error('DATABASE_URL changed after loading the backend (an env file was read?)');
  assertLoopback(process.env.DATABASE_URL, 'DATABASE_URL');
  for (const key of DB_ENV_KEYS) {
    if (!['DATABASE_URL', 'ROUTEPAY_TEST_DATABASE'].includes(key) && process.env[key] !== undefined) throw new Error(`${key} must not be set for live UI tests`);
  }
}

async function freePort() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, HOST, () => {
        const { port: p } = srv.address();
        srv.close(() => resolve(p));
      });
    });
    if (!RESERVED_PORTS.has(port)) return port;
  }
  throw new Error('could not find a free ephemeral port');
}

function findBrowser() {
  const found = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`Edge not found in: ${EDGE_CANDIDATES.join(', ')}`);
  return found;
}

function assertLoopback(url, what) {
  const { hostname } = new URL(url);
  if (hostname !== HOST) throw new Error(`${what} must be on ${HOST}, got ${hostname}`);
}

async function startStack() {
  const state = {};
  const stop = async () => {
    const steps = [
      ['browser', () => state.browser && state.browser.close()],
      ['vite', () => state.vite && state.vite.close()],
      ['express', () => state.http && new Promise((r) => { state.http.closeAllConnections?.(); state.http.close(() => r()); })],
      ['prisma', () => state.prisma && state.prisma.$disconnect()],
      ['socket', () => state.socket && state.socket.stop()],
      ['pglite', () => state.db && state.db.close()],
      ['vite cache', () => state.cacheDir && fs.rmSync(state.cacheDir, { recursive: true, force: true })],
    ];
    for (const [name, fn] of steps) {
      try {
        await fn();
      } catch (err) {
        log(`${name} cleanup failed: ${err.message}`);
      }
    }
    log('stack stopped');
  };

  try {
    const { PGlite } = backendRequire('@electric-sql/pglite');
    const { PGLiteSocketServer } = backendRequire('@electric-sql/pglite-socket');
    state.db = await PGlite.create();
    const migrations = migrationSql();
    for (const m of migrations) {
      try {
        await state.db.exec(fs.readFileSync(m.file, 'utf8'));
      } catch (err) {
        throw new Error(`migration ${m.name} failed: ${err.message}`);
      }
    }
    await assertSchemaCurrent(state.db);
    const marker = crypto.randomBytes(16).toString('hex');
    await state.db.exec(`CREATE TABLE live_stack_marker (token text NOT NULL); INSERT INTO live_stack_marker VALUES ('${marker}');`);
    log(`in-memory PGlite ready with ${migrations.length} migrations applied (${migrations.map((m) => m.name).join(', ')})`);

    state.socket = new PGLiteSocketServer({ db: state.db, host: HOST });
    // pglite-socket 0.0.6 maps port 0 to 5432 in its constructor; reset it.
    state.socket.port = 0;
    await state.socket.start();
    const dbAddr = state.socket.server && state.socket.server.address();
    if (!dbAddr || dbAddr.address !== HOST || !dbAddr.port || RESERVED_PORTS.has(dbAddr.port)) {
      throw new Error(`PGlite socket not on an ephemeral loopback port: ${JSON.stringify(dbAddr)}`);
    }

    for (const key of DB_ENV_KEYS) delete process.env[key];
    process.env.NODE_ENV = 'test';
    process.env.ROUTEPAY_TEST_DATABASE = '1';
    const databaseUrl = `postgresql://postgres:postgres@${HOST}:${dbAddr.port}/postgres?sslmode=disable&pgbouncer=true&connection_limit=1`;
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_SECRET = crypto.randomBytes(48).toString('base64');
    delete process.env.CORS_ORIGINS;
    assertDatabaseEnv(databaseUrl);
    log(`PGlite socket on ${HOST}:${dbAddr.port}`);

    state.prisma = backendRequire('./src/config/prisma');
    const app = backendRequire('./src/app');
    await state.prisma.$connect();
    assertDatabaseEnv(databaseUrl);
    const seen = await state.prisma.$queryRawUnsafe('SELECT token FROM live_stack_marker');
    if (seen.length !== 1 || seen[0].token !== marker) throw new Error('backend Prisma is not connected to this PGlite instance');
    state.http = await new Promise((resolve, reject) => {
      const srv = app.listen(0, HOST, () => resolve(srv));
      srv.once('error', reject);
    });
    const apiAddr = state.http.address();
    state.apiOrigin = `http://${HOST}:${apiAddr.port}`;
    log(`Express on ${state.apiOrigin}`);

    process.env.ROUTEPAY_API_TARGET = state.apiOrigin;
    const vitePort = await freePort();
    const scratch = process.env.ROUTEPAY_LIVE_TMP || path.join(os.homedir(), '.aki', 'tmp', 'routepay-live');
    fs.mkdirSync(scratch, { recursive: true });
    state.cacheDir = fs.mkdtempSync(path.join(scratch, 'vite-'));
    const { createServer } = await import('vite');
    state.vite = await createServer({
      root: FRONTEND,
      configFile: path.join(FRONTEND, 'vite.config.js'),
      cacheDir: state.cacheDir,
      clearScreen: false,
      logLevel: 'warn',
      server: {
        host: HOST,
        port: vitePort,
        strictPort: true,
        hmr: false,
        watch: null,
        proxy: { '/api': { target: state.apiOrigin, changeOrigin: true } },
      },
    });
    await state.vite.listen();
    const viteAddr = state.vite.httpServer.address();
    if (viteAddr.port === 5173 || viteAddr.address !== HOST) throw new Error(`Vite bound unexpectedly: ${JSON.stringify(viteAddr)}`);
    state.baseURL = `http://${HOST}:${viteAddr.port}`;
    log(`Vite on ${state.baseURL} (proxy /api -> ${state.apiOrigin})`);

    const { chromium } = frontendRequire('playwright');
    const executablePath = findBrowser();
    state.browser = await chromium.launch({ executablePath, headless: true });
    log(`browser ${executablePath} v${state.browser.version()}`);

    return { ...state, stop, backendRequire };
  } catch (err) {
    await stop();
    throw err;
  }
}

module.exports = { startStack, HOST };
