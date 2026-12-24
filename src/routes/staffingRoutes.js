const express = require('express');
const controller = require('../controllers/staffingController');
const { authenticate, authorize, authorizeRead } = require('../middleware/auth');

const router = express.Router();

const read = authorizeRead('OPERATIONS_READ', 'OPERATIONS');
const write = authorize('OWNER', 'OPERATIONS');

router.get('/cycles/:cycleId/evaluate', authenticate, read, controller.preview);
router.post('/cycles/:cycleId/evaluate', authenticate, write, controller.evaluate);
router.get('/cycles/:cycleId/exceptions', authenticate, read, controller.listExceptions);
router.post('/exceptions/:id/resolve', authenticate, write, controller.resolveException);

module.exports = router;
