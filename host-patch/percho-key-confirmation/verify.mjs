import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const [root, state] = process.argv.slice(2);
assert.ok(root && ['base', 'applied'].includes(state), 'Usage: node verify.mjs <host-root> <base|applied>');
const manifest = JSON.parse(readFileSync(resolve(directory, 'manifest.json'), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const normalized = bytes => Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
assert.equal(hash(normalized(readFileSync(resolve(directory, 'percho-key-confirmation.patch')))), manifest.patchSha256);
for (const entry of manifest.files) {
  const path = resolve(root, entry.path);
  const expected = state === 'base' ? entry.baseSha256 : entry.appliedSha256;
  if (expected === null) assert.equal(existsSync(path), false, `Unexpected existing file: ${entry.path}`);
  else assert.equal(hash(normalized(readFileSync(path))), expected, `Host file differs: ${entry.path}`);
}
for (const [path, expected] of Object.entries(manifest.prerequisites))
  assert.equal(hash(normalized(readFileSync(resolve(root, path)))), expected, `Prerequisite differs: ${path}`);
console.log(JSON.stringify({ verified: true, state, baseCommit: manifest.baseCommit, files: manifest.files.length }));
