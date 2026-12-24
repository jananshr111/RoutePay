const prisma = require('../config/prisma');

const PERMISSIONS_SELECT = { select: { permission: true }, orderBy: { permission: 'asc' } };

// Never add passwordHash or tokenVersion here: this shape is returned to clients.
const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  legacyRole: true,
  isActive: true,
  canApprovePayroll: true,
  driverId: true,
  driver: { select: { id: true, driverId: true, name: true, isActive: true } },
  viewerPermissions: PERMISSIONS_SELECT,
  createdAt: true,
  updatedAt: true,
};

const AUTH_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  tokenVersion: true,
  driverId: true,
  driver: { select: { id: true, isActive: true } },
  viewerPermissions: PERMISSIONS_SELECT,
};

const LOGIN_USER_SELECT = { ...PUBLIC_USER_SELECT, passwordHash: true, tokenVersion: true };

function findForAuth(id, db = prisma) {
  return db.user.findUnique({ where: { id }, select: AUTH_USER_SELECT });
}

function findForLogin(email, db = prisma) {
  return db.user.findUnique({ where: { email }, select: LOGIN_USER_SELECT });
}

function findPublicById(id, db = prisma) {
  return db.user.findUnique({ where: { id }, select: PUBLIC_USER_SELECT });
}

function existsByEmail(email, db = prisma) {
  return db.user.findUnique({ where: { email }, select: { id: true } });
}

function findUserLinkedToDriver(driverId, db = prisma) {
  return db.user.findUnique({ where: { driverId }, select: { id: true } });
}

function findDriver(id, db = prisma) {
  return db.driver.findUnique({ where: { id }, select: { id: true, isActive: true } });
}

function listPublic(where, db = prisma) {
  return db.user.findMany({ where, select: PUBLIC_USER_SELECT, orderBy: { createdAt: 'asc' } });
}

function create(data, viewerPermissions, db = prisma) {
  return db.user.create({
    data: { ...data, viewerPermissions: { create: viewerPermissions.map((permission) => ({ permission })) } },
    select: PUBLIC_USER_SELECT,
  });
}

async function update(id, data, viewerPermissions, db = prisma) {
  if (viewerPermissions) {
    await db.viewerPermission.deleteMany({ where: { userId: id } });
    if (viewerPermissions.length) {
      await db.viewerPermission.createMany({ data: viewerPermissions.map((permission) => ({ userId: id, permission })) });
    }
  }
  return db.user.update({ where: { id }, data, select: PUBLIC_USER_SELECT });
}

function createAudit(entry, db = prisma) {
  return db.auditLog.create({ data: entry });
}

module.exports = {
  PUBLIC_USER_SELECT,
  findForAuth,
  findForLogin,
  findPublicById,
  existsByEmail,
  findUserLinkedToDriver,
  findDriver,
  listPublic,
  create,
  update,
  createAudit,
};
