import type { ModelProfile } from './config.js';

/** String 已实测的 DeepSeek Responses 模型；费用随账号变化，不写入参考美元价。 */
export const deepSeekResponseProfiles: ModelProfile[] = [
  ['deepseek-v4-pro', 'DeepSeek V4 Pro', ['text']],
  ['deepseek-v4-flash', 'DeepSeek V4 Flash', ['text']],
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', ['text']],
].map(([id, name, input]) => ({
  id,
  name,
  api: 'openai-responses',
  contextWindow: 1_000_000,
  maxTokens: 384_000,
  reasoning: true,
  input,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  compat: { supportsLongCacheRetention: false },
  evidence: '2026-10-28 String Responses 实测；cost 0 仅满足模型类型，不是免费或结算价',
})) as ModelProfile[];
