const prisma = require('../config/prisma');
const { fail } = require('./validation');
async function serializable(fn) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try { return await prisma.$transaction(fn, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 60000 }); }
    // A waiting SERIALIZABLE transaction can retain a pre-lock snapshot.
    // Retry unique conflicts too so concurrent identical events can replay
    // the committed idempotency row; genuine conflicts still return 409.
    catch (err) { if (!['P2034', 'P2002'].includes(err.code) || attempt === 4) throw err; }
  }
}
async function lockCycle(tx, cycleId) {
  const rows = await tx.$queryRaw`SELECT * FROM "Cycle" WHERE "id" = ${cycleId} FOR UPDATE`;
  if (!rows.length) fail(404, 'Cycle not found');
  return rows[0];
}
module.exports = { serializable, lockCycle };
