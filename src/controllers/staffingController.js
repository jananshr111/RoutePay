const engine = require('../services/routePlanningStaffingEngine');
const { asyncHandler } = require('../middleware/errorHandler');

const preview = asyncHandler(async (req, res) => {
  res.json(await engine.evaluateCycleStaffing(req.params.cycleId, undefined, { persist: false }));
});

const evaluate = asyncHandler(async (req, res) => {
  res.json(await engine.evaluateCycleStaffing(req.params.cycleId));
});

const listExceptions = asyncHandler(async (req, res) => {
  const { status, type } = req.query;
  res.json(await engine.listExceptions(req.params.cycleId, { status, type }));
});

const resolveException = asyncHandler(async (req, res) => {
  const { status, reason } = req.body || {};
  res.json(await engine.resolveException(req.params.id, req.user.id, status, reason));
});

module.exports = { preview, evaluate, listExceptions, resolveException };
