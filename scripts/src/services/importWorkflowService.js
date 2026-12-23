const fs = require('fs/promises');
const repo = require('../repositories/importRepository');
const importService = require('./importService');
const { text, fail } = require('../utils/validation');

const RUNNERS = {
  STATION: importService.importStation,
  ASSIGNMENTS: importService.importAssignments,
  RETURNS: importService.importReturns,
};

// The approval must be for this import kind, unrevoked, unexpired, and issued
// by a currently active Owner. Checked before the file is parsed.
async function requireImportApproval(kind, body) {
  const id = text((body || {}).importApprovalId, 'importApprovalId', 100);
  const approval = await repo.findApprovalWithApprover(id);
  if (!approval) fail(403, 'Import approval not found');
  if (approval.kind !== kind) fail(403, `Import approval is for ${approval.kind}, not ${kind}`);
  if (approval.revokedAt) fail(403, 'Import approval has been revoked');
  if (approval.expiresAt.getTime() <= Date.now()) fail(403, 'Import approval has expired');
  if (!approval.approvedBy || approval.approvedBy.role !== 'OWNER' || !approval.approvedBy.isActive) {
    fail(403, 'Import approval was not issued by the active Owner');
  }
  return approval;
}

// Uploads use memory storage; this only matters if a disk-backed multer
// instance is ever wired to these handlers.
async function discardUpload(file) {
  if (file && file.path) await fs.unlink(file.path).catch(() => {});
}

// Audit order: IMPORT_<KIND>_STARTED is written before any event is applied,
// so a failure there means nothing was ingested. Each event then commits in
// its own transaction; the report is the source of truth for what applied.
// The closing audit is written after those commits and cannot roll them back,
// so if it fails the report is still returned with auditWarning set.
// ImportValidationError is rethrown (after a best-effort rejection audit) for
// the caller to map; nothing was applied in that case.
async function runApprovedImport(kind, { actorId, body, file }) {
  const run = RUNNERS[kind];
  if (!run) throw new Error(`Unknown import kind: ${kind}`);
  try {
    const approval = await requireImportApproval(kind, body);
    const fileName = String(file.originalname || '');
    const audit = (action, after) => repo.createApprovalAudit({ actorId, action: `IMPORT_${kind}_${action}`, approval, after });

    await audit('STARTED', { fileName, size: file.size });

    let report;
    try {
      report = await run(file.buffer || file.path, file.originalname, actorId);
    } catch (err) {
      if (err instanceof importService.ImportValidationError) {
        await audit('REJECTED', { fileName, errorCount: err.errorCount })
          .catch((auditErr) => console.error('Import rejection audit failed', auditErr));
      }
      throw err;
    }

    const summary = {
      fileName: report.fileName,
      totalRows: report.totalRows,
      events: report.events,
      created: report.created,
      duplicates: report.duplicates,
      rejected: report.rejected,
      failed: report.failed,
    };
    const result = { importApprovalId: approval.id, ...report };
    try {
      await audit('COMPLETED', summary);
    } catch (auditErr) {
      console.error('Import completion audit failed; events above were already committed', auditErr);
      result.auditWarning = 'Events were committed as reported, but the completion audit entry could not be written';
    }
    return result;
  } finally {
    await discardUpload(file);
  }
}

module.exports = { requireImportApproval, runApprovedImport, discardUpload };
