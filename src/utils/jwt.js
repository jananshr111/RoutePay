const jwt = require('jsonwebtoken');

const ALGORITHM = 'HS256';
const ISSUER = 'routepay';
const AUDIENCE = 'routepay-api';
const MIN_SECRET_BYTES = 32;
const KNOWN_PLACEHOLDERS = new Set(['replace-with-a-long-random-secret', 'changeme', 'secret']);

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '12h';

// Fail at startup rather than sign tokens with a guessable key.
if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET, 'utf8') < MIN_SECRET_BYTES || KNOWN_PLACEHOLDERS.has(JWT_SECRET)) {
  throw new Error(`JWT_SECRET must be set to a random value of at least ${MIN_SECRET_BYTES} bytes (e.g. \`node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"\`).`);
}

// Only the subject and token version are trusted from the token; role,
// isActive and permissions are re-read from the DB on every request.
function signToken(user) {
  if (!Number.isSafeInteger(user.tokenVersion) || user.tokenVersion < 0) {
    throw new Error('signToken requires the user row with a non-negative integer tokenVersion');
  }
  return jwt.sign({ ver: user.tokenVersion }, JWT_SECRET, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    audience: AUDIENCE,
    subject: String(user.id),
    expiresIn: JWT_EXPIRES_IN,
  });
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: AUDIENCE,
  });
}

module.exports = { signToken, verifyToken, ISSUER, AUDIENCE };
