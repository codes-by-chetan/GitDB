import type { FieldProjectionInput, PopulateInput, PopulatePathSpec } from './model.js';
import { GitDBValidationError } from './errors.js';

export type QuerySortDirection = 1 | -1 | 'asc' | 'desc' | 'ascending' | 'descending';
export type QuerySortInput = string | Record<string, QuerySortDirection>;
export type QueryFilter = Record<string, unknown>;

export interface QueryExecutionParams {
  projection?: FieldProjectionInput | undefined;
  sort?: Record<string, 1 | -1> | undefined;
  limit?: number | undefined;
  skip?: number | undefined;
  cursor?: string | undefined;
  populate?: PopulateInput | undefined;
  bypassCache?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface FindQueryMeta {
  database: string;
  collection: string;
  indexed: boolean;
  strategy: 'id-eq' | 'id-in' | 'unique' | 'secondary' | 'reverse-ref' | 'bounded-scan';
  indexName?: string | undefined;
  scanned: number;
  apiCalls: number;
  nextCursor?: string | undefined;
}

export interface FindPageResult<TDocument extends Record<string, unknown>> extends FindQueryMeta {
  items: Array<{
    document: TDocument & {
      _id: string;
      createdAt?: string | undefined;
      updatedAt?: string | undefined;
    };
    revision: string;
    path: string;
    commitSha?: string | undefined;
    populated?: Record<string, unknown> | undefined;
  }>;
}

export interface CountQueryResult {
  database: string;
  collection: string;
  count: number;
  indexed: boolean;
  strategy: 'id-eq' | 'id-in' | 'unique' | 'secondary' | 'reverse-ref' | 'bounded-scan';
  indexName?: string | undefined;
  scanned: number;
  apiCalls: number;
}

/**
 * Normalizes Mongoose string sort syntax (`'-createdAt title'`) or object sort syntax into
 * canonical numeric sort directions expected by GitDB's server query planner.
 */
export function normalizeQuerySort(
  sort: QuerySortInput | undefined
): Record<string, 1 | -1> | undefined {
  if (sort === undefined) {
    return undefined;
  }

  const out: Record<string, 1 | -1> = {};
  if (typeof sort === 'string') {
    const tokens = sort
      .split(/[\s,]+/)
      .map((token) => token.trim())
      .filter(Boolean);
    if (tokens.length === 0) {
      throw new GitDBValidationError('Query sort string must contain at least one field name.');
    }
    for (const token of tokens) {
      if (token.startsWith('-')) {
        const field = token.slice(1).trim();
        if (!field) throw new GitDBValidationError(`Invalid sort token "${token}".`);
        out[field] = -1;
      } else if (token.startsWith('+')) {
        const field = token.slice(1).trim();
        if (!field) throw new GitDBValidationError(`Invalid sort token "${token}".`);
        out[field] = 1;
      } else {
        out[token] = 1;
      }
    }
    return out;
  }

  if (typeof sort !== 'object' || sort === null || Array.isArray(sort)) {
    throw new GitDBValidationError('Query sort must be a field map or space-delimited string.');
  }

  const entries = Object.entries(sort);
  if (entries.length === 0) {
    throw new GitDBValidationError('Query sort object must include at least one field.');
  }

  for (const [field, dir] of entries) {
    const cleanField = field.trim();
    if (!cleanField) {
      throw new GitDBValidationError('Sort field name must not be empty.');
    }
    if (dir === 1 || dir === 'asc' || dir === 'ascending') {
      out[cleanField] = 1;
    } else if (dir === -1 || dir === 'desc' || dir === 'descending') {
      out[cleanField] = -1;
    } else {
      throw new GitDBValidationError(
        `Invalid sort direction for "${cleanField}". Expected 1, -1, "asc", or "desc".`
      );
    }
  }
  return out;
}

function appendPopulateSpecs(
  target: Array<string | PopulatePathSpec>,
  input: PopulateInput,
  select?: FieldProjectionInput
): void {
  if (typeof input === 'string') {
    const clean = input.trim();
    if (!clean) {
      throw new GitDBValidationError('populate() requires a non-empty relation field path.');
    }
    target.push(select !== undefined ? { path: clean, select } : clean);
    return;
  }
  if (Array.isArray(input)) {
    for (const entry of input as ReadonlyArray<string | PopulatePathSpec>) {
      appendPopulateSpecs(target, entry, select);
    }
    return;
  }
  if (typeof input === 'object' && input !== null) {
    const spec = input as PopulatePathSpec;
    if (typeof spec.path !== 'string' || !spec.path.trim()) {
      throw new GitDBValidationError('populate({ path }) requires a non-empty path.');
    }
    const mergedSelect = select ?? spec.select;
    target.push(
      mergedSelect !== undefined
        ? { path: spec.path.trim(), select: mergedSelect }
        : { path: spec.path.trim() }
    );
    return;
  }
  throw new GitDBValidationError('populate() input must be a string, object, or array.');
}

/**
 * Chainable Mongoose-style `QueryBuilder` implementing `PromiseLike<TResult>` so queries can be
 * configured fluently and either awaited directly or finalized via `.exec()`.
 */
export class QueryBuilder<TResult> implements PromiseLike<TResult> {
  private readonly params: QueryExecutionParams;
  private readonly populateList: Array<string | PopulatePathSpec> = [];
  private readonly executor: (params: QueryExecutionParams) => Promise<TResult>;
  private pendingExecution: Promise<TResult> | null = null;

  constructor(
    executor: (params: QueryExecutionParams) => Promise<TResult>,
    initialParams: QueryExecutionParams = {}
  ) {
    this.executor = executor;
    this.params = { ...initialParams };
    if (initialParams.populate !== undefined) {
      appendPopulateSpecs(this.populateList, initialParams.populate);
      this.params.populate = this.populateList;
    }
  }

  private assertMutable(methodName: string): void {
    if (this.pendingExecution !== null) {
      throw new GitDBValidationError(
        `Cannot call .${methodName}() after the query has already been executed.`
      );
    }
  }

  public select(projection: FieldProjectionInput): this {
    this.assertMutable('select');
    this.params.projection = projection;
    return this;
  }

  public projection(projection: FieldProjectionInput): this {
    return this.select(projection);
  }

  public sort(sort: QuerySortInput): this {
    this.assertMutable('sort');
    this.params.sort = normalizeQuerySort(sort);
    return this;
  }

  public limit(limit: number): this {
    this.assertMutable('limit');
    if (!Number.isInteger(limit) || limit < 1) {
      throw new GitDBValidationError('Query limit() must be a positive integer.');
    }
    this.params.limit = limit;
    return this;
  }

  public skip(skip: number): this {
    this.assertMutable('skip');
    if (!Number.isInteger(skip) || skip < 0) {
      throw new GitDBValidationError('Query skip() must be a non-negative integer.');
    }
    this.params.skip = skip;
    return this;
  }

  public cursor(cursor: string): this {
    this.assertMutable('cursor');
    this.params.cursor = cursor;
    return this;
  }

  public populate(input: PopulateInput, select?: FieldProjectionInput): this {
    this.assertMutable('populate');
    appendPopulateSpecs(this.populateList, input, select);
    this.params.populate = [...this.populateList];
    return this;
  }

  public bypassCache(bypass = true): this {
    this.assertMutable('bypassCache');
    this.params.bypassCache = bypass;
    return this;
  }

  public signal(signal: AbortSignal): this {
    this.assertMutable('signal');
    this.params.signal = signal;
    return this;
  }

  public getParams(): QueryExecutionParams {
    return {
      ...this.params,
      ...(this.populateList.length > 0 ? { populate: [...this.populateList] } : {}),
    };
  }

  public exec(): Promise<TResult> {
    if (!this.pendingExecution) {
      this.pendingExecution = this.executor(this.getParams());
    }
    return this.pendingExecution;
  }

  public then<TResult1 = TResult, TResult2 = never>(
    onfulfilled?: ((value: TResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  public catch<TResult2 = never>(
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult | TResult2> {
    return this.exec().catch(onrejected);
  }

  public finally(onfinally?: (() => void) | null): Promise<TResult> {
    return this.exec().finally(onfinally);
  }
}
