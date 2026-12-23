const { authenticate, authorize } = require('./auth');
const { stripFinancial } = require('../domain/permissions');
const { resolveCredential } = require('../modules/integrations/service');

const HUMAN_ROLES = ['OWNER', 'OPERATIONS'];
const WINDOW_MS = 60000;
const LIMIT = Number.parseInt(process.env.INTEGRATION_RATE_LIMIT_PER_MINUTE || '600', 10);
const MAX_TRACKED = 10000;
const windows = new Map();

// Fixed window per credential; bounded map so unique keys cannot grow memory.
function consume(credentialId, now = Date.now()) {
  let w = windows.get(credentialId);
  if (!w || now - w.start >= WINDOW_MS) {
    if (!w && windows.size >= MAX_TRACKED) {
      for (const [id, entry] of windows) if (now - entry.start >= WINDOW_MS) windows.delete(id);
      if (windows.size >= MAX_TRACKED) windows.delete(windows.keys().next().value);
    }
    w = { start: now, count: 0 };
    windows.set(credentialId, w);
  }
  w.count += 1;
  return { allowed: w.count <= LIMIT, retryAfter: Math.ceil((w.start + WINDOW_MS - now) / 1000) };
}

function machine(scope) {
  return async (req, res, next) => {
    try {
      const credential = await resolveCredential(req.headers['x-api-key'], scope);
      if (!credential) return res.status(401).json({ error: 'Invalid, expired or revoked API key' });
      if (credential.forbidden) return res.status(403).json({ error: 'API key is not permitted to perform this action' });
      const limit = consume(credential.id);
      if (!limit.allowed) {
        res.set('Retry-After', String(limit.retryAfter));
        return res.status(429).json({ error: 'Integration rate limit exceeded' });
      }
      req.principal = { kind: 'INTEGRATION', actor: { integrationCredentialId: credential.id }, cycleIds: credential.cycleIds, financial: false };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const human = [
  authenticate,
  authorize(...HUMAN_ROLES),
  (req, res, next) => {
    req.principal = { kind: 'USER', actor: req.user.id, cycleIds: [], financial: req.user.role === 'OWNER' };
    next();
  },
];

// Event routes only: an x-api-key with `scope`, or a JWT for OWNER/OPERATIONS.
function integrationOrUser(scope) {
  const viaKey = machine(scope);
  return (req, res, next) => {
    const hasKey = req.headers['x-api-key'] !== undefined;
    if (hasKey && req.headers.authorization) return res.status(400).json({ error: 'Send either x-api-key or Authorization, not both' });
    if (hasKey) return viaKey(req, res, next);
    let i = 0;
    const step = err => (err ? next(err) : i < human.length ? human[i++](req, res, step) : next());
    return step();
  };
}

function resetRateLimits() { windows.clear(); }

// Only a human OWNER sees financial fields; OPERATIONS and every machine get
// stripped responses, including idempotent replays of an Owner's snapshot.
function principalView(req, value) {
  if (req.principal && req.principal.financial === true) return value;
  return stripFinancial(value);
}

function principalScope(req) {
  return { cycleIds: (req.principal && req.principal.cycleIds) || [] };
}

module.exports = { integrationOrUser, principalView, principalScope, consume, resetRateLimits };
