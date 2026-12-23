const express = require('express');
const controller = require('../controllers/authController');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

router.post('/login', controller.login);
router.get('/me', authenticate, controller.me);

// User management is Owner-only: no other role may create users or change
// roles/permissions, which rules out Admin self-escalation.
router.get('/users', authenticate, authorize('OWNER'), controller.listUsers);
router.post('/users', authenticate, authorize('OWNER'), controller.createStaffUser);
router.patch('/users/:id', authenticate, authorize('OWNER'), controller.updateUser);
router.post('/users/:id/deactivate', authenticate, authorize('OWNER'), controller.deactivateUser);

module.exports = router;
