-- RoutePay hardening migration (additive; 20261121000000_init is left untouched).
--
-- Sections:
--   1. Columns/tables/indexes/FKs exactly as `prisma migrate diff` generates
--      them from the init migration to the current schema.prisma.
--   2. Legacy data validation + backfill (fails loudly, never drops data).
--   3. Integrity constraints Prisma cannot express (CHECKs, partial/composite
--      UNIQUEs, composite FKs).
--   4. Triggers: payroll workflow/immutability, append-only ledgers, config
--      freeze, assignment/allocation immutability.
--
-- Prisma drift note: the extra UNIQUE indexes and composite FKs in section 3
-- are intentionally not modelled in schema.prisma. `prisma migrate deploy`
-- is unaffected. `prisma migrate dev`/`migrate diff` will report them as
-- drift and propose dropping them -- do not accept that; keep them here.
-- CHECK constraints and triggers are invisible to Prisma and cause no drift.
--
-- All trigger/check violations raise SQLSTATE 23514 (check_violation) with a
-- message prefixed "RoutePay:".
--
-- Wrapped in one explicit transaction: a legacy-data validation failure
-- rolls back the whole migration, never leaving a half-hardened schema.

BEGIN;

-- =========================================================================
-- 1. Schema additions (Prisma-generated shape)
-- =========================================================================

ALTER TABLE "Assignment" ADD COLUMN "configSnapshot" JSONB;

ALTER TABLE "Cycle" ADD COLUMN "inductionCompletedAt" TIMESTAMP(3);

ALTER TABLE "CycleConfig" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "maxTotalCapacity" DROP NOT NULL;

-- Legacy drivers get updatedAt = their creation time, then the column becomes
-- NOT NULL with no default, matching Prisma's @updatedAt shape.
ALTER TABLE "Driver" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "Driver" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "Driver" ALTER COLUMN "updatedAt" SET NOT NULL;

ALTER TABLE "IdempotencyKey" ADD COLUMN "requestHash" TEXT;

ALTER TABLE "OperationalException" ADD COLUMN "fingerprint" TEXT,
ADD COLUMN "resolutionReason" TEXT;

ALTER TABLE "PayrollAdjustment" ADD COLUMN "sourceEventId" TEXT;

ALTER TABLE "PayrollRecord" ADD COLUMN "calculationBreakdown" JSONB,
ADD COLUMN "reviewedAt" TIMESTAMP(3);

ALTER TABLE "User" ADD COLUMN "canApprovePayroll" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "AssignmentShipment" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,

    CONSTRAINT "AssignmentShipment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WeeklyPayrollSummary" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "weekStart" TIMESTAMP(3) NOT NULL,
    "weekEnd" TIMESTAMP(3) NOT NULL,
    "baseAmount" DECIMAL(14,2) NOT NULL,
    "adjustmentAmount" DECIMAL(14,2) NOT NULL,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "breakdown" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeeklyPayrollSummary_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ImportApproval" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "approvedById" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportApproval_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AssignmentShipment_shipmentId_key" ON "AssignmentShipment"("shipmentId");
CREATE INDEX "AssignmentShipment_assignmentId_idx" ON "AssignmentShipment"("assignmentId");
CREATE UNIQUE INDEX "WeeklyPayrollSummary_driverId_weekStart_key" ON "WeeklyPayrollSummary"("driverId", "weekStart");
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");
CREATE UNIQUE INDEX "OperationalException_fingerprint_key" ON "OperationalException"("fingerprint");
CREATE UNIQUE INDEX "PayrollAdjustment_sourceEventId_key" ON "PayrollAdjustment"("sourceEventId");

ALTER TABLE "PayrollRecord" ADD CONSTRAINT "PayrollRecord_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AssignmentShipment" ADD CONSTRAINT "AssignmentShipment_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AssignmentShipment" ADD CONSTRAINT "AssignmentShipment_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WeeklyPayrollSummary" ADD CONSTRAINT "WeeklyPayrollSummary_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ImportApproval" ADD CONSTRAINT "ImportApproval_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =========================================================================
-- 2. Legacy validation + backfill
-- =========================================================================

CREATE FUNCTION routepay_text_array_is_distinct(arr TEXT[]) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
  SELECT arr IS NOT NULL AND cardinality(arr) = (SELECT count(DISTINCT x) FROM unnest(arr) AS x)
$$;

-- 2a. Legacy allocation: rebuild AssignmentShipment from the legacy
-- Assignment.assignedShipmentIds (external shipment IDs) joined to Shipment in
-- the SAME cycle. Any ID that is unknown, on a different route, duplicated, or
-- claimed by two assignments aborts the migration instead of being skipped.
DO $$
DECLARE
  bad TEXT;
  expected BIGINT;
  inserted BIGINT;
BEGIN
  SELECT string_agg(a."id", ', ') INTO bad FROM (
    SELECT "id" FROM "Assignment"
    WHERE "assignedShipmentIds" IS NULL
       OR cardinality("assignedShipmentIds") <> "assignedCount"
       OR NOT routepay_text_array_is_distinct("assignedShipmentIds")
    ORDER BY "id" LIMIT 20) a;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RoutePay hardening: Assignment.assignedShipmentIds is null, has duplicates, or its length differs from assignedCount (first 20 Assignment.id): %', bad;
  END IF;

  SELECT string_agg(format('%s -> %s', x.aid, x.sid), ', ') INTO bad FROM (
    SELECT a."id" AS aid, sid
    FROM "Assignment" a CROSS JOIN LATERAL unnest(a."assignedShipmentIds") AS sid
    LEFT JOIN "Shipment" s ON s."cycleId" = a."cycleId" AND s."shipmentId" = sid
    WHERE s."id" IS NULL
    ORDER BY a."id", sid LIMIT 20) x;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RoutePay hardening: legacy assignment references shipment IDs unknown in its cycle (Assignment.id -> shipmentId, first 20): %', bad;
  END IF;

  SELECT string_agg(format('%s -> %s', x.aid, x.sid), ', ') INTO bad FROM (
    SELECT a."id" AS aid, sid
    FROM "Assignment" a CROSS JOIN LATERAL unnest(a."assignedShipmentIds") AS sid
    JOIN "Shipment" s ON s."cycleId" = a."cycleId" AND s."shipmentId" = sid
    WHERE s."routeId" <> a."routeId"
    ORDER BY a."id", sid LIMIT 20) x;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RoutePay hardening: legacy assignment lists shipments belonging to a different route (Assignment.id -> shipmentId, first 20): %', bad;
  END IF;

  SELECT string_agg(format('%s claimed by %s', x.sid, x.aids), '; ') INTO bad FROM (
    SELECT s."id" AS sid, string_agg(a."id", ',' ORDER BY a."id") AS aids
    FROM "Assignment" a CROSS JOIN LATERAL unnest(a."assignedShipmentIds") AS ext
    JOIN "Shipment" s ON s."cycleId" = a."cycleId" AND s."shipmentId" = ext
    GROUP BY s."id" HAVING count(*) > 1
    ORDER BY s."id" LIMIT 20) x;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RoutePay hardening: shipments claimed by more than one legacy assignment (Shipment.id claimed by Assignment.ids, first 20): %', bad;
  END IF;

  SELECT COALESCE(sum("assignedCount"), 0) INTO expected FROM "Assignment";
  INSERT INTO "AssignmentShipment" ("id", "assignmentId", "shipmentId")
  SELECT gen_random_uuid()::TEXT, a."id", s."id"
  FROM "Assignment" a CROSS JOIN LATERAL unnest(a."assignedShipmentIds") AS ext
  JOIN "Shipment" s ON s."cycleId" = a."cycleId" AND s."shipmentId" = ext;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted <> expected THEN
    RAISE EXCEPTION 'RoutePay hardening: allocation backfill produced % rows, expected %', inserted, expected;
  END IF;

  SELECT string_agg(format('%s (assignment %s, shipment %s)', x.id, x."assignmentId", x."shipmentId"), ', ') INTO bad FROM (
    SELECT d."id", d."assignmentId", d."shipmentId" FROM "DeliveryResult" d
    WHERE NOT EXISTS (SELECT 1 FROM "AssignmentShipment" x
                      WHERE x."assignmentId" = d."assignmentId" AND x."shipmentId" = d."shipmentId")
    ORDER BY d."id" LIMIT 20) x;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RoutePay hardening: DeliveryResult rows for shipments not allocated to that assignment (first 20): %', bad;
  END IF;
END $$;

-- 2b. Legacy configSnapshot backfill.
-- The init schema never stored per-assignment rates, and CycleConfig was
-- updated in place, so the rates in force at a legacy assignment's time CANNOT
-- be reconstructed. These snapshots copy the cycle's CURRENT config and are
-- flagged "legacySnapshot": true so payroll/reporting can treat them as
-- best-effort (and surface them for review) rather than as authoritative
-- historic rates. Assignments whose cycle has no config abort the migration.
DO $$
DECLARE bad TEXT;
BEGIN
  SELECT string_agg(a."id", ', ') INTO bad FROM (
    SELECT a."id" FROM "Assignment" a
    LEFT JOIN "CycleConfig" c ON c."cycleId" = a."cycleId"
    WHERE a."configSnapshot" IS NULL AND c."id" IS NULL
    ORDER BY a."id" LIMIT 20) a;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RoutePay hardening: legacy assignments whose cycle has no CycleConfig, cannot backfill configSnapshot (first 20): %', bad;
  END IF;
END $$;

UPDATE "Assignment" a SET "configSnapshot" = jsonb_build_object(
    'id', c."id",
    'cycleId', c."cycleId",
    'regularDriversPerRoute', c."regularDriversPerRoute",
    'minShipmentsPerDriver', c."minShipmentsPerDriver",
    'maxShipmentsPerDriver', c."maxShipmentsPerDriver",
    'maxRescueDrivers', c."maxRescueDrivers",
    'maxTotalCapacity', c."maxTotalCapacity",
    'multiDriverPerRoute', c."multiDriverPerRoute",
    'fixedWagePerRegularRoute', c."fixedWagePerRegularRoute"::TEXT,
    'incentivePerDeliveredShipment', c."incentivePerDeliveredShipment"::TEXT,
    'fixedRescueWage', c."fixedRescueWage"::TEXT,
    'rescueDeliveryIncentive', c."rescueDeliveryIncentive"::TEXT,
    'weeklyBudget', c."weeklyBudget"::TEXT,
    'cycleBudget', c."cycleBudget"::TEXT,
    'currency', c."currency",
    'createdAt', to_char(c."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(c."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'version', c."version",
    'configVersion', c."version",
    'legacySnapshot', true,
    'legacySnapshotNote', 'Backfilled by 20261128000000_hardening from the cycle config current at migration time; historic rates at assignment time are not recoverable.'
  )
FROM "CycleConfig" c
WHERE c."cycleId" = a."cycleId" AND a."configSnapshot" IS NULL;

-- 2c. Legacy WEEKLY PayrollRecord rows.
-- Before this migration weekly totals were stored as WEEKLY PayrollRecord rows
-- that re-counted the same DAILY pay. They are kept for history but are
-- NON-PAYABLE: they are frozen by the payroll trigger below, new WEEKLY rows
-- are rejected (weekly roll-ups now live in WeeklyPayrollSummary), and every
-- payable/budget figure must be summed from period = 'DAILY' rows only, so
-- these rows never double-count against a budget.

-- =========================================================================
-- 3. Integrity constraints
-- =========================================================================

-- Exactly one Owner account.
CREATE UNIQUE INDEX "User_single_owner_key" ON "User"("role") WHERE "role" = 'OWNER';

-- One DAILY payroll record per assignment; DAILY rows always have one.
CREATE UNIQUE INDEX "PayrollRecord_daily_assignment_key" ON "PayrollRecord"("assignmentId") WHERE "period" = 'DAILY';
ALTER TABLE "PayrollRecord" ADD CONSTRAINT "PayrollRecord_daily_has_assignment_check"
  CHECK ("period" <> 'DAILY' OR "assignmentId" IS NOT NULL);

-- A driver can hold a given route+type only once (no duplicate payable routes).
CREATE UNIQUE INDEX "Assignment_driverId_routeId_type_key" ON "Assignment"("driverId", "routeId", "type");

-- Route/cycle consistency: Shipment and Assignment must point at a Route of
-- their own cycle.
CREATE UNIQUE INDEX "Route_id_cycleId_key" ON "Route"("id", "cycleId");
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_routeId_cycleId_fkey"
  FOREIGN KEY ("routeId", "cycleId") REFERENCES "Route"("id", "cycleId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_routeId_cycleId_fkey"
  FOREIGN KEY ("routeId", "cycleId") REFERENCES "Route"("id", "cycleId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PayrollRecord must match its assignment's driver, cycle and type.
CREATE UNIQUE INDEX "Assignment_id_cycleId_driverId_type_key" ON "Assignment"("id", "cycleId", "driverId", "type");
ALTER TABLE "PayrollRecord" ADD CONSTRAINT "PayrollRecord_assignment_owner_fkey"
  FOREIGN KEY ("assignmentId", "cycleId", "driverId", "type")
  REFERENCES "Assignment"("id", "cycleId", "driverId", "type") ON DELETE RESTRICT ON UPDATE CASCADE;

-- DeliveryResult may only exist for a shipment allocated to that assignment.
CREATE UNIQUE INDEX "AssignmentShipment_assignmentId_shipmentId_key" ON "AssignmentShipment"("assignmentId", "shipmentId");
ALTER TABLE "DeliveryResult" ADD CONSTRAINT "DeliveryResult_allocation_fkey"
  FOREIGN KEY ("assignmentId", "shipmentId")
  REFERENCES "AssignmentShipment"("assignmentId", "shipmentId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CycleConfig"
  ADD CONSTRAINT "CycleConfig_currency_check" CHECK ("currency" = 'EGP'),
  ADD CONSTRAINT "CycleConfig_regularDrivers_check" CHECK ("regularDriversPerRoute" >= 1),
  ADD CONSTRAINT "CycleConfig_single_regular_check" CHECK ("multiDriverPerRoute" OR "regularDriversPerRoute" = 1),
  ADD CONSTRAINT "CycleConfig_minShipments_check" CHECK ("minShipmentsPerDriver" >= 0),
  ADD CONSTRAINT "CycleConfig_maxShipments_check" CHECK ("maxShipmentsPerDriver" > 0),
  ADD CONSTRAINT "CycleConfig_min_le_max_check" CHECK ("minShipmentsPerDriver" <= "maxShipmentsPerDriver"),
  ADD CONSTRAINT "CycleConfig_rescue_check" CHECK ("maxRescueDrivers" >= 0),
  ADD CONSTRAINT "CycleConfig_capacity_check" CHECK ("maxTotalCapacity" IS NULL OR "maxTotalCapacity" >= 1),
  ADD CONSTRAINT "CycleConfig_money_check" CHECK (
    "fixedWagePerRegularRoute" >= 0 AND "incentivePerDeliveredShipment" >= 0 AND "fixedRescueWage" >= 0
    AND ("rescueDeliveryIncentive" IS NULL OR "rescueDeliveryIncentive" >= 0)
    AND ("weeklyBudget" IS NULL OR "weeklyBudget" >= 0)
    AND ("cycleBudget" IS NULL OR "cycleBudget" >= 0)),
  ADD CONSTRAINT "CycleConfig_budget_check" CHECK ("weeklyBudget" IS NULL OR "cycleBudget" IS NULL OR "cycleBudget" <= "weeklyBudget"),
  ADD CONSTRAINT "CycleConfig_version_check" CHECK ("version" >= 1);

ALTER TABLE "Cycle" ADD CONSTRAINT "Cycle_status_check" CHECK ("status" IN ('ACTIVE', 'INDUCTION_COMPLETE', 'CLOSED'));

ALTER TABLE "Route" ADD CONSTRAINT "Route_counts_check"
  CHECK ("shipmentCount" >= 0 AND ("requiredRegularDrivers" IS NULL OR "requiredRegularDrivers" >= 0));

ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_status_check"
  CHECK ("status" IN ('INDUCTED', 'ASSIGNED', 'DELIVERED', 'RETURNED', 'UNRESOLVED'));

ALTER TABLE "DeliveryResult" ADD CONSTRAINT "DeliveryResult_outcome_check"
  CHECK ("outcome" IN ('DELIVERED', 'RETURNED', 'UNRESOLVED'));

ALTER TABLE "Assignment"
  ADD CONSTRAINT "Assignment_shipments_check" CHECK (
    "assignedCount" >= 1
    AND cardinality("assignedShipmentIds") = "assignedCount"
    AND routepay_text_array_is_distinct("assignedShipmentIds")),
  ADD CONSTRAINT "Assignment_snapshot_check" CHECK ("configSnapshot" IS NOT NULL AND jsonb_typeof("configSnapshot") = 'object'),
  ADD CONSTRAINT "Assignment_results_check" CHECK (
    ("returnedAt" IS NULL AND "deliveredCount" IS NULL AND "returnedCount" IS NULL AND "unresolvedCount" IS NULL)
    OR ("returnedAt" IS NOT NULL AND "returnedAt" >= "assignedAt"
        AND "deliveredCount" >= 0 AND "returnedCount" >= 0 AND "unresolvedCount" >= 0
        AND "deliveredCount" + "returnedCount" + "unresolvedCount" = "assignedCount"));

ALTER TABLE "PayrollRecord"
  ADD CONSTRAINT "PayrollRecord_currency_check" CHECK ("currency" = 'EGP'),
  ADD CONSTRAINT "PayrollRecord_amounts_check" CHECK (
    "payableRoutes" >= 0 AND "deliveredShipments" >= 0
    AND "routeEarnings" >= 0 AND "shipmentIncentive" >= 0 AND "totalAmount" >= 0),
  ADD CONSTRAINT "PayrollRecord_period_check" CHECK ("periodEnd" >= "periodStart");

ALTER TABLE "PayrollAdjustment" ADD CONSTRAINT "PayrollAdjustment_amount_check" CHECK ("amount" <> 0);

ALTER TABLE "WeeklyPayrollSummary"
  ADD CONSTRAINT "WeeklyPayrollSummary_currency_check" CHECK ("currency" = 'EGP'),
  ADD CONSTRAINT "WeeklyPayrollSummary_period_check" CHECK ("weekEnd" >= "weekStart");

-- =========================================================================
-- 4. Triggers
-- =========================================================================

CREATE FUNCTION routepay_reject(msg TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'RoutePay: %', msg USING ERRCODE = 'check_violation';
END $$;

-- Columns whose value differs between two row images.
CREATE FUNCTION routepay_changed_columns(old_row JSONB, new_row JSONB) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(n.key ORDER BY n.key), '{}')
  FROM jsonb_each(new_row) n
  WHERE n.value IS DISTINCT FROM old_row -> n.key
$$;

-- 4a. Append-only ledgers: AuditLog, ConfigHistory, PayrollAdjustment, DeliveryResult.
-- (TRUNCATE is a privilege matter and is not blocked here.)
CREATE FUNCTION routepay_append_only() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  PERFORM routepay_reject(format('%s is append-only; %s is not allowed', TG_TABLE_NAME, TG_OP));
  RETURN NULL;
END $$;

CREATE TRIGGER "AuditLog_append_only" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION routepay_append_only();
CREATE TRIGGER "ConfigHistory_append_only" BEFORE UPDATE OR DELETE ON "ConfigHistory"
  FOR EACH ROW EXECUTE FUNCTION routepay_append_only();
CREATE TRIGGER "PayrollAdjustment_append_only" BEFORE UPDATE OR DELETE ON "PayrollAdjustment"
  FOR EACH ROW EXECUTE FUNCTION routepay_append_only();
-- DeliveryResult is the finalized return ledger payroll is computed from.
CREATE TRIGGER "DeliveryResult_append_only" BEFORE UPDATE OR DELETE ON "DeliveryResult"
  FOR EACH ROW EXECUTE FUNCTION routepay_append_only();

-- Adjustments only correct APPROVED/LOCKED DAILY records.
CREATE FUNCTION routepay_adjustment_insert_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  SELECT "status", "period" INTO r FROM "PayrollRecord" WHERE "id" = NEW."payrollRecordId";
  IF FOUND AND (r."period" <> 'DAILY' OR r."status" NOT IN ('APPROVED', 'LOCKED')) THEN
    PERFORM routepay_reject(format('adjustments are only allowed on APPROVED/LOCKED DAILY payroll records (record is %s %s)', r."period", r."status"));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PayrollAdjustment_insert_guard" BEFORE INSERT ON "PayrollAdjustment"
  FOR EACH ROW EXECUTE FUNCTION routepay_adjustment_insert_guard();

-- 4b. PayrollRecord workflow + immutability.
--   INSERT: DAILY only, status DRAFT, no workflow fields set.
--   DRAFT -> DRAFT: business fields editable, workflow fields stay NULL.
--   DRAFT -> CALCULATED: only status, calculatedAt (required), updatedAt.
--   CALCULATED -> UNDER_REVIEW: only status, reviewedById (required), reviewedAt, updatedAt.
--   UNDER_REVIEW -> APPROVED: only status, approvedById + approvedAt (required), updatedAt.
--   APPROVED -> LOCKED: only status, lockedAt (required), updatedAt.
--   APPROVED: any other update rejected. LOCKED: every update rejected,
--   including a no-op "identical" update; callers must read, not re-write.
--   CALCULATED/UNDER_REVIEW same-status updates may only touch updatedAt.
--   DELETE: only DRAFT rows. Legacy WEEKLY rows: read-only.
CREATE FUNCTION routepay_payroll_record_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  changed TEXT[];
  allowed TEXT[];
  workflow CONSTANT TEXT[] := ARRAY['id', 'createdAt', 'status', 'calculatedAt', 'reviewedById', 'reviewedAt', 'approvedById', 'approvedAt', 'lockedAt'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."period" <> 'DAILY' THEN
      PERFORM routepay_reject('new WEEKLY PayrollRecord rows are not allowed; weekly totals live in WeeklyPayrollSummary');
    END IF;
    IF NEW."status" <> 'DRAFT' OR NEW."calculatedAt" IS NOT NULL OR NEW."reviewedById" IS NOT NULL OR NEW."reviewedAt" IS NOT NULL
       OR NEW."approvedById" IS NOT NULL OR NEW."approvedAt" IS NOT NULL OR NEW."lockedAt" IS NOT NULL THEN
      PERFORM routepay_reject('PayrollRecord must be created as DRAFT with no workflow fields set');
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."period" <> 'DAILY' OR OLD."status" <> 'DRAFT' THEN
      PERFORM routepay_reject(format('cannot delete %s %s PayrollRecord %s', OLD."period", OLD."status", OLD."id"));
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."period" <> 'DAILY' THEN
    PERFORM routepay_reject(format('legacy %s PayrollRecord %s is read-only and non-payable', OLD."period", OLD."id"));
  END IF;
  IF OLD."status" = 'LOCKED' THEN
    PERFORM routepay_reject(format('PayrollRecord %s is LOCKED and cannot be modified', OLD."id"));
  END IF;

  changed := routepay_changed_columns(to_jsonb(OLD), to_jsonb(NEW));

  IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
    IF changed && workflow THEN
      PERFORM routepay_reject(format('DRAFT PayrollRecord %s: workflow fields cannot change without a status transition: %s', OLD."id", changed));
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = NEW."status" THEN
    allowed := ARRAY['updatedAt'];
  ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'CALCULATED' THEN
    IF NEW."calculatedAt" IS NULL THEN PERFORM routepay_reject('CALCULATED requires calculatedAt'); END IF;
    allowed := ARRAY['status', 'calculatedAt', 'updatedAt'];
  ELSIF OLD."status" = 'CALCULATED' AND NEW."status" = 'UNDER_REVIEW' THEN
    IF NEW."reviewedById" IS NULL THEN PERFORM routepay_reject('UNDER_REVIEW requires reviewedById'); END IF;
    allowed := ARRAY['status', 'reviewedById', 'reviewedAt', 'updatedAt'];
  ELSIF OLD."status" = 'UNDER_REVIEW' AND NEW."status" = 'APPROVED' THEN
    IF NEW."approvedById" IS NULL OR NEW."approvedAt" IS NULL THEN PERFORM routepay_reject('APPROVED requires approvedById and approvedAt'); END IF;
    allowed := ARRAY['status', 'approvedById', 'approvedAt', 'updatedAt'];
  ELSIF OLD."status" = 'APPROVED' AND NEW."status" = 'LOCKED' THEN
    IF NEW."lockedAt" IS NULL THEN PERFORM routepay_reject('LOCKED requires lockedAt'); END IF;
    allowed := ARRAY['status', 'lockedAt', 'updatedAt'];
  ELSE
    PERFORM routepay_reject(format('PayrollRecord %s: invalid status transition %s -> %s', OLD."id", OLD."status", NEW."status"));
  END IF;

  IF OLD."status" = 'APPROVED' AND NEW."status" = 'APPROVED' THEN
    PERFORM routepay_reject(format('PayrollRecord %s is APPROVED; only APPROVED -> LOCKED is allowed', OLD."id"));
  END IF;

  IF NOT changed <@ allowed THEN
    PERFORM routepay_reject(format('PayrollRecord %s %s -> %s may only change %s; attempted %s', OLD."id", OLD."status", NEW."status", allowed, changed));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PayrollRecord_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PayrollRecord"
  FOR EACH ROW EXECUTE FUNCTION routepay_payroll_record_guard();

-- 4c. Cycle status only moves forward: ACTIVE -> INDUCTION_COMPLETE -> CLOSED
-- (ACTIVE -> CLOSED allowed). Prevents re-opening a cycle to bypass 4d.
CREATE FUNCTION routepay_cycle_status_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'ACTIVE' AND NEW."status" IN ('INDUCTION_COMPLETE', 'CLOSED'))
    OR (OLD."status" = 'INDUCTION_COMPLETE' AND NEW."status" = 'CLOSED')) THEN
    PERFORM routepay_reject(format('Cycle %s: invalid status transition %s -> %s', OLD."id", OLD."status", NEW."status"));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Cycle_status_guard" BEFORE UPDATE ON "Cycle"
  FOR EACH ROW EXECUTE FUNCTION routepay_cycle_status_guard();

-- 4d. CycleConfig is frozen once its cycle is past ACTIVE (induction complete
-- or closed) or any assignment exists in the cycle.
CREATE FUNCTION routepay_cycle_config_freeze() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE cycle_status TEXT;
BEGIN
  SELECT "status" INTO cycle_status FROM "Cycle" WHERE "id" = OLD."cycleId";
  IF cycle_status IS DISTINCT FROM 'ACTIVE' THEN
    PERFORM routepay_reject(format('CycleConfig %s is frozen: cycle is %s', OLD."id", cycle_status));
  END IF;
  IF EXISTS (SELECT 1 FROM "Assignment" WHERE "cycleId" = OLD."cycleId") THEN
    PERFORM routepay_reject(format('CycleConfig %s is frozen: the cycle already has driver assignments', OLD."id"));
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CycleConfig_freeze" BEFORE UPDATE OR DELETE ON "CycleConfig"
  FOR EACH ROW EXECUTE FUNCTION routepay_cycle_config_freeze();

-- 4e. Assignment identity, snapshot and allocation are immutable once
-- created. Return results may be written once (NULL -> final), then freeze.
CREATE FUNCTION routepay_assignment_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE changed TEXT[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM routepay_reject(format('Assignment %s cannot be deleted', OLD."id"));
  END IF;
  changed := routepay_changed_columns(to_jsonb(OLD), to_jsonb(NEW));
  IF OLD."returnedAt" IS NOT NULL THEN
    IF NOT changed <@ ARRAY['updatedAt'] THEN
      PERFORM routepay_reject(format('Assignment %s already has final results; attempted to change %s', OLD."id", changed));
    END IF;
  ELSIF NOT changed <@ ARRAY['deliveredCount', 'returnedCount', 'unresolvedCount', 'returnedAt', 'updatedAt'] THEN
    PERFORM routepay_reject(format('Assignment %s identity/snapshot/allocation is immutable; attempted to change %s', OLD."id", changed));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Assignment_guard" BEFORE UPDATE OR DELETE ON "Assignment"
  FOR EACH ROW EXECUTE FUNCTION routepay_assignment_guard();

-- AssignmentShipment rows: same route + cycle as the assignment, listed in
-- its assignedShipmentIds, never updated/deleted.
CREATE FUNCTION routepay_allocation_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE a RECORD; s RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM routepay_reject(format('AssignmentShipment is immutable; %s is not allowed', TG_OP));
  END IF;
  SELECT "routeId", "cycleId", "assignedShipmentIds" INTO a FROM "Assignment" WHERE "id" = NEW."assignmentId";
  IF NOT FOUND THEN RETURN NEW; END IF; -- FK reports the missing parent
  SELECT "routeId", "cycleId", "shipmentId" INTO s FROM "Shipment" WHERE "id" = NEW."shipmentId";
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF s."cycleId" <> a."cycleId" OR s."routeId" <> a."routeId" THEN
    PERFORM routepay_reject(format('shipment %s is not on assignment %s route/cycle', NEW."shipmentId", NEW."assignmentId"));
  END IF;
  IF NOT (s."shipmentId" = ANY (a."assignedShipmentIds")) THEN
    PERFORM routepay_reject(format('shipment %s is not listed in assignment %s assignedShipmentIds', s."shipmentId", NEW."assignmentId"));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AssignmentShipment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "AssignmentShipment"
  FOR EACH ROW EXECUTE FUNCTION routepay_allocation_guard();

-- At commit, a new assignment must have exactly assignedCount allocations.
-- With the membership check above, unique Shipment per allocation and a
-- distinct assignedShipmentIds array, this makes the allocation set equal to
-- assignedShipmentIds, so nothing can be added or omitted later.
CREATE FUNCTION routepay_assignment_allocated() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE n BIGINT;
BEGIN
  SELECT count(*) INTO n FROM "AssignmentShipment" WHERE "assignmentId" = NEW."id";
  IF n <> NEW."assignedCount" THEN
    PERFORM routepay_reject(format('Assignment %s has %s allocations, expected assignedCount %s', NEW."id", n, NEW."assignedCount"));
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Assignment_allocation_complete" AFTER INSERT ON "Assignment"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION routepay_assignment_allocated();

COMMIT;
