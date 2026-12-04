import {
  GitDBClientError,
  GitDBTimeoutError,
  GitDBValidationError,
  parseServerErrorResponse,
} from './errors.js';

export interface GitDBHttpOptions {
  endpoint: string;
  apiKey: string;
  database?: string | undefined;
  timeoutMs?: number | undefined;
  maxReadRetries?: number | undefined;
  baseRetryDelayMs?: number | undefined;
  requireHttps?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  randomFn?: (() => number) | undefined;
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | undefined;
  body?: unknown;
  headers?: Record<string, string | undefined> | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface HttpJsonResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}

const RETRYABLE_READ_STATUSES = new Set([429, 502, 503, 504]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function normalizeEndpoint(rawUrl: string, requireHttps: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GitDBValidationError(`Invalid GitDB endpoint URL: "${rawUrl}".`);
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new GitDBValidationError('GitDB endpoint must use https:// or http:// protocol.');
  }
  if (requireHttps && parsed.protocol !== 'https:' && !isLocal) {
    throw new GitDBValidationError(
      'GitDB endpoint must use https:// for non-localhost servers when requireHttps is enabled.'
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Low-level HTTP transport talking exclusively to a GitDB server endpoint.
 * Implements `AbortSignal.any` timeouts, Bearer authentication, and jittered retries
 * strictly restricted to safe idempotent `GET` requests.
 */
export class GitDBHttpClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxReadRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly randomFn: () => number;

  constructor(options: GitDBHttpOptions) {
    this.baseUrl = normalizeEndpoint(options.endpoint, options.requireHttps ?? false);
    const trimmedKey = options.apiKey.trim();
    if (!trimmedKey) {
      throw new GitDBValidationError('GitDB API key is required.');
    }
    this.apiKey = trimmedKey;
    this.defaultTimeoutMs = Math.max(100, options.timeoutMs ?? 15_000);
    this.maxReadRetries = Math.max(0, options.maxReadRetries ?? 2);
    this.baseRetryDelayMs = Math.max(10, options.baseRetryDelayMs ?? 150);
    this.fetchFn = options.fetchFn ?? fetch;
    this.randomFn = options.randomFn ?? Math.random;
  }

  public async request<T>(
    path: string,
    options: HttpRequestOptions = {}
  ): Promise<HttpJsonResponse<T>> {
    const method = options.method ?? 'GET';
    const isSafeGet = method === 'GET';
    const maxAttempts = isSafeGet ? 1 + this.maxReadRetries : 1;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = `${this.baseUrl}${cleanPath}`;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (options.signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }

      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;

      const headers: Record<string, string> = {
        Accept: 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      };
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (options.headers) {
        for (const [k, v] of Object.entries(options.headers)) {
          if (v !== undefined) {
            headers[k] = v;
          }
        }
      }

      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method,
          headers,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: combinedSignal,
        });
      } catch (err) {
        if (options.signal?.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        if (timeoutSignal.aborted || (err instanceof Error && err.name === 'TimeoutError')) {
          throw new GitDBTimeoutError(
            `GitDB ${method} ${cleanPath} timed out after ${timeoutMs}ms.`,
            err
          );
        }
        if (isSafeGet && attempt < maxAttempts - 1) {
          const jitter = Math.floor(this.randomFn() * 50);
          await sleep(this.baseRetryDelayMs * 2 ** attempt + jitter, options.signal);
          continue;
        }
        throw new GitDBClientError(
          `Network error while requesting GitDB server (${method} ${cleanPath}).`,
          {
            status: 503,
            code: 'NETWORK_ERROR',
            retryable: isSafeGet,
            cause: err,
          }
        );
      }

      if (response.ok) {
        if (response.status === 204) {
          return {
            status: response.status,
            headers: response.headers,
            data: undefined as T,
          };
        }
        const data = (await response.json()) as T;
        return {
          status: response.status,
          headers: response.headers,
          data,
        };
      }

      const mappedError = await parseServerErrorResponse(response);
      if (isSafeGet && RETRYABLE_READ_STATUSES.has(response.status) && attempt < maxAttempts - 1) {
        const retryWaitMs = mappedError.retryAfterSeconds
          ? mappedError.retryAfterSeconds * 1000
          : this.baseRetryDelayMs * 2 ** attempt;
        const jitter = Math.floor(this.randomFn() * 50);
        await sleep(Math.min(retryWaitMs + jitter, timeoutMs), options.signal);
        continue;
      }

      throw mappedError;
    }

    throw new GitDBClientError('Unreachable retry state.', {
      status: 500,
      code: 'INTERNAL_ERROR',
      retryable: false,
    });
  }
}
