const express = require('express');
const controller = require('./controller');
const { authenticate, authorize } = require('../../middleware/auth');

// Mounted at /api. Credential management is human-Owner only; API keys are
// never accepted here.
const router = express.Router();
const owner = [authenticate, authorize('OWNER')];
router.post('/integrations/credentials', ...owner, controller.create);
router.get('/integrations/credentials', ...owner, controller.list);
router.post('/integrations/credentials/:id/revoke', ...owner, controller.revoke);

module.exports = router;
