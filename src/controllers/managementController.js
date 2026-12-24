const service = require('../services/managementService');
const scopeReports = require('../services/scopeReportService');
const { asyncHandler } = require('../middleware/errorHandler');

const respond = (status, fn) => asyncHandler(async (req, res) => res.status(status).json(await fn(req)));
const ok = (fn) => respond(200, fn);

module.exports = {
  listDrivers: ok((req) => service.listDrivers(req.query)),
  getDriver: ok((req) => service.getDriver(req.params.id)),
  createDriver: respond(201, (req) => service.createDriver(req.user, req.body)),
  updateDriver: ok((req) => service.updateDriver(req.user, req.params.id, req.body)),
  deactivateDriver: ok((req) => service.deactivateDriver(req.user, req.params.id)),
  listCycles: ok((req) => service.listCycles(req.query)),
  listRoutes: ok((req) => service.listRoutes(req.params.cycleId, req.query)),
  listShipments: ok((req) => service.listShipments(req.params.cycleId, req.query)),
  listAssignments: ok((req) => service.listAssignments(req.params.cycleId, req.query)),
  closeCycle: ok((req) => service.closeCycle(req.user, req.params.cycleId, req.body)),
  operationalReport: ok((req) => service.operationalReport(req.params.cycleId)),
  financialReport: ok((req) => service.financialReport(req.params.cycleId)),
  weeklyReport: ok((req) => service.weeklyReport(req.query)),
  scopeOperationalReport: ok((req) => scopeReports.operational(req.query)),
  scopeFinancialReport: ok((req) => scopeReports.financial(req.query)),
  createImportApproval: respond(201, (req) => service.createImportApproval(req.user, req.body)),
  listImportApprovals: ok((req) => service.listImportApprovals(req.query)),
  revokeImportApproval: ok((req) => service.revokeImportApproval(req.user, req.params.id, req.body)),
  listAuditLogs: ok((req) => service.listAuditLogs(req.user, req.query)),
};
