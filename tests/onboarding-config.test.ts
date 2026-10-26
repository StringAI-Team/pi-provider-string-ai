import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, parseConfig } from '../src/config.js';

test('官方默认配置启用离线 Pi 参考模板开关', () => {
  assert.equal(parseConfig({ version: 1 }).useBuiltinOpenAIModels, true);
});

test('仅官方规范化端点且未提供 models 时默认启用参考模板', () => {
  for (const baseUrl of ['https://www.string.ink', 'https://www.string.ink/v1///'])
    assert.equal(parseConfig({ version: 1, baseUrl }).useBuiltinOpenAIModels, true);
  for (const raw of [
    { models: [] },
    { baseUrl: 'https://example.invalid/v1' },
    { baseUrl: 'https://www.string.ink/other' },
  ])
    assert.equal(parseConfig({ version: 1, ...raw }).useBuiltinOpenAIModels, false);
});

test('参考模板开关可显式覆盖默认值且只接受布尔', () => {
  for (const useBuiltinOpenAIModels of [true, false]) {
    for (const raw of [{}, { models: [] }, { baseUrl: 'https://example.invalid' }])
      assert.equal(
        parseConfig({ version: 1, ...raw, useBuiltinOpenAIModels }).useBuiltinOpenAIModels,
        useBuiltinOpenAIModels,
      );
  }
  for (const useBuiltinOpenAIModels of [null, 0, 1, 'true', [], {}])
    assert.throws(() => parseConfig({ version: 1, useBuiltinOpenAIModels }), /配置无效/);
});

test('首次安装无需手写地址，使用用户确认的 String AI HTTPS 端点', () => {
  assert.ok(process.env.TMPDIR);
  const dir = mkdtempSync(join(process.env.TMPDIR, 'string-ai-onboarding-'));
  try {
    assert.equal(loadConfig(dir).baseUrl, 'https://www.string.ink/v1');
    assert.equal(parseConfig({ version: 1 }).baseUrl, 'https://www.string.ink/v1');
    assert.equal(
      parseConfig({ version: 1, baseUrl: 'https://example.invalid' }).baseUrl,
      'https://example.invalid/v1',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
