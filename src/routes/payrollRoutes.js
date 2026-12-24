const express = require('express');
const controller = require('../controllers/payrollController');
const { authenticate, authorize, authorizeRead, authorizePayrollApproval } = require('../middleware/auth');

const router = express.Router();

// Owner, or a Viewer granted PAYROLL_READ. Drivers use their own earnings endpoints.
const readPayroll = authorizeRead('PAYROLL_READ');
// Operations may trigger calculation and review steps but never sees money.
const operate = authorize('OWNER', 'OPERATIONS');
const owner = authorize('OWNER');

router.get('/', authenticate, readPayroll, controller.list);
router.get('/weekly', authenticate, readPayroll, controller.listWeekly);
router.get('/cycles/:cycleId/summaries', authenticate, readPayroll, controller.listCycleSummaries);
router.get('/:id', authenticate, readPayroll, controller.detail);

router.post('/calculate', authenticate, operate, controller.calculate);
router.post('/roll-up-weekly', authenticate, operate, controller.rollUpWeekly);
router.post('/:id/submit-for-review', authenticate, operate, controller.submitForReview);
router.post('/:id/approve', authenticate, owner, authorizePayrollApproval, controller.approve);
router.post('/:id/lock', authenticate, owner, authorizePayrollApproval, controller.lock);
router.post('/:id/adjustments', authenticate, owner, controller.addAdjustment);

module.exports = router;
