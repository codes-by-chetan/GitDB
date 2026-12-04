import {
  ConfigurationError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ProviderError,
  RateLimitError,
  redactSensitiveStrings,
  ServiceUnavailableError,
  UnauthorizedError,
} from '@gitdb/core';

export interface GitHubRateTelemetry {
  limit?: number | undefined;
  remaining?: number | undefined;
  resetEpochSec?: number | undefined;
  retryAfterSeconds?: number | undefined;
  statusCode: number;
  method: string;
}

export interface GitHubClientOptions {
  pat: string;
  apiBaseUrl?: string | undefined;
  allowInsecureLocalhostTest?: boolean | undefined;
  requestTimeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
  onRateTelemetry?: ((telemetry: GitHubRateTelemetry) => void) | undefined;
  scheduleRequest?:
    | (<T>(
        meta: { method: string; endpoint: string; signal?: AbortSignal | undefined },
        fn: () => Promise<T>
      ) => Promise<T>)
    | undefined;
}

export interface GitHubRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | undefined;
  body?: unknown;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export function encodeRepoPath(repoPath: string): string {
  return repoPath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function validateApiBaseUrl(rawUrl: string, allowLocalhost: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigurationError('Invalid GitHub API base URL.');
  }

  const isLocalTest =
    allowLocalhost &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');

  if (!isLocalTest && (parsed.protocol !== 'https:' || parsed.hostname !== 'api.github.com')) {
    throw new ConfigurationError('GitHub API base URL blocked by SSRF allowlist.');
  }

  return parsed.toString().replace(/\/+$/, '');
}

function parseHeaderNumber(headers: Headers, name: string): number | undefined {
  const val = headers.get(name);
  if (!val) return undefined;
  const num = Number(val);
  return Number.isFinite(num) ? num : undefined;
}

function extractRetryAfterSeconds(headers: Headers, resetEpochSec?: number): number | undefined {
  const retryAfter = parseHeaderNumber(headers, 'retry-after');
  if (retryAfter !== undefined && retryAfter >= 0) {
    return retryAfter;
  }
  if (resetEpochSec !== undefined) {
    const delta = Math.ceil(resetEpochSec - Date.now() / 1000);
    if (delta > 0) return delta;
  }
  return undefined;
}

/**
 * Typed HTTP client for GitHub REST APIs with SSRF validation, timeouts, telemetry extraction,
 * and normalized domain errors guaranteed never to expose PATs.
 */
export class GitHubRestClient {
  private readonly pat: string;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly onRateTelemetry?: ((telemetry: GitHubRateTelemetry) => void) | undefined;
  private readonly scheduleRequest?:
    | (<T>(
        meta: { method: string; endpoint: string; signal?: AbortSignal | undefined },
        fn: () => Promise<T>
      ) => Promise<T>)
    | undefined;

  constructor(options: GitHubClientOptions) {
    if (!options.pat || options.pat.trim().length === 0) {
      throw new UnauthorizedError('GitHub PAT is required.');
    }
    this.pat = options.pat.trim();
    this.baseUrl = validateApiBaseUrl(
      options.apiBaseUrl ?? 'https://api.github.com',
      Boolean(options.allowInsecureLocalhostTest)
    );
    this.defaultTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.onRateTelemetry = options.onRateTelemetry;
    this.scheduleRequest = options.scheduleRequest;
  }

  public async request<T>(endpoint: string, options: GitHubRequestOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const execute = (): Promise<T> => this.executeRequest<T>(path, method, options);

    if (this.scheduleRequest) {
      return this.scheduleRequest({ method, endpoint: path, signal: options.signal }, execute);
    }
    return execute();
  }

  private async executeRequest<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    options: GitHubRequestOptions
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;

    const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? this.defaultTimeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        ...(method === 'GET' ? { cache: 'no-store' as const } : {}),
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'GitDB/0.1',
          Authorization: `Bearer ${this.pat}`,
          ...(method === 'GET' ? { 'Cache-Control': 'no-cache' } : {}),
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal,
      });
    } catch (err) {
      const safeMessage = redactSensitiveStrings(
        err instanceof Error ? err.message : 'Network error',
        [this.pat]
      );
      throw new ServiceUnavailableError(
        `GitHub API request failed (${method}): ${safeMessage}`,
        undefined,
        { method, retryableRead: method === 'GET' },
        err
      );
    }

    const limit = parseHeaderNumber(response.headers, 'x-ratelimit-limit');
    const remaining = parseHeaderNumber(response.headers, 'x-ratelimit-remaining');
    const resetEpochSec = parseHeaderNumber(response.headers, 'x-ratelimit-reset');
    const retryAfterSeconds = extractRetryAfterSeconds(response.headers, resetEpochSec);

    this.onRateTelemetry?.({
      limit,
      remaining,
      resetEpochSec,
      retryAfterSeconds,
      statusCode: response.status,
      method,
    });

    if (response.ok) {
      if (response.status === 204) {
        return undefined as T;
      }
      return (await response.json()) as T;
    }

    throw await this.mapHttpError(response, method, remaining, retryAfterSeconds);
  }

  private async mapHttpError(
    response: Response,
    method: string,
    remaining: number | undefined,
    retryAfterSeconds: number | undefined
  ): Promise<Error> {
    let rawMessage = `GitHub API returned HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as { message?: unknown };
      if (typeof payload?.message === 'string') {
        rawMessage = payload.message;
      }
    } catch {
      // Non-JSON upstream error body; keep generic status description.
    }

    const safeMessage = redactSensitiveStrings(rawMessage, [this.pat]);
    const lower = safeMessage.toLowerCase();

    if (response.status === 401) {
      return new UnauthorizedError('GitHub token is invalid or revoked.');
    }

    if (
      response.status === 429 ||
      (response.status === 403 &&
        (remaining === 0 ||
          retryAfterSeconds !== undefined ||
          lower.includes('rate limit') ||
          lower.includes('secondary rate')))
    ) {
      return new RateLimitError('GitHub API rate limit exceeded.', retryAfterSeconds ?? 60, {
        status: response.status,
        secondary: lower.includes('secondary'),
      });
    }

    if (response.status === 403) {
      return new ForbiddenError('GitHub token lacks required repository permissions.');
    }

    if (response.status === 404) {
      return new NotFoundError('Requested repository resource was not found on GitHub.');
    }

    if (response.status === 409) {
      return new ConflictError('GitHub repository conflict (concurrent modification).');
    }

    if (response.status === 422) {
      if (
        lower.includes('sha') ||
        lower.includes('does not match') ||
        lower.includes('already exists') ||
        lower.includes('fast forward') ||
        lower.includes('fast-forward')
      ) {
        return new ConflictError('GitHub revision precondition failed or conflict occurred.');
      }
      return new ProviderError(`GitHub rejected request: ${safeMessage}`, {
        httpStatus: 422,
        retryable: false,
      });
    }

    if (response.status >= 500) {
      return new ServiceUnavailableError(
        `GitHub upstream service error (HTTP ${response.status}).`,
        retryAfterSeconds,
        { retryableRead: method === 'GET', upstreamStatus: response.status }
      );
    }

    return new ProviderError(`GitHub API error (HTTP ${response.status}).`, {
      httpStatus: 502,
      retryable: false,
    });
  }
}
