// Copies the runtime third-party files this project depends on (keccak_256 and its
// internal helpers) from @noble/hashes into vendor/noble-hashes/ so the shipped code
// has zero npm runtime dependencies and a minimal auditable surface.
// Source: node_modules/@noble/hashes (exact version pinned in package.json).
// Run via: bun run vendor

import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const SRC_DIR = join(import.meta.dir, 'node_modules', '@noble', 'hashes');
const DEST_DIR = join(import.meta.dir, 'vendor', 'noble-hashes');

// sha3.js is what we import (keccak_256). It internally imports ./_u64.js and
// ./utils.js (verified by inspection of @noble/hashes@2.2.0), so all three are copied.
const FILES = ['sha3.js', '_u64.js', 'utils.js'] as const;

await mkdir(DEST_DIR, { recursive: true });

for (const file of FILES) {
  const src = join(SRC_DIR, file);
  const dest = join(DEST_DIR, file);
  await copyFile(src, dest);
  const { size } = await stat(dest);
  console.log(`vendored ${file}: ${size} bytes`);
}

// Fail loudly if sha3.js imports anything outside the copied set (e.g. after a
// version bump): list every relative import it makes and check they all exist.
const sha3 = await readFile(join(DEST_DIR, 'sha3.js'), 'utf8');
const imports = [...sha3.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)].map((m) => m[1]);
console.log(`sha3.js relative imports: ${imports.join(', ')}`);
for (const imp of imports) {
  const name = imp.replace('./', '');
  if (!FILES.includes(name as (typeof FILES)[number])) {
    throw new Error(`sha3.js imports ${imp} which is not vendored — copy it too and update FILES`);
  }
}
console.log('vendor check OK');

// The hand-written type declaration is checked into the repo (not generated);
// fail loudly if it ever goes missing, since the build depends on it.
try {
  await stat(join(DEST_DIR, 'sha3.d.ts'));
} catch {
  throw new Error('vendor/noble-hashes/sha3.d.ts is missing — restore the hand-written declaration');
}
