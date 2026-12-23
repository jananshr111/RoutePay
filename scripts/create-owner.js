#!/usr/bin/env node
/**
 * One-time CLI to create the single RoutePay Owner account.
 *
 * Preferred (keeps the password out of shell history and `ps` output):
 *   OWNER_EMAIL=owner@example.com OWNER_NAME="Owner Name" OWNER_PASSWORD='...' node scripts/create-owner.js
 *
 * Flags --email / --name are also accepted. --password is accepted but
 * discouraged; OWNER_PASSWORD wins when both are set.
 *
 * Password: 12-72 bytes (UTF-8). Exactly one Owner may exist: this is checked
 * inside a serializable transaction and enforced by a partial unique index, so
 * two concurrent runs cannot both succeed.
 */
require('dotenv').config({ path: require('fs').existsSync('.env.local') ? '.env.local' : '.env' });
const prisma = require('../src/config/prisma');
const { normalizeEmail, hashPassword } = require('../src/services/authService');
const { text } = require('../src/utils/validation');
const { serializable } = require('../src/utils/transaction');

const ALLOWED_FLAGS = new Set(['email', 'name', 'password']);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const [rawKey, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (!ALLOWED_FLAGS.has(rawKey)) throw new Error(`Unknown flag --${rawKey}`);
    const value = inline !== undefined ? inline : argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${rawKey} requires a value`);
    out[rawKey] = value;
  }
  return out;
}

function exitWith(message) {
  console.error(message);
  process.exitCode = 1;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    return exitWith(`${err.message}\nUsage: OWNER_PASSWORD=... node scripts/create-owner.js --email <email> [--name "Full Name"]`);
  }

  if (args.password && process.env.OWNER_PASSWORD) {
    console.warn('Both OWNER_PASSWORD and --password given; using OWNER_PASSWORD.');
  } else if (args.password) {
    console.warn('Warning: --password may be recorded in shell history; prefer the OWNER_PASSWORD env var.');
  }
  const password = process.env.OWNER_PASSWORD || args.password;
  const rawEmail = args.email || process.env.OWNER_EMAIL;
  const rawName = args.name || process.env.OWNER_NAME || 'Owner';

  if (!rawEmail || !password) {
    return exitWith('Usage: OWNER_PASSWORD=... node scripts/create-owner.js --email <email> [--name "Full Name"]');
  }

  let email, name, passwordHash;
  try {
    email = normalizeEmail(rawEmail);
    name = text(rawName, 'name', 200);
    passwordHash = await hashPassword(password);
  } catch (err) {
    return exitWith(`Invalid input: ${err.message}`);
  }

  try {
    const owner = await serializable(async (tx) => {
      const existingOwner = await tx.user.findFirst({ where: { role: 'OWNER' }, select: { id: true } });
      if (existingOwner) throw Object.assign(new Error('An Owner account already exists. There can only be one Owner.'), { status: 409 });
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
        throw Object.assign(new Error(`A user with email ${email} already exists.`), { status: 409 });
      }
      const created = await tx.user.create({
        data: { email, passwordHash, name, role: 'OWNER' },
        select: { id: true, email: true, name: true, role: true, createdAt: true },
      });
      await tx.auditLog.create({
        data: {
          actorId: created.id,
          action: 'OWNER_CREATED',
          entityType: 'User',
          entityId: created.id,
          after: { email, name, role: 'OWNER', isActive: true },
          reason: 'Initial Owner bootstrap via create-owner CLI',
        },
      });
      return created;
    });
    console.log('Owner account created:');
    console.log(JSON.stringify(owner, null, 2));
  } catch (err) {
    if (err.status === 409) return exitWith(`Refusing to create Owner: ${err.message}`);
    // Lost a race to a concurrent run: the partial unique index (one OWNER) or
    // the email unique constraint rejected the insert after retries.
    if (err.code === 'P2002') return exitWith('Refusing to create Owner: an Owner or a user with this email was created concurrently.');
    if (err.code === 'P2034') return exitWith('Could not create Owner due to a concurrent transaction conflict; re-run to check state.');
    throw err;
  }
}

main()
  .catch((err) => {
    console.error('Failed to create Owner account:', err.message || err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
