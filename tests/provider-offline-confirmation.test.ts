import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, profile, refreshContext } from './helpers/provider-fixture.js';

const heldModel = (baseUrl: string) => ({ ...profile, api: 'openai-responses' as const, provider: 'string-ai', baseUrl });
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function ready() {
  const f = await fixture();
  await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
  f.state.handler = (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: profile.id }] }));
    else { assert.equal(req.url, '/v1/responses'); res.writeHead(503); res.end('{}'); }
  };
  return f;
}

test('冷请求等完已授权离线宿主刷新后确认目录，不要求打开设置', async () => {
  const f = await ready(); const entered = deferred(); const release = deferred();
  try {
    const host = f.provider.refreshModels!(refreshContext('fixture-key-a', { allowNetwork: false,
      publish: async publication => { entered.resolve(); await release.promise; publication.update?.(); return true; },
    }).context);
    await entered.promise;
    const request = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.requests.length, 0, '离线刷新尚未提交时不能联网');
    release.resolve(); await host;
    const result = await request;
    assert.doesNotMatch(result.errorMessage ?? '', /尚未确认/);
    assert.equal(f.provider.getStatus().modelCount, 1);
    assert.deepEqual(f.requests.map(r => r.method), ['GET', 'POST']);
  } finally { release.resolve(); await f.close(); }
});

test('等待离线刷新时新联网宿主接管，不得另开自主发布绕过拒绝', async () => {
  const f = await ready(); const entered = deferred(); const releaseOffline = deferred(); const onlineEntered = deferred(); const releaseOnline = deferred();
  try {
    const offline = f.provider.refreshModels!(refreshContext('fixture-key-a', { allowNetwork: false,
      publish: async update => { entered.resolve(); await releaseOffline.promise; update.update?.(); return true; },
    }).context);
    await entered.promise;
    const request = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    await new Promise(resolve => setTimeout(resolve, 20));
    const online = f.provider.refreshModels!(refreshContext('fixture-key-a', {
      publish: async () => { onlineEntered.resolve(); await releaseOnline.promise; return false; },
    }).context);
    await onlineEntered.promise; releaseOffline.resolve(); await offline;
    await new Promise(resolve => setTimeout(resolve, 20)); releaseOnline.resolve(); await online;
    assert.equal((await request).stopReason, 'error'); assert.equal(f.requests.length, 0);
  } finally { releaseOffline.resolve(); releaseOnline.resolve(); await f.close(); }
});

test('同身份离线刷新不能遮蔽在途联网宿主的发布拒绝', async () => {
  const f = await ready(); const publication = deferred(); const release = deferred(); let count = 0;
  try {
    const host = f.provider.refreshModels!(refreshContext('fixture-key-a', {
      publish: async update => {
        if (++count === 2) { publication.resolve(); await release.promise; return false; }
        update.update?.(); return true;
      },
    }).context);
    await publication.promise;
    await f.provider.refreshModels!(refreshContext('fixture-key-a', { allowNetwork: false }).context);
    const request = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    await new Promise(resolve => setTimeout(resolve, 20)); release.resolve(); await host;
    assert.equal((await request).stopReason, 'error'); assert.equal(f.provider.getStatus().modelCount, 0);
    assert.deepEqual(f.requests.map(r => r.method), ['GET']);
  } finally { release.resolve(); await f.close(); }
});

for (const action of ['reject', 'abort', 'key-aba', 'offline'] as const) test(`离线宿主等待不得绕过失效边界：${action}`, async () => {
  const f = await ready(); const entered = deferred(); const release = deferred();
  const controller = new AbortController(); const previousOffline = process.env.PI_OFFLINE;
  try {
    const host = f.provider.refreshModels!(refreshContext('fixture-key-a', { allowNetwork: false, signal: controller.signal,
      publish: async publication => { entered.resolve(); await release.promise; if (action === 'reject') return false; publication.update?.(); return true; },
    }).context);
    await entered.promise;
    const request = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    await new Promise(resolve => setTimeout(resolve, 20));
    if (action === 'abort') controller.abort();
    if (action === 'key-aba') {
      await f.setKey('fixture-key-b'); await f.models.getAuth('string-ai');
      await f.setKey('fixture-key-a'); await f.models.getAuth('string-ai');
    }
    if (action === 'offline') process.env.PI_OFFLINE = '';
    release.resolve(); await host;
    assert.equal((await request).stopReason, 'error'); assert.equal(f.requests.length, 0);
    assert.equal(f.provider.getStatus().modelCount, 0);
  } finally {
    release.resolve(); if (previousOffline === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = previousOffline;
    await f.close();
  }
});

test('同身份离线刷新不抢占自主确认的目录发布代次', async () => {
  const f = await ready(); const entered = deferred(); const release = deferred();
  try {
    f.state.handler = async (req, res) => {
      if (req.method === 'GET') { entered.resolve(); await release.promise; res.end(JSON.stringify({ data: [{ id: profile.id }] })); }
      else { res.writeHead(503); res.end('{}'); }
    };
    const request = f.models.complete(heldModel(f.baseUrl), { messages: [] });
    await entered.promise;
    await f.models.refresh({ allowNetwork: false });
    assert.equal(f.requests.length, 1, '离线操作不得额外发GET');
    release.resolve(); const result = await request;
    assert.doesNotMatch(result.errorMessage ?? '', /尚未确认/);
    assert.equal(f.provider.getStatus().modelCount, 1);
    assert.deepEqual(f.requests.map(r => r.method), ['GET', 'POST']);
  } finally { release.resolve(); await f.close(); }
});
