import { normalizeBaseUrl } from './config.js';

export interface AccountRequest {
  baseUrl: string;
  apiKey: string;
  signal: AbortSignal;
  timeoutMs: number;
  fetch?: typeof globalThis.fetch;
}
export interface Balance { balance: number; observedAt: string; currency: 'USD' }
export class AccountError extends Error {
  constructor(public readonly code: 'auth' | 'permission' | 'unsupported' | 'rate_limit' | 'server' | 'http' | 'network' | 'timeout' | 'cancelled' | 'too_large' | 'invalid_schema') {
    super(`String AI account: ${code}`);
  }
}
const invalid = (): never => { throw new AccountError('invalid_schema'); };
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return invalid();
  const [year, month, day, hour, minute, second] = value.slice(0, 19).split(/[-T:]/).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59 || !Number.isFinite(Date.parse(value))) return invalid();
  if (!value.endsWith('Z') && (Number(value.slice(-5, -3)) > 23 || Number(value.slice(-2)) > 59)) return invalid();
  return value;
}
function finite(value: unknown, nonnegative = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (nonnegative && value < 0)) return invalid();
  return value;
}
export async function fetchBalance(options: AccountRequest): Promise<Balance> {
  const value = object(await request(options, '/sub2api/balance'));
  if (value.object !== 'sub2api.key_balance' || value.schema_version !== 1 || value.currency !== 'USD') return invalid();
  return { balance: finite(value.balance), observedAt: timestamp(value.observed_at), currency: 'USD' };
}

export interface Billing { multiplier: number; observedAt: string }
const priceReasons = ['invalid_model_id', 'model_not_available', 'route_dependent', 'account_dependent',
  'non_token_billing', 'pricing_missing', 'pricing_incomplete', 'pricing_invalid'] as const;
export type PriceReason = typeof priceReasons[number];
export interface Price {
  id: string; available: boolean; billing_mode: string; estimated: true;
  input: number | null; output: number | null; cache_read: number | null; cache_write: number | null;
  price_multiplier?: number;
  reason?: PriceReason;
}
const priceConditions = ['standard_tier', 'short_context', 'default_reasoning'] as const;
export type PriceCondition = typeof priceConditions[number];
export interface Pricing { data: Price[]; observedAt?: string; multiplier?: number; conditions?: PriceCondition[] }
export async function fetchBilling(options: AccountRequest): Promise<Billing> {
  const value = object(await request(options, '/sub2api/billing'));
  if (value.schema_version !== 1) return invalid();
  return { multiplier: finite(value.effective_rate_multiplier, true), observedAt: timestamp(value.observed_at) };
}
export async function fetchPricing(options: AccountRequest & { modelIds: string[] }): Promise<Pricing> {
  const ids = [...new Set(options.modelIds)];
  const data = new Map<string, Price>();
  let observedAt: string | undefined; let multiplier: number | undefined; let conditions: PriceCondition[] | undefined;
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const value = object(await request(options, `/sub2api/pricing?${batch.map((id) => `model=${encodeURIComponent(id)}`).join('&')}`));
    if (value.object !== 'sub2api.key_pricing' || value.schema_version !== 1 || value.currency !== 'USD'
      || value.unit !== 'per_million_tokens' || !Array.isArray(value.data) || value.data.length > batch.length) return invalid();
    if (value.conditions !== undefined && (!Array.isArray(value.conditions) || value.conditions.length > 32
      || value.conditions.some((condition) => typeof condition !== 'string' || condition.length > 128))) return invalid();
    const batchConditions = priceConditions.filter((condition) => Array.isArray(value.conditions) && value.conditions.includes(condition));
    // 多批报价只展示共同声明的已知条件，缺失或未知条件不能被推测为基础档。
    conditions = i === 0 ? batchConditions : conditions?.filter((condition) => batchConditions.includes(condition));
    const time = timestamp(value.observed_at);
    const rate = finite(value.effective_rate_multiplier, true);
    if (multiplier !== undefined && multiplier !== rate) return invalid();
    multiplier = rate;
    // 每批是独立观察，展示最早时间，不能暗示整批报价具有原子性。
    if (!observedAt || Date.parse(time) < Date.parse(observedAt)) observedAt = time;
    for (const raw of value.data) {
      const item = object(raw);
      if (typeof item.id !== 'string' || !batch.includes(item.id) || data.has(item.id)
        || typeof item.available !== 'boolean' || item.estimated !== true
        || typeof item.billing_mode !== 'string' || item.billing_mode.length === 0 || item.billing_mode.length > 64
        || [...item.billing_mode].some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))) return invalid();
      const nullable = (value: unknown) => value === null ? null : finite(value, true);
      const price: Price = { id: item.id, available: item.available, billing_mode: item.billing_mode, estimated: true,
        input: nullable(item.input), output: nullable(item.output), cache_read: nullable(item.cache_read), cache_write: nullable(item.cache_write) };
      if (item.price_multiplier !== undefined) price.price_multiplier = finite(item.price_multiplier, true);
      if (item.reason !== undefined && (typeof item.reason !== 'string' || item.reason.length > 1024)) return invalid();
      // 只保留契约中的固定码，未知值与任意服务端文本不进入展示状态。
      if (priceReasons.includes(item.reason as PriceReason)) price.reason = item.reason as PriceReason;
      // 条件来自响应顶层；逐项未知字段不作为可信展示文本。
      data.set(item.id, price);
    }
  }
  return { data: ids.flatMap((id) => { const price = data.get(id); return price ? [price] : []; }), observedAt, multiplier, conditions };
}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(new AccountError('cancelled')); };
    if (signal.aborted) { void pending.catch(() => {}); abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    pending.then((value) => { signal.removeEventListener('abort', abort); resolve(value); },
      () => { signal.removeEventListener('abort', abort); reject(new AccountError('network')); });
  });
}
async function request(options: AccountRequest, path: string): Promise<unknown> {
  if (options.signal.aborted) throw new AccountError('cancelled');
  const controller = new AbortController();
  let abortCode: 'timeout' | 'cancelled' | undefined;
  const abort = (code: 'timeout' | 'cancelled') => { if (!abortCode) { abortCode = code; controller.abort(); } };
  const onAbort = () => abort('cancelled');
  options.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => abort('timeout'), options.timeoutMs);
  try {
    const url = `${normalizeBaseUrl(options.baseUrl, true)}${path}`;
    const pending = (options.fetch ?? globalThis.fetch)(url, { method: 'GET', redirect: 'error', signal: controller.signal,
      headers: { Authorization: `Bearer ${options.apiKey}` } });
    void pending.then((response) => { if (controller.signal.aborted) void response.body?.cancel().catch(() => {}); }, () => {});
    const response = await abortable(pending, controller.signal);
    if (response.redirected || (response.url && response.url !== url) || !response.ok) {
      void response.body?.cancel().catch(() => {});
      const code = response.status === 401 ? 'auth' : response.status === 403 ? 'permission' : response.status === 404 ? 'unsupported'
        : response.status === 429 ? 'rate_limit' : response.status >= 500 ? 'server' : 'http';
      throw new AccountError(code);
    }
    const length = response.headers.get('content-length');
    if (length !== null && /^\d+$/.test(length) && Number(length) > 1024 * 1024) {
      void response.body?.cancel().catch(() => {}); throw new AccountError('too_large');
    }
    if (!response.body) return invalid();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      while (true) {
        const chunk = await abortable(reader.read(), controller.signal);
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1024 * 1024) throw new AccountError('too_large');
        chunks.push(chunk.value);
      }
    } catch (error) { void reader.cancel().catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))); }
    catch { return invalid(); }
  } catch (error) {
    if (abortCode) throw new AccountError(abortCode);
    throw error instanceof AccountError ? new AccountError(error.code) : new AccountError('network');
  } finally { clearTimeout(timer); options.signal.removeEventListener('abort', onAbort); }
}
