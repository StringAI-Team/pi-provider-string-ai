import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startResponsesServer, fixtureProfile } from '../helpers/responses-server.js';
import { fixtureKey } from './sandbox.js';
// @ts-ignore 测试预加载护栏是 JavaScript 模块。
import { allowFixturePort, blockedConnections } from './network-guard.mjs';

const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(process.cwd(), input.cwd);
assert.equal(process.env.PI_CODING_AGENT_DIR, input.agentDir);
const server = await startResponsesServer();
allowFixturePort(server.port);
const observations: unknown[] = [];
try {
  writeFileSync(join(input.agentDir, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl: server.baseUrl, allowInsecureLocalhost: true, models: [fixtureProfile] }));
  writeFileSync(join(input.agentDir, 'models.json'), JSON.stringify({ providers: { 'string-ai': { modelOverrides: { [fixtureProfile.id]: { name: '仅名称叠加' } } } } }));
  const { createAgentSessionServices, SettingsManager } = await import('@earendil-works/pi-coding-agent');
  const services = await createAgentSessionServices({ cwd: input.cwd, agentDir: input.agentDir,
    settingsManager: SettingsManager.inMemory({ enableInstallTelemetry: false, enableAnalytics: false, cacheWarming: 'off', retry: { enabled: false } }),
    resourceLoaderOptions: { additionalExtensionPaths: [input.packageRoot], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
  });
  assert.deepEqual(services.diagnostics, []);
  assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  const runtime = services.modelRuntime;
  assert.equal(server.actions.length, 0);
  const refreshed = await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
  assert.equal(refreshed.errors.size, 0);
  const model = (await runtime.getAvailable('string-ai')).find((entry) => entry.id === fixtureProfile.id);
  assert.ok(model);
  assert.equal(model.name, '仅名称叠加', '必须实际经过 models.json 组合器');
  const sent: Array<{ model?: string; stream?: boolean }> = [];
  const capture: typeof fetch = async (_url, options) => {
    sent.push(JSON.parse(String(options?.body)));
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_boundary', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const positive = await runtime.completeSimple(model, { messages: [] }, { fetch: capture });
  assert.equal(positive.stopReason, 'stop');
  assert.equal(sent.length, 1, '合法模型必须真的到达受控fetch');
  sent.length = 0;
  const checks: Array<[string, Record<string, unknown>]> = [
    ['sampling-model', { samplingParams: { model: 'outside-catalog' } }],
    ['sampling-stream', { samplingParams: { stream: false } }],
    ['payload-mutation', { onPayload: (payload: any) => { payload.model = 'outside-profile'; } }],
    ['payload-replacement', { onPayload: async (payload: any) => ({ ...payload, model: 'outside-profile' }) }],
    ['payload-serialization', { onPayload: (payload: any) => ({ ...payload, toJSON: () => ({ ...payload, model: 'outside-profile' }) }) }],
  ];
  for (const [name, options] of checks) {
    const result = await runtime.completeSimple(model, { messages: [] }, { ...options, fetch: capture });
    observations.push({ name, stopReason: result.stopReason, requests: sent.length, sent: [...sent] });
    sent.length = 0;
  }
  await runtime.setRuntimeApiKey('string-ai', 'fixture-key-second-identity');
  await runtime.refresh({ providers: ['string-ai'], allowNetwork: false });
  assert.equal(server.actions.length, 1, '第二身份未查询目录');
  assert.deepEqual(await runtime.getAvailable('string-ai'), []);
  for (const simple of [false, true]) {
    const result = simple
      ? await runtime.completeSimple(model, { messages: [] }, { fetch: capture })
      : await runtime.complete(model, { messages: [] }, { fetch: capture });
    observations.push({ name: `stale-model-${simple ? 'simple' : 'full'}`, stopReason: result.stopReason, requests: sent.length });
    sent.length = 0;
  }
  await runtime.removeRuntimeApiKey('string-ai');
  assert.equal(process.env.STRING_AI_API_KEY, fixtureKey);
  assert.deepEqual(blockedConnections, []);
  writeFileSync(join(input.root, 'boundaries-report.json'), JSON.stringify({ fixture: 'MOCK; not live API', host: 'Pi 1.4.0 SDK manifest + models.json', modelRequests: server.actions.length, positiveRequests: 1, observations, blockedConnections }, null, 2));
  for (const entry of observations as Array<{ name: string; stopReason: string; requests: number }>) {
    assert.equal(entry.requests, 0, `${entry.name}: 未授权最终请求不应到达fetch`);
    assert.equal(entry.stopReason, 'error', `${entry.name}: 应拒绝`);
  }
} finally {
  await server.close();
}
