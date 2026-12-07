import type { ModelProfile } from './config.js';
import { deepSeekResponseProfiles } from './deepseek-responses.js';

export const MODEL_REGISTRY_VERSION = '2026-11-18.2';

export type ReferenceProvider = 'openai' | 'anthropic' | 'xai' | 'zai' | 'moonshotai' | 'google';
type ProfileProvenance =
  | { package: string; version: string; path: string; integrity: string }
  | { url: string; retrievedAt: string; lastModified: string; integrity: string;
      package?: never; version?: never; path?: never };

export type BundledModelProfile = { profile: ModelProfile } & (
  { source: 'string-profile'; referenceProvider?: never; upstream?: never }
  | { source: 'plugin-reference'; referenceProvider: ReferenceProvider;
      upstream: ProfileProvenance }
);

const referenceIntegrity = 'sha512-2tWPSnV3qzfiDIY3aWluBag3vC++Vs+VsXt/UquSU5onPMohPih72FUhIhaqmDdMYubOgB3Byl9uF4Vk40JLvQ==';
const imageResize = { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 };
const referenceEvidence = 'pi-ai@1.5.2 exact-ID catalog, archive SHA-512 verified 2026-11-16; upstream capability and base USD cost reference, not String live verification or billing';
function reference(referenceProvider: ReferenceProvider, profile: ModelProfile, upstream?: ProfileProvenance): BundledModelProfile {
  return { source: 'plugin-reference', referenceProvider,
    upstream: upstream ?? { package: '@earendil-works/pi-ai', version: '1.5.2',
      path: `dist/providers/data/${referenceProvider}.json`, integrity: referenceIntegrity }, profile };
}

const googleCatalog: ProfileProvenance = {
  url: 'https://pi.dev/api/models/providers/google?types=chat,image,classifier',
  retrievedAt: '2026-11-16', lastModified: 'Fri, 13 Nov 2026 13:56:53 GMT',
  integrity: 'sha256-8b8062b99dd988a9ff70eba8bbce6b80030972f278c3255536daaba03517783a',
};

const openaiCatalog: ProfileProvenance = {
  url: 'https://pi.dev/api/models/providers/openai?types=chat,image,classifier',
  retrievedAt: '2026-11-18', lastModified: 'Tue, 17 Nov 2026 19:21:01 GMT',
  integrity: 'sha256-03c4476c3432d759602d558b632622e1a73c84df4e84d38cad4db15154aa5b9d',
};

// These are evidence gaps, not selectable profiles or model-name aliases.
export function getModelCoverageGaps(): Readonly<Record<string, 'unverified_capabilities' | 'unsupported_type'>> {
  return {
    'grok-4.7-fast': 'unverified_capabilities', 'grok-4.7-build-fast': 'unverified_capabilities',
    'glm-5.3-flashx': 'unverified_capabilities', 'jev-latest': 'unsupported_type',
  };
}

const completionCompat = {
  supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: true,
  maxTokensField: 'max_tokens',
} as const;

// Reference data only: no upstream endpoint, credentials, fallbacks or session features.
const bundledProfiles: BundledModelProfile[] = [
  ...deepSeekResponseProfiles.map((profile) => ({ profile, source: 'string-profile' as const })),
  ...([
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  ] as const).map(m => reference('openai', {
    id: m.id, name: m.name, api: 'openai-responses', contextWindow: 272_000, maxTokens: 128_000,
    reasoning: true, input: ['text', 'image'],
    cost: { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite },
    thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    inputLimits: { maxRequestBytes: 536_870_912, images: { maxPerRequest: 1500, resize: imageResize } },
    evidence: 'Pi official OpenAI catalog, exact IDs and response SHA-256 verified 2026-11-18; upstream capability and base USD cost reference, not String live verification or billing; no upstream endpoints, optional tools, cache policies or cost tiers inherited',
  }, openaiCatalog)),
  reference('openai', {
    id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', api: 'openai-responses',
    contextWindow: 272_000, maxTokens: 128_000, reasoning: true, input: ['text', 'image'],
    cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
    thinkingLevelMap: { off: 'none', minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    inputLimits: { maxRequestBytes: 536_870_912, images: { maxPerRequest: 1500, resize: imageResize } },
    evidence: referenceEvidence,
  }),
  ...([
    { id: 'glm-5.2', name: 'GLM-5.2', image: false, off: 'none', low: null, input: 1.4, output: 4.4, cacheRead: 0.26 },
    { id: 'glm-5.3', name: 'GLM-5.3', image: false, off: null, low: 'low', input: 1.4, output: 4.4, cacheRead: 0.26 },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', image: true, off: null, low: 'low', input: 0.15, output: 0.5, cacheRead: 0.03 },
  ] as const).map(m => reference('zai', {
    id: m.id, name: m.name, api: 'openai-completions', contextWindow: 1_000_000,
    maxTokens: 131_072, reasoning: true, input: m.image ? ['text', 'image'] : ['text'],
    cost: { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: 0 },
    thinkingLevelMap: { off: m.off, minimal: null, low: m.low, medium: null, high: 'high', xhigh: null, max: 'max' },
    compat: { ...completionCompat, thinkingFormat: 'zai', supportsStrictMode: true, zaiToolStream: true },
    ...(m.image ? { inputLimits: { images: { resize: imageResize } } } : {}),
    evidence: referenceEvidence,
  })),
  ...([
    { id: 'kimi-k3', name: 'Kimi K3', input: 3, output: 15, cacheRead: 0.3 },
    { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', input: 2, output: 10, cacheRead: 0.2 },
  ] as const).map(m => reference('moonshotai', {
    id: m.id, name: m.name, api: 'openai-completions', contextWindow: 1_048_576,
    maxTokens: 1_048_576, reasoning: true, input: ['text', 'image'],
    cost: { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: 0 },
    thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
    compat: { ...completionCompat, thinkingFormat: 'openai', supportsStrictMode: false,
      requiresReasoningContentOnAssistantMessages: true },
    inputLimits: { images: { resize: imageResize } }, evidence: referenceEvidence,
  })),
  // Explicit gateway adaptation, not generic Google-provider protocol substitution.
  ...([
    { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', minimal: 'minimal', medium: 'medium', maxTokens: 65_536, input: 0.75, output: 3.75, cacheRead: 0.075 },
    { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash', minimal: null, medium: 'medium', maxTokens: 65_536, input: 0.75, output: 3.75, cacheRead: 0.075 },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', minimal: null, medium: 'medium', maxTokens: 65_536, input: 0.75, output: 3.75, cacheRead: 0.075 },
    { id: 'gemini-4-argon', name: 'Gemini 4 Argon', minimal: null, medium: null, maxTokens: 32_768, input: 2, output: 10, cacheRead: 0.1 },
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', minimal: null, medium: null, maxTokens: 32_768, input: 2, output: 10, cacheRead: 0.1, liveCatalog: true },
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', minimal: null, medium: null, maxTokens: 65_536, input: 1.5, output: 7.5, cacheRead: 0.075, liveCatalog: true },
  ] as const).map(m => reference('google', {
    id: m.id, name: `${m.name} (Chat Completions)`, api: 'openai-completions', contextWindow: 1_048_576,
    maxTokens: m.maxTokens, reasoning: true, input: ['text', 'image'],
    cost: { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: 0 },
    thinkingLevelMap: { off: null, minimal: m.minimal, low: 'low', medium: m.medium, high: 'high', xhigh: null, max: null },
    compat: { ...completionCompat, thinkingFormat: 'openai', supportsStrictMode: false },
    inputLimits: { maxRequestBytes: 20_971_520, images: { maxPerRequest: 3600, resize: imageResize } },
    evidence: `${'liveCatalog' in m ? 'Pi official Google catalog, response SHA-256 pinned 2026-11-16; upstream reference, not String live verification or billing' : referenceEvidence}; String source gateway_handler_chat_completions.go and gemini_chat_completions_compat_service.go reviewed 2026-11-16: /v1/chat/completions bridge; Gemini 4 medium and Hydrogen xhigh omitted because gateway maps them to high; no native thought-signature fidelity claim`,
  }, 'liveCatalog' in m ? googleCatalog : undefined)),
  {
    source: 'plugin-reference',
    referenceProvider: 'anthropic',
    upstream: {
      package: '@earendil-works/pi-ai',
      version: '1.5.2',
      path: 'dist/providers/data/anthropic.json',
      integrity: 'sha512-2tWPSnV3qzfiDIY3aWluBag3vC++Vs+VsXt/UquSU5onPMohPih72FUhIhaqmDdMYubOgB3Byl9uF4Vk40JLvQ==',
    },
    profile: {
      id: 'claude-fable-5-2',
      name: 'Claude Fable 5.2',
      api: 'anthropic-messages',
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      reasoning: true,
      input: ['text', 'image'],
      thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' },
      inputLimits: {
        maxRequestBytes: 33_554_432,
        images: {
          maxPerRequest: 600,
          resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 },
        },
      },
      compat: { forceAdaptiveThinking: true },
      cost: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
      evidence: 'pi-ai@1.5.2 anthropic catalog, integrity verified 2026-11-11; upstream reference capabilities and USD estimates, not String live verification or billing',
    },
  },
];

export function getBundledModelProfiles(): BundledModelProfile[] {
  return structuredClone(bundledProfiles);
}
