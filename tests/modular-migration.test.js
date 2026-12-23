// Modular upgrade (four roles, versioned config, claims) on pre-upgrade legacy
// data. Private in-memory PGlite only; never reads DATABASE_URL.
const assert = require('node:assert/strict');
const { INIT, LATER, LEGACY_SEED, rejects, scalar } = require('./helpers/migrations');
const { PGlite } = require('@electric-sql/pglite');

const MODULAR = LATER.find((m) => m.name.endsWith('_modular_rules'));
const PRE_MODULAR = LATER.filter((m) => m.name < MODULAR.name);

// Legacy rows: every legacy role, a delegated approver (flag set after hardening),
// and an APPROVED + a LOCKED daily payroll that must survive byte-for-byte.
const LEGACY_EXTRA = `
INSERT INTO "User" VALUES ('u3','a@x','h','Admin','ADMIN',true,now(),now()),('u4','s@x','h','SM','STATION_MANAGER',true,now(),now());
INSERT INTO "Driver" VALUES ('d2','D2','Drv2','2026-01-01 00:00:00');
INSERT INTO "Assignment" ("id","assignmentId","driverId","routeId","cycleId","type","assignedShipmentIds","assignedCount","deliveredCount","returnedCount","unresolvedCount","assignedAt","returnedAt","sourceEventId","updatedAt")
  VALUES ('a2','A2','d2','r2','c1','REGULAR',ARRAY['S4'],1,1,0,0,'2026-11-20 08:00','2026-11-20 18:00','ae2',now());
INSERT INTO "DeliveryResult" VALUES ('dr2','a2','s4','DELIVERED',NULL,now(),'re2');
INSERT INTO "PayrollRecord" ("id","driverId","cycleId","assignmentId","period","periodStart","periodEnd","type","totalAmount","status","lockedAt","approvedById","updatedAt")
  VALUES ('p2','d2','c1','a2','DAILY','2026-11-20','2026-11-20 23:59','REGULAR',260,'LOCKED',now(),'u4',now());`;

const SNAPSHOT_TABLES = ['PayrollRecord', 'PayrollAdjustment', 'Assignment', 'AssignmentShipment', 'DeliveryResult', 'Shipment', 'Route', 'Cycle', 'CycleConfig', 'Driver', 'WeeklyPayrollSummary', 'ConfigHistory'];

async function rawSnapshot(db) {
  const out = {};
  for (const table of SNAPSHOT_TABLES) {
    const { rows } = await db.query(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY "id"`);
    out[table] = rows.map((r) => r.row);
  }
  return out;
}

async function preModularDb() {
  const db = await PGlite.create('memory://');
  try {
    await db.exec(INIT.sql);
    await db.exec(LEGACY_SEED + LEGACY_EXTRA);
    for (const m of PRE_MODULAR) await db.exec(m.sql);
    await db.exec(`UPDATE "User" SET "canApprovePayroll" = true WHERE "id" = 'u4'`);
    await db.exec(`INSERT INTO "PayrollAdjustment" ("id","payrollRecordId","amount","reason","createdById","sourceEventId") VALUES ('adj1','p1',-5,'fix','u2','se1')`);
    return db;
  } catch (err) {
    await db.close();
    throw err;
  }
}

describe('modular upgrade on legacy data', () => {
  let db;
  let before;
  let users;

  beforeAll(async () => {
    assert.ok(MODULAR, 'modular_rules migration must exist');
    db = await preModularDb();
    before = await rawSnapshot(db);
    users = Object.fromEntries((await db.query(`SELECT "id","tokenVersion" FROM "User"`)).rows.map((r) => [r.id, r.tokenVersion]));
    await db.exec(MODULAR.sql);
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it('leaves every pre-upgrade row unchanged apart from additive columns', async () => {
    const after = await rawSnapshot(db);
    const added = {
      Assignment: ['claimMode', 'routeAuthorizationId'],
      DeliveryResult: ['occurredAt'],
      CycleConfig: ['effectiveFrom', 'maxConcurrentRoutesPerDriver', 'maxDriversPerRoute', 'routeShipmentCapacity', 'shipmentTargetPerRoute'],
    };
    for (const table of SNAPSHOT_TABLES) {
      const stripped = after[table].map((row) => {
        const copy = { ...row };
        for (const col of added[table] || []) delete copy[col];
        return copy;
      });
      assert.deepEqual(stripped, before[table], `${table} rows changed during upgrade`);
    }
    for (const row of after.Assignment) assert.deepEqual([row.claimMode, row.routeAuthorizationId], [false, null]);
    for (const row of after.DeliveryResult) assert.equal(row.occurredAt, row.recordedAt);
    for (const row of after.CycleConfig) assert.equal(row.effectiveFrom, row.createdAt);
  });

  it('keeps approved and locked payroll guarded after the upgrade', async () => {
    const { rows } = await db.query(`SELECT "id","status","totalAmount"::text AS total FROM "PayrollRecord" WHERE "period" = 'DAILY' ORDER BY "id"`);
    assert.deepEqual(rows, [{ id: 'p1', status: 'APPROVED', total: '260.00' }, { id: 'p2', status: 'LOCKED', total: '260.00' }]);
    await rejects(db, `UPDATE "PayrollRecord" SET "totalAmount" = 1 WHERE "id" = 'p1'`, /RoutePay: .*APPROVED/);
    await rejects(db, `UPDATE "PayrollRecord" SET "totalAmount" = 1 WHERE "id" = 'p2'`, /RoutePay: .*LOCKED/);
    await rejects(db, `DELETE FROM "PayrollRecord" WHERE "id" = 'p2'`, /RoutePay: cannot delete/);
    assert.equal(await scalar(db, `SELECT "approvedById" FROM "PayrollRecord" WHERE "id" = 'p2'`), 'u4');
  });

  it('maps legacy roles, records them, and grants equivalent read-only permissions', async () => {
    const { rows } = await db.query(`SELECT "id","role"::text AS role,"legacyRole","canApprovePayroll","driverId" FROM "User" ORDER BY "id"`);
    assert.deepEqual(rows, [
      { id: 'u1', role: 'OWNER', legacyRole: 'OWNER', canApprovePayroll: false, driverId: null },
      { id: 'u2', role: 'VIEWER', legacyRole: 'FINANCE', canApprovePayroll: false, driverId: null },
      { id: 'u3', role: 'OPERATIONS', legacyRole: 'ADMIN', canApprovePayroll: false, driverId: null },
      { id: 'u4', role: 'VIEWER', legacyRole: 'STATION_MANAGER', canApprovePayroll: false, driverId: null },
    ]);
    const grants = (await db.query(`SELECT "userId","permission" FROM "ViewerPermission" ORDER BY "userId","permission"`)).rows;
    assert.deepEqual(grants, [
      { userId: 'u2', permission: 'FINANCIAL_READ' },
      { userId: 'u2', permission: 'PAYROLL_READ' },
      { userId: 'u4', permission: 'OPERATIONS_READ' },
    ]);
  });

  it('invalidates every existing session and audits each role change', async () => {
    const { rows } = await db.query(`SELECT "id","tokenVersion" FROM "User"`);
    for (const r of rows) assert.equal(r.tokenVersion, users[r.id] + 1, `${r.id} tokenVersion not bumped`);
    const audits = (await db.query(`SELECT "entityId","before","after" FROM "AuditLog" WHERE "action" = 'LEGACY_ROLE_MIGRATED' ORDER BY "entityId"`)).rows;
    assert.deepEqual(audits.map((a) => [a.entityId, a.before.role, a.after.role]), [['u2', 'FINANCE', 'VIEWER'], ['u3', 'ADMIN', 'OPERATIONS'], ['u4', 'STATION_MANAGER', 'VIEWER']]);
    assert.equal(audits.find((a) => a.entityId === 'u4').before.canApprovePayroll, true);
  });

  it('baselines one PUBLISHED ConfigurationVersion per existing config', async () => {
    const { rows } = await db.query(`SELECT v."cycleConfigId", v."version", v."status", v."snapshot", v."publishedAt" IS NOT NULL AS published, v."effectiveFrom" = c."createdAt" AS dated
      FROM "ConfigurationVersion" v JOIN "CycleConfig" c ON c."id" = v."cycleConfigId" ORDER BY v."cycleConfigId"`);
    assert.equal(rows.length, before.CycleConfig.length);
    for (const v of rows) {
      const config = before.CycleConfig.find((c) => c.id === v.cycleConfigId);
      assert.equal(v.version, config.version);
      assert.equal(v.status, 'PUBLISHED');
      assert.equal(v.published, true);
      assert.equal(v.dated, true);
      assert.equal(v.snapshot.legacyBaseline, true);
      assert.equal(v.snapshot.config.fixedWagePerRegularRoute, '250.00');
      assert.equal(v.snapshot.config.maxShipmentsPerDriver, config.maxShipmentsPerDriver);
    }
    await rejects(db, `UPDATE "ConfigurationVersion" SET "reason" = 'x'`, /RoutePay: Published ConfigurationVersion is immutable/);
    await rejects(db, `DELETE FROM "ConfigurationVersion"`, /RoutePay: ConfigurationVersion history cannot be deleted/);
  });
});

describe('modular schema constraints', () => {
  let db;

  beforeAll(async () => {
    db = await preModularDb();
    await db.exec(MODULAR.sql);
    await db.exec(`
      INSERT INTO "Cycle" ("id","name","date","status","updatedAt") VALUES ('c9','C9','2026-12-06','ACTIVE',now());
      INSERT INTO "CycleConfig" ("id","cycleId","regularDriversPerRoute","minShipmentsPerDriver","maxShipmentsPerDriver","maxRescueDrivers","fixedWagePerRegularRoute","incentivePerDeliveredShipment","fixedRescueWage","currency","updatedAt")
        VALUES ('cc9','c9',1,1,10,0,250,10,200,'EGP',now());
      INSERT INTO "Route" ("id","routeId","cycleId","updatedAt") VALUES ('r9','R9','c9',now()),('r8','R8','c1',now());
      INSERT INTO "Shipment" ("id","shipmentId","routeId","cycleId","sourceEventId","inductedAt") VALUES ('t1','T1','r9','c9','f1',now()),('t2','T2','r9','c9','f2',now()),('t3','T3','r9','c9','f3',now());`);
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  const user = (id, role, driverId = 'NULL', extra = '') =>
    `INSERT INTO "User" ("id","email","passwordHash","name","role","driverId","updatedAt"${extra ? ',"canApprovePayroll"' : ''}) VALUES ('${id}','${id}@x','h','${id}','${role}',${driverId},now()${extra})`;

  it('links DRIVER users to exactly one driver and nobody else', async () => {
    await rejects(db, user('x1', 'DRIVER'), /User_driver_link_check/);
    await rejects(db, user('x2', 'OPERATIONS', `'d1'`), /User_driver_link_check/);
    await rejects(db, user('x3', 'VIEWER', `'d1'`), /User_driver_link_check/);
    await rejects(db, user('x4', 'DRIVER', `'nope'`), /User_driverId_fkey/);
    await db.exec(user('drv1', 'DRIVER', `'d1'`));
    await rejects(db, user('drv2', 'DRIVER', `'d1'`), /User_driverId_key/);
    await rejects(db, user('x5', 'ADMIN'), /invalid input value for enum/);
    await rejects(db, user('x6', 'OWNER'), /User_single_owner_key/);
  });

  it('never allows the legacy payroll approval flag', async () => {
    await rejects(db, user('x7', 'VIEWER', 'NULL', ',true'), /User_legacy_approval_disabled/);
    await rejects(db, `UPDATE "User" SET "canApprovePayroll" = true WHERE "id" = 'u2'`, /User_legacy_approval_disabled/);
  });

  it('accepts only known, unique viewer read permissions', async () => {
    await db.exec(`INSERT INTO "ViewerPermission" ("id","userId","permission") VALUES ('vp1','u4','AUDIT_READ')`);
    await rejects(db, `INSERT INTO "ViewerPermission" ("id","userId","permission") VALUES ('vp2','u4','AUDIT_READ')`, /ViewerPermission_userId_permission_key/);
    await rejects(db, `INSERT INTO "ViewerPermission" ("id","userId","permission") VALUES ('vp3','u4','PAYROLL_WRITE')`, /ViewerPermission_scope_check/);
    await rejects(db, `INSERT INTO "ViewerPermission" ("id","userId","permission") VALUES ('vp4','ghost','AUDIT_READ')`, /ViewerPermission_userId_fkey/);
  });

  it('allows a single DRAFT to PUBLISHED transition per configuration version', async () => {
    const version = (id, n, status = 'DRAFT', publishedAt = 'NULL') => `INSERT INTO "ConfigurationVersion" ("id","cycleConfigId","version","snapshot","status","effectiveFrom","reason","publishedAt")
      VALUES ('${id}','cc9',${n},'{"config":{}}','${status}',now(),'r',${publishedAt})`;
    await rejects(db, version('cv0', 0), /ConfigurationVersion_state_check/);
    await rejects(db, version('cv0', 2, 'PUBLISHED'), /ConfigurationVersion_state_check/);
    await rejects(db, `INSERT INTO "ConfigurationVersion" ("id","cycleConfigId","version","snapshot","effectiveFrom","reason") VALUES ('cv0','cc9',2,'[]',now(),'r')`, /ConfigurationVersion_state_check/);
    await db.exec(version('cv2', 2));
    await rejects(db, version('cv2b', 2), /ConfigurationVersion_cycleConfigId_version_key/);
    await rejects(db, `UPDATE "ConfigurationVersion" SET "snapshot" = '{"config":{"x":1}}' WHERE "id" = 'cv2'`, /RoutePay: ConfigurationVersion only permits/);
    await db.exec(`UPDATE "ConfigurationVersion" SET "status" = 'PUBLISHED', "publishedAt" = now() WHERE "id" = 'cv2'`);
    await rejects(db, `UPDATE "ConfigurationVersion" SET "status" = 'DRAFT', "publishedAt" = NULL WHERE "id" = 'cv2'`, /RoutePay: Published ConfigurationVersion is immutable/);
  });

  it('restricts integration credential scopes and requires exactly one audit actor', async () => {
    const cred = (id, scopes) => `INSERT INTO "IntegrationCredential" ("id","name","keyHash","scopes","createdById") VALUES ('${id}','n','${id}-hash',${scopes},'u1')`;
    await rejects(db, cred('k1', `ARRAY[]::text[]`), /IntegrationCredential_scopes_check/);
    await rejects(db, cred('k1', `ARRAY['PAYROLL_APPROVE']`), /IntegrationCredential_scopes_check/);
    await rejects(db, cred('k1', `ARRAY['STATION_INDUCT','STATION_INDUCT']`), /IntegrationCredential_scopes_check/);
    await db.exec(cred('k1', `ARRAY['STATION_INDUCT','ON_ROAD_RETURN']`));
    await rejects(db, cred('k2', `ARRAY['STATION_INDUCT']`).replace(`'k2-hash'`, `'k1-hash'`), /IntegrationCredential_keyHash_key/);
    await rejects(db, `INSERT INTO "AuditLog" ("id","action","entityType","entityId","reason") VALUES ('al9','X','T','1','r')`, /AuditLog_one_actor_check/);
    await rejects(db, `INSERT INTO "AuditLog" ("id","actorId","integrationCredentialId","action","entityType","entityId","reason") VALUES ('al9','u1','k1','X','T','1','r')`, /AuditLog_one_actor_check/);
    await db.exec(`INSERT INTO "AuditLog" ("id","integrationCredentialId","action","entityType","entityId","reason") VALUES ('al9','k1','X','T','1','r')`);
  });

  it('keeps route authorizations immutable except one-way revocation', async () => {
    const grant = (id, route, cycle, driver = 'd2') => `INSERT INTO "RouteAuthorization" ("id","cycleId","routeId","driverId","configSnapshot","assignedById") VALUES ('${id}','${cycle}','${route}','${driver}','{"configVersion":1}','u3')`;
    await rejects(db, grant('ra0', 'r8', 'c9'), /RouteAuthorization_route_cycle_fkey/);
    await db.exec(grant('ra1', 'r9', 'c9', 'd1'));
    await db.exec(grant('ra2', 'r9', 'c9'));
    await rejects(db, grant('ra3', 'r9', 'c9'), /RouteAuthorization_cycleId_routeId_driverId_type_key/);
    await rejects(db, `UPDATE "RouteAuthorization" SET "driverId" = 'd1' WHERE "id" = 'ra2'`, /RoutePay: RouteAuthorization identity/);
    await rejects(db, `DELETE FROM "RouteAuthorization" WHERE "id" = 'ra2'`, /RoutePay: RouteAuthorization cannot be deleted/);
    await db.exec(`UPDATE "RouteAuthorization" SET "revokedAt" = now() WHERE "id" = 'ra2'`);
    await rejects(db, `UPDATE "RouteAuthorization" SET "revokedAt" = NULL WHERE "id" = 'ra2'`, /RoutePay: RouteAuthorization identity/);
    await rejects(db, `UPDATE "CycleConfig" SET "maxShipmentsPerDriver" = 20 WHERE "id" = 'cc9'`, /RoutePay: CycleConfig is frozen/);
  });

  it('lets a claimed assignment only append shipments until its first result', async () => {
    const claim = (id, auth, driver, extra = '') => `INSERT INTO "Assignment" ("id","assignmentId","driverId","routeId","cycleId","type","assignedShipmentIds","assignedCount","assignedAt","sourceEventId","configSnapshot","claimMode","routeAuthorizationId","updatedAt")
      VALUES ('${id}','${id}','${driver}','r9','c9','REGULAR',ARRAY['T1'],1,now(),'se-${id}','{"configVersion":1}',true,${auth},now());${extra}`;
    await rejects(db, claim('m0', 'NULL', 'd1'), /Assignment_claim_authorization_check/);
    await rejects(db, `BEGIN; ${claim('m0', `'ra1'`, 'd2', `INSERT INTO "AssignmentShipment" VALUES ('z0','m0','t1');`)} COMMIT;`, /Assignment_authorization_owner_fkey/);
    await rejects(db, `BEGIN; ${claim('m1', `'ra1'`, 'd1')} COMMIT;`, /RoutePay: .*has 0 allocations, expected assignedCount 1/);
    await db.exec(`BEGIN; ${claim('m1', `'ra1'`, 'd1', `INSERT INTO "AssignmentShipment" VALUES ('z1','m1','t1');`)} COMMIT;`);

    await db.exec(`BEGIN; UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['T1','T2'], "assignedCount" = 2, "updatedAt" = now() WHERE "id" = 'm1';
      INSERT INTO "AssignmentShipment" VALUES ('z2','m1','t2'); COMMIT;`);
    await rejects(db, `BEGIN; UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['T1','T2','T3'], "assignedCount" = 3 WHERE "id" = 'm1'; COMMIT;`, /RoutePay: .*has 2 allocations, expected assignedCount 3/);
    await rejects(db, `UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['T2','T1','T3'], "assignedCount" = 3 WHERE "id" = 'm1'`, /RoutePay: Claim allocation can only append/);
    await rejects(db, `UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['T1'], "assignedCount" = 1 WHERE "id" = 'm1'`, /RoutePay: Claim allocation can only append/);
    await rejects(db, `UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['T1','T2','T3'], "assignedCount" = 3, "type" = 'RESCUE' WHERE "id" = 'm1'`, /RoutePay: Claim allocation can only append/);

    await db.exec(`INSERT INTO "DeliveryResult" ("id","assignmentId","shipmentId","outcome","sourceEventId") VALUES ('dr9','m1','t1','DELIVERED','re9')`);
    await rejects(db, `UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['T1','T2','T3'], "assignedCount" = 3 WHERE "id" = 'm1'`, /RoutePay: Claim allocation can only append/);
    assert.equal(await scalar(db, `SELECT "assignedCount" FROM "Assignment" WHERE "id" = 'm1'`), 2);
  });
});
