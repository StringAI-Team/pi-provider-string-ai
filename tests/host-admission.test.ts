import assert from 'node:assert/strict';
import test from 'node:test';
import { config, fixture, profile } from './helpers/provider-fixture.js';
import { createStringAiProvider } from '../src/provider.js';
import { ModelConfig } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/model-config.js';
import { composeModelProvider } from '../node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js';

for (const simple of [false, true]) {
  test(`SEC-01: ${simple ? 'simple' : 'full'} repeated account revocation cannot fall through nested composers`, async () => {
    const f = await fixture();
    try {
      await f.setKey('fixture-repeated-401');
      const empty = { getProvider: () => undefined } as unknown as ModelConfig;
      const inner = composeModelProvider('string-ai', f.provider, empty, undefined);
      f.models.setProvider(composeModelProvider('string-ai', inner, empty, undefined));
      for (let round = 0; round < 3; round++) {
        await f.models.refresh({ allowNetwork: true });
        const model = f.provider.getModels()[0];
        assert.ok(model);
        await f.provider.account.refresh([model.id], async () => new Response('{}', { status: 401 }));
        let sends = 0;
        const options = { fetch: async () => { sends++; return new Response('{}', { status: 400 }); }, maxRetries: 0 };
        const result = simple ? await f.models.completeSimple(model, { messages: [] }, options)
          : await f.models.complete(model, { messages: [] }, options);
        assert.equal(result.stopReason, 'error');
        assert.equal(sends, 0, `round ${round}: empty catalog must not enable global dispatch`);
        assert.match(result.errorMessage ?? '', /尚未确认/);
      }
    } finally { await f.close(); }
  });

  test(`SEC-01：${simple ? 'simple' : 'full'}二次组合不丢准入，重叠扩展不绕过payload包装`, async () => {
    const f = await fixture();
    try {
      await f.setKey('fixture-key-a');
      await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      const empty = { getProvider: () => undefined } as unknown as ModelConfig;
      let shortcut = 0;
      const extension = { api: 'openai-responses', streamSimple: (...args: any[]) => {
        shortcut++; return (f.provider.streamSimple as Function)(...args);
      } };
      const inner = composeModelProvider('string-ai', f.provider, empty, extension);
      const outer = composeModelProvider('string-ai', inner, empty, extension);
      assert.equal(typeof (outer as any).validateRequest, 'function', '再次compose必须保留准入');
      f.models.setProvider(outer);
      let fetches = 0;
      const options = { fetch: async () => { fetches++; return new Response('{}', { status: 503 }); }, maxRetries: 0, samplingParams: { model: 'outside' } };
      const result = simple ? await f.models.completeSimple(model, { messages: [] }, options) : await f.models.complete(model, { messages: [] }, options);
      assert.equal(shortcut, 0, '有准入契约的base必须保留自身payload包装');
      assert.equal(fetches, 0);
      assert.match(result.errorMessage ?? '', /最终请求/);
      await f.setKey('fixture-key-b');
      await f.models.refresh({ allowNetwork: false });
      const old = simple ? await f.models.completeSimple(model, { messages: [] }, options) : await f.models.complete(model, { messages: [] }, options);
      assert.equal(old.stopReason, 'error');
      assert.match(old.errorMessage ?? '', /尚未确认/);
      assert.equal(fetches, 0);
      assert.equal(shortcut, 0);
    } finally { await f.close(); }
  });
}

test('SEC-01：String AI 暴露同步最终准入钩子', () => {
  const provider = createStringAiProvider(config('http://127.0.0.1:12345/v1'));
  const hook = (provider as unknown as { validateRequest?: Function }).validateRequest;
  assert.equal(typeof hook, 'function');
  assert.throws(() => hook!({ ...profile, provider: 'string-ai', api: 'openai-responses', baseUrl: provider.baseUrl }), /尚未确认/);
});
