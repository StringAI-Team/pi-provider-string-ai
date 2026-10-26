import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import type { StringAiProvider, StringAiStatus } from '../src/provider.js';
import { CatalogError } from '../src/catalog.js';

type Command = Parameters<ExtensionAPI['registerCommand']>[1];
type Status = StringAiStatus & { referenceModelCount?: number };
test('H02 帮助说明分组绑定与手动刷新用途', async () => {
  await withExtension(async ({ command, notices }) => {
    await command('string-ai-help');
    const message = notices.at(-1)!.message;
    assert.match(message, /分组由 Key 决定/);
    assert.match(message, /不另选.*不额外传.*group/);
    assert.match(message, /换分组.*重新发现.*故障诊断.*\/string-ai-refresh/);
    assert.match(message, /不是每次登录的必需步骤/);
  });
});

test('H06 帮助明确只读引导，不承诺插件选模或保存', async () => {
  await withExtension(async ({ command, notices }) => {
    await command('string-ai-help');
    const message = notices.at(-1)!.message;
    assert.match(message, /插件不切换模型、不写默认设置/);
    assert.match(message, /Ctrl\+S.*保存默认/);
    assert.doesNotMatch(message, /仅一个可用模型时选择|保存全局默认需单独确认/);
  });
});

test('R03 刷新成功只指向原生选模保存，不承诺插件代办', async () => {
  await withExtension(async ({ command, notices, registry, setStatus }) => {
    registry.getProviderAuthStatus = () => ({ configured: true });
    setStatus({ ...emptyStatus, configured: true, modelCount: 2, checkedAt: 1 });
    await command('string-ai-refresh');
    const message = notices.at(-1)!.message;
    assert.match(message, /string-ai-model.*原生.*提示/);
    assert.match(message, /Ctrl\+S/);
    assert.doesNotMatch(message, /选择并确认保存默认/);
  });
});

test('H03 帮助明确终端暴露与服务端日志边界', async () => {
  await withExtension(async ({ command, notices }) => {
    await command('string-ai-help');
    const message = notices.at(-1)!.message;
    assert.match(message, /Pi 1\.4\.0.*并非真正遮罩/);
    assert.match(message, /不要录屏.*共享终端/);
    assert.match(message, /store:false.*不等于.*不留日志/);
    assert.doesNotMatch(message, /安全掩码|安全遮罩/);
  });
});

test('H04 帮助区分原生登出与环境凭据', async () => {
  await withExtension(async ({ command, notices }) => {
    await command('string-ai-help');
    assert.match(notices.at(-1)!.message, /\/logout.*已保存凭据.*不会.*STRING_AI_API_KEY.*环境变量/);
    assert.match(notices.at(-1)!.message, /移除.*环境变量.*重启/);
  });
});

test('H05 帮助解释零配置与旧空档案迁移', async () => {
  await withExtension(async ({ command, notices, files }) => {
    const before = files();
    await command('string-ai-help');
    const message = notices.at(-1)!.message;
    assert.match(message, /默认无需 string-ai\.json/);
    assert.match(message, /旧 models:\[\].*禁用/);
    assert.match(message, /删除仅用于旧模板的 models 字段.*useBuiltinOpenAIModels/);
    assert.match(message, /不会代改.*文件/);
    assert.match(message, /未知模型.*不注册/);
    assert.deepEqual(files(), before);
  }, { version: 1, models: [] });
});

test('S01 状态区分无凭据与宿主已配置但尚未解析', async () => {
  await withExtension(async ({ command, notices, registry, provider, files }) => {
    registry.refresh = async () => { assert.fail('状态不得刷新'); };
    const before = files();
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /认证未配置.*\/login string-ai/);
    registry.getProviderAuthStatus = (id) => { assert.equal(id, 'string-ai'); return { configured: true }; };
    assert.equal(provider.getStatus().configured, false);
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /认证已配置.*尚未解析/);
    assert.doesNotMatch(notices.at(-1)!.message, /认证未配置|认证成功|不应回显的命令参数/);
    assert.deepEqual(files(), before);
  });
});

test('S02 状态只统计本Provider并显示未知和参考模板数', async () => {
  await withExtension(async ({ command, notices, registry, setStatus }) => {
    registry.getProviderAuthStatus = () => ({ configured: true });
    registry.getAvailable = () => [{ provider: 'string-ai' }, { provider: 'other' }];
    setStatus({ ...emptyStatus, configured: true, modelCount: 2, unknownCount: 3, referenceModelCount: 2 });
    await command('string-ai-status');
    const message = notices.at(-1)!.message;
    assert.match(message, /认证已解析.*不代表服务端验证成功/);
    assert.match(message, /可用模型 1/);
    assert.match(message, /目录模型 2/);
    assert.match(message, /未知模型 3/);
    assert.match(message, /Pi参考模板 2/);
    assert.match(message, /Pi上游参考能力\/估算费用，非String分组实际账单/);
    assert.doesNotMatch(message, /能力档案 0/);
    setStatus({ ...emptyStatus, configured: true });
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /Pi参考模板 0/);
    assert.doesNotMatch(notices.at(-1)!.message, /Pi上游参考能力/);
  });
});

test('S03 状态警示陈旧目录且从不回显原始配置', async () => {
  await withExtension(async ({ command, notices, registry, setStatus, files }) => {
    registry.getProviderAuthStatus = () => ({ configured: true });
    setStatus({ ...emptyStatus, configured: true, stale: true });
    const before = files();
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /目录陈旧.*\/string-ai-refresh/);
    assert.equal(notices.at(-1)!.level, 'warning');
    assert.doesNotMatch(notices.at(-1)!.message, /private-config-path|不应回显的命令参数/);
    assert.deepEqual(files(), before);
  }, { version: 1, baseUrl: 'https://example.invalid/private-config-path' });
});

test('R01 成功空目录不得误报可用，缺档案与无目录分开说明', async () => {
  await withExtension(async ({ command, notices, registry, setStatus }) => {
    registry.getProviderAuthStatus = () => ({ configured: true });
    let calls = 0;
    registry.refresh = async (options) => {
      calls++;
      assert.deepEqual(options, { providers: ['string-ai'], allowNetwork: true, force: true });
      return { aborted: false, errors: new Map() };
    };
    setStatus({ ...emptyStatus, configured: true });
    await command('string-ai-refresh');
    assert.match(notices.at(-1)!.message, /没有可用模型.*分组/);
    assert.equal(notices.at(-1)!.level, 'warning');
    setStatus({ ...emptyStatus, configured: true, unknownCount: 2 });
    await command('string-ai-refresh');
    assert.match(notices.at(-1)!.message, /2.*缺少能力档案/);
    assert.equal(notices.at(-1)!.level, 'warning');
    assert.equal(calls, 2);
  });
});

test('R02 刷新错误安全分类，取消与陌生异常不回显原文', async () => {
  await withExtension(async ({ command, notices, registry, setStatus }) => {
    registry.getProviderAuthStatus = () => ({ configured: true });
    setStatus({ ...emptyStatus, configured: true, modelCount: 1 });
    const failures: [Error, RegExp][] = [
      [new CatalogError('auth', 401), /401.*Key/],
      [new CatalogError('permission', 403), /403.*分组/],
      [new CatalogError('rate_limit', 429), /429.*限流/],
      [new CatalogError('server', 503), /服务/],
      [new CatalogError('timeout'), /超时/],
      [new CatalogError('cancelled'), /取消/],
      [new CatalogError('network'), /网络/],
      [new CatalogError('invalid_catalog'), /目录格式/],
      [new CatalogError('too_large'), /目录.*过大/],
      [new CatalogError('http', 404), /HTTP/],
      [new Error('不应回显的错误正文'), /失败/],
    ];
    for (const [error, expected] of failures) {
      registry.refresh = async () => ({ aborted: false, errors: new Map([['string-ai', error]]) });
      await command('string-ai-refresh');
      assert.match(notices.at(-1)!.message, expected);
      assert.doesNotMatch(notices.at(-1)!.message, /不应回显/);
      assert.equal(notices.at(-1)!.level, 'warning');
    }
    registry.refresh = async () => ({ aborted: true, errors: new Map() });
    await command('string-ai-refresh');
    assert.match(notices.at(-1)!.message, /取消/);
    registry.refresh = async () => { throw new CatalogError('auth', 401); };
    await command('string-ai-refresh');
    assert.match(notices.at(-1)!.message, /401/);
    registry.refresh = async () => { throw new Error('不应回显的错误正文'); };
    await command('string-ai-refresh');
    assert.match(notices.at(-1)!.message, /失败/);
    assert.doesNotMatch(notices.at(-1)!.message, /不应回显/);
  });
});

test('S04 状态展示安全错误分类且未知错误码不回显', async () => {
  await withExtension(async ({ command, notices, setStatus }) => {
    setStatus({ ...emptyStatus, lastError: { code: 'permission', status: 403 } });
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /403.*分组/);
    assert.equal(notices.at(-1)!.level, 'warning');
    setStatus({ ...emptyStatus, lastError: { code: '不应回显的错误正文' } });
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /失败/);
    assert.doesNotMatch(notices.at(-1)!.message, /不应回显/);
  });
});

const emptyStatus: Status = { configured: false, modelCount: 0, unknownCount: 0, stale: false };

async function withExtension(run: (fixture: {
  command(name: string, args?: string): Promise<void>;
  notices: { message: string; level: string | undefined }[];
  registry: {
    getProviderAuthStatus(id: string): { configured: boolean };
    getAvailable(): { provider: string }[];
    refresh(options: unknown): Promise<{ aborted: boolean; errors: Map<string, Error> }>;
  };
  provider: StringAiProvider;
  setStatus(status: Status): void;
  files(): Record<string, string>;
}) => Promise<void>, config?: unknown): Promise<void> {
  assert.ok(process.env.TMPDIR);
  const root = mkdtempSync(join(process.env.TMPDIR, 'onboarding-index-'));
  const agentDir = join(root, 'agent');
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, 'auth.json'), '{}');
  if (config !== undefined) writeFileSync(join(agentDir, 'string-ai.json'), JSON.stringify(config));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const previousOffline = process.env.PI_OFFLINE;
  const previousFetch = globalThis.fetch;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.PI_OFFLINE;
  let fetchCount = 0;
  globalThis.fetch = async () => { fetchCount++; throw new Error('测试禁止网络'); };
  const providers: StringAiProvider[] = [];
  const commands = new Map<string, Command>();
  const notices: { message: string; level: string | undefined }[] = [];
  const registry = {
    getProviderAuthStatus: (_id: string) => ({ configured: false }),
    getAvailable: (): { provider: string }[] => [],
    refresh: async (_options: unknown) => ({ aborted: false, errors: new Map<string, Error>() }),
  };
  try {
    const { default: extension } = await import('../src/index.js');
    extension({
      on: () => () => {},
      registerProvider: (provider: StringAiProvider) => providers.push(provider),
      registerCommand: (name: string, command: Command) => commands.set(name, command),
    } as unknown as ExtensionAPI);
    assert.equal(providers.length, 1);
    assert.equal(providers[0].id, 'string-ai');
    const ctx = { modelRegistry: registry, ui: {
      notify: (message: string, level?: string) => notices.push({ message, level }),
    } } as unknown as ExtensionCommandContext;
    // 只替换宿主边界和脱敏快照；命令始终调用真实入口实现。
    await run({
      command: async (name, args = '不应回显的命令参数') => {
        const command = commands.get(name);
        assert.ok(command, `应注册 ${name}`);
        await command.handler(args, ctx);
      },
      notices, registry, provider: providers[0],
      setStatus: (status) => { providers[0].getStatus = () => status; },
      files: () => Object.fromEntries(readdirSync(agentDir).map((name) => [name, readFileSync(join(agentDir, name), 'utf8')])),
    });
    assert.equal(fetchCount, 0, '入口命令不得自行发网络请求');
  } finally {
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    if (previousOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = previousOffline;
    rmSync(root, { recursive: true, force: true });
  }
}

test('H01 帮助给出普通Key原生登录的最短流程', async () => {
  await withExtension(async ({ command, notices, registry, files }) => {
    registry.refresh = async () => { assert.fail('帮助不得刷新'); };
    const before = files();
    await command('string-ai-help');
    const message = notices.at(-1)!.message;
    assert.match(message, /https:\/\/www\.string\.ink/);
    assert.match(message, /普通 API Key/);
    assert.match(message, /Responses.*第三方客户端/);
    assert.match(message, /\/login string-ai → 等待目录刷新和选模引导/);
    assert.match(message, /登录.*自动刷新/);
    assert.match(message, /仅在 Pi 原生 \/login string-ai/);
    assert.doesNotMatch(message, /不应回显的命令参数/);
    assert.deepEqual(files(), before);
  });
});


test('H07 帮助准确区分当前多协议目录与历史启动警告', async () => {
  await withExtension(async ({ command, notices }) => {
    await command('string-ai-help');
    const message = notices.at(-1)!.message;
    assert.match(message, /OpenAI.*Claude.*Grok/);
    assert.match(message, /useBuiltinModels/);
    assert.match(message, /No models available.*启动.*历史/);
    assert.match(message, /string-ai-status/);
  });
});

test('S04 当前可用时澄清历史警告，未知档案为零可用时给出具体排查', async () => {
  await withExtension(async ({ command, notices, registry, setStatus }) => {
    registry.getProviderAuthStatus = () => ({ configured: true });
    registry.getAvailable = () => [{ provider: 'string-ai' }];
    setStatus({ ...emptyStatus, configured: true, modelCount: 1, checkedAt: 1 });
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /当前已有可用模型.*历史启动警告/);
    registry.getAvailable = () => [];
    setStatus({ ...emptyStatus, configured: true, modelCount: 0, unknownCount: 2, checkedAt: 1 });
    await command('string-ai-status');
    assert.match(notices.at(-1)!.message, /目录已返回.*useBuiltinModels.*api/);
    assert.equal(notices.at(-1)!.level, 'warning');
  });
});
