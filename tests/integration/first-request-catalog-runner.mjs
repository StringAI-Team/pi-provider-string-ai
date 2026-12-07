import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as guard from './network-guard.mjs';
import * as sdk from '@earendil-works/pi-coding-agent';
import * as ai from '@earendil-works/pi-ai';
import * as builtins from '@earendil-works/pi-ai/providers/all';
import { fixture, config, profile } from '../helpers/provider-fixture.ts';
import { makeBackend, picker } from '../helpers/percho-v066-selector-seam.mjs';

const f = await fixture(); guard.allowFixturePort(new URL(f.baseUrl).port);
const rows = []; const home = process.env.PI_CODING_AGENT_DIR;
const posts = () => f.requests.filter(r => r.method === 'POST').length;
const gets = () => f.requests.filter(r => r.url === '/v1/models').length;
const sessions = [];
try {
  await assert.rejects(fetch('https://example.invalid/guard'), /INTEGRATION_NETWORK_DENIED/);
  f.state.handler = (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') { res.end(JSON.stringify({ data: [{ id: profile.id }] })); return; }
    if (req.method === 'GET' && ['/v1/sub2api/balance', '/v1/sub2api/billing', '/v1/sub2api/pricing'].some(p => req.url.startsWith(p))) { res.writeHead(404); res.end('{}'); return; }
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/responses');
    const body = JSON.parse(f.requests.at(-1).body); assert.equal(body.model, profile.id); assert.equal(body.stream, true);
    assert.equal(req.headers.authorization, 'Bearer fixture-key-a');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '隔离回环成功', annotations: [] }] };
    const events = [
      { type: 'response.created', response: { id: 'resp_fixture', status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } },
      { type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: item.id, part: { type: 'output_text', text: '', annotations: [] } },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: '隔离回环成功' },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ];
    for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`); res.end();
  };
  for (const mode of ['stored-literal', 'stored-env-reference', 'models-env-reference', 'ambient-env']) {
    const dir = join(home, mode); mkdirSync(dir, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = dir;
    writeFileSync(join(dir, 'string-ai.json'), JSON.stringify(config(f.baseUrl)));
    process.env.FIXTURE_STRING_KEY = 'fixture-key-a';
    if (mode === 'ambient-env') process.env.STRING_AI_API_KEY = 'fixture-key-a';
    const authPath = join(dir, 'auth.json');
    writeFileSync(authPath, JSON.stringify(mode.startsWith('stored') ? { 'string-ai': { type: 'api_key', key: mode === 'stored-literal' ? 'fixture-key-a' : '${FIXTURE_STRING_KEY}' } } : {}));
    const modelsPath = join(dir, 'models.json');
    writeFileSync(modelsPath, JSON.stringify({ providers: { 'string-ai': { ...(mode === 'models-env-reference' ? { apiKey: '$FIXTURE_STRING_KEY' } : {}), modelOverrides: { [profile.id]: { name: '仅名称叠加' } } } } }));
    const runtime = await sdk.ModelRuntime.create({ authPath, modelsStore: new ai.InMemoryModelsStore(), modelsPath, catalogBaseUrl: f.baseUrl, allowModelNetwork: false });
    const settings = sdk.SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false }, providerRetry: { maxRetries: 0 }, compaction: { enabled: false } });
    const defaultsBefore = JSON.stringify([settings.getDefaultProvider(), settings.getDefaultModel()]);
    assert.equal(runtime.getRegisteredNativeProvider('string-ai'), undefined, '纯runtime冷草稿尚未加载插件');
    const loader = new sdk.DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, additionalExtensionPaths: [process.env.FIRST_REQUEST_PACKAGE], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
    await loader.reload(); assert.deepEqual(loader.getExtensions().errors, []);
    assert.equal(runtime.getRegisteredNativeProvider('string-ai'), undefined, '仅加载factory没有session_start，不能向共享runtime注册');
    const { session } = await sdk.createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, resourceLoader: loader, settingsManager: settings, tools: [], sessionManager: sdk.SessionManager.create(dir, join(dir, 'sessions')) });
    sessions.push(session); await session.bindExtensions({ mode: 'rpc', uiContext: { notify() {}, setStatus() {} } });
    // 注册触发 fire-and-forget 离线刷新；先完成首次初始化，再观察热目录首请求。
    await runtime.refresh({ providers: ['string-ai'], allowNetwork: false });
    const native = runtime.getRegisteredNativeProvider('string-ai'); assert.ok(native);
    const backend = makeBackend(runtime, { ...ai, ...builtins });
    await backend.settings.listProviders({ forceNetwork: true });
    const model = runtime.getModel('string-ai', profile.id); assert.ok(model); await session.setModel(model);
    const inspect = async stage => {
      const listed = (await backend.listModels()).filter(m => m.provider === 'string-ai');
      const row = { mode, stage, sameNativeInstance: native === runtime.getRegisteredNativeProvider('string-ai'), nativeModels: native.getStatus().modelCount,
        runtimeAvailable: runtime.getAvailableSnapshot().filter(m => m.provider === 'string-ai').length, pickerModels: picker(listed).flat, posts: posts(), catalogGets: gets() };
      rows.push(row); assert.equal(row.sameNativeInstance, true); assert.equal(row.nativeModels, 1); assert.equal(row.runtimeAvailable, 1); assert.equal(row.pickerModels, 1);
    };
    await inspect('before-first-request'); const beforePosts = posts(), beforeGets = gets();
    const events = []; const off = session.subscribe(e => { if (['message_end', 'turn_end', 'agent_end'].includes(e.type)) events.push(e); });
    await Promise.all([session.prompt('仅本地回环合成请求，不访问真实推理'), backend.listModels()]); off();
    const last = session.messages.filter(m => m.role === 'assistant').at(-1);
    assert.equal(last.stopReason, 'stop', last.errorMessage); assert.equal(last.content.filter(c => c.type === 'text').map(c => c.text).join(''), '隔离回环成功');
    assert.equal(events.filter(e => e.type === 'agent_end').length, 1); assert.equal(events.filter(e => e.type === 'turn_end').length, 1);
    assert.equal(posts() - beforePosts, 1); assert.equal(gets(), beforeGets, '热目录首请求和离线选模不得隐式刷新');
    await inspect('after-first-request');
    // 同一共享runtime打开新/草稿会话，切回旧会话，关闭其他会话并reload。
    const otherSettings = sdk.SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false }, providerRetry: { maxRetries: 0 }, compaction: { enabled: false }, defaultProvider: 'string-ai', defaultModel: profile.id });
    const otherLoader = new sdk.DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: otherSettings, additionalExtensionPaths: [process.env.FIRST_REQUEST_PACKAGE], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
    await otherLoader.reload();
    const { session: other } = await sdk.createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, resourceLoader: otherLoader, settingsManager: otherSettings, tools: [], sessionManager: sdk.SessionManager.inMemory(dir) });
    sessions.push(other); await other.bindExtensions({ mode: 'rpc', uiContext: { notify() {}, setStatus() {} } });
    assert.equal(other.model.provider, 'string-ai'); assert.equal(other.model.id, profile.id);
    await inspect('new-session-no-model-injection');
    for (const [current, stage] of [[other, 'new-session-first-request'], [session, 'switch-back-old-session']]) {
      const before = posts();
      await Promise.all([current.prompt('会话切换与离线目录并发回环验证'), backend.listModels()]);
      const reply = current.messages.filter(m => m.role === 'assistant').at(-1);
      assert.equal(reply.stopReason, 'stop', reply.errorMessage); assert.equal(posts() - before, 1);
      await inspect(stage);
    }
    await other.extensionRunner?.emit({ type: 'session_shutdown' }); other.dispose(); sessions.splice(sessions.indexOf(other), 1);
    await inspect('closed-other-session'); await session.reload(); await inspect('extension-reload');
    const beforeReloadPost = posts(); await session.prompt('reload后首次回环请求');
    assert.equal(session.messages.filter(m => m.role === 'assistant').at(-1).stopReason, 'stop'); assert.equal(posts() - beforeReloadPost, 1);
    assert.equal(gets(), beforeGets, '切换、关闭其他会话和reload不能依赖设置联网恢复');
    const sessionFile = session.sessionManager.getSessionFile(); assert.ok(sessionFile);
    const { session: reopened } = await sdk.createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, resourceLoader: otherLoader, settingsManager: otherSettings, tools: [], sessionManager: sdk.SessionManager.open(sessionFile) });
    sessions.push(reopened); await reopened.bindExtensions({ mode: 'rpc', uiContext: { notify() {}, setStatus() {} } });
    assert.equal(reopened.model.provider, 'string-ai'); assert.equal(reopened.model.id, profile.id);
    await inspect('reopened-persisted-old-session'); const beforeReopenPost = posts();
    await Promise.all([reopened.prompt('持久旧会话打开后首次请求'), backend.listModels()]);
    assert.equal(reopened.messages.filter(m => m.role === 'assistant').at(-1).stopReason, 'stop'); assert.equal(posts() - beforeReopenPost, 1);
    assert.equal(gets(), beforeGets); await reopened.extensionRunner?.emit({ type: 'session_shutdown' }); reopened.dispose(); sessions.splice(sessions.indexOf(reopened), 1);
    await backend.settings.listProviders({ forceNetwork: true }); await inspect('after-settings-without-edit');
    assert.equal(JSON.stringify([settings.getDefaultProvider(), settings.getDefaultModel()]), defaultsBefore);
    session.dispose(); sessions.splice(sessions.indexOf(session), 1); delete process.env.STRING_AI_API_KEY; delete process.env.FIXTURE_STRING_KEY;
  }
  assert.deepEqual(guard.blockedConnections, ['https://example.invalid']);
  console.log(JSON.stringify({ success: true, node: process.version, scope: 'real SDK + manifest + extracted Percho backend, not desktop UI', rows, requests: f.requests.map(r => ({ method: r.method, url: r.url })) }));
} finally { for (const session of sessions) session.dispose(); await f.close(); }
