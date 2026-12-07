import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { Provider } from '@earendil-works/pi-ai';

test('入口仅注册String AI且无配置时不联网或修改其他凭据', async () => {
  assert.ok(process.env.TMPDIR, '测试临时目录必须由环境显式指定');
  const root = mkdtempSync(join(process.env.TMPDIR, 'string-ai-entry-'));
  const agentDir = join(root, 'agent');
  mkdirSync(agentDir);
  const authPath = join(agentDir, 'auth.json');
  const original = JSON.stringify({ unrelated: { type: 'api_key', key: 'fixture-unrelated' } });
  writeFileSync(authPath, original);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const registered: Provider[] = [];
  const commands = new Map<string, unknown>();
  const starts: Function[] = [];
  const pi = {
    on: (name: string, fn: Function) => { if (name === 'session_start') starts.push(fn); },
    registerProvider: (provider: Provider) => registered.push(provider),
    registerCommand: (name: string, command: unknown) => commands.set(name, command),
  } as unknown as ExtensionAPI;
  try {
    const { default: extension } = await import('../src/index.js');
    await extension(pi);
    assert.equal(registered.length, 0);
    for (const start of starts) await start({}, { mode: 'rpc', hasUI: false, isIdle: () => true, hasPendingMessages: () => false, modelRegistry: {
      getRegisteredNativeProvider: () => registered.at(-1), getProviderAuthStatus: () => ({ configured: false }), getProviderAuth: async () => undefined,
    } });
    assert.equal(registered.length, 1);
    assert.equal(registered[0].id, 'string-ai');
    assert.deepEqual(registered[0].getModels(), []);
    assert.equal(readFileSync(authPath, 'utf8'), original);
    const status = commands.get('string-ai-status') as { handler: Function } | undefined;
    assert.ok(status, '应注册只读状态命令');
    const notices: string[] = [];
    await status.handler('fixture-secret-must-not-echo', {
      modelRegistry: { getRegisteredNativeProvider: () => registered.at(-1), getAvailable: () => [], getProviderAuthStatus: () => ({ configured: false }) },
      ui: { notify: (message: string) => notices.push(message) },
    });
    assert.equal(notices.length, 1);
    assert.match(notices[0], /端点已配置/);
    assert.ok(!notices[0].includes('fixture-secret-must-not-echo'));
    const refresh = commands.get('string-ai-refresh') as { handler: Function } | undefined;
    assert.ok(refresh, '应注册模型刷新命令');
    const calls: unknown[] = [];
    let configured = false;
    const ctx = {
      modelRegistry: { getRegisteredNativeProvider: () => registered.at(-1),
        getProviderAuthStatus: () => ({ configured }), getAvailable: () => [],
        refresh: async (options: unknown) => { calls.push(options); return { aborted: false, errors: new Map() }; },
      },
      ui: { notify: (message: string) => notices.push(message) },
    };
    await refresh.handler('', ctx);
    assert.deepEqual(calls, [], '默认端点无认证时不刷新');
    writeFileSync(join(agentDir, 'string-ai.json'), JSON.stringify({ version: 1, baseUrl: 'https://example.invalid' }));
    await extension(pi);
    const configuredRefresh = commands.get('string-ai-refresh') as { handler: Function };
    const oldOffline = process.env.PI_OFFLINE;
    try {
      configured = true;
      for (const offline of ['', '0', '1']) {
        process.env.PI_OFFLINE = offline;
        await configuredRefresh.handler('', ctx);
        assert.deepEqual(calls, [], `离线标记 ${JSON.stringify(offline)} 已定义时不联网`);
        assert.match(notices.at(-1)!, /离线模式/);
      }
      delete process.env.PI_OFFLINE;
      configured = false;
      await configuredRefresh.handler('', ctx);
      assert.deepEqual(calls, [], '无凭据不刷新且不报假成功');
      assert.match(notices.at(-1)!, /login/);
      configured = true;
      await configuredRefresh.handler('', ctx);
      assert.deepEqual(calls, [{ force: true }]);
      await configuredRefresh.handler('', {
        modelRegistry: { getRegisteredNativeProvider: () => registered.at(-1),
          getProviderAuthStatus: () => ({ configured: true }),
          refresh: async () => { throw new Error('fixture-sensitive-error-body'); },
        },
        ui: ctx.ui,
      });
      assert.match(notices.at(-1)!, /失败/);
      assert.ok(!notices.join(' ').includes('fixture-sensitive-error-body'));
      const count = registered.length;
      writeFileSync(join(agentDir, 'string-ai.json'), '{invalid');
      assert.throws(() => extension(pi), /配置无效/);
      assert.equal(registered.length, count, '配置失败不得部分注册');
    } finally {
      if (oldOffline === undefined) delete process.env.PI_OFFLINE;
      else process.env.PI_OFFLINE = oldOffline;
    }
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
