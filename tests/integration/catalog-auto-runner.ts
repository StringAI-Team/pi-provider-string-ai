import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const baseUrl = 'https://catalog-fixture.invalid/v1';
const keyA = 'fixture-auto-a', keyB = 'fixture-auto-b';
const ids = { a: 'future-unlisted-a', b: 'future-unlisted-b' };
writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl, autoDiscoverModels: true }));
writeFileSync(join(input.agentDir, 'auth.json'), JSON.stringify(input.authMode === 'stored'
  ? { 'string-ai': { type: 'api_key', key: keyA } } : {}));
delete process.env.PI_OFFLINE;
let requests = 0, revoked = false;
globalThis.fetch = async (url, options) => {
  const parsed = new URL(String(url));
  if (parsed.hostname === 'pi.dev' && parsed.pathname.startsWith('/api/models/providers/'))
    return new Response('{}', { status: 404 });
  assert.equal(String(url), `${baseUrl}/models`); assert.equal(options?.method, 'GET');
  assert.equal(options?.redirect, 'error'); requests++;
  const key = new Headers(options?.headers).get('authorization');
  assert.ok([`Bearer ${keyA}`, `Bearer ${keyB}`].includes(key!));
  return revoked ? new Response('{}', { status: 401 }) : Response.json({ data: [{ id: key === `Bearer ${keyA}` ? ids.a : ids.b }] });
};
const { createAgentSessionServices, createAgentSession, SessionManager, SettingsManager, InteractiveMode } = await import('@earendil-works/pi-coding-agent');
const services = await createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir,
  settingsManager: SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } }),
  resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
const runtime = services.modelRuntime;
const created = await createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
  resourceLoader: services.resourceLoader, settingsManager: services.settingsManager, tools: [], sessionManager: SessionManager.inMemory(input.cwd) });
try {
  await created.session.bindExtensions({});
  assert.deepEqual(runtime.getAvailableSnapshot().filter(m => m.provider === 'string-ai').map(m => m.id), [ids.a], 'startup must confirm without a user refresh command');
  assert.equal(requests, 1);
  delete process.env.STRING_AI_API_KEY;
  const answers = process.platform === 'win32' ? ['once', keyB] : [keyB];
  await runtime.login('string-ai', 'api_key', { prompt: async () => answers.shift()!, notify() {} });
  const priorModel = { provider: 'unknown', id: 'unknown', api: 'unknown' };
  let refreshing: ReturnType<typeof runtime.refresh> | undefined;
  const receiver = { session: { model: priorModel, modelRuntime: { getAvailableSnapshot: () => runtime.getAvailableSnapshot(),
    refresh: (options: Parameters<typeof runtime.refresh>[0]) => { refreshing = runtime.refresh(options); return refreshing; } } }, updateAvailableProviderCount: async () => {},
    footer: { invalidate() {} }, updateEditorBorderColor() {}, showStatus() {}, showError(text: string) { assert.match(text, /no default model/); },
    showWarning(text: string) { assert.fail(text); }, ui: { requestRender() {} } };
  const complete = (InteractiveMode.prototype as any).completeProviderAuthentication;
  await complete.call(receiver, 'string-ai', 'String AI', 'api_key', priorModel);
  assert.ok(refreshing); await refreshing;
  assert.deepEqual(runtime.getAvailableSnapshot().filter(m => m.provider === 'string-ai').map(m => m.id), [ids.b]);
  assert.equal(runtime.getModel('string-ai', ids.a), undefined);
  revoked = true; const result = await runtime.refresh({ force: true });
  assert.ok(result.errors.has('string-ai'));
  assert.deepEqual(runtime.getAvailableSnapshot().filter(m => m.provider === 'string-ai'), []);
  console.log(JSON.stringify({ success: true, authMode: input.authMode, requests, startupAutomatic: true, nativeLoginRefresh: true, keyIsolation: true, revoked: true, inferenceRequests: 0 }));
} finally { created.session.dispose(); }
