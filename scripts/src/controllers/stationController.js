const service = require('../services/stationIntegrationService');
const { asyncHandler } = require('../middleware/errorHandler');
const { principalView, principalScope } = require('../middleware/integrationAuth');

const ingestInduct = asyncHandler(async (req, res) => {
  const { shipmentId, routeId, cycleId, inductedAt, sourceEventId } = req.body || {};
  if (!shipmentId || !routeId || !cycleId || !inductedAt || !sourceEventId) {
    return res.status(400).json({ error: 'shipmentId, routeId, cycleId, inductedAt and sourceEventId are required' });
  }
  const result = await service.ingestInductEvent({ shipmentId, routeId, cycleId, inductedAt, sourceEventId }, req.principal.actor, principalScope(req));
  res.status(result.duplicate ? 200 : 201).json(principalView(req, result));
});

const completeInduction = asyncHandler(async (req, res) => {
  const cycle = await service.completeInduction(req.params.cycleId, req.user.id);
  res.json(cycle);
});

const progress = asyncHandler(async (req, res) => {
  const result = await service.getInductionProgress(req.params.cycleId);
  res.json(result);
});

module.exports = { ingestInduct, completeInduction, progress };
