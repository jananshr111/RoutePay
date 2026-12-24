const prisma = require('../config/prisma');
const { fail, text } = require('../utils/validation');
const { serializable, lockCycle } = require('../utils/transaction');
const { auditData } = require('../utils/audit');
const { buildStaffingReport } = require('../domain/rulesEngine');
const configRepository = require('../repositories/configRepository');

const TERMINAL_EXCEPTION_STATUSES = new Set(['RESOLVED', 'DISMISSED']);
const EXCEPTION_TYPES = new Set(['OVER_CAPACITY', 'RESCUE_LIMIT_EXCEEDED', 'UNDER_STAFFED', 'UNRESOLVED_SHIPMENTS', 'OTHER']);
const EXCEPTION_STATUSES = new Set(['OPEN', ...TERMINAL_EXCEPTION_STATUSES]);
const MAX_REASON_LENGTH = 1000;
const RESOLVER_ROLES = new Set(['OWNER', 'OPERATIONS']);

function withTransaction(tx, fn) {
  return tx ? fn(tx) : serializable(fn);
}

async function syncExceptions(tx, cycleId, findings) {
  const fingerprints = findings.map((f) => f.fingerprint);
  const existing = await tx.operationalException.findMany({ where: { cycleId, fingerprint: { not: null } } });
  const byFingerprint = new Map(existing.map((e) => [e.fingerprint, e]));
  const created = [];
  const updated = [];
  const suppressed = [];

  for (const f of findings) {
    const prior = byFingerprint.get(f.fingerprint);
    if (!prior) {
      created.push(await tx.operationalException.create({ data: f }));
    } else if (prior.status === 'OPEN') {
      updated.push(await tx.operationalException.update({
        where: { id: prior.id },
        data: { description: f.description, details: f.details, routeId: f.routeId },
      }));
    } else {
      suppressed.push({ id: prior.id, fingerprint: prior.fingerprint, status: prior.status });
    }
  }

  const current = new Set(fingerprints);
  const noLongerDetected = existing
    .filter((e) => e.status === 'OPEN' && !current.has(e.fingerprint))
    .map((e) => ({ id: e.id, type: e.type, fingerprint: e.fingerprint, description: e.description }));

  return { created, updated, suppressed, noLongerDetected };
}

async function evaluateCycleStaffing(cycleId, tx, { persist = true } = {}) {
  const id = text(cycleId, 'cycleId');
  return withTransaction(tx, async (db) => {
    const cycle = persist
      ? await lockCycle(db, id)
      : await db.cycle.findUnique({ where: { id } });
    if (!cycle) throw fail(404, `Cycle ${id} not found`);
    const config = await configRepository.findConfigByCycle(db, id);
    if (!config) throw fail(400, `Cycle ${id} has no config`);
    const routes = await db.route.findMany({ where: { cycleId: id }, orderBy: { routeId: 'asc' } });
    const assignments = await db.assignment.findMany({
      where: { cycleId: id },
      include: { driver: { select: { driverId: true } } },
      orderBy: { assignedAt: 'asc' },
    });

    const { report, findings } = buildStaffingReport(cycle, config, routes, assignments);
    if (!persist) {
      return { ...report, persisted: false, findings };
    }

    const requiredByRoute = new Map(report.routeDetails.map((r) => [r.id, r.requiredRegularDrivers]));
    for (const route of routes) {
      const required = requiredByRoute.get(route.id);
      if (route.requiredRegularDrivers !== required) {
        await db.route.update({ where: { id: route.id }, data: { requiredRegularDrivers: required } });
      }
    }
    const exceptions = await syncExceptions(db, id, findings);
    return {
      ...report,
      persisted: true,
      exceptionsRaised: exceptions.created.length,
      exceptionsUpdated: exceptions.updated.length,
      exceptions,
    };
  });
}

async function resolveException(exceptionId, userId, status, reason) {
  const id = text(exceptionId, 'exceptionId');
  const resolvedById = text(userId, 'userId');
  if (!TERMINAL_EXCEPTION_STATUSES.has(status)) {
    throw fail(400, `status must be one of ${[...TERMINAL_EXCEPTION_STATUSES].join(', ')}`);
  }
  const resolutionReason = text(reason, 'reason', MAX_REASON_LENGTH);

  return serializable(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: resolvedById } });
    if (!user || !user.isActive) throw fail(403, 'Only an active user can resolve exceptions');
    if (!RESOLVER_ROLES.has(user.role)) throw fail(403, `Role ${user.role} cannot resolve exceptions`);

    const exception = await tx.operationalException.findUnique({ where: { id } });
    if (!exception) throw fail(404, `Exception ${id} not found`);
    await lockCycle(tx, exception.cycleId);

    const result = await tx.operationalException.updateMany({
      where: { id, status: 'OPEN' },
      data: { status, resolutionReason, resolvedById, resolvedAt: new Date() },
    });
    if (result.count === 0) throw fail(409, `Exception ${id} is already ${exception.status}`);
    const resolved = await tx.operationalException.findUnique({ where: { id } });
    await tx.auditLog.create({
      data: {
        ...auditData(resolvedById),
        action: 'OPERATIONAL_EXCEPTION_RESOLVED',
        entityType: 'OperationalException',
        entityId: id,
        reason: resolutionReason,
        before: { status: 'OPEN' },
        after: { status, resolvedAt: resolved.resolvedAt.toISOString() },
      },
    });
    return resolved;
  });
}

async function listExceptions(cycleId, { status, type } = {}) {
  const id = text(cycleId, 'cycleId');
  if (status !== undefined && !EXCEPTION_STATUSES.has(status)) {
    throw fail(400, `status must be one of ${[...EXCEPTION_STATUSES].join(', ')}`);
  }
  if (type !== undefined && !EXCEPTION_TYPES.has(type)) {
    throw fail(400, `type must be one of ${[...EXCEPTION_TYPES].join(', ')}`);
  }
  const cycle = await prisma.cycle.findUnique({ where: { id }, select: { id: true } });
  if (!cycle) throw fail(404, `Cycle ${id} not found`);
  return prisma.operationalException.findMany({
    where: { cycleId: id, ...(status && { status }), ...(type && { type }) },
    orderBy: { createdAt: 'desc' },
    include: { resolvedBy: { select: { id: true, email: true, name: true } } },
  });
}

module.exports = { evaluateCycleStaffing, resolveException, listExceptions, buildReport: buildStaffingReport };
