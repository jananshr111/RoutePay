const service = require('../services/ownerConfigService');
const { asyncHandler } = require('../middleware/errorHandler');
const { hasViewerPermission } = require('../middleware/auth');

// Owner sees rates and budgets; Operations never does; a Viewer only with FINANCIAL_READ.
function canSeeFinancialConfig(user) {
  return user.role === 'OWNER' || hasViewerPermission(user, 'FINANCIAL_READ');
}

const createCycle = asyncHandler(async (req, res) => {
  res.status(201).json(await service.createCycleWithConfig(req.body, req.user.id));
});

const updateConfig = asyncHandler(async (req, res) => {
  const { changes, reason } = req.body || {};
  res.json(await service.updateCycleConfig(req.params.cycleId, changes, req.user.id, reason));
});

const getConfig = asyncHandler(async (req, res) => {
  res.json(await service.getCycleConfig(req.params.cycleId, { includeFinancial: canSeeFinancialConfig(req.user) }));
});

const getHistory = asyncHandler(async (req, res) => {
  res.json(await service.getConfigHistory(req.params.cycleId));
});

const createDraft = asyncHandler(async (req, res) => {
  res.status(201).json(await service.createConfigDraft(req.params.cycleId, req.body, req.user.id));
});

const listVersions = asyncHandler(async (req, res) => {
  res.json(await service.listConfigVersions(req.params.cycleId));
});

const publishVersion = asyncHandler(async (req, res) => {
  const { reason } = req.body || {};
  res.json(await service.publishConfigVersion(req.params.cycleId, req.params.version, req.user.id, reason));
});

module.exports = { createCycle, updateConfig, getConfig, getHistory, createDraft, listVersions, publishVersion };
