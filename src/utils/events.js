const { createHash } = require('crypto');
const { fail } = require('./validation');
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !(value instanceof Date)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
function hash(value) { return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex'); }
async function replay(tx, endpoint, sourceEventId, event) {
  const key = `${endpoint}:${sourceEventId}`;
  const existing = await tx.idempotencyKey.findUnique({ where: { key } });
  if (!existing) return null;
  if (existing.requestHash !== hash(event)) fail(409, 'Source event ID has already been used with a different payload');
  return { ...existing.responseSnapshot, duplicate: true };
}
async function remember(tx, endpoint, sourceEventId, event, response) {
  await tx.idempotencyKey.create({ data: { key: `${endpoint}:${sourceEventId}`, endpoint, requestHash: hash(event), responseSnapshot: JSON.parse(JSON.stringify(response)) } });
  return response;
}
module.exports = { hash, replay, remember };
