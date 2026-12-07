import assert from 'node:assert/strict';
import test from 'node:test';
import { parseConfig } from '../src/config.js';
import { profile } from './helpers/provider-fixture.js';

const check = (fields: Record<string, unknown>) => parseConfig({ version: 1,
  models: [{ ...profile, reasoning: true, input: ['text', 'image'], ...fields }] }).models[0];

test('explicit metadata retains validated thinking mappings and image limits', () => {
  const fields = {
    thinkingLevelMap: { off: null, minimal: 'low', xhigh: 'xhigh', max: 'max' },
    inputLimits: { maxRequestBytes: 1000, images: { maxPerRequest: 10, maxPerMessage: 2,
      resize: { maxWidth: 100, maxHeight: 200, maxBytes: 300, jpegQuality: 80 } } },
  };
  assert.deepEqual(check(fields).thinkingLevelMap, fields.thinkingLevelMap);
  assert.deepEqual(check(fields).inputLimits, fields.inputLimits);
});

test('thinking mappings reject invalid keys values and inherited metadata', () => {
  for (const value of [null, undefined, [], 'high', Object.create({ high: 'high' }),
    { invalid: 'high' }, { high: undefined }, { high: 1 }, { high: '' }, { high: 'bad\nvalue' },
    { high: 'x'.repeat(33) }, { high: {} }, { [Symbol('invalid')]: null }])
    assert.throws(() => check({ thinkingLevelMap: value }), /配置无效/);
  assert.throws(() => check({ reasoning: false, thinkingLevelMap: {} }), /配置无效/);
});

test('input limits strictly validate every nesting level without arbitrary capabilities', () => {
  for (const value of [null, undefined, [], 'invalid', { headers: {} },
    { images: { url: 'https://example.invalid' } }, { images: { resize: { unknown: 1 } } },
    { images: Object.create({ maxPerRequest: 1 }) }, { images: null }, { images: { resize: null } },
    { [Symbol('invalid')]: 1 }, { images: { resize: { jpegQuality: 101 } } }])
    assert.throws(() => check({ inputLimits: value }), /配置无效/);
  for (const invalid of [undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, '1']) {
    for (const inputLimits of [{ maxRequestBytes: invalid }, { images: { maxPerMessage: invalid } },
      { images: { maxPerRequest: invalid } }, ...['maxWidth', 'maxHeight', 'maxBytes', 'jpegQuality']
        .map((field) => ({ images: { resize: { [field]: invalid } } }))])
      assert.throws(() => check({ inputLimits }), /配置无效/);
  }
  assert.throws(() => check({ input: ['text'], inputLimits: { images: {} } }), /配置无效/);
  assert.deepEqual(check({ input: ['text'], inputLimits: { maxRequestBytes: 100 } }).inputLimits, { maxRequestBytes: 100 });
});
