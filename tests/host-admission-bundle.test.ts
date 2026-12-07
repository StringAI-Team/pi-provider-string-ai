import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';
import { fixture, profile } from './helpers/provider-fixture.js';

for (const simple of [false, true]) {
  test(`SEC-01：真实CLI bundle ${simple ? 'simple' : 'full'}的名称叠加与旧模型也拒绝`, async () => {
    assert.ok(process.env.TMPDIR);
    const root = mkdtempSync(join(process.env.TMPDIR, 'host-bundle-admission-'));
    const f = await fixture();
    try {
      const modelsPath = join(root, 'models.json');
      writeFileSync(modelsPath, JSON.stringify({ providers: { 'string-ai': { modelOverrides: { [profile.id]: { name: 'bundle-name-overlay' } } } } }));
      // 导入真实CLI runtime使用的同一chunk，不复制算法伪造宿主。
      // @ts-ignore 打包后的JavaScript没有独立类型声明。
      const { ModelRuntime } = await import('../node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-MM3LKT73.js');
      const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), modelsPath, allowModelNetwork: false, refreshOnCreate: false });
      // 原生registerNativeProvider会启动未返回的离线refresh；精确观察并等待
      // 该真实Promise，避免它与显式在线刷新互相淘汰，不用固定sleep或放宽断言。
      const nativeRefresh = runtime.refresh.bind(runtime);
      const registrationRefreshes: Promise<unknown>[] = [];
      runtime.refresh = (...args: unknown[]) => {
        const pending = nativeRefresh(...args);
        registrationRefreshes.push(pending);
        return pending;
      };
      runtime.registerNativeProvider(f.provider);
      assert.equal(registrationRefreshes.length, 1);
      await registrationRefreshes[0];
      runtime.refresh = nativeRefresh;
      await runtime.setRuntimeApiKey('string-ai', 'fixture-key-a');
      const refresh = await runtime.refresh({ providers: ['string-ai'], allowNetwork: true, force: true });
      assert.equal(refresh.errors.size, 0);
      const model = runtime.getModel('string-ai', profile.id);
      assert.ok(model);
      assert.equal(model.name, 'bundle-name-overlay');
      let fetches = 0;
      const options = { maxRetries: 0, fetch: async () => { fetches++; return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: 'bundle-fixture', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }); } };
      const complete = (selected: typeof model, opts = options) => simple ? runtime.completeSimple(selected, { messages: [] }, opts) : runtime.complete(selected, { messages: [] }, opts);
      assert.equal((await complete(model)).stopReason, 'stop');
      assert.equal(fetches, 1); fetches = 0;
      const crossApi = await complete({ ...model, api: 'openai-completions' });
      assert.equal(crossApi.stopReason, 'error');
      assert.equal(fetches, 0, '真实bundle不可落入不同API全局适配器');
      await runtime.setRuntimeApiKey('string-ai', 'fixture-key-b');
      await runtime.refresh({ providers: ['string-ai'], allowNetwork: false });
      assert.equal((await runtime.getAvailable('string-ai')).length, 0);
      const rejected = await complete(model);
      assert.equal(fetches, 0);
      assert.equal(rejected.stopReason, 'error');
      assert.match(rejected.errorMessage ?? '', /尚未确认/);
      assert.equal(f.requests.length, 1);
    } finally { await f.close(); rmSync(root, { recursive: true, force: true }); }
  });
}
