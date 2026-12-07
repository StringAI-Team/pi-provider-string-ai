import type { Api, Model } from '@earendil-works/pi-ai';
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import type { ModelProfile, StringAiApi, StringAiConfig } from './config.js';
import { getBundledModelProfiles, getModelCoverageGaps, MODEL_REGISTRY_VERSION } from './model-profiles.js';
import { catalogProfile, catalogProfileFingerprint, isNonChatCatalogModel, type CatalogModel } from './catalog-profile.js';

export type ModelSource = 'config' | 'string-profile' | 'plugin-reference' | 'pi-reference' | 'key-catalog';
export type ModelRejection = 'missing_profile' | 'unverified_capabilities' | 'reference_disabled' | 'ambiguous_reference' | 'unsupported_api' | 'unsupported_type';
export type ModelDiagnostic = { id: string } & (
  { source: ModelSource; reason?: never } | { source?: never; reason: ModelRejection }
);
export interface ModelDiagnostics { registryVersion: string; entries: ModelDiagnostic[] }

const supportedApis: readonly string[] = ['openai-responses', 'anthropic-messages', 'openai-completions'];

/** Resolve metadata only. The authenticated catalog remains the sole candidate set. */
export function resolveModelCatalog(
  catalog: readonly CatalogModel[],
  config: StringAiConfig,
  baseUrl: string,
  builtinModels: (source: 'openai' | 'anthropic' | 'xai') => readonly Model<Api>[] = getBuiltinModels,
): { models: Model<StringAiApi>[]; xaiReferenceIds: Set<string>; diagnostics: ModelDiagnostics } {
  const explicit = new Map(config.models.map((profile) => [profile.id, profile]));
  const bundled = new Map(getBundledModelProfiles().map((entry) => [entry.profile.id, entry]));
  const sources = config.useBuiltinModels ? ['openai', 'anthropic', 'xai'] as const
    : config.useBuiltinOpenAIModels ? ['openai'] as const : [];
  const enabled = new Set<string>(sources);
  // Additional families are reviewed exact bundled profiles, not arbitrary host fallbacks.
  if (config.useBuiltinModels) for (const source of ['zai', 'moonshotai', 'google']) enabled.add(source);
  const coverageGaps = getModelCoverageGaps();
  const references = new Map<string, Model<Api>[]>();
  const disabledIds = new Set<string>();
  for (const source of ['openai', 'anthropic', 'xai'] as const) {
    for (const reference of builtinModels(source)) {
      // Inspect disabled sources for diagnostics only; never add them to candidates.
      if (!enabled.has(source)) { disabledIds.add(reference.id); continue; }
      const matches = references.get(reference.id) ?? [];
      matches.push(reference);
      references.set(reference.id, matches);
    }
  }
  const models: Model<StringAiApi>[] = [];
  const xaiReferenceIds = new Set<string>();
  const entries: ModelDiagnostic[] = [];
  const addProfile = (profile: ModelProfile, source: ModelSource) => {
    const { evidence: _evidence, api = 'openai-responses', ...capabilities } = profile;
    models.push(structuredClone({
      ...capabilities,
      name: profile.name,
      api, provider: 'string-ai',
      baseUrl: api === 'anthropic-messages' ? baseUrl.slice(0, -3) : baseUrl,
    }));
    entries.push({ id: profile.id, source });
  };
  for (const item of catalog) {
    const { id } = item;
    if (config.autoDiscoverModels && isNonChatCatalogModel(item)) {
      entries.push({ id, reason: 'unsupported_type' }); continue;
    }
    const profile = explicit.get(id);
    if (profile) { addProfile(profile, 'config'); continue; }
    // A declared service protocol takes precedence over reference metadata for another endpoint.
    if (config.autoDiscoverModels && item.api !== undefined) {
      const declared = catalogProfile(item);
      if (declared) addProfile(declared, 'key-catalog');
      else entries.push({ id, reason: 'unsupported_api' });
      continue;
    }
    const local = bundled.get(id);
    if (local && (!local.referenceProvider || enabled.has(local.referenceProvider))) {
      addProfile(local.profile, local.source);
      if (local.referenceProvider === 'xai') xaiReferenceIds.add(id);
      continue;
    }
    const candidates = references.get(id) ?? [];
    const chat = candidates.filter((model) => model.type === undefined || model.type === 'chat');
    const matches = chat.filter((model) => supportedApis.includes(model.api));
    if (matches.length !== 1) {
      if (config.autoDiscoverModels && candidates.length === 0) {
        const discovered = catalogProfile(item);
        if (discovered) { addProfile(discovered, 'key-catalog'); continue; }
      }
      const reason: ModelRejection = matches.length > 1 ? 'ambiguous_reference'
        : chat.length > 0 ? 'unsupported_api'
        : candidates.length > 0 ? 'unsupported_type'
        : (local?.referenceProvider || disabledIds.has(id)) ? 'reference_disabled'
        : Object.hasOwn(coverageGaps, id) ? coverageGaps[id] : 'missing_profile';
      entries.push({ id, reason });
      continue;
    }
    const reference = matches[0];
    if (reference.provider === 'xai') xaiReferenceIds.add(id);
    const messageCompat = (reference as Model<'anthropic-messages'>).compat;
    const responseCompat = (reference as Model<'openai-responses'>).compat;
    const compat = {
      ...(reference.api === 'anthropic-messages' && messageCompat?.forceAdaptiveThinking === true
        ? { forceAdaptiveThinking: true } : {}),
      ...(reference.api === 'anthropic-messages' && messageCompat?.supportsTemperature === false
        ? { supportsTemperature: false } : {}),
      ...(reference.api === 'openai-responses' && responseCompat?.supportsLongCacheRetention === false
        ? { supportsLongCacheRetention: false } : {}),
    };
    const { name, contextWindow, maxTokens, reasoning, input, cost, thinkingLevelMap, inputLimits } = reference;
    models.push(structuredClone({
      id, name, contextWindow, maxTokens, reasoning, input, cost,
      ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
      ...(inputLimits === undefined ? {} : { inputLimits }),
      ...(Object.keys(compat).length === 0 ? {} : { compat }),
      api: reference.api as StringAiApi, provider: 'string-ai',
      baseUrl: reference.api === 'anthropic-messages' ? baseUrl.slice(0, -3) : baseUrl,
    }));
    entries.push({ id, source: 'pi-reference' });
  }
  return { models, xaiReferenceIds, diagnostics: { registryVersion: MODEL_REGISTRY_VERSION, entries } };
}

/** Imported registry edits must invalidate shared-provider reuse on reload too. */
export function modelRegistryFingerprint(): string {
  return JSON.stringify([MODEL_REGISTRY_VERSION, getBundledModelProfiles(), getModelCoverageGaps(), resolveModelCatalog.toString(), catalogProfileFingerprint()]);
}
