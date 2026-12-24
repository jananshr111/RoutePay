const bcrypt = require('bcryptjs');
const users = require('../repositories/userRepository');
const { fail, text } = require('../utils/validation');
const { serializable } = require('../utils/transaction');
const { ROLES, VIEWER_PERMISSIONS, isRole, isViewerPermission } = require('../domain/permissions');

const BCRYPT_COST = 12;
const PASSWORD_MIN_BYTES = 12;
// bcrypt silently ignores input beyond 72 bytes, so longer passwords are rejected.
const PASSWORD_MAX_BYTES = 72;
const EMAIL_MAX = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STAFF_ROLES = Object.freeze(ROLES.filter((r) => r !== 'OWNER'));

function normalizeEmail(value) {
  if (typeof value !== 'string') fail(400, 'email must be a string');
  const email = value.normalize('NFC').trim().toLowerCase();
  if (!email || email.length > EMAIL_MAX || !EMAIL_PATTERN.test(email)) fail(400, 'email is not a valid address');
  return email;
}

function validatePassword(value) {
  if (typeof value !== 'string') fail(400, 'password must be a string');
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes < PASSWORD_MIN_BYTES || bytes > PASSWORD_MAX_BYTES) {
    fail(400, `password must be between ${PASSWORD_MIN_BYTES} and ${PASSWORD_MAX_BYTES} bytes (UTF-8)`);
  }
  return value;
}

function validateStaffRole(value) {
  if (!isRole(value)) fail(400, `role must be one of: ${ROLES.join(', ')}`);
  if (value === 'OWNER') fail(403, 'The Owner role cannot be assigned; there is exactly one Owner, created via the create-owner CLI');
  return value;
}

function optionalBoolean(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') fail(400, `${name} must be a boolean`);
  return value;
}

// Payroll approval belongs to the OWNER role alone; the column is kept only for legacy rows.
function rejectPayrollGrant(value) {
  if (optionalBoolean(value, 'canApprovePayroll') === true) {
    fail(400, 'canApprovePayroll cannot be granted; only the Owner approves, locks and adjusts payroll');
  }
}

function driverIdInput(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return text(value, 'driverId', 100);
}

function viewerPermissionsInput(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail(400, 'viewerPermissions must be an array of permission strings');
  const invalid = value.filter((p) => !isViewerPermission(p));
  if (invalid.length) fail(400, `viewerPermissions must only contain: ${VIEWER_PERMISSIONS.join(', ')}`);
  return [...new Set(value)].sort();
}

async function hashPassword(password) {
  return bcrypt.hash(validatePassword(password), BCRYPT_COST);
}

// Compared against when the email is unknown so response time does not
// reveal which accounts exist.
let dummyHashPromise;
function dummyHash() {
  if (!dummyHashPromise) dummyHashPromise = bcrypt.hash('routepay-timing-equalizer', BCRYPT_COST);
  return dummyHashPromise;
}

function invalidCredentials() {
  fail(401, 'Invalid credentials');
}

function toPublicUser(user) {
  const { passwordHash, tokenVersion, viewerPermissions, canApprovePayroll, ...rest } = user;
  return {
    ...rest,
    canApprovePayroll: false,
    permissions: (viewerPermissions || []).map((p) => p.permission),
  };
}

function canSignIn(user) {
  if (!user.isActive || !isRole(user.role)) return false;
  if (user.role === 'DRIVER') return Boolean(user.driverId && user.driver && user.driver.isActive);
  return true;
}

async function login(emailInput, password) {
  if (typeof emailInput !== 'string' || typeof password !== 'string') invalidCredentials();
  let email;
  try {
    email = normalizeEmail(emailInput);
  } catch {
    invalidCredentials();
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) invalidCredentials();

  const user = await users.findForLogin(email);
  const ok = await bcrypt.compare(password, user ? user.passwordHash : await dummyHash());
  if (!user || !ok || !canSignIn(user)) invalidCredentials();

  // Required lazily so the create-owner CLI can use this module without JWT_SECRET.
  const { signToken } = require('../utils/jwt');
  return { token: signToken(user), user: toPublicUser(user) };
}

function requireOwner(actor) {
  if (!actor || actor.role !== 'OWNER' || actor.isActive !== true) fail(403, 'Only the Owner can manage users');
}

function audit(tx, { actorId, action, entityId, before, after, reason }) {
  return users.createAudit({ actorId, action, entityType: 'User', entityId, before: before ?? undefined, after: after ?? undefined, reason }, tx);
}

function uniqueViolationOn(err, field) {
  return err && err.code === 'P2002' && [].concat(err.meta?.target || []).some((t) => String(t).includes(field));
}

function rejectUnknownFields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Request body must be a JSON object');
  const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
  if (unknown.length) fail(400, `Unsupported fields: ${unknown.join(', ')}`);
}

async function assertLinkableDriver(tx, driverId, userId) {
  const driver = await users.findDriver(driverId, tx);
  if (!driver) fail(400, 'driverId must reference an existing driver');
  if (!driver.isActive) fail(400, 'driverId must reference an active driver');
  const linked = await users.findUserLinkedToDriver(driverId, tx);
  if (linked && linked.id !== userId) fail(409, 'This driver is already linked to another user');
}

function rethrowUniqueViolations(err) {
  if (uniqueViolationOn(err, 'email')) fail(409, 'A user with this email already exists');
  if (uniqueViolationOn(err, 'driverId')) fail(409, 'This driver is already linked to another user');
  throw err;
}

const CREATE_FIELDS = ['email', 'password', 'name', 'role', 'driverId', 'viewerPermissions', 'canApprovePayroll', 'reason'];

async function createStaffUser(actor, input) {
  requireOwner(actor);
  rejectUnknownFields(input, CREATE_FIELDS);
  const email = normalizeEmail(input.email);
  const name = text(input.name, 'name', 200);
  const role = validateStaffRole(input.role);
  const reason = text(input.reason, 'reason', 1000);
  rejectPayrollGrant(input.canApprovePayroll);
  const driverId = driverIdInput(input.driverId) ?? null;
  const viewerPermissions = viewerPermissionsInput(input.viewerPermissions) ?? [];
  if (role === 'DRIVER' && !driverId) fail(400, 'DRIVER users require driverId (internal id of an active driver)');
  if (role !== 'DRIVER' && driverId) fail(400, 'driverId is only allowed for DRIVER users');
  if (role !== 'VIEWER' && viewerPermissions.length) fail(400, 'viewerPermissions are only allowed for VIEWER users');
  const passwordHash = await hashPassword(input.password);

  try {
    return await serializable(async (tx) => {
      if (await users.existsByEmail(email, tx)) fail(409, 'A user with this email already exists');
      if (driverId) await assertLinkableDriver(tx, driverId, null);
      const user = await users.create({ email, passwordHash, name, role, driverId, canApprovePayroll: false }, viewerPermissions, tx);
      await audit(tx, {
        actorId: actor.id,
        action: 'USER_CREATED',
        entityId: user.id,
        after: { email, name, role, isActive: true, driverId, viewerPermissions },
        reason,
      });
      return toPublicUser(user);
    });
  } catch (err) {
    return rethrowUniqueViolations(err);
  }
}

async function listUsers(actor, { role, isActive } = {}) {
  requireOwner(actor);
  const where = {};
  if (role !== undefined) {
    if (!isRole(role)) fail(400, `role must be one of: ${ROLES.join(', ')}`);
    where.role = role;
  }
  if (isActive !== undefined) {
    if (isActive !== 'true' && isActive !== 'false') fail(400, 'isActive must be true or false');
    where.isActive = isActive === 'true';
  }
  return (await users.listPublic(where)).map(toPublicUser);
}

const UPDATABLE_FIELDS = ['name', 'role', 'isActive', 'canApprovePayroll', 'password', 'driverId', 'viewerPermissions'];
// Any change to these revokes existing sessions so stale grants cannot linger in issued tokens.
const SESSION_FIELDS = new Set(['role', 'isActive', 'driverId', 'viewerPermissions', 'passwordChanged']);

function sameValue(a, b) {
  return Array.isArray(a) ? JSON.stringify(a) === JSON.stringify(b) : a === b;
}

async function updateUser(actor, userId, input, action = 'USER_UPDATED') {
  requireOwner(actor);
  const id = text(userId, 'userId', 100);
  rejectUnknownFields(input, [...UPDATABLE_FIELDS, 'reason']);
  const reason = text(input.reason, 'reason', 1000);
  rejectPayrollGrant(input.canApprovePayroll);

  const requested = {};
  if (input.name !== undefined) requested.name = text(input.name, 'name', 200);
  if (input.role !== undefined) requested.role = validateStaffRole(input.role);
  if (input.isActive !== undefined) requested.isActive = optionalBoolean(input.isActive, 'isActive');
  if (input.driverId !== undefined) requested.driverId = driverIdInput(input.driverId);
  if (input.viewerPermissions !== undefined) requested.viewerPermissions = viewerPermissionsInput(input.viewerPermissions);
  const passwordHash = input.password !== undefined ? await hashPassword(input.password) : undefined;
  if (!Object.keys(requested).length && !passwordHash && input.canApprovePayroll === undefined) fail(400, 'No changes supplied');

  try {
    return await serializable(async (tx) => {
      const row = await users.findPublicById(id, tx);
      if (!row) fail(404, 'User not found');
      const publicRow = toPublicUser(row);
      const current = { ...publicRow, viewerPermissions: publicRow.permissions, canApprovePayroll: row.canApprovePayroll };

      if (current.role === 'OWNER') {
        if (requested.role !== undefined && requested.role !== 'OWNER') fail(409, 'The sole Owner cannot change role');
        if (requested.isActive === false) fail(409, 'The sole Owner cannot be deactivated');
      }

      const finalRole = requested.role ?? current.role;
      if (finalRole === 'DRIVER') {
        const finalDriverId = requested.driverId !== undefined ? requested.driverId : current.driverId;
        if (!finalDriverId) fail(400, 'DRIVER users require driverId (internal id of an active driver)');
        if (finalDriverId !== current.driverId || current.role !== 'DRIVER') await assertLinkableDriver(tx, finalDriverId, id);
        requested.driverId = finalDriverId;
      } else {
        if (requested.driverId) fail(400, 'driverId is only allowed for DRIVER users');
        requested.driverId = null;
      }
      if (finalRole === 'VIEWER') {
        if (requested.viewerPermissions === undefined) requested.viewerPermissions = current.viewerPermissions;
      } else {
        if (requested.viewerPermissions && requested.viewerPermissions.length) fail(400, 'viewerPermissions are only allowed for VIEWER users');
        requested.viewerPermissions = [];
      }
      // Legacy grants are cleared on any write rather than left dormant.
      requested.canApprovePayroll = false;

      const before = {};
      const after = {};
      for (const [key, value] of Object.entries(requested)) {
        if (!sameValue(current[key], value)) {
          before[key] = current[key];
          after[key] = value;
        }
      }
      if (passwordHash) {
        before.passwordChanged = false;
        after.passwordChanged = true;
      }
      if (!Object.keys(after).length) return toPublicUser(row);

      const data = {};
      for (const key of ['name', 'role', 'isActive', 'driverId', 'canApprovePayroll']) {
        if (key in after) data[key] = after[key];
      }
      if (passwordHash) data.passwordHash = passwordHash;
      if (Object.keys(after).some((k) => SESSION_FIELDS.has(k))) data.tokenVersion = { increment: 1 };

      const updated = await users.update(id, data, 'viewerPermissions' in after ? after.viewerPermissions : undefined, tx);
      await audit(tx, { actorId: actor.id, action, entityId: id, before, after, reason });
      return toPublicUser(updated);
    });
  } catch (err) {
    return rethrowUniqueViolations(err);
  }
}

function deactivateUser(actor, userId, reason) {
  return updateUser(actor, userId, { isActive: false, reason }, 'USER_DEACTIVATED');
}

module.exports = {
  BCRYPT_COST,
  PASSWORD_MIN_BYTES,
  PASSWORD_MAX_BYTES,
  STAFF_ROLES,
  normalizeEmail,
  validatePassword,
  hashPassword,
  login,
  createStaffUser,
  listUsers,
  updateUser,
  deactivateUser,
};
