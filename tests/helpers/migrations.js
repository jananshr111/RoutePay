// Shared fixtures for migration suites. Each database is a private in-memory
// PGlite instance; nothing here reads DATABASE_URL or opens a socket.
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'prisma', 'migrations');
const MIGRATIONS = fs.readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(MIGRATIONS_DIR, e.name, 'migration.sql')))
  .map((e) => ({ name: e.name, sql: fs.readFileSync(path.join(MIGRATIONS_DIR, e.name, 'migration.sql'), 'utf8') }))
  .sort((a, b) => a.name.localeCompare(b.name));
const [INIT, ...LATER] = MIGRATIONS;
const HARDENING = MIGRATIONS.find((m) => m.name.endsWith('_hardening'));

// Positional inserts are intentional: they target the frozen init schema.
const LEGACY_SEED = `
INSERT INTO "User" VALUES ('u1','o@x','h','Owner','OWNER',true,now(),now()),('u2','f@x','h','Fin','FINANCE',true,now(),now());
INSERT INTO "Cycle" VALUES ('c1','C1','2026-11-20','ACTIVE',now(),now()),('c2','C2','2026-11-21','ACTIVE',now(),now());
INSERT INTO "CycleConfig" VALUES ('cc1','c1',1,1,100,4,10,false,250,10,200,NULL,NULL,NULL,'EGP',now(),now());
INSERT INTO "Route" VALUES ('r1','R1','c1',3,1,now(),now()),('r2','R2','c1',1,1,now(),now()),('r3','R1','c2',0,1,now(),now());
INSERT INTO "Shipment" VALUES ('s1','S1','r1','c1','e1',now(),'ASSIGNED',now()),('s2','S2','r1','c1','e2',now(),'DELIVERED',now()),
  ('s3','S3','r1','c1','e3',now(),'INDUCTED',now()),('s4','S4','r2','c1','e4',now(),'INDUCTED',now());
INSERT INTO "Driver" VALUES ('d1','D1','Drv','2026-01-01 00:00:00');
INSERT INTO "Assignment" ("id","assignmentId","driverId","routeId","cycleId","type","assignedShipmentIds","assignedCount","deliveredCount","returnedCount","unresolvedCount","assignedAt","returnedAt","sourceEventId","updatedAt")
  VALUES ('a1','A1','d1','r1','c1','REGULAR',ARRAY['S1','S2'],2,1,1,0,'2026-11-20 08:00','2026-11-20 18:00','ae1',now());
INSERT INTO "DeliveryResult" VALUES ('dr1','a1','s2','DELIVERED',NULL,now(),'re1');
INSERT INTO "PayrollRecord" ("id","driverId","cycleId","assignmentId","period","periodStart","periodEnd","type","totalAmount","status","updatedAt")
  VALUES ('p1','d1','c1','a1','DAILY','2026-11-20','2026-11-20 23:59','REGULAR',260,'APPROVED',now()),
         ('pw','d1','c1',NULL,'WEEKLY','2026-11-16','2026-11-22','REGULAR',260,'CALCULATED',now());`;

async function legacyDb(extraSql = '') {
  const db = await PGlite.create('memory://');
  try {
    await db.exec(INIT.sql);
    await db.exec(LEGACY_SEED + extraSql);
    return db;
  } catch (err) {
    await db.close();
    throw err;
  }
}

async function applyLater(db) {
  for (const m of LATER) await db.exec(m.sql);
}

async function rejects(db, sql, pattern) {
  try {
    await db.exec(sql);
  } catch (err) {
    await db.exec('ROLLBACK').catch(() => {});
    assert.match(err.message, pattern);
    return;
  }
  assert.fail(`expected rejection matching ${pattern}`);
}

async function scalar(db, sql) {
  const { rows } = await db.query(sql);
  return Object.values(rows[0])[0];
}

module.exports = { MIGRATIONS, INIT, LATER, HARDENING, LEGACY_SEED, legacyDb, applyLater, rejects, scalar };
