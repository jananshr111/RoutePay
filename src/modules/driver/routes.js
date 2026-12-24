const express = require('express');
const controller = require('./controller');
const { authenticate, authorize, authorizeRead } = require('../../middleware/auth');

// Mounted at /api with per-route middleware only. API keys are never accepted.
const router = express.Router();
const operators = [authenticate, authorize('OWNER', 'OPERATIONS')];
const driver = [authenticate, authorize('DRIVER')];

router.post('/assignments/route-authorizations', ...operators, controller.createAuthorization);
router.get('/assignments/route-authorizations', authenticate, authorizeRead('OPERATIONS_READ', 'OPERATIONS'), controller.listAuthorizations);
router.post('/assignments/route-authorizations/:id/revoke', ...operators, controller.revokeAuthorization);

router.get('/driver/routes', ...driver, controller.myRoutes);
router.get('/driver/routes/:authorizationId/shipments', ...driver, controller.availableShipments);
router.post('/driver/claims', ...driver, controller.claim);
router.get('/driver/assignments', ...driver, controller.myAssignments);
router.post('/driver/assignments/:id/results', ...driver, controller.results);
router.get('/driver/history', ...driver, controller.myHistory);
router.get('/driver/earnings', ...driver, controller.myEarnings);

module.exports = router;
