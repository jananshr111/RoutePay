const prisma = require('../config/prisma');

function findApprovalWithApprover(id) {
  return prisma.importApproval.findUnique({
    where: { id },
    include: { approvedBy: { select: { id: true, role: true, isActive: true } } },
  });
}

function createApprovalAudit({ actorId, action, approval, after }) {
  return prisma.auditLog.create({
    data: { actorId, action, entityType: 'ImportApproval', entityId: approval.id, after, reason: approval.reason },
  });
}

module.exports = { findApprovalWithApprover, createApprovalAudit };
