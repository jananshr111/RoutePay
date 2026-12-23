// Migration safety tests on private in-memory PGlite instances. Never reads
// DATABASE_URL and never opens a socket, so it cannot reach a real database.
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { MIGRATIONS, INIT, HARDENING, legacyDb, applyLater, rejects, scalar } = require('./helpers/migrations');

const CONFIG_COLS = '"id","cycleId","regularDriversPerRoute","minShipmentsPerDriver","maxShipmentsPerDriver","maxRescueDrivers","fixedWagePerRegularRoute","incentivePerDeliveredShipment","fixedRescueWage","currency","updatedAt"';
const config = (vals) => `INSERT INTO "CycleConfig" (${CONFIG_COLS}) VALUES ('cc2','c2',${vals},now())`;
const assignment = (id, ids, count, extra = '') => `INSERT INTO "Assignment" ("id","assignmentId","driverId","routeId","cycleId","type","assignedShipmentIds","assignedCount","assignedAt","sourceEventId","configSnapshot","updatedAt")
  VALUES ('${id}','${id}','d1','r3','c2','REGULAR',ARRAY[${ids}],${count},now(),'se-${id}','{"configVersion":1}',now());${extra}`;
const payroll = (id, extraCols = '', extraVals = '', type = 'REGULAR') => `INSERT INTO "PayrollRecord" ("id","driverId","cycleId","assignmentId","period","periodStart","periodEnd","type","updatedAt"${extraCols})
  VALUES ('${id}','d1','c2','b1','DAILY',now(),now(),'${type}',now()${extraVals})`;

describe('migrations on an empty database', () => {
  it('applies every migration in order', async () => {
    assert.ok(INIT.name.endsWith('_init') && HARDENING, 'init and hardening migrations must exist');
    const db = await PGlite.create('memory://');
    try {
      for (const m of MIGRATIONS) await db.exec(m.sql);
      await db.exec(`INSERT INTO "User" ("id","email","passwordHash","name","role","updatedAt") VALUES ('u','u@x','h','U','OPERATIONS',now())`);
      assert.equal(await scalar(db, `SELECT "tokenVersion" FROM "User"`), 0);
      await rejects(db, `UPDATE "User" SET "tokenVersion" = -1`, /User_tokenVersion_nonnegative/);
      await rejects(db, `INSERT INTO "User" ("id","email","passwordHash","name","role","updatedAt") VALUES ('u9','a@x','h','A','ADMIN',now())`, /invalid input value for enum/);
    } finally {
      await db.close();
    }
  });
});

describe('hardening on legacy data', () => {
  let db;
  beforeAll(async () => {
    db = await legacyDb();
    await applyLater(db);
  });
  afterAll(async () => {
    if (db) await db.close();
  });

  it('backfills allocations, legacy-flagged snapshots and Driver.updatedAt', async () => {
    const { rows } = await db.query(`SELECT "assignmentId","shipmentId" FROM "AssignmentShipment" ORDER BY "shipmentId"`);
    assert.deepEqual(rows, [{ assignmentId: 'a1', shipmentId: 's1' }, { assignmentId: 'a1', shipmentId: 's2' }]);
    const snap = await scalar(db, `SELECT "configSnapshot" FROM "Assignment" WHERE "id" = 'a1'`);
    assert.equal(snap.legacySnapshot, true);
    assert.equal(snap.configVersion, 1);
    assert.equal(snap.fixedWagePerRegularRoute, '250.00');
    assert.equal(await scalar(db, `SELECT bool_and("updatedAt" = "createdAt") FROM "Driver"`), true);
  });

  it('enforces a single Owner', async () => {
    await rejects(db, `INSERT INTO "User" ("id","email","passwordHash","name","role","updatedAt") VALUES ('u3','o2@x','h','O2','OWNER',now())`, /User_single_owner_key/);
  });

  it('guards APPROVED/LOCKED and legacy WEEKLY payroll records', async () => {
    await rejects(db, `UPDATE "PayrollRecord" SET "totalAmount" = 1 WHERE "id" = 'p1'`, /RoutePay: .*APPROVED/);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'LOCKED', "lockedAt" = now(), "approvedById" = 'u2' WHERE "id" = 'p1'`, /RoutePay: .*may only change/);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'LOCKED' WHERE "id" = 'p1'`, /RoutePay: LOCKED requires lockedAt/);
    await db.exec(`UPDATE "PayrollRecord" SET "status" = 'LOCKED', "lockedAt" = now(), "updatedAt" = now() WHERE "id" = 'p1'`);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'LOCKED' WHERE "id" = 'p1'`, /RoutePay: .*LOCKED and cannot be modified/);
    await rejects(db, `DELETE FROM "PayrollRecord" WHERE "id" = 'p1'`, /RoutePay: cannot delete/);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'UNDER_REVIEW' WHERE "id" = 'pw'`, /RoutePay: legacy WEEKLY/);
    await rejects(db, `INSERT INTO "PayrollRecord" ("id","driverId","cycleId","period","periodStart","periodEnd","type","updatedAt") VALUES ('pw2','d1','c1','WEEKLY',now(),now(),'REGULAR',now())`, /RoutePay: new WEEKLY/);
  });

  it('keeps ledgers append-only and adjustments limited to APPROVED/LOCKED DAILY records', async () => {
    await db.exec(`INSERT INTO "PayrollAdjustment" ("id","payrollRecordId","amount","reason","createdById","sourceEventId") VALUES ('adj1','p1',-5,'fix','u2','se1')`);
    await rejects(db, `INSERT INTO "PayrollAdjustment" ("id","payrollRecordId","amount","reason","createdById") VALUES ('adj2','pw',5,'x','u2')`, /RoutePay: adjustments are only allowed/);
    await db.exec(`INSERT INTO "AuditLog" ("id","actorId","action","entityType","entityId","reason") VALUES ('al1','u1','X','T','1','r')`);
    await db.exec(`INSERT INTO "ConfigHistory" ("id","cycleConfigId","fieldName","newValue","reason","changedById") VALUES ('h1','cc1','x','1','r','u1')`);
    for (const table of ['PayrollAdjustment', 'AuditLog', 'ConfigHistory', 'DeliveryResult']) {
      await rejects(db, `UPDATE "${table}" SET "id" = "id"`, /RoutePay: .*append-only; UPDATE/);
      await rejects(db, `DELETE FROM "${table}"`, /RoutePay: .*append-only; DELETE/);
    }
  });

  it('enforces route/cycle, allocation and status integrity', async () => {
    await rejects(db, `UPDATE "CycleConfig" SET "fixedWagePerRegularRoute" = 300 WHERE "id" = 'cc1'`, /RoutePay: .*frozen/);
    await rejects(db, `UPDATE "Assignment" SET "configSnapshot" = '{}' WHERE "id" = 'a1'`, /RoutePay: .*already has final results/);
    await rejects(db, `DELETE FROM "AssignmentShipment"`, /RoutePay: AssignmentShipment is immutable/);
    await rejects(db, `INSERT INTO "DeliveryResult" ("id","assignmentId","shipmentId","outcome","sourceEventId") VALUES ('dr2','a1','s3','DELIVERED','re2')`, /DeliveryResult_allocation_fkey/);
    await rejects(db, `UPDATE "Shipment" SET "status" = 'LOST' WHERE "id" = 's3'`, /Shipment_status_check/);
    await rejects(db, `INSERT INTO "Shipment" ("id","shipmentId","routeId","cycleId","sourceEventId","inductedAt") VALUES ('s9','S9','r3','c1','e9',now())`, /Shipment_routeId_cycleId_fkey/);
  });

  it('validates new config and freezes it once assigned', async () => {
    await rejects(db, config(`2,1,10,0,1,1,1,'EGP'`), /CycleConfig_single_regular_check/);
    await rejects(db, config(`1,1,10,0,1,1,1,'USD'`), /CycleConfig_currency_check/);
    await rejects(db, config(`1,20,10,0,1,1,1,'EGP'`), /CycleConfig_min_le_max_check/);
    await rejects(db, config(`1,0,0,0,1,1,1,'EGP'`), /CycleConfig_maxShipments_check/);
    await rejects(db, config(`1,1,10,-1,1,1,1,'EGP'`), /CycleConfig_rescue_check/);
    await db.exec(config(`1,1,10,0,250,10,200,'EGP'`));
    await db.exec(`UPDATE "CycleConfig" SET "fixedWagePerRegularRoute" = 260, "version" = 2 WHERE "id" = 'cc2'`);
  });

  it('requires complete, in-list allocations and freezes assignments', async () => {
    await db.exec(`INSERT INTO "Shipment" ("id","shipmentId","routeId","cycleId","sourceEventId","inductedAt") VALUES ('t1','T1','r3','c2','f1',now()),('t2','T2','r3','c2','f2',now())`);
    await rejects(db, `BEGIN; ${assignment('b1', "'T1','T2'", 2, `INSERT INTO "AssignmentShipment" VALUES ('x1','b1','t1');`)} COMMIT;`, /RoutePay: .*has 1 allocations, expected assignedCount 2/);
    await rejects(db, `BEGIN; ${assignment('b1', "'T1'", 1, `INSERT INTO "AssignmentShipment" VALUES ('x1','b1','t2');`)} COMMIT;`, /RoutePay: .*not listed/);
    await db.exec(`BEGIN; ${assignment('b1', "'T1','T2'", 2, `INSERT INTO "AssignmentShipment" VALUES ('x1','b1','t1'),('x2','b1','t2');`)} COMMIT;`);
    await rejects(db, assignment('b2', "'T1'", 1), /Assignment_driverId_routeId_type_key/);
    await rejects(db, `UPDATE "CycleConfig" SET "fixedWagePerRegularRoute" = 1 WHERE "id" = 'cc2'`, /RoutePay: .*frozen/);
    await rejects(db, `UPDATE "Assignment" SET "deliveredCount" = 1, "returnedCount" = 0, "unresolvedCount" = 0, "returnedAt" = now() WHERE "id" = 'b1'`, /Assignment_results_check/);
    await db.exec(`UPDATE "Assignment" SET "deliveredCount" = 2, "returnedCount" = 0, "unresolvedCount" = 0, "returnedAt" = now() + interval '1 hour', "updatedAt" = now() WHERE "id" = 'b1'`);
    await rejects(db, `UPDATE "Assignment" SET "deliveredCount" = 1, "returnedCount" = 1 WHERE "id" = 'b1'`, /RoutePay: .*already has final results/);
  });

  it('walks the payroll workflow one step at a time', async () => {
    await rejects(db, payroll('q0', ',"status"', `,'APPROVED'`), /RoutePay: .*created as DRAFT/);
    await rejects(db, payroll('q0', '', '', 'RESCUE'), /PayrollRecord_assignment_owner_fkey/);
    await db.exec(payroll('q1', ',"totalAmount"', ',270'));
    await rejects(db, payroll('q2'), /PayrollRecord_(daily_assignment|driverId_assignmentId_period)_key/);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'APPROVED', "approvedById" = 'u2', "approvedAt" = now() WHERE "id" = 'q1'`, /RoutePay: .*invalid status transition/);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'CALCULATED', "calculatedAt" = now(), "totalAmount" = 1 WHERE "id" = 'q1'`, /RoutePay: .*may only change/);
    await db.exec(`UPDATE "PayrollRecord" SET "status" = 'CALCULATED', "calculatedAt" = now(), "updatedAt" = now() WHERE "id" = 'q1'`);
    await db.exec(`UPDATE "PayrollRecord" SET "status" = 'UNDER_REVIEW', "reviewedById" = 'u2', "updatedAt" = now() WHERE "id" = 'q1'`);
    await db.exec(`UPDATE "PayrollRecord" SET "status" = 'APPROVED', "approvedById" = 'u1', "approvedAt" = now(), "updatedAt" = now() WHERE "id" = 'q1'`);
    await rejects(db, `UPDATE "PayrollRecord" SET "status" = 'UNDER_REVIEW' WHERE "id" = 'q1'`, /RoutePay: .*invalid status transition/);
  });

  it('only moves cycles forward', async () => {
    await db.exec(`UPDATE "Cycle" SET "status" = 'INDUCTION_COMPLETE' WHERE "id" = 'c2'`);
    await rejects(db, `UPDATE "Cycle" SET "status" = 'ACTIVE' WHERE "id" = 'c2'`, /RoutePay: .*invalid status transition/);
    await rejects(db, `INSERT INTO "Cycle" ("id","name","date","status","updatedAt") VALUES ('c3','C3',now(),'COMPLETED',now())`, /Cycle_status_check/);
  });
});

describe('hardening aborts atomically on invalid legacy data', () => {
  const cases = [
    ['unknown shipment ID', `UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['S1','NOPE'] WHERE "id" = 'a1';`, /unknown in its cycle/],
    ['shipment on another route', `UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['S1','S4'] WHERE "id" = 'a1';`, /different route/],
    ['shipment claimed twice', `INSERT INTO "Assignment" ("id","assignmentId","driverId","routeId","cycleId","type","assignedShipmentIds","assignedCount","assignedAt","sourceEventId","updatedAt") VALUES ('a2','A2','d1','r1','c1','RESCUE',ARRAY['S2'],1,now(),'ae2',now());`, /more than one legacy assignment/],
    ['count mismatch', `UPDATE "Assignment" SET "assignedCount" = 3 WHERE "id" = 'a1';`, /length differs from assignedCount/],
    ['two Owners', `UPDATE "User" SET "role" = 'OWNER' WHERE "id" = 'u2';`, /User_single_owner_key/],
  ];
  for (const [label, badSql, pattern] of cases) {
    it(`rejects ${label} and leaves no partial schema`, async () => {
      const db = await legacyDb(badSql);
      try {
        await rejects(db, HARDENING.sql, pattern);
        assert.equal(await scalar(db, `SELECT to_regclass('"AssignmentShipment"') IS NULL`), true);
        assert.equal(await scalar(db, `SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'Driver' AND column_name = 'updatedAt'`), 0);
        assert.equal(await scalar(db, `SELECT count(*)::int FROM pg_proc WHERE proname LIKE 'routepay_%'`), 0);
      } finally {
        await db.close();
      }
    });
  }

  it('succeeds once the legacy data is corrected', async () => {
    const db = await legacyDb(`UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['S1','NOPE'] WHERE "id" = 'a1';`);
    try {
      await rejects(db, HARDENING.sql, /unknown in its cycle/);
      await db.exec(`UPDATE "Assignment" SET "assignedShipmentIds" = ARRAY['S1'], "assignedCount" = 1, "deliveredCount" = 1, "returnedCount" = 0 WHERE "id" = 'a1'; DELETE FROM "DeliveryResult";`);
      await applyLater(db);
      assert.equal(await scalar(db, `SELECT count(*)::int FROM "AssignmentShipment"`), 1);
    } finally {
      await db.close();
    }
  });
});
