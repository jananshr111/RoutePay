const { fail } = require('./validation');

// Every business mutation has exactly one authenticated human or machine source.
function auditData(actor) {
  if (typeof actor === 'string' && actor.trim()) return { actorId: actor };
  if (actor && typeof actor.integrationCredentialId === 'string' && actor.integrationCredentialId && !actor.actorId) {
    return { integrationCredentialId: actor.integrationCredentialId };
  }
  if (actor && typeof actor.id === 'string' && actor.id && !actor.integrationCredentialId) return { actorId: actor.id };
  fail(400, 'An authenticated audit actor is required');
}
module.exports = { auditData };
