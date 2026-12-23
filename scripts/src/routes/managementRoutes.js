const express = require('express');
const controller = require('../controllers/managementController');
const { authenticate, authorize, authorizeRead } = require('../middleware/auth');

const router = express.Router();

// DRIVER is deliberately absent from every generic management endpoint.
const operationsRead = authorizeRead('OPERATIONS_READ', 'OPERATIONS');
// Cycle lists carry no money and are needed to pick a cycle for any scoped report.
const cycleListRead = authorizeRead(['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ'], 'OPERATIONS');
const financialRead = authorizeRead('FINANCIAL_READ');
const auditRead = authorizeRead('AUDIT_READ');
const ownerOnly = authorize('OWNER');

router.use(authenticate);

router.get('/drivers', operationsRead, controller.listDrivers);
router.post('/drivers', ownerOnly, controller.createDriver);
router.get('/drivers/:id', operationsRead, controller.getDriver);
router.patch('/drivers/:id', ownerOnly, controller.updateDriver);
router.delete('/drivers/:id', ownerOnly, controller.deactivateDriver);

router.get('/cycles', cycleListRead, controller.listCycles);
router.get('/cycles/:cycleId/routes', operationsRead, controller.listRoutes);
router.get('/cycles/:cycleId/shipments', operationsRead, controller.listShipments);
router.get('/cycles/:cycleId/assignments', operationsRead, controller.listAssignments);
router.post('/cycles/:cycleId/close', ownerOnly, controller.closeCycle);

router.get('/reports/cycles/:cycleId/operational', operationsRead, controller.operationalReport);
router.get('/reports/cycles/:cycleId/financial', financialRead, controller.financialReport);
router.get('/reports/weekly', financialRead, controller.weeklyReport);
// Multi-station, multi-cycle, Cairo-day period reports. Operational carries no money.
router.get('/reports/scope/operational', operationsRead, controller.scopeOperationalReport);
router.get('/reports/scope/financial', financialRead, controller.scopeFinancialReport);

router.post('/import-approvals', ownerOnly, controller.createImportApproval);
router.get('/import-approvals', ownerOnly, controller.listImportApprovals);
router.post('/import-approvals/:id/revoke', ownerOnly, controller.revokeImportApproval);

router.get('/audit-logs', auditRead, controller.listAuditLogs);

module.exports = router;
