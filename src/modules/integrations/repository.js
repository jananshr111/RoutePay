const prisma = require('../../config/prisma');

// keyHash is never selected outside credential lookup.
const PUBLIC_SELECT = { id: true, name: true, scopes: true, cycleIds: true, createdById: true, expiresAt: true, revokedAt: true, createdAt: true };

function create(tx, data) {
  return tx.integrationCredential.create({ data, select: PUBLIC_SELECT });
}
function findPublicById(tx, id) {
  return tx.integrationCredential.findUnique({ where: { id }, select: PUBLIC_SELECT });
}
function list({ skip, take, includeRevoked }) {
  const where = includeRevoked ? {} : { revokedAt: null };
  return prisma.$transaction([
    prisma.integrationCredential.findMany({ where, select: PUBLIC_SELECT, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.integrationCredential.count({ where }),
  ]);
}
function revoke(tx, id, revokedAt) {
  return tx.integrationCredential.update({ where: { id }, data: { revokedAt }, select: PUBLIC_SELECT });
}
function findByKeyHash(keyHash) {
  return prisma.integrationCredential.findUnique({ where: { keyHash }, select: { id: true, name: true, scopes: true, cycleIds: true, expiresAt: true, revokedAt: true } });
}
function countCycles(tx, ids) {
  return tx.cycle.count({ where: { id: { in: ids } } });
}
function createAudit(tx, data) {
  return tx.auditLog.create({ data });
}

module.exports = { create, findPublicById, list, revoke, findByKeyHash, countCycles, createAudit };
