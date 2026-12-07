import assert from 'node:assert/strict';
import test from 'node:test';
import { createStringAiProvider } from '../src/provider.js';
import { fixture, config, profile } from './helpers/provider-fixture.js';
import { protocolEvents } from './helpers/multi-protocol-server.js';

for (const api of ['openai-responses', 'anthropic-messages', 'openai-completions'] as const) {
  for (const simple of [false, true]) {
    test(`P1: ${api} ${simple ? 'simple' : 'full'} preserves one legitimate callback and controlled send`, async () => {
      const f = await fixture();
      try {
        const provider = createStringAiProvider({ ...config(f.baseUrl), models: [{ ...profile, api }] });
        f.models.setProvider(provider);
        await f.setKey('fixture-positive'); await f.models.refresh();
        const model = (await f.models.getAvailable())[0];
        let callbacks = 0;
        const bodies: Record<string, unknown>[] = [];
        const options = {
          onPayload: async (payload: unknown, requestModel: typeof model) => {
            callbacks++; await Promise.resolve();
            assert.equal(requestModel.id, model.id);
            assert.equal(requestModel.api, api);
            requestModel.name = 'fixture-allowed-display-name';
            return { ...(payload as object), metadata: { fixture: 'preserved' } };
          },
          fetch: async (_input: string | URL | Request, init?: RequestInit) => {
            assert.equal(init?.redirect, 'error');
            bodies.push(JSON.parse(String(init?.body)));
            const body = protocolEvents(api, model.id, false).map((event) =>
              `${api === 'anthropic-messages' ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join('')
              + (api === 'openai-completions' ? 'data: [DONE]\n\n' : '');
            return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
          },
        };
        const result = simple
          ? await f.models.completeSimple(model, { messages: [] }, options)
          : await f.models.complete(model, { messages: [] }, options);
        assert.equal(result.stopReason, 'stop', result.errorMessage);
        assert.equal(callbacks, 1); assert.equal(bodies.length, 1);
        assert.deepEqual(bodies[0].metadata, { fixture: 'preserved' });
        assert.equal(bodies[0].model, profile.id); assert.equal(bodies[0].stream, true);
        if (api === 'openai-responses') assert.equal(bodies[0].store, false);
        assert.equal(f.requests.length, 1);
      } finally { await f.close(); }
    });
  }
}


for (const api of ['openai-responses', 'anthropic-messages', 'openai-completions'] as const) {
  for (const simple of [false, true]) {
    for (const stage of ['callback', 'serialization'] as const) {
      test(`P1-1: ${api} ${simple ? 'simple' : 'full'} rejects identity changes at ${stage}`, async () => {
        const f = await fixture();
        try {
          const provider = createStringAiProvider({ ...config(f.baseUrl), models: [
            { ...profile, api }, { ...profile, id: 'fixture-second', api },
          ] });
          f.state.data = [{ id: profile.id }, { id: 'fixture-second' }];
          f.models.setProvider(provider);
          await f.setKey('fixture-fields'); await f.models.refresh();
          for (const field of ['id', 'api', 'provider', 'baseUrl', 'type'] as const) {
            const model = (await f.models.getAvailable())[0];
            const changes = { id: 'fixture-second', api: api === 'openai-responses' ? 'openai-completions' : 'openai-responses',
              provider: 'fixture-provider', baseUrl: `${model.baseUrl}/fixture`, type: model.type === 'chat' ? undefined : 'chat' };
            let callbacks = 0;
            let serialized = 0;
            let sent = 0;
            const options = {
              onPayload: async (payload: unknown, requestModel: typeof model) => {
                callbacks++; await Promise.resolve();
                const mutate = () => { Object.assign(requestModel, { [field]: changes[field] }); };
                if (stage === 'callback') { mutate(); return undefined; }
                return { ...(payload as object), toJSON() { serialized++; mutate(); return payload; } };
              },
              fetch: async () => { sent++; return new Response('{}'); },
            };
            const result = simple
              ? await f.models.completeSimple(model, { messages: [] }, options)
              : await f.models.complete(model, { messages: [] }, options);
            assert.equal(sent, 0, `${field} must not reach transport`);
            assert.equal(result.stopReason, 'error', field);
            if (stage === 'callback') assert.match(result.errorMessage ?? '', /请求身份/);
            assert.equal(callbacks, 1);
            assert.equal(serialized, stage === 'serialization' ? 1 : 0);
          }
          assert.equal(f.requests.length, 1);
        } finally { await f.close(); }
      });
    }
  }
}


// 仅使用本地目录夹具与内存响应，不构造 SDK 客户端或远程目标。
test('P1-1: reject a callback changing the initially admitted request identity', async () => {
  const f = await fixture();
  try {
    const other = { ...profile, id: 'fixture-other', api: 'openai-completions' as const };
    const provider = createStringAiProvider({ ...config(f.baseUrl), models: [profile, other] });
    f.state.data = [{ id: profile.id }, { id: other.id }];
    f.models.setProvider(provider);
    await f.setKey('fixture-identity'); await f.models.refresh();
    const [model, alternative] = await f.models.getAvailable();
    let callbacks = 0;
    let sent = 0;
    const result = await f.models.complete(model, { messages: [] }, {
      onPayload: async (_payload, requestModel) => {
        callbacks++;
        await Promise.resolve();
        requestModel.id = alternative.id;
        requestModel.api = alternative.api;
      },
      fetch: async () => {
        sent++;
        return new Response(protocolEvents('openai-responses', profile.id, false).map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    assert.equal(callbacks, 1);
    assert.equal(sent, 0, 'identity changes must be rejected before controlled transport');
    assert.equal(result.stopReason, 'error');
    assert.match(result.errorMessage ?? '', /请求身份/);
    assert.equal(f.requests.length, 1, 'only the local catalog is accessed');
  } finally { await f.close(); }
});

for (const simple of [false, true]) {
  test(`P1-2: ${simple ? 'simple' : 'full'} rejects an inert external Messages client`, async () => {
    const f = await fixture();
    try {
      const provider = createStringAiProvider({ ...config(f.baseUrl), models: [{ ...profile, api: 'anthropic-messages' }] });
      f.models.setProvider(provider);
      await f.setKey('fixture-client'); await f.models.refresh();
      const model = (await f.models.getAvailable())[0];
      let sent = 0;
      let callbacks = 0;
      const options = {
        client: Object.freeze({}), // 无功能哑对象，不能发送请求或模拟 SDK 客户端。
        onPayload: () => { callbacks++; },
        fetch: async () => { sent++; return new Response('{}'); },
      };
      const result = simple
        ? await f.models.completeSimple(model, { messages: [] }, options)
        : await f.models.complete(model, { messages: [] }, options);
      assert.equal(result.stopReason, 'error');
      assert.match(result.errorMessage ?? '', /不允许.*client/);
      assert.equal(callbacks, 0, 'reject the external client before native adapter execution');
      assert.equal(sent, 0);
      assert.equal(f.requests.length, 1);
    } finally { await f.close(); }
  });
}
