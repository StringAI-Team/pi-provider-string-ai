import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelInputLimits, ThinkingLevelMap } from '@earendil-works/pi-ai';

export type StringAiApi = 'openai-responses' | 'anthropic-messages' | 'openai-completions';

export interface ModelProfile {
  api?: StringAiApi;
  compat?: {
    forceAdaptiveThinking?: true;
    supportsTemperature?: false;
    supportsLongCacheRetention?: false;
    supportsStore?: false;
    supportsDeveloperRole?: false;
    supportsReasoningEffort?: boolean;
    maxTokensField?: 'max_tokens' | 'max_completion_tokens';
    supportsStrictMode?: boolean;
    thinkingFormat?: 'openai' | 'zai';
    requiresReasoningContentOnAssistantMessages?: true;
    zaiToolStream?: true;
  };
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  thinkingLevelMap?: ThinkingLevelMap;
  inputLimits?: ModelInputLimits;
  input: ('text' | 'image')[];
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  evidence: string;
}

export interface StringAiConfig {
  version: 1;
  baseUrl?: string;
  models: ModelProfile[];
  useBuiltinOpenAIModels?: boolean;
  useBuiltinModels?: boolean;
  autoDiscoverModels?: boolean;
  allowInsecureLocalhost: boolean;
  timeoutMs: number;
}

function invalidConfig(): never {
  throw new Error('String AI 配置无效，请检查配置格式。');
}

function object(value: unknown): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    invalidConfig();
  return value as Record<string, unknown>;
}

function knownFields(value: Record<string, unknown>, fields: string[]): void {
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string' || !fields.includes(key)))
    invalidConfig();
}

export function parseConfig(raw: unknown): StringAiConfig {
  const value = object(raw);
  knownFields(value, [
    'version',
    'baseUrl',
    'models',
    'allowInsecureLocalhost',
    'timeoutMs',
    'useBuiltinOpenAIModels',
    'useBuiltinModels',
    'autoDiscoverModels',
  ]);
  if (value.version !== 1) invalidConfig();
  const timeoutMs = value.timeoutMs === undefined ? 10000 : value.timeoutMs;
  const allowInsecureLocalhost =
    value.allowInsecureLocalhost === undefined ? false : value.allowInsecureLocalhost;
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 60000
  )
    invalidConfig();
  if (typeof allowInsecureLocalhost !== 'boolean') invalidConfig();
  // 正式端点由服务方确认；读取默认配置不会自行联网或创建凭据。
  const baseUrl = normalizeBaseUrl(
    value.baseUrl === undefined ? 'https://www.string.ink/v1' : (value.baseUrl as string),
    allowInsecureLocalhost,
  );
  // 仅官网默认配置自动启用；显式模型列表（含空列表）保留原有安全门。
  const useBuiltinOpenAIModels =
    value.useBuiltinOpenAIModels === undefined
      ? value.useBuiltinModels === undefined && baseUrl === 'https://www.string.ink/v1' && value.models === undefined
      : value.useBuiltinOpenAIModels;
  if (typeof useBuiltinOpenAIModels !== 'boolean') invalidConfig();
  // 新默认覆盖已支持的原生系列；旧显式开关保留 OpenAI-only 语义。
  const useBuiltinModels = value.useBuiltinModels === undefined
    ? value.useBuiltinOpenAIModels === undefined && baseUrl === 'https://www.string.ink/v1' && value.models === undefined
    : value.useBuiltinModels;
  if (typeof useBuiltinModels !== 'boolean') invalidConfig();
  const autoDiscoverModels = value.autoDiscoverModels === undefined ? (baseUrl === 'https://www.string.ink/v1'
    && value.models === undefined && value.useBuiltinModels !== false && value.useBuiltinOpenAIModels === undefined) : value.autoDiscoverModels;
  if (typeof autoDiscoverModels !== 'boolean') invalidConfig();
  const models = value.models === undefined ? [] : value.models;
  if (
    !Array.isArray(models) ||
    models.length > 1000 ||
    (models.length > 0 && baseUrl === undefined)
  )
    invalidConfig();
  const profiles = Array.from(models, parseProfile);
  if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length) invalidConfig();
  return {
    version: 1,
    baseUrl,
    models: profiles,
    useBuiltinOpenAIModels,
    useBuiltinModels,
    autoDiscoverModels,
    allowInsecureLocalhost,
    timeoutMs,
  };
}

export function normalizeBaseUrl(value: string, allowInsecureLocalhost = false): string {
  // 先检查原始文本，不能让 URL 自动修复越界路径或模糊主机。
  if (typeof value !== 'string' || /[\s\u0000-\u001f\u007f-\u009f\\%?#@]/u.test(value))
    invalidConfig();
  const parts = /^(https?):\/\/([A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\])(?::([0-9]+))?(\/.*)?$/.exec(
    value,
  );
  if (!parts) invalidConfig();
  const [, protocol, host, port, path = ''] = parts;
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) invalidConfig();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalidConfig();
  }
  if (url.hostname.toLowerCase() !== host.toLowerCase() || url.pathname !== (path || '/'))
    invalidConfig();
  if (port && String(Number(port)) !== port) invalidConfig();
  if (
    protocol === 'http' &&
    (!allowInsecureLocalhost || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    invalidConfig();
  const base = `${url.origin}${path}`.replace(/\/+$/, '');
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

function parseProfile(raw: unknown): ModelProfile {
  const value = object(raw);
  const fields = [
    'id',
    'name',
    'contextWindow',
    'maxTokens',
    'reasoning',
    'input',
    'cost',
    'evidence',
  ];
  knownFields(value, [...fields, 'api', 'compat', 'thinkingLevelMap', 'inputLimits']);
  if (value.api !== undefined && !['openai-responses', 'anthropic-messages', 'openai-completions'].includes(value.api as string)) invalidConfig();
  if (Object.hasOwn(value, 'compat')) {
    const compat = object(value.compat);
    const api = value.api ?? 'openai-responses';
    const restrictions: Record<string, readonly unknown[]> = api === 'openai-completions'
      ? { supportsStore: [false], supportsDeveloperRole: [false], supportsReasoningEffort: [true, false],
          maxTokensField: ['max_tokens', 'max_completion_tokens'], supportsStrictMode: [true, false],
          thinkingFormat: ['openai', 'zai'], requiresReasoningContentOnAssistantMessages: [true], zaiToolStream: [true] }
      : api === 'anthropic-messages'
      ? { forceAdaptiveThinking: [true], supportsTemperature: [false] }
      : { supportsLongCacheRetention: [false] };
    knownFields(compat, Object.keys(restrictions));
    for (const [key, expected] of Object.entries(restrictions)) {
      if (Object.hasOwn(compat, key) && !expected.includes(compat[key])) invalidConfig();
    }
  }
  if (fields.some((field) => !Object.hasOwn(value, field))) invalidConfig();
  if (
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    value.id.length > 256 ||
    value.id.trim() !== value.id ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(value.id)
  )
    invalidConfig();
  if (
    typeof value.contextWindow !== 'number' ||
    !Number.isSafeInteger(value.contextWindow) ||
    value.contextWindow <= 0
  )
    invalidConfig();
  if (
    typeof value.maxTokens !== 'number' ||
    !Number.isSafeInteger(value.maxTokens) ||
    value.maxTokens <= 0 ||
    value.maxTokens > value.contextWindow
  )
    invalidConfig();
  const cost = object(value.cost);
  const costFields = ['input', 'output', 'cacheRead', 'cacheWrite'];
  knownFields(cost, costFields);
  if (
    costFields.some(
      (key) =>
        !Object.hasOwn(cost, key) ||
        typeof cost[key] !== 'number' ||
        !Number.isFinite(cost[key]) ||
        (cost[key] as number) < 0,
    )
  )
    invalidConfig();
  if (
    !Array.isArray(value.input) ||
    !value.input.includes('text') ||
    Array.from(value.input).some((item) => item !== 'text' && item !== 'image') ||
    new Set(value.input).size !== value.input.length
  )
    invalidConfig();
  if (
    typeof value.name !== 'string' ||
    value.name.trim().length === 0 ||
    typeof value.evidence !== 'string' ||
    value.evidence.trim().length === 0 ||
    typeof value.reasoning !== 'boolean'
  )
    invalidConfig();
  if (Object.hasOwn(value, 'thinkingLevelMap')) {
    if (!value.reasoning) invalidConfig();
    const levels = object(value.thinkingLevelMap);
    knownFields(levels, ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    for (const mapped of Object.values(levels)) {
      if (mapped !== null && (typeof mapped !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(mapped)))
        invalidConfig();
    }
  }
  if (Object.hasOwn(value, 'inputLimits')) {
    const limits = object(value.inputLimits);
    knownFields(limits, ['maxRequestBytes', 'images']);
    const positiveIntegers = (record: Record<string, unknown>, keys: string[]) => {
      for (const key of keys) {
        if (Object.hasOwn(record, key) && (typeof record[key] !== 'number'
          || !Number.isSafeInteger(record[key]) || (record[key] as number) <= 0)) invalidConfig();
      }
    };
    positiveIntegers(limits, ['maxRequestBytes']);
    if (Object.hasOwn(limits, 'images')) {
      if (!value.input.includes('image')) invalidConfig();
      const images = object(limits.images);
      knownFields(images, ['maxPerMessage', 'maxPerRequest', 'resize']);
      positiveIntegers(images, ['maxPerMessage', 'maxPerRequest']);
      if (Object.hasOwn(images, 'resize')) {
        const resize = object(images.resize);
        const keys = ['maxWidth', 'maxHeight', 'maxBytes', 'jpegQuality'];
        knownFields(resize, keys);
        positiveIntegers(resize, keys);
        if (typeof resize.jpegQuality === 'number' && resize.jpegQuality > 100) invalidConfig();
      }
    }
  }
  return value as unknown as ModelProfile;
}

export function loadConfig(agentDir: string): StringAiConfig {
  let content: Buffer;
  try {
    content = readFileSync(join(agentDir, 'string-ai.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return parseConfig({ version: 1 });
    throw new Error('无法读取 String AI 配置文件。');
  }
  try {
    return parseConfig(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)));
  } catch {
    invalidConfig();
  }
}
