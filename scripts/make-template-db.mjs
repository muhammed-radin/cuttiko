/**
 * Creates an empty, schema-initialized SQLite database used as the
 * first-run template inside packaged desktop builds.
 *
 * Steps:
 *   1. `prisma migrate diff` renders the current schema as SQL.
 *   2. `prisma db execute --url` applies it to a fresh `db/template.db`.
 *
 * The postbuild step copies the template into the standalone bundle and
 * the Electron shell seeds `<userData>/cuttiko.db` from it on first
 * launch - so packaged installs get correct tables without shipping any
 * dev data.
 *
 * Cross-platform: no shell builtins, works on Windows / Linux / macOS.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const template = join(root, 'db', 'template.db');
const sqlFile = join(root, 'db', 'template.sql');

mkdirSync(dirname(template), { recursive: true });
for (const sidecar of ['', '-journal', '-wal', '-shm']) {
  rmSync(template + sidecar, { force: true });
}
rmSync(sqlFile, { force: true });

function run(args, label) {
  const res = spawnSync('npx', args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    cwd: root,
  });
  if (res.status !== 0) {
    console.error(`[template-db] ${label} failed (exit ${res.status ?? 'unknown'}).`);
    if (res.stderr) console.error(String(res.stderr).slice(0, 2000));
    process.exit(1);
  }
  return res;
}

// 1. Render the Prisma datamodel as SQL.
const diff = run(
  ['prisma', 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', 'prisma/schema.prisma', '--script'],
  'migrate diff'
);
writeFileSync(sqlFile, String(diff.stdout ?? ''), 'utf8');

// 2. Apply the SQL to a fresh template database (absolute file URL).
const fileUrl = `file:${template.replace(/\\/g, '/')}`;
run(['prisma', 'db', 'execute', '--file', sqlFile, `--url=${fileUrl}`], 'db execute');

if (!existsSync(template)) {
  console.error('[template-db] Template database was not created.');
  process.exit(1);
}

console.log(`[template-db] Created ${template} (${statSync(template).size} bytes)`);
