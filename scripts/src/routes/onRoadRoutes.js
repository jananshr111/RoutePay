const express = require('express');
const controller = require('../controllers/onRoadController');
const importController = require('../controllers/importController');
const upload = require('../middleware/upload');
const { authenticate, authorize } = require('../middleware/auth');
const { integrationOrUser } = require('../middleware/integrationAuth');

const router = express.Router();
const operators = [authenticate, authorize('OWNER', 'OPERATIONS')];

// On-Road Application feed (x-api-key with the matching scope) or an OWNER/OPERATIONS user.
router.post('/assignment-events', integrationOrUser('ON_ROAD_ASSIGN'), controller.ingestAssignment);
router.post('/return-events', integrationOrUser('ON_ROAD_RETURN'), controller.ingestReturn);

// CSV/Excel fallback when there is no direct feed; human-only.
router.post('/import/assignments', ...operators, upload.single('file'), importController.uploadAssignments);
router.post('/import/returns', ...operators, upload.single('file'), importController.uploadReturns);

module.exports = router;
