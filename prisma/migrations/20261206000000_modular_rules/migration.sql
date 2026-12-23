-- RoutePay modular backend: four human roles, versioned rules, machine principals,
-- route authorization and individual shipment claims. Existing migrations are frozen.
-- Atomic, additive upgrade: existing approved payroll and assignment snapshots are not edited.
-- Run on a backup/staging PostgreSQL instance before deploying to production.
BEGIN;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "driverId" TEXT,
ADD COLUMN     "legacyRole" TEXT;

-- AlterTable
ALTER TABLE "CycleConfig" ADD COLUMN     "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "maxConcurrentRoutesPerDriver" INTEGER,
ADD COLUMN     "maxDriversPerRoute" INTEGER,
ADD COLUMN     "routeShipmentCapacity" INTEGER,
ADD COLUMN     "shipmentTargetPerRoute" INTEGER;

-- AlterTable
ALTER TABLE "Assignment" ADD COLUMN     "claimMode" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "routeAuthorizationId" TEXT;

-- AlterTable
ALTER TABLE "DeliveryResult" ADD COLUMN "occurredAt" TIMESTAMP(3);
ALTER TABLE "DeliveryResult" DISABLE TRIGGER "DeliveryResult_append_only";
UPDATE "DeliveryResult" SET "occurredAt" = "recordedAt";
ALTER TABLE "DeliveryResult" ENABLE TRIGGER "DeliveryResult_append_only";
ALTER TABLE "DeliveryResult" ALTER COLUMN "occurredAt" SET NOT NULL,
  ALTER COLUMN "occurredAt" SET DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "integrationCredentialId" TEXT,
ALTER COLUMN "actorId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ViewerPermission" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permission" TEXT NOT NULL,

    CONSTRAINT "ViewerPermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfigurationVersion" (
    "id" TEXT NOT NULL,
    "cycleConfigId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "ConfigurationVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationCredential" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[],
    "cycleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteAuthorization" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "type" "AssignmentType" NOT NULL DEFAULT 'REGULAR',
    "configSnapshot" JSONB NOT NULL,
    "assignedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "RouteAuthorization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CyclePayrollSummary" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "baseAmount" DECIMAL(14,2) NOT NULL,
    "adjustmentAmount" DECIMAL(14,2) NOT NULL,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "breakdown" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CyclePayrollSummary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ViewerPermission_userId_permission_key" ON "ViewerPermission"("userId", "permission");

-- CreateIndex
CREATE UNIQUE INDEX "ConfigurationVersion_cycleConfigId_version_key" ON "ConfigurationVersion"("cycleConfigId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationCredential_keyHash_key" ON "IntegrationCredential"("keyHash");

-- CreateIndex
CREATE INDEX "RouteAuthorization_driverId_cycleId_idx" ON "RouteAuthorization"("driverId", "cycleId");

-- CreateIndex
CREATE UNIQUE INDEX "RouteAuthorization_cycleId_routeId_driverId_type_key" ON "RouteAuthorization"("cycleId", "routeId", "driverId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "CyclePayrollSummary_cycleId_driverId_key" ON "CyclePayrollSummary"("cycleId", "driverId");

-- CreateIndex
CREATE UNIQUE INDEX "User_driverId_key" ON "User"("driverId");

-- CreateIndex
CREATE UNIQUE INDEX "Assignment_routeAuthorizationId_key" ON "Assignment"("routeAuthorizationId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_routeAuthorizationId_fkey" FOREIGN KEY ("routeAuthorizationId") REFERENCES "RouteAuthorization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_integrationCredentialId_fkey" FOREIGN KEY ("integrationCredentialId") REFERENCES "IntegrationCredential"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ViewerPermission" ADD CONSTRAINT "ViewerPermission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigurationVersion" ADD CONSTRAINT "ConfigurationVersion_cycleConfigId_fkey" FOREIGN KEY ("cycleConfigId") REFERENCES "CycleConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigurationVersion" ADD CONSTRAINT "ConfigurationVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationCredential" ADD CONSTRAINT "IntegrationCredential_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteAuthorization" ADD CONSTRAINT "RouteAuthorization_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "Cycle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteAuthorization" ADD CONSTRAINT "RouteAuthorization_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteAuthorization" ADD CONSTRAINT "RouteAuthorization_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteAuthorization" ADD CONSTRAINT "RouteAuthorization_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CyclePayrollSummary" ADD CONSTRAINT "CyclePayrollSummary_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "Cycle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CyclePayrollSummary" ADD CONSTRAINT "CyclePayrollSummary_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Preserve legacy identity and permission decisions, invalidate all old sessions.
UPDATE "User" SET "legacyRole" = "role"::text;
INSERT INTO "AuditLog" ("id", "actorId", "action", "entityType", "entityId", "before", "after", "reason")
SELECT 'migration-roles-' || "id", "id", 'LEGACY_ROLE_MIGRATED', 'User', "id",
  jsonb_build_object('role', "role"::text, 'canApprovePayroll', "canApprovePayroll"),
  jsonb_build_object('role', CASE "role"::text WHEN 'ADMIN' THEN 'OPERATIONS' ELSE 'VIEWER' END,
                     'canApprovePayroll', false),
  'Approved four-role policy: Finance proposes externally; Owner enters financial rules and approves payroll'
FROM "User" WHERE "role"::text IN ('ADMIN', 'FINANCE', 'STATION_MANAGER');
DROP INDEX "User_single_owner_key";
CREATE TYPE "Role_new" AS ENUM ('OWNER', 'OPERATIONS', 'DRIVER', 'VIEWER');
ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role_new" USING
  (CASE "role"::text WHEN 'ADMIN' THEN 'OPERATIONS' WHEN 'FINANCE' THEN 'VIEWER'
    WHEN 'STATION_MANAGER' THEN 'VIEWER' ELSE "role"::text END)::"Role_new";
DROP TYPE "Role";
ALTER TYPE "Role_new" RENAME TO "Role";
CREATE UNIQUE INDEX "User_single_owner_key" ON "User"("role") WHERE "role" = 'OWNER';
UPDATE "User" SET "canApprovePayroll" = false, "tokenVersion" = "tokenVersion" + 1;
INSERT INTO "ViewerPermission" ("id", "userId", "permission")
SELECT 'legacy-financial-' || "id", "id", 'FINANCIAL_READ' FROM "User" WHERE "legacyRole" = 'FINANCE'
UNION ALL SELECT 'legacy-payroll-' || "id", "id", 'PAYROLL_READ' FROM "User" WHERE "legacyRole" = 'FINANCE'
UNION ALL SELECT 'legacy-operations-' || "id", "id", 'OPERATIONS_READ' FROM "User" WHERE "legacyRole" = 'STATION_MANAGER';

-- The new effective date describes the original configuration, not upgrade time.
ALTER TABLE "CycleConfig" DISABLE TRIGGER "CycleConfig_freeze";
UPDATE "CycleConfig" SET "effectiveFrom" = "createdAt";
ALTER TABLE "CycleConfig" ENABLE TRIGGER "CycleConfig_freeze";
INSERT INTO "ConfigurationVersion"
  ("id", "cycleConfigId", "version", "snapshot", "status", "effectiveFrom", "reason", "publishedAt")
SELECT 'baseline-config-' || c."id", c."id", c."version",
  jsonb_build_object('baseVersion', null, 'changes', null, 'legacyBaseline', true,
    'config', (to_jsonb(c) - ARRAY['id','cycleId','version','effectiveFrom','createdAt','updatedAt']) ||
      jsonb_build_object('fixedWagePerRegularRoute', c."fixedWagePerRegularRoute"::text,
        'incentivePerDeliveredShipment', c."incentivePerDeliveredShipment"::text,
        'fixedRescueWage', c."fixedRescueWage"::text,
        'rescueDeliveryIncentive', c."rescueDeliveryIncentive"::text,
        'weeklyBudget', c."weeklyBudget"::text, 'cycleBudget', c."cycleBudget"::text),
    'cycle', jsonb_build_object('name', cy."name", 'date', to_char(cy."date", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),
  'PUBLISHED', c."createdAt", 'Preserved published configuration at modular upgrade', c."createdAt"
FROM "CycleConfig" c JOIN "Cycle" cy ON cy."id" = c."cycleId";

-- Checks/FKs Prisma cannot express, intentionally retained in addition to its schema.
ALTER TABLE "User"
  ADD CONSTRAINT "User_driver_link_check" CHECK (("role" = 'DRIVER') = ("driverId" IS NOT NULL)),
  ADD CONSTRAINT "User_legacy_approval_disabled" CHECK (NOT "canApprovePayroll");
ALTER TABLE "ViewerPermission" ADD CONSTRAINT "ViewerPermission_scope_check"
  CHECK ("permission" IN ('OPERATIONS_READ','PAYROLL_READ','FINANCIAL_READ','CONFIG_READ','AUDIT_READ'));
ALTER TABLE "CycleConfig" ADD CONSTRAINT "CycleConfig_extended_limits_check" CHECK (
  ("shipmentTargetPerRoute" IS NULL OR "shipmentTargetPerRoute" >= 1)
  AND ("maxDriversPerRoute" IS NULL OR "maxDriversPerRoute" >= 1)
  AND ("routeShipmentCapacity" IS NULL OR "routeShipmentCapacity" >= 1)
  AND ("maxConcurrentRoutesPerDriver" IS NULL OR "maxConcurrentRoutesPerDriver" >= 1));
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_one_actor_check"
  CHECK (("actorId" IS NOT NULL)::int + ("integrationCredentialId" IS NOT NULL)::int = 1);
ALTER TABLE "IntegrationCredential" ADD CONSTRAINT "IntegrationCredential_scopes_check" CHECK (
  "scopes" IS NOT NULL AND cardinality("scopes") > 0
  AND "scopes" <@ ARRAY['STATION_INDUCT','ON_ROAD_ASSIGN','ON_ROAD_RETURN']::text[]
  AND routepay_text_array_is_distinct("scopes")
  AND "cycleIds" IS NOT NULL AND routepay_text_array_is_distinct("cycleIds"));
ALTER TABLE "ConfigurationVersion" ADD CONSTRAINT "ConfigurationVersion_state_check" CHECK (
  "version" >= 1 AND "status" IN ('DRAFT','PUBLISHED') AND jsonb_typeof("snapshot") = 'object'
  AND jsonb_typeof("snapshot"->'config') = 'object'
  AND (("status" = 'DRAFT' AND "publishedAt" IS NULL) OR ("status" = 'PUBLISHED' AND "publishedAt" IS NOT NULL)));
ALTER TABLE "RouteAuthorization" ADD CONSTRAINT "RouteAuthorization_route_cycle_fkey"
  FOREIGN KEY ("routeId", "cycleId") REFERENCES "Route"("id", "cycleId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RouteAuthorization" ADD CONSTRAINT "RouteAuthorization_snapshot_check"
  CHECK (jsonb_typeof("configSnapshot") = 'object');
CREATE UNIQUE INDEX "RouteAuthorization_assignment_owner_key" ON "RouteAuthorization"("id","cycleId","routeId","driverId","type");
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_authorization_owner_fkey"
  FOREIGN KEY ("routeAuthorizationId","cycleId","routeId","driverId","type")
  REFERENCES "RouteAuthorization"("id","cycleId","routeId","driverId","type") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_claim_authorization_check"
  CHECK ("claimMode" = ("routeAuthorizationId" IS NOT NULL));
ALTER TABLE "CyclePayrollSummary" ADD CONSTRAINT "CyclePayrollSummary_currency_check" CHECK ("currency" = 'EGP');

CREATE FUNCTION routepay_configuration_version_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE changed TEXT[];
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM routepay_reject('ConfigurationVersion history cannot be deleted'); END IF;
  IF OLD."status" = 'PUBLISHED' THEN PERFORM routepay_reject('Published ConfigurationVersion is immutable'); END IF;
  changed := routepay_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
  IF OLD."status" <> 'DRAFT' OR NEW."status" <> 'PUBLISHED'
     OR NOT changed <@ ARRAY['status','publishedAt','effectiveFrom']
     OR NEW."publishedAt" IS NULL OR NEW."effectiveFrom" < OLD."effectiveFrom" THEN
    PERFORM routepay_reject('ConfigurationVersion only permits one DRAFT to PUBLISHED transition');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ConfigurationVersion_guard" BEFORE UPDATE OR DELETE ON "ConfigurationVersion"
  FOR EACH ROW EXECUTE FUNCTION routepay_configuration_version_guard();

CREATE OR REPLACE FUNCTION routepay_cycle_config_freeze() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE cycle_status TEXT;
BEGIN
  SELECT "status" INTO cycle_status FROM "Cycle" WHERE "id" = OLD."cycleId";
  IF cycle_status IS DISTINCT FROM 'ACTIVE' THEN
    PERFORM routepay_reject(format('CycleConfig %s is frozen: cycle is %s', OLD."id", cycle_status));
  END IF;
  IF EXISTS (SELECT 1 FROM "Assignment" WHERE "cycleId" = OLD."cycleId")
     OR EXISTS (SELECT 1 FROM "RouteAuthorization" WHERE "cycleId" = OLD."cycleId") THEN
    PERFORM routepay_reject('CycleConfig is frozen: the cycle has route authorizations or driver assignments');
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION routepay_authorization_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE changed TEXT[];
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM routepay_reject('RouteAuthorization cannot be deleted'); END IF;
  changed := routepay_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
  IF OLD."revokedAt" IS NOT NULL OR NEW."revokedAt" IS NULL OR NOT changed <@ ARRAY['revokedAt'] THEN
    PERFORM routepay_reject('RouteAuthorization identity and snapshot are immutable; only one-way revocation is allowed');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "RouteAuthorization_guard" BEFORE UPDATE OR DELETE ON "RouteAuthorization"
  FOR EACH ROW EXECUTE FUNCTION routepay_authorization_guard();

-- Claims can grow an allocation until the first outcome is recorded. Removing,
-- replacing or reordering previously claimed shipments is never allowed.
CREATE OR REPLACE FUNCTION routepay_assignment_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE changed TEXT[];
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM routepay_reject(format('Assignment %s cannot be deleted', OLD."id")); END IF;
  changed := routepay_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
  IF OLD."returnedAt" IS NOT NULL THEN
    IF NOT changed <@ ARRAY['updatedAt'] THEN PERFORM routepay_reject('Assignment already has final results'); END IF;
  ELSIF OLD."claimMode" AND changed && ARRAY['assignedCount','assignedShipmentIds'] THEN
    IF EXISTS (SELECT 1 FROM "DeliveryResult" WHERE "assignmentId" = OLD."id")
       OR NOT changed <@ ARRAY['assignedCount','assignedShipmentIds','updatedAt']
       OR NEW."assignedCount" <= OLD."assignedCount"
       OR NEW."assignedShipmentIds"[1:OLD."assignedCount"] IS DISTINCT FROM OLD."assignedShipmentIds" THEN
      PERFORM routepay_reject('Claim allocation can only append shipments before any delivery result');
    END IF;
  ELSIF NOT changed <@ ARRAY['deliveredCount','returnedCount','unresolvedCount','returnedAt','updatedAt'] THEN
    PERFORM routepay_reject('Assignment identity, snapshot and allocation are immutable');
  END IF;
  RETURN NEW;
END $$;
-- Deferred UPDATE events must compare the final row, not an intermediate NEW row.
CREATE OR REPLACE FUNCTION routepay_assignment_allocated() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE n BIGINT; expected INTEGER;
BEGIN
  SELECT "assignedCount" INTO expected FROM "Assignment" WHERE "id" = NEW."id";
  SELECT count(*) INTO n FROM "AssignmentShipment" WHERE "assignmentId" = NEW."id";
  IF n <> expected THEN PERFORM routepay_reject(format('Assignment %s has %s allocations, expected assignedCount %s', NEW."id", n, expected)); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER "Assignment_allocation_complete" ON "Assignment";
CREATE CONSTRAINT TRIGGER "Assignment_allocation_complete" AFTER INSERT OR UPDATE ON "Assignment"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION routepay_assignment_allocated();

COMMIT;
