import { normalizeBaseUrl } from './config.js';
import { readCatalogMetadata, type CatalogModel } from './catalog-profile.js';

type CatalogErrorCode =
  | 'auth'
  | 'permission'
  | 'rate_limit'
  | 'server'
  | 'http'
  | 'timeout'
  | 'cancelled'
  | 'network'
  | 'invalid_catalog'
  | 'too_large';

export class CatalogError extends Error {
  code: CatalogErrorCode;
  status?: number;

  constructor(code: CatalogErrorCode, status?: number) {
    super(`String AI 模型发现失败（${code}）。`);
    this.name = 'CatalogError';
    this.code = code;
    this.status = status;
  }
}

export function parseCatalog(raw: unknown): CatalogModel[] {
  if (
    raw === null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Object.hasOwn(raw, 'data') ||
    !('data' in raw) ||
    !Array.isArray(raw.data)
  )
    throw new CatalogError('invalid_catalog');
  if (raw.data.length > 1000) throw new CatalogError('too_large');
  const result: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const item of raw.data) {
    if (
      item === null ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !Object.hasOwn(item, 'id') ||
      typeof item.id !== 'string' ||
      item.id.length === 0 ||
      item.id.length > 256 ||
      item.id.trim() !== item.id ||
      /[\u0000-\u001f\u007f-\u009f]/u.test(item.id)
    )
      throw new CatalogError('invalid_catalog');
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const name = Object.hasOwn(item, 'display_name') ? item.display_name : undefined;
    const validName =
      typeof name === 'string' &&
      name.length > 0 &&
      name.trim() === name &&
      !/[\u0000-\u001f\u007f-\u009f]/u.test(name);
    let metadata: ReturnType<typeof readCatalogMetadata>;
    try { metadata = readCatalogMetadata(item); } catch { throw new CatalogError('invalid_catalog'); }
    result.push({ id: item.id, ...(validName ? { name } : {}), ...metadata });
  }
  return result;
}

export async function discoverModels(options: {
  baseUrl: string;
  apiKey: string;
  signal: AbortSignal;
  timeoutMs: number;
  fetch?: typeof globalThis.fetch;
}): Promise<CatalogModel[]> {
  if (options.signal.aborted) throw new CatalogError('cancelled');
  const controller = new AbortController();
  let abortCode: 'cancelled' | 'timeout' | undefined;
  const abort = (code: 'cancelled' | 'timeout') => {
    if (abortCode !== undefined) return;
    abortCode = code;
    controller.abort();
  };
  const onAbort = () => abort('cancelled');
  options.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => abort('timeout'), options.timeoutMs);
  try {
    // HTTP 回环地址由配置层的显式开关授权；此处仍拒绝非回环 HTTP。
    const baseUrl = normalizeBaseUrl(options.baseUrl, true);
    const pendingResponse = (options.fetch ?? globalThis.fetch)(`${baseUrl}/models`, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${options.apiKey}` },
    });
    // 注入的 fetch 可能不遵守信号；晚到结果不能继续提交或持有连接。
    void pendingResponse.then(
      (response) => {
        if (controller.signal.aborted) void response.body?.cancel().catch(() => {});
      },
      () => {},
    );
    const response = await abortable(pendingResponse, controller.signal);
    if (!response.ok) {
      const status = response.status;
      const code =
        status === 401
          ? 'auth'
          : status === 403
            ? 'permission'
            : status === 429
              ? 'rate_limit'
              : status >= 500 && status <= 599
                ? 'server'
                : 'http';
      void response.body?.cancel().catch(() => {});
      throw new CatalogError(code, status);
    }
    const length = response.headers.get('content-length');
    if (length !== null && /^\d+$/.test(length) && Number(length) > 1024 * 1024) {
      void response.body?.cancel().catch(() => {});
      throw new CatalogError('too_large');
    }
    let raw: unknown;
    const text = await readBody(response, controller.signal);
    try {
      raw = JSON.parse(text);
    } catch {
      throw new CatalogError('invalid_catalog');
    }
    return parseCatalog(raw);
  } catch (error) {
    if (abortCode !== undefined) throw new CatalogError(abortCode);
    if (error instanceof CatalogError) throw new CatalogError(error.code, error.status);
    throw new CatalogError('network');
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onAbort);
  }
}

async function readBody(response: Response, signal: AbortSignal): Promise<string> {
  if (response.body === null) throw new CatalogError('invalid_catalog');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1024 * 1024) {
        void reader.cancel().catch(() => {});
        throw new CatalogError('too_large');
      }
      chunks.push(chunk.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
  } catch {
    throw new CatalogError('invalid_catalog');
  }
}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new CatalogError('cancelled'));
    };
    if (signal.aborted) {
      void pending.catch(() => {});
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
