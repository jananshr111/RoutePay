const { ImportValidationError } = require('../services/importService');
const workflow = require('../services/importWorkflowService');
const { asyncHandler } = require('../middleware/errorHandler');

function handler(kind) {
  return asyncHandler(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'file is required (multipart field name: file)' });
    try {
      return res.json(await workflow.runApprovedImport(kind, { actorId: req.user.id, body: req.body, file: req.file }));
    } catch (err) {
      if (err instanceof ImportValidationError) {
        return res.status(422).json({ error: err.message, errorCount: err.errorCount, errors: err.errors, applied: 0 });
      }
      throw err;
    }
  });
}

const uploadStation = handler('STATION');
const uploadAssignments = handler('ASSIGNMENTS');
const uploadReturns = handler('RETURNS');

module.exports = { uploadStation, uploadAssignments, uploadReturns, requireImportApproval: workflow.requireImportApproval };
