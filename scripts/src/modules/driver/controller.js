const service = require('./service');
const { asyncHandler } = require('../../middleware/errorHandler');
const { stripFinancial } = require('../../domain/permissions');

// Only a human OWNER sees the authorization's config snapshot rates.
const ownerView = (req, value) => (req.user.role === 'OWNER' ? value : stripFinancial(value));

const createAuthorization = asyncHandler(async (req, res) => res.status(201).json(ownerView(req, await service.createRouteAuthorization(req.body, req.user.id))));
const revokeAuthorization = asyncHandler(async (req, res) => res.json(ownerView(req, await service.revokeRouteAuthorization(req.params.id, req.body, req.user.id))));
const listAuthorizations = asyncHandler(async (req, res) => res.json(ownerView(req, await service.listRouteAuthorizations(req.query))));

const myRoutes = asyncHandler(async (req, res) => res.json(await service.listMyRoutes(req.user.id)));
const availableShipments = asyncHandler(async (req, res) => res.json(await service.listAvailableShipments(req.user.id, req.params.authorizationId, req.query)));
const claim = asyncHandler(async (req, res) => {
  const result = await service.claimShipments(req.user.id, req.body);
  res.status(result.duplicate ? 200 : 201).json(result);
});
const results = asyncHandler(async (req, res) => {
  const result = await service.submitResults(req.user.id, req.params.id, req.body);
  res.status(result.duplicate ? 200 : 201).json(result);
});
const myAssignments = asyncHandler(async (req, res) => res.json(await service.listMyAssignments(req.user.id, req.query)));
const myHistory = asyncHandler(async (req, res) => res.json(await service.listMyAssignments(req.user.id, req.query, { history: true })));
const myEarnings = asyncHandler(async (req, res) => res.json(await service.myEarnings(req.user.id, req.query)));

module.exports = { createAuthorization, revokeAuthorization, listAuthorizations, myRoutes, availableShipments, claim, results, myAssignments, myHistory, myEarnings };
