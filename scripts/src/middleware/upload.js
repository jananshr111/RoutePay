const multer = require('multer');
const path = require('path');

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set(['.csv', '.xlsx']);

// Memory storage: nothing touches disk, so there is no temp file to clean up.
const multerInstance = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10, fieldSize: 1024, parts: 12 },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(Object.assign(new Error('Only .csv and .xlsx files are accepted'), { status: 400 }));
    }
    return cb(null, true);
  },
});

const MULTER_STATUS = { LIMIT_FILE_SIZE: 413 };

function single(fieldName) {
  const handler = multerInstance.single(fieldName);
  return (req, res, next) => {
    handler(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const status = MULTER_STATUS[err.code] || 400;
        const message = err.code === 'LIMIT_FILE_SIZE' ? `File exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB limit` : err.message;
        return res.status(status).json({ error: message });
      }
      return next(err);
    });
  };
}

module.exports = { single, MAX_UPLOAD_BYTES, ALLOWED_EXTENSIONS };
