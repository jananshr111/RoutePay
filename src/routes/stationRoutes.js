const express = require('express');
const controller = require('../controllers/stationController');
const importController = require('../controllers/importController');
const upload = require('../middleware/upload');
const { authenticate, authorize, authorizeRead } = require('../middleware/auth');
const { integrationOrUser } = require('../middleware/integrationAuth');

const router = express.Router();
const operators = [authenticate, authorize('OWNER', 'OPERATIONS')];

// Human-only: API keys are never accepted for imports or completing induction.
router.post('/import', ...operators, upload.single('file'), importController.uploadStation);
router.post('/cycles/:cycleId/complete-induction', ...operators, controller.completeInduction);
router.get('/cycles/:cycleId/progress', authenticate, authorizeRead('OPERATIONS_READ', 'OPERATIONS'), controller.progress);

// Station induct system (x-api-key with STATION_INDUCT) or an OWNER/OPERATIONS user.
router.post('/induct-events', integrationOrUser('STATION_INDUCT'), controller.ingestInduct);

module.exports = router;
