const service = require('../services/onRoadIntegrationService');
const { asyncHandler } = require('../middleware/errorHandler');
const { principalView, principalScope } = require('../middleware/integrationAuth');

const ingestAssignment = asyncHandler(async (req, res) => {
  const result = await service.ingestAssignmentEvent(req.body, req.principal.actor, principalScope(req));
  res.status(result.rejected ? 409 : result.duplicate ? 200 : 201).json(principalView(req, result));
});
const ingestReturn = asyncHandler(async (req, res) => {
  const result = await service.ingestReturnEvent(req.body, req.principal.actor, principalScope(req));
  res.status(result.duplicate ? 200 : 201).json(principalView(req, result));
});

module.exports = { ingestAssignment, ingestReturn };
