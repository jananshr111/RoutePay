const users = require('../repositories/userRepository');
const { verifyToken } = require('../utils/jwt');
const { ROLES, VIEWER_PERMISSIONS, isRole, isViewerPermission, stripFinancial } = require('../domain/permissions');

const READ_METHODS = new Set(['GET', 'HEAD']);

function unauthorized(res, message) {
  return res.status(401).json({ error: message });
}

function forbidden(res, message = 'You are not permitted to perform this action') {
  return res.status(403).json({ error: message });
}

function toRequestUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    // Legacy flag, permanently false: use canApprovePayroll(user), which is OWNER-only.
    canApprovePayroll: false,
    driverId: user.driverId ?? null,
    permissions: user.role === 'VIEWER'
      ? user.viewerPermissions.map((p) => p.permission).filter(isViewerPermission)
      : [],
  };
}

async function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const match = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/.exec(header);
  if (!match) return unauthorized(res, 'Missing or malformed Authorization header');

  let payload;
  try {
    payload = verifyToken(match[1]);
  } catch (err) {
    return unauthorized(res, 'Invalid or expired token');
  }
  if (!payload || typeof payload.sub !== 'string' || !payload.sub || !Number.isSafeInteger(payload.ver) || payload.ver < 0) {
    return unauthorized(res, 'Invalid or expired token');
  }

  try {
    const user = await users.findForAuth(payload.sub);
    if (!user || !user.isActive) return unauthorized(res, 'Account is inactive or no longer exists');
    // Role, driver link, permission, activation and password changes bump tokenVersion.
    if (user.tokenVersion !== payload.ver) return unauthorized(res, 'Invalid or expired token');
    if (!isRole(user.role)) return unauthorized(res, 'Account role is no longer supported');
    if (user.role === 'DRIVER' && (!user.driverId || !user.driver || !user.driver.isActive)) {
      return unauthorized(res, 'Driver account is not linked to an active driver');
    }
    req.user = toRequestUser(user);
    return next();
  } catch (err) {
    return next(err);
  }
}

function assertRoles(fnName, roles, { allowEmpty = false } = {}) {
  const unknown = roles.filter((r) => !isRole(r));
  if ((!allowEmpty && roles.length === 0) || unknown.length) {
    // Programming error: surface at route registration, not per request.
    throw new Error(`${fnName}() called with invalid roles: ${unknown.join(', ') || '(none)'}`);
  }
  if (roles.includes('VIEWER')) {
    throw new Error(`${fnName}() must not list VIEWER; use authorizeRead(permission, ...) so access depends on a grant`);
  }
}

function activeUser(req, res) {
  if (!req.user) return unauthorized(res, 'Not authenticated');
  if (req.user.isActive !== true) return unauthorized(res, 'Account is inactive or no longer exists');
  return null;
}

function authorize(...allowedRoles) {
  assertRoles('authorize', allowedRoles);
  return (req, res, next) => {
    const rejected = activeUser(req, res);
    if (rejected) return rejected;
    if (!allowedRoles.includes(req.user.role)) return forbidden(res);
    return next();
  };
}

function hasViewerPermission(user, permission) {
  return Boolean(user && user.role === 'VIEWER' && Array.isArray(user.permissions) && user.permissions.includes(permission));
}

// OWNER always passes, listed roles pass, VIEWER passes only on a GET/HEAD
// with one of the given permissions. `permission` may be one string or an array (any-of).
function authorizeRead(permission, ...allowedRoles) {
  const permissions = [].concat(permission);
  const invalid = permissions.filter((p) => !isViewerPermission(p));
  if (!permissions.length || invalid.length) {
    throw new Error(`authorizeRead() called with invalid permission: ${invalid.join(', ') || '(none)'}; expected one of ${VIEWER_PERMISSIONS.join(', ')}`);
  }
  assertRoles('authorizeRead', allowedRoles, { allowEmpty: true });
  return (req, res, next) => {
    const rejected = activeUser(req, res);
    if (rejected) return rejected;
    const { role } = req.user;
    if (role === 'OWNER' || allowedRoles.includes(role)) return next();
    if (role === 'VIEWER' && READ_METHODS.has(req.method) && permissions.some((p) => hasViewerPermission(req.user, p))) {
      return next();
    }
    return forbidden(res);
  };
}

function canApprovePayroll(user) {
  return Boolean(user && user.role === 'OWNER' && user.isActive === true);
}

function authorizePayrollApproval(req, res, next) {
  if (!req.user) return unauthorized(res, 'Not authenticated');
  if (!canApprovePayroll(req.user)) return forbidden(res, 'You are not permitted to approve payroll');
  return next();
}

module.exports = {
  ROLES,
  authenticate,
  authorize,
  authorizeRead,
  authorizePayrollApproval,
  canApprovePayroll,
  hasViewerPermission,
  stripFinancial,
};
