const service = require('./service');
const { asyncHandler } = require('../../middleware/errorHandler');

const create = asyncHandler(async (req, res) => {
  const { credential, apiKey } = await service.createCredential(req.body, req.user.id);
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ credential, apiKey, notice: 'Store this API key now; it cannot be retrieved again.' });
});
const list = asyncHandler(async (req, res) => res.json(await service.listCredentials(req.query)));
const revoke = asyncHandler(async (req, res) => res.json(await service.revokeCredential(req.params.id, req.body, req.user.id)));

module.exports = { create, list, revoke };
