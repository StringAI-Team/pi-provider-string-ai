import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthInteraction } from '@earendil-works/pi-ai';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const baseUrl = 'https://saved-key-fixture.invalid/v1';
const keyA = 'fixture-named-key-a', keyB = 'fixture-named-key-b';
const modelA = 'group-a-model', modelB = 'group-b-model';
const authPath = join(input.agentDir, 'auth.json');
writeFileSync(authPath, JSON.stringify({ unrelated: { type: 'api_key', key: 'fixture-unrelated' } }));
writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl,
  models: [modelA, modelB].map(id => ({ id, name: id, api: 'openai-responses', contextWindow: 8192, maxTokens: 512,
    reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, evidence: 'synthetic test only' })) }));
let requests = 0, denied = false;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  assert.equal(url, `${baseUrl}/models`); assert.equal(options?.method, 'GET'); requests++;
  const key = new Headers(options?.headers).get('authorization');
  assert.ok(key === `Bearer ${keyA}` || key === `Bearer ${keyB}`);
  if (denied) return new Response('{}', { status: 401 });
  return new Response(JSON.stringify({ data: [{ id: key === `Bearer ${keyA}` ? modelA : modelB }] }));
};
delete process.env.PI_OFFLINE;
const { createAgentSessionServices, createAgentSession, SessionManager, SettingsManager, InteractiveMode } = await import('@earendil-works/pi-coding-agent');
const services = await createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir,
  settingsManager: SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } }),
  resourceLoaderOptions: { noExtensions: true, additionalExtensionPaths: [input.packageRoot], noSkills: true,
    noPromptTemplates: true, noThemes: true, noContextFiles: true } });
assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
const runtime = services.modelRuntime;
const bootstrap = await createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime,
  resourceLoader: services.resourceLoader, settingsManager: services.settingsManager, tools: [], sessionManager: SessionManager.inMemory(input.cwd) });
try {
  await bootstrap.session.bindExtensions({});
  assert.equal(requests, 0);
  const library = join(input.agentDir, 'string-pi');
  assert.equal(existsSync(library), false, 'registration does not touch saved secrets');
  const notices: string[] = [];
  function interaction(...answers: string[]): AuthInteraction {
    return { prompt: async () => { const answer = answers.shift(); assert.notEqual(answer, undefined); return answer!; },
      notify: event => { if (event.type === 'info') notices.push(event.message); } };
  }
  async function available() {
    // Use the actual native TUI login-completion refresh, replacing rendering only.
    let refreshed: ReturnType<typeof runtime.refresh> | undefined;
    const previousModel = { provider: 'unknown', id: 'unknown', api: 'unknown' };
    const receiver = { session: { model: previousModel, modelRuntime: {
      getAvailableSnapshot: () => runtime.getAvailableSnapshot(),
      refresh: (options: Parameters<typeof runtime.refresh>[0]) => { refreshed = runtime.refresh(options); return refreshed; },
    } }, updateAvailableProviderCount: async () => {}, footer: { invalidate() {} },
      updateEditorBorderColor() {}, showStatus() {}, showError(text: string) { assert.match(text, /no default model/); },
      showWarning(text: string) { assert.fail(text); }, ui: { requestRender() {} } };
    const complete = (InteractiveMode.prototype as unknown as {
      completeProviderAuthentication(provider: string, name: string, method: string, previous: unknown): Promise<void>;
    }).completeProviderAuthentication;
    await complete.call(receiver, 'string-ai', 'String AI', 'api_key', previousModel);
    assert.ok(refreshed, 'native completion must refresh without a manual command');
    const result = await refreshed;
    assert.equal(result.errors.size, 0); assert.equal(result.aborted, false);
    return (await runtime.getAvailable('string-ai')).map(model => model.id);
  }
  await runtime.login('string-ai', 'api_key', interaction('add', 'confirm', keyA, 'Group A'));
  assert.deepEqual(await available(), [modelA]);
  await runtime.login('string-ai', 'api_key', interaction('add', 'confirm', keyB, 'Group B'));
  assert.deepEqual(runtime.getAvailableSnapshot().filter(m => m.provider === 'string-ai'), []);
  assert.deepEqual(await available(), [modelB]);
  const metadata = JSON.parse(readFileSync(join(library, 'profiles.json'), 'utf8'));
  const profiles = Object.values(metadata.profiles) as { id: string; secretRef: string; localAlias: string }[];
  assert.equal(profiles.length, 2); assert.equal(metadata.lastSelectedProfileId, null);
  for (const item of profiles) {
    const encrypted = readFileSync(join(library, 'secrets', `${item.secretRef}.dpapi`));
    assert.equal(encrypted.includes(Buffer.from(keyA)), false); assert.equal(encrypted.includes(Buffer.from(keyB)), false);
  }
  const a = profiles.find(p => p.localAlias === 'Group A')!;
  await runtime.login('string-ai', 'api_key', interaction(a.id, 'confirm'));
  assert.deepEqual(await available(), [modelA]);
  const b = profiles.find(p => p.localAlias === 'Group B')!;
  denied = true;
  await assert.rejects(runtime.login('string-ai', 'api_key', interaction(b.id, 'confirm')), /401/);
  assert.equal(JSON.parse(readFileSync(authPath, 'utf8'))['string-ai'].key, keyA);
  assert.equal(JSON.parse(readFileSync(authPath, 'utf8')).unrelated.key, 'fixture-unrelated');
  assert.doesNotMatch(readFileSync(join(library, 'profiles.json'), 'utf8') + notices.join(''), /fixture-named-key-/);
  assert.equal(Object.keys(JSON.parse(readFileSync(join(library, 'profiles.json'), 'utf8')).profiles).length, 2);
  console.log(JSON.stringify({ success: true, savedKeys: 2, requests, nativeManifest: true, realDpapi: true,
    groupIsolation: true, nativeAutomaticRefresh: true, publicNetworkRequests: 0, inferenceRequests: 0 }));
} finally { bootstrap.session.dispose(); globalThis.fetch = originalFetch; }
