import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  createModels,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type RefreshModelsContext,
  type ModelsPublication,
} from '@earendil-works/pi-ai';
import type { ModelProfile, StringAiConfig } from '../../src/config.js';
import { createStringAiProvider } from '../../src/provider.js';

export const profile: ModelProfile = {
  id: 'fixture-model',
  name: '测试模型',
  contextWindow: 8192,
  maxTokens: 512,
  reasoning: false,
  input: ['text'],
  cost: { input: 1, output: 2, cacheRead: 0.2, cacheWrite: 0.3 },
  evidence: '仅本地测试夹具，不代表真实服务能力',
};
export function config(baseUrl?: string): StringAiConfig {
  return {
    version: 1,
    baseUrl,
    models: baseUrl ? [structuredClone(profile)] : [],
    allowInsecureLocalhost: true,
    timeoutMs: 1000,
  };
}
export async function fixture() {
  const requests: { url?: string; authorization?: string; method?: string; body: string }[] = [];
  const state = {
    data: [{ id: profile.id }] as { id: string; display_name?: string }[],
    status: 200,
    handler: undefined as ((req: IncomingMessage, res: ServerResponse) => void) | undefined,
  };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({
      url: req.url,
      authorization: req.headers.authorization,
      method: req.method,
      body,
    });
    if (state.handler) return state.handler(req, res);
    res.writeHead(state.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: state.data }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试服务未启动');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const provider = createStringAiProvider(config(baseUrl));
  const credentials = new InMemoryCredentialStore();
  const modelsStore = new InMemoryModelsStore();
  const env = { key: undefined as string | undefined };
  const models = createModels({
    credentials,
    modelsStore,
    authContext: {
      env: async (name) => (name === 'STRING_AI_API_KEY' ? env.key : undefined),
      fileExists: async () => false,
    },
  });
  models.setProvider(provider);
  return {
    requests,
    state,
    baseUrl,
    provider,
    credentials,
    modelsStore,
    env,
    models,
    setKey: (key: string) =>
      credentials.modify('string-ai', async () => ({ type: 'api_key', key })),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
export function refreshContext(key = 'fixture-key-a', options: Partial<RefreshModelsContext> = {}) {
  const publications: ModelsPublication[] = [];
  const context: RefreshModelsContext = {
    credential: { type: 'api_key', key },
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async (publication) => {
      publications.push(publication);
      publication.update?.();
      return true;
    },
    ...options,
  };
  return { context, publications };
}
