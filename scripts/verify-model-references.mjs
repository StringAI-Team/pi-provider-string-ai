import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { register } from 'tsx/esm/api';

register();
const { getBundledModelProfiles, getModelCoverageGaps, MODEL_REGISTRY_VERSION } = await import('../src/model-profiles.ts');
const cache = new Map();
async function download(url) {
  if (!cache.has(url)) cache.set(url, (async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
    assert.ok(response.ok, `Metadata HTTP ${response.status}: ${url}`);
    return Buffer.from(await response.arrayBuffer());
  })());
  return cache.get(url);
}
function archiveJson(compressed, path) {
  const archive = gunzipSync(compressed);
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512); offset += 512;
    if (header.every(byte => byte === 0)) break;
    const text = (start, end) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(text(124, 136), 8);
    assert.ok(Number.isSafeInteger(size) && size >= 0 && offset + size <= archive.length);
    const prefix = text(345, 500);
    if (`${prefix ? `${prefix}/` : ''}${text(0, 100)}` === `package/${path}`) {
      assert.ok(['', '0'].includes(text(156, 157)), 'Expected a regular archive file');
      return JSON.parse(archive.subarray(offset, offset + size).toString('utf8'));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  throw new Error(`Missing reference file: ${path}`);
}
function records(data) {
  if (!data || typeof data !== 'object') return [];
  if (typeof data.id === 'string') return [data];
  return Object.values(data).flatMap(records);
}
const verified = [];
for (const { profile, source, upstream, referenceProvider } of getBundledModelProfiles()) {
  if (source !== 'plugin-reference') continue;
  let catalog;
  if (upstream.package) {
    const manifest = JSON.parse(await download(`https://registry.npmjs.org/${encodeURIComponent(upstream.package)}/${upstream.version}`));
    assert.equal(manifest.dist.integrity, upstream.integrity);
    const url = new URL(manifest.dist.tarball);
    assert.equal(url.origin, 'https://registry.npmjs.org');
    const archive = await download(url.href);
    assert.equal(`sha512-${createHash('sha512').update(archive).digest('base64')}`, upstream.integrity);
    catalog = archiveJson(archive, upstream.path);
  } else {
    const bytes = await download(upstream.url);
    assert.equal(`sha256-${createHash('sha256').update(bytes).digest('hex')}`, upstream.integrity,
      'Live reference changed: review the new bytes, do not silently update the pin');
    catalog = JSON.parse(bytes);
  }
  const matches = records(catalog).filter(model => model.id === profile.id);
  assert.equal(matches.length, 1, `Expected one exact reference: ${profile.id}`);
  const upstreamModel = matches[0];
  for (const field of ['contextWindow', 'maxTokens', 'reasoning', 'input', 'inputLimits'])
    assert.deepEqual(profile[field], upstreamModel[field], `${profile.id}.${field}`);
  for (const field of ['input', 'output', 'cacheRead', 'cacheWrite'])
    assert.equal(profile.cost[field], upstreamModel.cost[field], `${profile.id}.cost.${field}`);
  for (const [level, value] of Object.entries(profile.thinkingLevelMap ?? {})) {
    // The gateway's Gemini 4 bridge reduces medium/xhigh to high; do not advertise fidelity.
    if (referenceProvider === 'google' && profile.id.startsWith('gemini-4-') &&
      ['medium', 'xhigh'].includes(level) && value === null) continue;
    assert.equal(value, upstreamModel.thinkingLevelMap?.[level], `${profile.id}.thinkingLevelMap.${level}`);
  }
  if (referenceProvider === 'google') {
    assert.equal(upstreamModel.api, 'google-generative-ai');
    assert.equal(profile.api, 'openai-completions');
  } else {
    assert.equal(profile.api, upstreamModel.api, `${profile.id}.api`);
    for (const [field, value] of Object.entries(profile.compat ?? {}))
      assert.equal(value, upstreamModel.compat?.[field], `${profile.id}.compat.${field}`);
  }
  verified.push(profile.id);
}
console.log(JSON.stringify({ registryVersion: MODEL_REGISTRY_VERSION, verified,
  pending: getModelCoverageGaps(), scope: 'Public metadata only; no credentials, installation, model generation or authorization changes' }, null, 2));
