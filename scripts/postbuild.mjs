// Copies static assets into the standalone server output.
// Cross-platform replacement for `cp -r ...` (works on Linux, macOS, Windows).
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const standalone = join(root, '.next', 'standalone');

if (!existsSync(standalone)) {
  console.log('[postbuild] No standalone output found — skipping asset copy.');
  process.exit(0);
}

const copies = [
  [join(root, '.next', 'static'), join(standalone, '.next', 'static')],
  [join(root, 'public'), join(standalone, 'public')],
];

for (const [src, dest] of copies) {
  if (existsSync(src)) {
    cpSync(src, dest, { recursive: true });
    console.log(`[postbuild] Copied ${src} -> ${dest}`);
  }
}

// Bundled first-run template DB for the Electron desktop shell:
// seeded to <userData>/cuttiko.db on first launch.
const templateDb = join(root, 'db', 'template.db');
if (existsSync(templateDb)) {
  cpSync(templateDb, join(standalone, 'prisma-template.db'));
  console.log('[postbuild] Copied first-run template DB into standalone.');
}

console.log('[postbuild] Done.');
