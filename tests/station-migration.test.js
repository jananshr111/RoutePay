// Station/volume staffing upgrade on legacy data. Private in-memory PGlite
// only; never reads DATABASE_URL. Adapted from the independent migration review.
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { INIT, LATER, LEGACY_SEED, rejects } = require('./helpers/migrations');

const STATION = LATER.find((m) => m.name.endsWith('_station_volume_staffing'));
const PRE = LATER.filter((m) => m.name < STATION.name);
const ADDED = { Cycle: ['stationCode'], CycleConfig: ['staffingMode', 'rescueDriversPerRegularDrivers'] };

const LEGACY_EXTRA = `
INSERT INTO "Driver" VALUES ('d2','D2','Drv2','2026-01-01 00:00:00');
INSERT INTO "Assignment" ("id","assignmentId","driverId","routeId","cycleId","type","assignedShipmentIds","assignedCount","deliveredCount","returnedCount","unresolvedCount","assignedAt","returnedAt","sourceEventId","updatedAt")
  VALUES ('a2','A2','d2','r2','c1','REGULAR',ARRAY['S4'],1,1,0,0,'2026-11-20 08:00','2026-11-20 18:00','ae2',now());
INSERT INTO "DeliveryResult" VALUES ('dr2','a2','s4','DELIVERED',NULL,now(),'re2');
INSERT INTO "PayrollRecord" ("id","driverId","cycleId","assignmentId","period","periodStart","periodEnd","type","totalAmount","status","lockedAt","approvedById","updatedAt")
  VALUES ('p2','d2','c1','a2','DAILY','2026-11-20','2026-11-20 23:59','REGULAR',260,'LOCKED',now(),'u1',now());`;
const PRE_STATION_EXTRA = `
INSERT INTO "PayrollAdjustment"("id","payrollRecordId","amount","reason","createdById","sourceEventId") VALUES ('adj1','p1',-5,'fix','u2','se1');
INSERT INTO "Cycle"("id","name","date","status","updatedAt") VALUES ('c3','C3','2026-11-22','ACTIVE',now()),('c4','C4','2026-11-23','ACTIVE',now()),('c5','C5','2026-11-24','ACTIVE',now());
INSERT INTO "Route"("id","routeId","cycleId","updatedAt") VALUES ('r5','R5','c4',now());
INSERT INTO "RouteAuthorization"("id","cycleId","routeId","driverId","configSnapshot","assignedById") VALUES ('ra1','c4','r5','d1','{"k":1}','u1');
UPDATE "Cycle" SET "status"='INDUCTION_COMPLETE' WHERE "id"='c5';
UPDATE "Cycle" SET "status"='CLOSED' WHERE "id"='c2';`;

async function snapshot(db) {
  const tables = (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name);
  const out = {};
  for (const t of tables) out[t] = (await db.query(`SELECT to_jsonb(t) AS r FROM "${t}" t ORDER BY t::text`)).rows.map((r) => r.r);
  return out;
}
const names = async (db, sql) => (await db.query(sql)).rows.map((r) => Object.values(r)[0]);
const TRIGGERS = `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`;
const CONSTRAINTS = `SELECT conname FROM pg_constraint ORDER BY 1`;
const FUNCTIONS = `SELECT proname || ':' || md5(prosrc) FROM pg_proc WHERE proname LIKE 'routepay_%' ORDER BY 1`;

describe('station/volume staffing upgrade on legacy data', () => {
  let db;
  let before;
  let catalog;

  beforeAll(async () => {
    assert.ok(STATION, 'station_volume_staffing migration must exist');
    db = await PGlite.create('memory://');
    await db.exec(INIT.sql);
    await db.exec(LEGACY_SEED + LEGACY_EXTRA);
    for (const m of PRE) await db.exec(m.sql);
    await db.exec(PRE_STATION_EXTRA);
    before = await snapshot(db);
    catalog = { triggers: await names(db, TRIGGERS), constraints: await names(db, CONSTRAINTS), functions: await names(db, FUNCTIONS) };
    await db.exec(STATION.sql);
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it('leaves every row unchanged apart from the additive columns', async () => {
    const after = await snapshot(db);
    assert.deepEqual(Object.keys(after), Object.keys(before));
    for (const t of Object.keys(before)) {
      const stripped = after[t].map((row) => {
        const copy = { ...row };
        for (const col of ADDED[t] || []) delete copy[col];
        return copy;
      });
      assert.deepEqual(stripped, before[t], `${t} rows changed during upgrade`);
    }
    for (const r of after.Cycle) assert.equal(r.stationCode, 'UNASSIGNED');
    for (const r of after.CycleConfig) assert.deepEqual([r.staffingMode, r.rescueDriversPerRegularDrivers], ['FIXED', 4]);
  });

  it('adds one trigger and function, keeps every existing guard byte-for-byte', async () => {
    const triggers = await names(db, TRIGGERS);
    assert.deepEqual(triggers.filter((t) => !catalog.triggers.includes(t)), ['Cycle_station_freeze']);
    assert.deepEqual(catalog.triggers.filter((t) => !triggers.includes(t)), []);
    const constraints = await names(db, CONSTRAINTS);
    assert.deepEqual(catalog.constraints.filter((c) => !constraints.includes(c)), []);
    for (const c of ['Cycle_stationCode_format_check', 'CycleConfig_rescue_ratio_check', 'CycleConfig_volume_multi_driver_check']) assert.ok(constraints.includes(c), c);
    const functions = await names(db, FUNCTIONS);
    for (const f of catalog.functions) assert.ok(functions.includes(f), `routepay function changed: ${f}`);
    assert.equal(functions.length, catalog.functions.length + 1);
  });

  it('keeps payroll, adjustment and config guards', async () => {
    await rejects(db, `UPDATE "PayrollRecord" SET "totalAmount"=1 WHERE "id"='p1'`, /RoutePay/);
    await rejects(db, `DELETE FROM "PayrollRecord" WHERE "id"='p1'`, /RoutePay/);
    await rejects(db, `UPDATE "PayrollAdjustment" SET "amount"=1`, /RoutePay/);
    await rejects(db, `UPDATE "CycleConfig" SET "staffingMode"='VOLUME',"multiDriverPerRoute"=true WHERE "id"='cc1'`, /frozen/);
  });

  it('allows station changes only on clean ACTIVE cycles', async () => {
    await db.exec(`UPDATE "Cycle" SET "stationCode"='DAI4' WHERE "id"='c3'`);
    await db.exec(`UPDATE "Cycle" SET "stationCode"='DAI4-B_2' WHERE "id"='c3'`);
    for (const c of ['c1', 'c4', 'c5', 'c2']) await rejects(db, `UPDATE "Cycle" SET "stationCode"='XYZ' WHERE "id"='${c}'`, /stationCode is frozen/);
    await db.exec(`UPDATE "Cycle" SET "stationCode"='UNASSIGNED', "name"='C1b' WHERE "id"='c1'`);
    await rejects(db, `UPDATE "Cycle" SET "status"='ACTIVE' WHERE "id"='c5'`, /invalid status transition/);
  });

  it('accepts only normalized station codes', async () => {
    let n = 0;
    const insert = (v) => `INSERT INTO "Cycle"("id","name","date","updatedAt","stationCode") VALUES ('z${++n}','Z','2026-12-02',now(),${v})`;
    for (const bad of [`''`, `'dai4'`, `' DAI4'`, `'-X'`, `'A B'`, `'${'A'.repeat(33)}'`, `E'DAI4\\n'`]) await rejects(db, insert(bad), /Cycle_stationCode_format_check/);
    for (const ok of [`'A'`, `'${'A'.repeat(32)}'`, `'DAI4'`, `'0A-_'`]) await db.exec(insert(ok));
    await rejects(db, insert('NULL'), /null value/);
  });

  it('validates the rescue ratio and VOLUME multi-driver rule', async () => {
    await db.exec(`INSERT INTO "CycleConfig"("id","cycleId","regularDriversPerRoute","minShipmentsPerDriver","maxShipmentsPerDriver","maxRescueDrivers","fixedWagePerRegularRoute","incentivePerDeliveredShipment","fixedRescueWage","currency","updatedAt") VALUES ('cc3','c3',1,1,70,4,250,10,200,'EGP',now())`);
    const row = (await db.query(`SELECT "staffingMode","rescueDriversPerRegularDrivers","multiDriverPerRoute" FROM "CycleConfig" WHERE id='cc3'`)).rows[0];
    assert.deepEqual(row, { staffingMode: 'FIXED', rescueDriversPerRegularDrivers: 4, multiDriverPerRoute: false });
    await rejects(db, `UPDATE "CycleConfig" SET "rescueDriversPerRegularDrivers"=0 WHERE id='cc3'`, /rescue_ratio_check/);
    await rejects(db, `UPDATE "CycleConfig" SET "staffingMode"='VOLUME' WHERE id='cc3'`, /volume_multi_driver_check/);
    await rejects(db, `UPDATE "CycleConfig" SET "staffingMode"='BOGUS' WHERE id='cc3'`, /invalid input value for enum/);
    await db.exec(`UPDATE "CycleConfig" SET "staffingMode"='VOLUME',"multiDriverPerRoute"=true WHERE id='cc3'`);
    await rejects(db, `UPDATE "CycleConfig" SET "multiDriverPerRoute"=false WHERE id='cc3'`, /volume_multi_driver_check/);
  });

  it('is atomic when re-run and applies cleanly to a fresh database', async () => {
    await rejects(db, STATION.sql, /already exists/);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='Cycle_station_freeze'`)).rows[0].n, 1);
    const fresh = await PGlite.create('memory://');
    try {
      await fresh.exec(INIT.sql);
      for (const m of LATER) await fresh.exec(m.sql);
    } finally {
      await fresh.close();
    }
  });
});
