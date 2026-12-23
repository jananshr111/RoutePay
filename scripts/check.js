#!/usr/bin/env node
// Syntax-checks every project .js file. Native Node uses `node --check`;
// Bun's `--check` means TypeScript type-checking, so under Bun each file is
// compiled (never executed) with `new Function` using the CommonJS wrapper.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['src', 'scripts', 'tests'];
const SKIP = new Set(['node_modules', '.git', '.prisma']);
const isBun = Boolean(process.versions.bun);

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (entry.isFile() && /\.(c?js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function compileInProcess(file) {
  const source = fs.readFileSync(file, 'utf8').replace(/^#!.*/, '');
  try {
    new Function('exports', 'require', 'module', '__filename', '__dirname', source);
    return null;
  } catch (err) {
    return `${err.name}: ${err.message}`;
  }
}

function checkWithNode(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.error) return result.error.message;
  return result.status === 0 ? null : (result.stderr || result.stdout || `exit ${result.status}`).trim();
}

const files = [
  ...fs.readdirSync(ROOT).filter((f) => /\.(c?js)$/.test(f)).map((f) => path.join(ROOT, f)),
  ...DIRS.map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d)).flatMap((d) => collect(d, [])),
].sort();

const failures = [];
for (const file of files) {
  const error = isBun ? compileInProcess(file) : checkWithNode(file);
  if (error) failures.push({ file: path.relative(ROOT, file), error });
}

console.log(`check: ${files.length} file(s) via ${isBun ? 'in-process compile (Bun runtime)' : `node --check (Node ${process.version})`}`);
for (const { file, error } of failures) console.error(`FAIL ${file}\n${error}\n`);
if (failures.length) {
  console.error(`check: ${failures.length} file(s) with syntax errors`);
  process.exit(1);
}
console.log('check: all files parse');
