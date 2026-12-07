import type { ModelProfile, StringAiApi } from './config.js';
import { stripVTControlCharacters } from 'node:util';

export interface CatalogModel {
  id: string;
  name?: string;
  type?: string;
  api?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: ('text' | 'image')[];
  reasoning?: boolean;
  thinkingLevelMap?: ModelProfile['thinkingLevelMap'];
}

const apis: readonly string[] = ['openai-responses', 'anthropic-messages', 'openai-completions'];
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Only public capability fields survive. Never accept remote URLs, headers, costs or code. */
export function readCatalogMetadata(raw: Record<string, unknown>): Omit<CatalogModel, 'id' | 'name'> {
  const result: Omit<CatalogModel, 'id' | 'name'> = {};
  const value = (camel: string, snake: string) => raw[camel] ?? raw[snake];
  const positive = (input: unknown): number | undefined => {
    if (input === undefined) return undefined;
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || input <= 0) throw new Error('invalid metadata');
    return input;
  };
  const type = raw.type ?? raw.model_type;
  if (type !== undefined && type !== 'model') {
    if (typeof type !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(type)) throw new Error('invalid metadata');
    result.type = type;
  }
  if (raw.api !== undefined) {
    if (typeof raw.api !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(raw.api)) throw new Error('invalid metadata');
    result.api = raw.api;
  }
  const context = positive(value('contextWindow', 'context_window'));
  const output = positive(value('maxTokens', 'max_output_tokens'));
  if (context !== undefined) result.contextWindow = context;
  if (output !== undefined) result.maxTokens = output;
  if (context !== undefined && output !== undefined && output > context) throw new Error('invalid metadata');
  const input = value('input', 'input_modalities');
  if (input !== undefined) {
    if (!Array.isArray(input) || input.length === 0 || input.length > 16
      || input.some(item => typeof item !== 'string')) throw new Error('invalid metadata');
    result.input = [...new Set(input.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image'))];
    if (!result.input.includes('text')) result.type ??= 'unsupported';
  }
  if (raw.reasoning !== undefined) {
    if (typeof raw.reasoning !== 'boolean') throw new Error('invalid metadata');
    result.reasoning = raw.reasoning;
  }
  if (raw.thinkingLevelMap !== undefined) {
    const map = raw.thinkingLevelMap;
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('invalid metadata');
    const entries = Object.entries(map);
    if (entries.some(([key, mapped]) => !levels.includes(key) || (mapped !== null
      && (typeof mapped !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(mapped))))) throw new Error('invalid metadata');
    result.thinkingLevelMap = Object.fromEntries(entries);
    if (result.reasoning === false) throw new Error('invalid metadata');
    result.reasoning = true;
  }
  return result;
}

/** Legacy String lists use type=model even for known non-chat model families. */
export function isNonChatCatalogModel(model: CatalogModel): boolean {
  if (model.type !== undefined) return model.type !== 'chat';
  return /^(?:gpt-image(?:-|$)|dall-e(?:-|$)|nano-banana(?:-|$)|gemini-nano-banana(?:-|$)|grok-imagine(?:-|$)|sora(?:-|$)|veo(?:-|$)|seedance(?:-|$)|whisper(?:-|$)|tts(?:-|$)|text-embedding(?:-|$)|rerank(?:-|$)|jev(?:-|$))/i.test(model.id)
    || /^gemini-.*(?:^|-)image(?:-|$)/i.test(model.id);
}

/** Defaults are client operating limits, never claims about unknown model capabilities. */
export function catalogProfile(model: CatalogModel): ModelProfile | undefined {
  if (isNonChatCatalogModel(model) || (model.api && !apis.includes(model.api))) return undefined;
  const api = (model.api ?? 'openai-completions') as StringAiApi;
  const contextWindow = model.contextWindow ?? 32_768;
  const maxTokens = Math.min(model.maxTokens ?? 4096, contextWindow);
  const reasoning = model.reasoning === true;
  const name = [...stripVTControlCharacters(model.name ?? model.id).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '')].slice(0, 256).join('') || 'Catalog model';
  return {
    id: model.id, name, api, contextWindow, maxTokens,
    reasoning, input: model.input ?? ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
    ...(api === 'openai-completions' ? { compat: { supportsStore: false, supportsDeveloperRole: false,
      supportsReasoningEffort: reasoning, supportsStrictMode: false, maxTokensField: 'max_tokens' as const } } : {}),
    evidence: 'Current Key catalog; missing capabilities use conservative client defaults, not measured model limits; zero cost means unknown estimate, not free usage',
  };
}

export function catalogProfileFingerprint(): string {
  return [readCatalogMetadata, isNonChatCatalogModel, catalogProfile].map(fn => fn.toString()).join(';');
}
