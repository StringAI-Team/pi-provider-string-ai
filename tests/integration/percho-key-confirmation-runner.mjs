import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture, config, profile } from '../helpers/provider-fixture.ts';
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const { PiBackend } = await import(pathToFileURL(join(process.env.TEST_PERCHO, 'packages/backend/src/pi-backend.ts')).href);
const f = await fixture(); allowFixturePort(new URL(f.baseUrl).port);
const agentDir = process.env.PI_CODING_AGENT_DIR;
const second = { ...profile, id: 'fixture-second' };
writeFileSync(join(agentDir, 'string-ai.json'), JSON.stringify({ ...config(f.baseUrl), models: [profile, second] }));
writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ packages: [process.env.TEST_PACKAGE],
  enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } }));
writeFileSync(join(agentDir, 'auth.json'), JSON.stringify({ 'string-ai': { type: 'api_key', key: 'synthetic-a' } }));
let status = 200;
f.state.handler = (req, res) => {
  assert.equal(req.method, 'GET'); assert.equal(req.url, '/v1/models');
  const key = req.headers.authorization;
  assert.ok(['Bearer synthetic-a', 'Bearer synthetic-b', 'Bearer synthetic-c'].includes(key));
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: [{ id: key === 'Bearer synthetic-a' ? profile.id : second.id }] }));
};
delete process.env.PI_OFFLINE;
const backend = new PiBackend({ defaultCwd: process.env.TEST_WORK, tools: [], webFetch: false, permissionGates: false });
const ids = async () => (await backend.listModels()).filter(m => m.provider === 'string-ai').map(m => m.id);
try {
  await backend.init(); assert.deepEqual(await ids(), [profile.id]);
  const initial = f.requests.length;
  await backend.settings.saveApiKey('string-ai', 'synthetic-b');
  assert.deepEqual(await ids(), []); assert.equal(f.requests.length, initial);
  // This is the renderer's automatic post-mutation IPC, never a manual refresh or model injection.
  await backend.settings.listProviders({ forceNetwork: true });
  assert.deepEqual(await ids(), [second.id]); assert.equal(f.requests.length, initial + 1);
  status = 401;
  await backend.settings.saveApiKey('string-ai', 'synthetic-c');
  await assert.rejects(backend.settings.listProviders({ forceNetwork: true }), /模型目录确认失败/);
  assert.deepEqual(await ids(), []);
  status = 200;
  await backend.settings.listProviders({ forceNetwork: true });
  assert.deepEqual(await ids(), [second.id]);
  await backend.settings.removeCredential('string-ai');
  const afterRemoval = f.requests.length;
  assert.deepEqual(await ids(), []); assert.equal(f.requests.length, afterRemoval);
  assert.equal(backend.getLoadedSessions().length, 0);
  assert.deepEqual(blockedConnections, []);
  console.log(JSON.stringify({ success: true, catalogGets: f.requests.length, inferenceRequests: 0,
    scope: 'real Percho backend and plugin manifest; renderer automation separately tested; no desktop UI' }));
} finally { await backend.shutdown(); await f.close(); }
