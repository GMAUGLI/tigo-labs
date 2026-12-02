import { z } from 'zod';
import { ikeaErrorBody, itemMetaResponse, purchaseCodeResponse, type ProductListData } from './schemas';

export type IkeaErrorCode = 'LIST_NOT_FOUND' | 'BAD_REQUEST' | 'UPSTREAM_UNAVAILABLE' | 'UPSTREAM_CONTRACT' | 'TIMEOUT';

export class IkeaError extends Error {
  constructor(
    readonly code: IkeaErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'IkeaError';
  }
}

export interface IkeaClientOptions {
  apiBase: string; // https://api.commerce.ikea.com
  retailUnit: string; // il
  language: string; // he
  timeoutMs: number;
  maxRetries: number;
  fetchImpl?: typeof fetch;
  logger?: { warn: (obj: object, msg: string) => void };
}

export interface ListLine {
  itemNo: string;
  qty: number;
}

const BATCH_SIZE = 80; // same chunk size the ikea.com Favourites app uses
const USER_AGENT = 'TIGO-Labs/0.1 (+order management)';

export class IkeaClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: IkeaClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private get base(): string {
    return `${this.opts.apiBase.replace(/\/$/, '')}/${this.opts.retailUnit}/${this.opts.language}/favourites/api`;
  }

  /** Loads a shared favourites list by its share ("in-store purchase") code. */
  async getSharedList(code: string): Promise<ListLine[]> {
    const body = await this.request(`${this.base}/purchase-code/get`, {
      method: 'POST',
      body: JSON.stringify({ inStorePurchaseCode: code }),
      notFound: 'LIST_NOT_FOUND',
    });
    const parsed = parseOrThrow(purchaseCodeResponse, body, 'purchase-code/get');
    const merged = new Map<string, number>();
    for (const r of parsed.results) {
      const itemNo = r.itemNo.replace(/\D/g, '');
      if (!/^\d{8}$/.test(itemNo) || !Number.isFinite(r.itemQty) || r.itemQty < 1) {
        throw new IkeaError('UPSTREAM_CONTRACT', `Unexpected list line from IKEA: ${r.itemNo} × ${r.itemQty}`);
      }
      merged.set(itemNo, (merged.get(itemNo) ?? 0) + r.itemQty);
    }
    return [...merged].map(([itemNo, qty]) => ({ itemNo, qty }));
  }

  /** Product names, prices, packages, child items, store stock and locations. */
  async getItemsMeta(storeId: string, itemNos: readonly string[]): Promise<ProductListData> {
    const unique = [...new Set(itemNos)];
    const merged: ProductListData = { storeId, communications: [], salesPrices: [], availabilities: [], salesLocations: [] };
    if (unique.length === 0) return merged;
    if (!/^\d{1,6}$/.test(storeId)) throw new IkeaError('BAD_REQUEST', `Invalid store id ${storeId}`);
    for (let i = 0; i < unique.length; i += BATCH_SIZE) {
      const chunk = unique.slice(i, i + BATCH_SIZE);
      const body = await this.request(`${this.base}/item-meta-data/stores/${storeId}/items/${chunk.join(',')}/`, {
        method: 'GET',
      });
      const data = parseOrThrow(itemMetaResponse, body, 'item-meta-data').productListData;
      if (data.storeId !== undefined && data.storeId !== storeId) {
        throw new IkeaError('UPSTREAM_CONTRACT', `IKEA answered for store ${data.storeId} instead of ${storeId}`);
      }
      merged.communications.push(...data.communications);
      merged.salesPrices.push(...data.salesPrices);
      merged.availabilities.push(...data.availabilities);
      merged.salesLocations.push(...data.salesLocations);
    }
    return merged;
  }

  private async request(
    url: string,
    init: { method: 'GET' | 'POST'; body?: string; notFound?: IkeaErrorCode },
  ): Promise<unknown> {
    let lastError = new IkeaError('UPSTREAM_UNAVAILABLE', 'IKEA request failed');
    for (let attempt = 0; attempt <= this.opts.maxRetries; attempt += 1) {
      if (attempt > 0) await sleep(Math.min(4000, 300 * 2 ** (attempt - 1)) + Math.random() * 200);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
      let res: Response;
      let text: string;
      try {
        res = await this.fetchImpl(url, {
          method: init.method,
          body: init.body,
          signal: controller.signal,
          headers: {
            accept: 'application/json',
            'user-agent': USER_AGENT,
            ...(init.body ? { 'content-type': 'application/json' } : {}),
          },
        });
        text = await res.text();
      } catch (err) {
        lastError = controller.signal.aborted
          ? new IkeaError('TIMEOUT', `IKEA did not respond within ${this.opts.timeoutMs} ms`)
          : new IkeaError('UPSTREAM_UNAVAILABLE', `Could not reach IKEA: ${(err as Error).message}`);
        this.opts.logger?.warn({ url: redactUrl(url), attempt, code: lastError.code }, 'IKEA request failed');
        continue;
      } finally {
        clearTimeout(timer);
      }

      const json = safeJson(text);
      if (res.ok) {
        if (json === undefined) throw new IkeaError('UPSTREAM_CONTRACT', 'IKEA returned a non-JSON response', res.status);
        return json;
      }
      const errorBody = ikeaErrorBody.safeParse(json).data;
      const upstreamMessage = errorBody?.error?.message;
      // IKEA answers an unknown share code with HTTP 400 and {"status":404} in the body (observed 2026-12-01).
      const notFound = res.status === 404 || errorBody?.status === 404;
      if (notFound && init.notFound) {
        throw new IkeaError(init.notFound, 'IKEA could not find this list. Check that the share link is complete.', 404);
      }
      if (res.status !== 429 && res.status < 500) {
        throw new IkeaError('BAD_REQUEST', `IKEA rejected the request: ${upstreamMessage ?? `HTTP ${res.status}`}`, res.status);
      }
      lastError = new IkeaError('UPSTREAM_UNAVAILABLE', `IKEA responded with HTTP ${res.status}`, res.status);
      this.opts.logger?.warn({ url: redactUrl(url), attempt, status: res.status }, 'IKEA request failed');
    }
    throw lastError;
  }
}

function parseOrThrow<T extends z.ZodTypeAny>(schema: T, body: unknown, endpoint: string): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new IkeaError('UPSTREAM_CONTRACT', `IKEA ${endpoint} response changed: ${issue?.path.join('.')} ${issue?.message}`);
  }
  return result.data;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function redactUrl(url: string): string {
  return url.replace(/items\/[^/]+\//, 'items/…/');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
