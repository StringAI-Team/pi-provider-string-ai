import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { StringAiProvider } from '../src/provider.js';
import { registerModelSelection } from '../src/model-selection.js';

const wait = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const model = (id: string): Model<Api> => ({ id, name: id, provider: 'string-ai', api: 'openai-responses',
  baseUrl: 'https://example.invalid/v1', reasoning: false, input: ['text'],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 });
async function fixture(run: (f: {
  ctx: ExtensionCommandContext; notices: { text: string; type?: string }[];
  invoke(): Promise<void>; start(): void; stop(): void; ready(): void;
  setAvailable(items: Model<Api>[]): void; setKnown(items: Model<Api>[]): void;
  effects: { setModel: number; prompts: number }; settingsPath: string;
  provider: StringAiProvider;
}) => Promise<void>) {
  assert.ok(process.env.TMPDIR);
  const root = mkdtempSync(join(process.env.TMPDIR, 'selection-guidance-'));
  const agentDir = join(root, 'agent'); mkdirSync(agentDir);
  const settingsPath = join(agentDir, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ defaultProvider: 'other', defaultModel: 'user-default', theme: 'dark' }));
  const previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = agentDir;
  const handlers = new Map<string, (event: unknown, ctx: ExtensionCommandContext) => void>();
  const commands = new Map<string, Parameters<ExtensionAPI['registerCommand']>[1]>();
  const listeners = new Set<() => void>();
  const notices: { text: string; type?: string }[] = [];
  const effects = { setModel: 0, prompts: 0 };
  let available = [model('candidate')]; let known = [...available];
  const provider = { id: 'string-ai', account: {}, setAccountEndpoint() {}, getModels: () => known,
    getStatus: () => ({ configured: true, modelCount: known.length, unknownCount: 0, checkedAt: 1, stale: false }),
    onCatalogReady: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  } as unknown as StringAiProvider;
  const ctx = { cwd: root, mode: 'tui', hasUI: true, model: undefined,
    isIdle: () => true, hasPendingMessages: () => false, isProjectTrusted: () => false,
    sessionManager: { getSessionId: () => 'session-a' },
    modelRegistry: { getRegisteredNativeProvider: () => provider, getAvailable: () => available },
    ui: { notify: (text: string, type?: string) => notices.push({ text, type }),
      select: async (_title: string, options: string[]) => { effects.prompts++; return options[0]; },
      confirm: async () => { effects.prompts++; return true; },
    },
  } as unknown as ExtensionCommandContext;
  registerModelSelection({ registerCommand: (name: string, command: Parameters<ExtensionAPI['registerCommand']>[1]) => commands.set(name, command),
    on: (name: string, handler: (event: unknown, ctx: ExtensionCommandContext) => void) => { handlers.set(name, handler); },
    setModel: async (value: Model<Api>) => { effects.setModel++; ctx.model = value; return true; },
  } as unknown as ExtensionAPI, provider);
  const stop = () => handlers.get('session_shutdown')?.({}, ctx);
  try { await run({ ctx, notices, effects, settingsPath, provider,
    invoke: async () => { await commands.get('string-ai-model')!.handler('', ctx); },
    start: () => handlers.get('session_start')?.({}, ctx), stop,
    ready: () => { for (const listener of listeners) listener(); },
    setAvailable: (items) => { available = items; }, setKnown: (items) => { known = items; },
  }); } finally { stop(); if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { recursive: true, force: true }); }
}

test('G01 显式入口仅说明原生选模，绝不发起异步切换', async () => {
  await fixture(async (f) => {
    await f.invoke();
    assert.equal(f.effects.setModel, 0);
    assert.equal(f.effects.prompts, 0);
    assert.match(f.notices.map((n) => n.text).join('\n'), /\/model.*Ctrl\+S/);
  });
});

test('G02 插件绝不排队写入默认设置，不会覆盖并发用户值', async () => {
  await fixture(async (f) => {
    const concurrent = JSON.stringify({ defaultProvider: 'other', defaultModel: 'concurrent-user-choice', theme: 'light' });
    writeFileSync(f.settingsPath, concurrent);
    await f.invoke();
    await wait(20);
    assert.equal(readFileSync(f.settingsPath, 'utf8'), concurrent);
    assert.doesNotMatch(f.notices.map((n) => n.text).join('\n'), /默认模型已保存/);
  });
});

test('G04 已有模型期间不提示、不覆盖', async () => {
  await fixture(async (f) => {
    const user = { ...model('user-selected'), provider: 'other' };
    f.ctx.model = user; f.start(); f.ready(); await wait();
    assert.equal(f.ctx.model, user); assert.equal(f.notices.length, 0); assert.equal(f.effects.setModel, 0);
  });
});

test('G05 忙碌恢复空闲后仍能提示，不提前消耗机会', async () => {
  await fixture(async (f) => {
    let idle = false; f.ctx.isIdle = () => idle;
    f.start(); await wait(); assert.equal(f.notices.length, 0);
    idle = true; await wait(); assert.equal(f.notices.length, 1);
  });
});

test('G06 等待期间关闭或重载废弃旧提示', async () => {
  await fixture(async (f) => {
    f.setAvailable([]); f.start(); await wait(20); f.stop();
    f.setAvailable([model('candidate')]); f.ready(); await wait();
    assert.equal(f.notices.length, 0); assert.equal(f.effects.setModel, 0);
    f.start(); await wait(); assert.equal(f.notices.length, 1);
  });
});

test('G07 错误目录不报成功且保留真正错误等级', async () => {
  await fixture(async (f) => {
    f.provider.getStatus = () => ({ configured: true, modelCount: 1, unknownCount: 0, checkedAt: 1, stale: true, lastError: { code: 'auth' } });
    f.start(); await wait(); assert.equal(f.notices.length, 0);
    await f.invoke(); assert.equal(f.notices.at(-1)?.type, 'error');
    assert.doesNotMatch(f.notices.map((n) => n.text).join('\n'), /当前可用模型|已保存/);
  });
});

test('G08 非交互模式不自动提示，不改当前模型和默认', async () => {
  await fixture(async (f) => {
    f.ctx.mode = 'print'; f.ctx.hasUI = false; f.start(); f.ready(); await wait();
    assert.equal(f.notices.length, 0); await f.invoke();
    assert.match(f.notices.at(-1)!.text, /--provider string-ai/);
    assert.equal(f.effects.setModel, 0); assert.equal(f.effects.prompts, 0);
  });
});

test('G09 多候选不代选、不弹框；已通知后不重复', async () => {
  await fixture(async (f) => {
    const items = [model('a'), model('b')]; f.setKnown(items); f.setAvailable(items);
    f.start(); await wait(); f.ready(); f.start(); await wait();
    assert.equal(f.notices.length, 1); assert.match(f.notices[0].text, /2 个/);
    assert.equal(f.effects.prompts, 0); assert.equal(f.effects.setModel, 0);
    await f.invoke(); assert.equal(f.notices.length, 2);
  });
});

test('G10 等待快照时用户选择模型，后续不得提示或切换', async () => {
  await fixture(async (f) => {
    f.setAvailable([]); f.start(); await wait(20);
    const user = model('user-selected'); f.ctx.model = user;
    f.setAvailable([model('candidate')]); await wait();
    assert.equal(f.ctx.model, user); assert.equal(f.effects.setModel, 0); assert.equal(f.notices.length, 0);
  });
});

test('G11 显式空快照区分宿主未就绪与真正空目录', async () => {
  await fixture(async (f) => {
    f.setAvailable([]); await f.invoke();
    assert.match(f.notices.at(-1)!.text, /快照尚未就绪/);
    assert.equal(f.notices.at(-1)!.type, 'info');
    f.setKnown([]); await f.invoke();
    assert.match(f.notices.at(-1)!.text, /没有匹配/); assert.equal(f.notices.at(-1)!.type, 'warning');
  });
});

test('G12 现有甚至损坏的设置文件不读取或修复', async () => {
  await fixture(async (f) => {
    writeFileSync(f.settingsPath, '{private-broken'); await f.invoke();
    assert.equal(readFileSync(f.settingsPath, 'utf8'), '{private-broken');
    assert.doesNotMatch(f.notices.map((n) => n.text).join('\n'), /private-broken|已保存/);
  });
});

test('G13 快照等待有界，超时不消耗提示机会且可由刷新重新触发', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await fixture(async (f) => {
      let reads = 0;
      f.ctx.modelRegistry.getAvailable = () => { reads++; return []; };
      f.start(); t.mock.timers.tick(1);
      for (let i = 0; i < 160; i++) t.mock.timers.tick(100);
      const stopped = reads;
      for (let i = 0; i < 50; i++) t.mock.timers.tick(100);
      assert.equal(reads, stopped, '超时后不继续轮询');
      assert.equal(f.notices.length, 0);
      f.ctx.modelRegistry.getAvailable = () => [model('candidate')];
      f.ready(); t.mock.timers.tick(1);
      assert.equal(f.notices.length, 1);
    });
  } finally { t.mock.timers.reset(); }
});

test('G03 目录先发布而宿主快照稍后就绪时仍能提示一次', async () => {
  await fixture(async (f) => {
    f.setAvailable([]); f.start(); f.ready();
    await wait();
    assert.equal(f.notices.length, 0, '不能误报无模型或消耗提示机会');
    f.setAvailable([model('candidate')]);
    await wait();
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0].text, /Ctrl\+S/);
    assert.equal(f.effects.setModel, 0);
  });
});
