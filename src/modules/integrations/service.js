const { createHash, randomBytes } = require('crypto');
const prisma = require('../../config/prisma');
const { fail, text, timestamp, object, page } = require('../../utils/validation');
const { auditData } = require('../../utils/audit');
const repo = require('./repository');

const SCOPES = Object.freeze(['STATION_INDUCT', 'ON_ROAD_ASSIGN', 'ON_ROAD_RETURN']);
const KEY_PREFIX = 'rpk_';
const MAX_CYCLE_IDS = 100;

function hashKey(apiKey) {
  return createHash('sha256').update(apiKey, 'utf8').digest('hex');
}

function generateKey() {
  return KEY_PREFIX + randomBytes(32).toString('base64url');
}

function validateCreate(input) {
  object(input, 'credential');
  const allowed = new Set(['name', 'scopes', 'cycleIds', 'expiresAt']);
  const unknown = Object.keys(input).filter(k => !allowed.has(k));
  if (unknown.length) fail(400, `credential contains unsupported field(s): ${unknown.join(', ')}`);
  if (!Array.isArray(input.scopes) || !input.scopes.length) fail(400, `scopes must be a non-empty array of ${SCOPES.join(', ')}`);
  if (input.scopes.some(s => !SCOPES.includes(s))) fail(400, `scopes must only contain ${SCOPES.join(', ')}`);
  const cycleIds = input.cycleIds === undefined ? [] : input.cycleIds;
  if (!Array.isArray(cycleIds) || cycleIds.length > MAX_CYCLE_IDS) fail(400, `cycleIds must be an array of at most ${MAX_CYCLE_IDS} cycle IDs`);
  const expiresAt = input.expiresAt === undefined || input.expiresAt === null ? null : timestamp(input.expiresAt, 'expiresAt');
  if (expiresAt && expiresAt <= new Date()) fail(400, 'expiresAt must be in the future');
  return {
    name: text(input.name, 'name', 100),
    scopes: [...new Set(input.scopes)].sort(),
    cycleIds: [...new Set(cycleIds.map(id => text(id, 'cycleId')))].sort(),
    expiresAt,
  };
}

async function createCredential(input, ownerId) {
  const data = validateCreate(input);
  const apiKey = generateKey();
  const credential = await prisma.$transaction(async tx => {
    if (data.cycleIds.length && await repo.countCycles(tx, data.cycleIds) !== data.cycleIds.length) fail(400, 'Every cycleId must reference an existing cycle');
    const created = await repo.create(tx, { ...data, keyHash: hashKey(apiKey), createdById: ownerId });
    await repo.createAudit(tx, { ...auditData(ownerId), action: 'INTEGRATION_CREDENTIAL_CREATED', entityType: 'IntegrationCredential', entityId: created.id, reason: `Integration credential ${created.name} created`, after: { name: created.name, scopes: created.scopes, cycleIds: created.cycleIds, expiresAt: created.expiresAt } });
    return created;
  });
  return { credential, apiKey };
}

async function revokeCredential(id, input, ownerId) {
  text(id, 'id');
  const body = input && typeof input === 'object' ? input : {};
  const reason = body.reason === undefined ? 'Integration credential revoked' : text(body.reason, 'reason', 1000);
  return prisma.$transaction(async tx => {
    const existing = await repo.findPublicById(tx, id);
    if (!existing) fail(404, 'Integration credential not found');
    if (existing.revokedAt) fail(409, 'Integration credential is already revoked');
    const credential = await repo.revoke(tx, id, new Date());
    await repo.createAudit(tx, { ...auditData(ownerId), action: 'INTEGRATION_CREDENTIAL_REVOKED', entityType: 'IntegrationCredential', entityId: id, reason, before: { revokedAt: null }, after: { revokedAt: credential.revokedAt } });
    return credential;
  });
}

async function listCredentials(query = {}) {
  const { page: p, limit, skip } = page(query);
  const includeRevoked = query.includeRevoked === 'true';
  const [items, total] = await repo.list({ skip, take: limit, includeRevoked });
  return { items, total, page: p, limit };
}

// Returns the credential if usable for `scope`, otherwise null; never reveals why.
async function resolveCredential(apiKey, scope, now = new Date()) {
  if (typeof apiKey !== 'string' || !apiKey.startsWith(KEY_PREFIX) || apiKey.length > 200) return null;
  const credential = await repo.findByKeyHash(hashKey(apiKey));
  if (!credential || credential.revokedAt) return null;
  if (credential.expiresAt && credential.expiresAt <= now) return null;
  if (!credential.scopes.includes(scope)) return { ...credential, forbidden: true };
  return credential;
}

// A non-empty credential cycle whitelist confines a machine to those cycles.
function assertCycleAllowed(scope, cycleId) {
  if (scope && Array.isArray(scope.cycleIds) && scope.cycleIds.length && !scope.cycleIds.includes(cycleId)) {
    fail(403, 'API key is not permitted for this cycle');
  }
}

module.exports = { SCOPES, hashKey, createCredential, revokeCredential, listCredentials, resolveCredential, assertCycleAllowed };
