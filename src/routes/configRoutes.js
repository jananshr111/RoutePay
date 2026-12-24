const express = require('express');
const controller = require('../controllers/configController');
const { authenticate, authorize, authorizeRead } = require('../middleware/auth');

const router = express.Router();

// Only Owner may create, change or publish financial rules, budgets and targets.
router.post('/cycles', authenticate, authorize('OWNER'), controller.createCycle);
router.patch('/cycles/:cycleId', authenticate, authorize('OWNER'), controller.updateConfig);
router.get('/cycles/:cycleId', authenticate, authorizeRead('CONFIG_READ', 'OPERATIONS'), controller.getConfig);
router.get('/cycles/:cycleId/history', authenticate, authorize('OWNER'), controller.getHistory);
router.get('/cycles/:cycleId/versions', authenticate, authorize('OWNER'), controller.listVersions);
router.post('/cycles/:cycleId/versions', authenticate, authorize('OWNER'), controller.createDraft);
router.post('/cycles/:cycleId/versions/:version/publish', authenticate, authorize('OWNER'), controller.publishVersion);

module.exports = router;
