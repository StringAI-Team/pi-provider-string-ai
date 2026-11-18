import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function temporaryAgentDir() {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'string-ai-config-test-'));
  return {
    dir,
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const defaults = {
  version: 1,
  baseUrl: 'https://www.string.ink/v1',
  models: [],
  useBuiltinOpenAIModels: true,
  useBuiltinModels: true,
  autoDiscoverModels: true,
  allowInsecureLocalhost: false,
  timeoutMs: 10000,
};

test('最小配置使用安全默认值且不填任何真实模型', async () => {
  const { parseConfig } = await import('../src/config.js');
  assert.deepEqual(parseConfig({ version: 1 }), defaults);
});

test('配置根对象只接收版本一和已知字段，错误不回显输入', async () => {
  const { parseConfig } = await import('../src/config.js');
  for (const value of [
    null,
    [],
    '敏感输入',
    1,
    {},
    { version: 2 },
    { version: '1' },
    { version: 1, apiKey: '敏感输入' },
    { version: 1, headers: { Authorization: '敏感输入' } },
    { version: 1, 未知敏感字段: true },
  ]) {
    assert.throws(
      () => parseConfig(value),
      (error: unknown) => error instanceof Error && !error.message.includes('敏感'),
    );
  }
});

test('超时与不安全回环开关只接受规定类型及边界', async () => {
  const { parseConfig } = await import('../src/config.js');
  assert.equal(
    parseConfig({ version: 1, timeoutMs: 1, allowInsecureLocalhost: true }).timeoutMs,
    1,
  );
  assert.equal(
    parseConfig({ version: 1, timeoutMs: 60000, allowInsecureLocalhost: true })
      .allowInsecureLocalhost,
    true,
  );
  for (const timeoutMs of [0, -1, 1.5, 60001, NaN, Infinity, '1000', null])
    assert.throws(() => parseConfig({ version: 1, timeoutMs }));
  for (const allowInsecureLocalhost of ['true', 1, null])
    assert.throws(() => parseConfig({ version: 1, allowInsecureLocalhost }));
});

test('HTTPS 地址保留普通前缀并只追加一个末段 v1', async () => {
  const { normalizeBaseUrl } = await import('../src/config.js');
  for (const [value, expected] of [
    ['https://example.invalid', 'https://example.invalid/v1'],
    ['https://example.invalid/prefix/', 'https://example.invalid/prefix/v1'],
    ['https://example.invalid/prefix/v1///', 'https://example.invalid/prefix/v1'],
    ['https://example.invalid/v10', 'https://example.invalid/v10/v1'],
  ])
    assert.equal(normalizeBaseUrl(value), expected);
});

test('不安全 HTTP 仅在显式允许时接受精确回环主机', async () => {
  const { normalizeBaseUrl } = await import('../src/config.js');
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.throws(() => normalizeBaseUrl(`http://${host}:8080`));
    assert.equal(normalizeBaseUrl(`http://${host}:8080/`, true), `http://${host}:8080/v1`);
  }
  for (const value of [
    'http://example.invalid',
    'http://localhost.evil.invalid',
    'http://127.1',
    'http://2130706433',
    'ftp://localhost',
    '//example.invalid',
    'example.invalid',
    '',
  ]) {
    assert.throws(() => normalizeBaseUrl(value, true));
  }
});

test('危险 URL 在解析修复前拒绝且错误不包含原始地址', async () => {
  const { normalizeBaseUrl } = await import('../src/config.js');
  const values = [
    'https://secret@example.invalid',
    'https://user:secret@example.invalid',
    'https://@example.invalid',
    'https://example.invalid/?secret=x',
    'https://example.invalid/?',
    'https://example.invalid/#secret',
    'https://example.invalid/#',
    ' https://example.invalid',
    'https://example.invalid ',
    'https://example.invalid/\nsecret',
    'https://example.invalid/../secret',
    'https://example.invalid/./secret',
    'https://example.invalid/a/..',
    'https://example.invalid/%2e%2e/secret',
    'https://example.invalid/%73ecret',
    'https://example.invalid/a\\secret',
    'https:///example.invalid',
    'https://127.1',
    'https://0x7f000001',
    'https://example.invalid/空格',
    'https://example.invalid/secret\u0000',
    'https://example.invalid/secret\u007f',
  ];
  for (const value of values)
    assert.throws(
      () => normalizeBaseUrl(value),
      (error: unknown) =>
        error instanceof Error &&
        !error.message.includes('secret') &&
        !error.message.includes(value),
    );
});

test('配置地址复用安全规范化与本地开关', async () => {
  const { parseConfig } = await import('../src/config.js');
  assert.equal(
    parseConfig({ version: 1, baseUrl: 'https://example.invalid/prefix/' }).baseUrl,
    'https://example.invalid/prefix/v1',
  );
  assert.equal(
    parseConfig({ version: 1, baseUrl: 'http://localhost:8080', allowInsecureLocalhost: true })
      .baseUrl,
    'http://localhost:8080/v1',
  );
  for (const baseUrl of [null, 1, '', 'http://localhost:8080', 'https://example.invalid/?secret'])
    assert.throws(() => parseConfig({ version: 1, baseUrl }));
});

function profile(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fixture/model',
    name: '用户确认的测试模型',
    contextWindow: 8192,
    maxTokens: 2048,
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    evidence: '用户确认：仅测试用能力和费用',
    ...overrides,
  };
}

test('显式模型配置不推断能力或费用并保持 ID 原样', async () => {
  const { parseConfig } = await import('../src/config.js');
  const model = profile({ id: 'Case/模型:1' });
  const config = parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [model] });
  assert.deepEqual(config.models, [model]);
  assert.equal(config.useBuiltinOpenAIModels, false);
  assert.equal(parseConfig({ version: 1, models: [model] }).useBuiltinOpenAIModels, false);
  for (const models of [null, {}, 'secret', Array.from({ length: 1001 }, () => model)])
    assert.throws(() => parseConfig({ version: 1, baseUrl: 'https://example.invalid', models }));
  assert.deepEqual(parseConfig({ version: 1, models: [model] }).models, [model]);
  assert.equal(
    parseConfig({
      version: 1,
      baseUrl: 'https://example.invalid',
      models: Array.from({ length: 1000 }, (_, i) => profile({ id: `test-${i}` })),
    }).models.length,
    1000,
  );
});

test('配置拒绝重复模型ID，不静默选择相互矛盾的能力档案', async () => {
  const { parseConfig } = await import('../src/config.js');
  for (const second of [profile(), profile({ reasoning: false })]) {
    assert.throws(
      () => parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile(), second] }),
      /配置无效/,
    );
  }
  assert.equal(parseConfig({
    version: 1, baseUrl: 'https://example.invalid',
    models: [profile({ id: 'Model' }), profile({ id: 'model' })],
  }).models.length, 2, '不同大小写的ID仍按原始值区分');
});

test('模型资料必须完整且不允许未知字段', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (model: unknown) =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [model] });
  for (const model of [null, [], 'secret', { ...profile(), apiKey: 'secret' }])
    assert.throws(() => check(model));
  for (const key of Object.keys(profile())) {
    const model: Record<string, unknown> = profile();
    delete model[key];
    assert.throws(() => check(model));
  }
});

test('模型 ID 必须非空、无控制字符、无首尾空格且不超过256字符', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (id: unknown) =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile({ id })] });
  for (const id of [
    '',
    ' ',
    ' x',
    'x ',
    'x\n',
    'x\u0000',
    'x\u007f',
    'x\u0085',
    'x'.repeat(257),
    3,
    undefined,
  ])
    assert.throws(() => check(id));
  assert.equal(check('x'.repeat(256)).models[0].id, 'x'.repeat(256));
});

test('上下文和输出上限必须正整数且输出不超过上下文', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (overrides: Record<string, unknown>) =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile(overrides)] });
  for (const key of ['contextWindow', 'maxTokens']) {
    for (const value of [undefined, null, 0, -1, 1.2, NaN, Infinity, '2'])
      assert.throws(() => check({ [key]: value }));
  }
  assert.throws(() => check({ contextWindow: 100, maxTokens: 101 }));
  assert.equal(check({ contextWindow: 1, maxTokens: 1 }).models[0].maxTokens, 1);
});

test('上下文与输出上限必须是安全整数', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (contextWindow: number, maxTokens: number) => parseConfig({
    version: 1, baseUrl: 'https://example.invalid',
    models: [profile({ contextWindow, maxTokens })],
  });
  for (const [window, output] of [
    [1e100, 2048], [1e100, 1e99],
    [Number.MAX_SAFE_INTEGER + 1, 1],
    [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1],
  ]) assert.throws(() => check(window, output), /配置无效/);
  assert.equal(check(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER).models[0].maxTokens, Number.MAX_SAFE_INTEGER);
});

test('费用四项必须显式给出有限非负数且拒绝未知字段', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (cost: unknown) =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile({ cost })] });
  for (const cost of [undefined, null, [], {}, { ...profile().cost, apiKey: 'secret' }])
    assert.throws(() => check(cost));
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    for (const value of [undefined, null, -1, NaN, Infinity, '0'])
      assert.throws(() => check({ ...profile().cost, [key]: value }));
  }
  assert.equal(
    check({ input: 0, output: 0.5, cacheRead: 0, cacheWrite: 0 }).models[0].cost.output,
    0.5,
  );
});

test('输入模态必须包含text且不得重复或出现未知模态', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (input: unknown) =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile({ input })] });
  for (const input of [
    undefined,
    null,
    'text',
    [],
    ['image'],
    ['text', 'text'],
    ['text', 'audio'],
    ['text', 'image', 'image'],
  ])
    assert.throws(() => check(input));
  assert.deepEqual(check(['text']).models[0].input, ['text']);
});

test('名称、推理开关和用户确认说明不得缺省或为空', async () => {
  const { parseConfig } = await import('../src/config.js');
  const check = (overrides: Record<string, unknown>) =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile(overrides)] });
  for (const key of ['name', 'evidence'])
    for (const value of [undefined, null, 1, '', '   '])
      assert.throws(() => check({ [key]: value }));
  for (const reasoning of [undefined, null, 1, 'true']) assert.throws(() => check({ reasoning }));
  assert.equal(check({ reasoning: false }).models[0].reasoning, false);
});

test('读取隔离agent目录下的string-ai.json且文件不存在时返回默认值', async () => {
  const { loadConfig } = await import('../src/config.js');
  using fixture = temporaryAgentDir();
  assert.deepEqual(loadConfig(fixture.dir), defaults);
  writeFileSync(
    join(fixture.dir, 'string-ai.json'),
    JSON.stringify({ version: 1, baseUrl: 'https://example.invalid', models: [profile()] }),
  );
  assert.equal(loadConfig(fixture.dir).models[0].id, 'fixture/model');
});

test('配置文件语法和读取失败错误均脱敏且不得降级为空配置', async () => {
  const { loadConfig } = await import('../src/config.js');
  using fixture = temporaryAgentDir();
  const file = join(fixture.dir, 'string-ai.json');
  const safeError = (error: unknown) =>
    error instanceof Error &&
    ['String AI 配置无效，请检查配置格式。', '无法读取 String AI 配置文件。'].includes(
      error.message,
    ) &&
    !('cause' in error);
  writeFileSync(file, '{"敏感凭据":');
  assert.throws(() => loadConfig(fixture.dir), safeError);
  writeFileSync(file, JSON.stringify({ version: 1, apiKey: '敏感凭据' }));
  assert.throws(() => loadConfig(fixture.dir), safeError);
  rmSync(file);
  mkdirSync(file);
  assert.throws(() => loadConfig(fixture.dir), safeError);
});

test('配置模型数组中的空槽不得绕过模型校验', async () => {
  const { parseConfig } = await import('../src/config.js');
  assert.throws(() =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: new Array(1) }),
  );
});

test('配置对象拒绝继承字段和符号未知字段', async () => {
  const { parseConfig } = await import('../src/config.js');
  assert.throws(() => parseConfig(Object.create({ version: 1 })));
  assert.throws(() => parseConfig({ version: 1, [Symbol('secret')]: true }));
  const model = profile({ cost: Object.create(profile().cost) });
  assert.throws(() =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [model] }),
  );
});

test('输入模态稀疏数组不能绕过未知值检查', async () => {
  const { parseConfig } = await import('../src/config.js');
  const input = ['text'];
  input.length = 2;
  assert.throws(() =>
    parseConfig({ version: 1, baseUrl: 'https://example.invalid', models: [profile({ input })] }),
  );
});

test('配置文件非法UTF8不得静默替换模型ID', async () => {
  const { loadConfig } = await import('../src/config.js');
  using fixture = temporaryAgentDir();
  const valid = JSON.stringify({
    version: 1,
    baseUrl: 'https://example.invalid',
    models: [profile({ id: 'replace-me' })],
  });
  const [before, after] = valid.split('replace-me');
  writeFileSync(
    join(fixture.dir, 'string-ai.json'),
    Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]),
  );
  assert.throws(
    () => loadConfig(fixture.dir),
    (error: unknown) =>
      error instanceof Error && error.message === 'String AI 配置无效，请检查配置格式。',
  );
});
