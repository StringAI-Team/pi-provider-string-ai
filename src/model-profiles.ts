import type { ModelProfile } from './config.js';
import { deepSeekResponseProfiles } from './deepseek-responses.js';

export const MODEL_REGISTRY_VERSION = '2026-11-11.2';

export type BundledModelProfile = { profile: ModelProfile } & (
  { source: 'string-profile'; referenceProvider?: never; upstream?: never }
  | { source: 'plugin-reference'; referenceProvider: 'openai' | 'anthropic' | 'xai';
      upstream: { package: string; version: string; path: string; integrity: string } }
);

// Reference data only: no upstream endpoint, credentials, fallbacks or session features.
const bundledProfiles: BundledModelProfile[] = [
  ...deepSeekResponseProfiles.map((profile) => ({ profile, source: 'string-profile' as const })),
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
