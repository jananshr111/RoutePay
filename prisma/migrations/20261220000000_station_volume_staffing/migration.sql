-- RoutePay station and volume staffing. Existing migrations are frozen.
-- Additive and atomic: existing cycles become stationCode UNASSIGNED (never
-- inferred from names) and existing configs stay FIXED, so legacy requirements,
-- assignment/authorization snapshots, published versions, history and payroll
-- are not edited. ADD COLUMN ... DEFAULT fires no row triggers.
-- Run on a backup/staging PostgreSQL instance before deploying to production.
BEGIN;

CREATE TYPE "StaffingMode" AS ENUM ('FIXED', 'VOLUME');

ALTER TABLE "Cycle" ADD COLUMN "stationCode" TEXT NOT NULL DEFAULT 'UNASSIGNED';
CREATE INDEX "Cycle_stationCode_idx" ON "Cycle"("stationCode");

ALTER TABLE "CycleConfig" ADD COLUMN "staffingMode" "StaffingMode" NOT NULL DEFAULT 'FIXED',
ADD COLUMN "rescueDriversPerRegularDrivers" INTEGER NOT NULL DEFAULT 4;

ALTER TABLE "Cycle" ADD CONSTRAINT "Cycle_stationCode_format_check"
  CHECK ("stationCode" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$');
ALTER TABLE "CycleConfig" ADD CONSTRAINT "CycleConfig_rescue_ratio_check"
  CHECK ("rescueDriversPerRegularDrivers" >= 1);
ALTER TABLE "CycleConfig" ADD CONSTRAINT "CycleConfig_volume_multi_driver_check"
  CHECK ("staffingMode" <> 'VOLUME' OR "multiDriverPerRoute");

-- Station is part of the cycle's frozen operating context: it may only change
-- while the cycle is ACTIVE and has no route authorizations or assignments.
CREATE FUNCTION routepay_cycle_station_freeze() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."stationCode" IS DISTINCT FROM OLD."stationCode" THEN
    IF OLD."status" IS DISTINCT FROM 'ACTIVE'
       OR EXISTS (SELECT 1 FROM "Assignment" WHERE "cycleId" = OLD."id")
       OR EXISTS (SELECT 1 FROM "RouteAuthorization" WHERE "cycleId" = OLD."id") THEN
      PERFORM routepay_reject(format('Cycle %s stationCode is frozen', OLD."id"));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Cycle_station_freeze" BEFORE UPDATE OF "stationCode" ON "Cycle"
  FOR EACH ROW EXECUTE FUNCTION routepay_cycle_station_freeze();

COMMIT;
