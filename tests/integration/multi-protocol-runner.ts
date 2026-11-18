import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { multiProtocolServer, multiKey, multiText } from '../helpers/multi-protocol-server.js';
// @ts-ignore 测试护栏以 JS 预加载。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const reference = input.modelId ? { id: input.modelId, api: 'anthropic-messages' }
  : getBuiltinModels(input.source).find((m) => m.type === undefined || m.type === 'chat');
assert.ok(reference);
const api = input.api ?? reference.api;
const server = await multiProtocolServer(api, reference.id); allowFixturePort(server.port);
let session: import('@earendil-works/pi-coding-agent').AgentSession | undefined;
try {
  writeFileSync(join(input.cwd, 'fixture.txt'), 'fixture-file-content');
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl: server.baseUrl, useBuiltinModels: true,
    autoDiscoverModels: input.source === 'catalog', allowInsecureLocalhost: true }));
  const { createAgentSessionServices, createAgentSession, SessionManager, SettingsManager } = await import('@earendil-works/pi-coding-agent');
  const settings = SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', compaction: { enabled: false }, retry: { enabled: false } });
  const services = await createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir, settingsManager: settings,
    resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  assert.deepEqual(services.diagnostics, []); assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  const runtime = services.modelRuntime;
  const created = await createAgentSession({ cwd: input.cwd, agentDir: input.agentDir, modelRuntime: runtime, resourceLoader: services.resourceLoader, settingsManager: settings, tools: ['read'], sessionManager: SessionManager.inMemory(input.cwd) });
  session = created.session;
  assert.match(created.modelFallbackMessage!, /No models available/);
  await session.bindExtensions({});
  await runtime.login('string-ai', 'api_key', { prompt: async () => multiKey, notify: () => {} });
  // 本阶段显式联网到已授权回环；PI_OFFLINE 存在时插件现在严格禁止目录GET。
  delete process.env.PI_OFFLINE;
  const refresh = await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  process.env.PI_OFFLINE = '1';
  assert.equal(refresh.errors.size, 0);
  const models = runtime.getAvailableSnapshot().filter((m) => m.provider === 'string-ai');
  assert.equal(models.length, 1); assert.equal(models[0].api, api);
  await session.setModel(models[0]); // 仅测试显式用户选模；插件不得自行切模。
  assert.equal(session.model?.id, reference.id);
  const events: any[] = []; session.subscribe((event) => events.push(event));
  await session.prompt('仅回环夹具：读取 fixture.txt，返回固定结果。');
  const assistants = session.messages.filter((m) => m.role === 'assistant');
  const tools = session.messages.filter((m) => m.role === 'toolResult');
  assert.deepEqual(server.failures, []); assert.equal(assistants.length, 2); assert.equal(tools.length, 1);
  assert.equal(tools[0].toolName, 'read'); assert.equal(tools[0].isError, false);
  assert.equal(assistants[0].stopReason, 'toolUse'); assert.equal(assistants[1].stopReason, 'stop');
  assert.equal(assistants[1].content.filter((c) => c.type === 'text').map((c) => c.text).join(''), multiText);
  const streamed = events.filter((e) => e.type === 'message_update' && e.assistantMessageEvent?.type === 'text_delta').map((e) => e.assistantMessageEvent.delta).join('');
  assert.equal(streamed, multiText); assert.equal(events.filter((e) => e.type === 'agent_end').length, 1);
  assert.ok(assistants.every((m) => m.usage.input > 0 && m.usage.output > 0));
  assert.equal(server.actions.length, 3); assert.deepEqual(blockedConnections, []);
  assert.equal(settings.getDefaultModel(), undefined);
  console.log(JSON.stringify({ success: true, source: input.source, api, paths: server.actions.map((a) => a.path), toolResults: tools.length, startupWarningIsHistorical: true, noDefaultWrite: true }));
} finally { session?.dispose(); await server.close(); }
