export type SchemaHookName =
  | 'validate'
  | 'save'
  | 'create'
  | 'updateOne'
  | 'findOneAndUpdate'
  | 'deleteOne'
  | 'find'
  | 'findOne';

export interface SchemaPreHookContext {
  operation: SchemaHookName;
  collection?: string | undefined;
  database?: string | undefined;
  isNew?: boolean | undefined;
  id?: string | undefined;
  document?: Record<string, unknown> | undefined;
  patch?: Record<string, unknown> | undefined;
  filter?: Record<string, unknown> | undefined;
  update?: Record<string, unknown> | undefined;
  options?: Record<string, unknown> | undefined;
}

export interface SchemaPostHookContext<TResult = unknown> {
  operation: SchemaHookName;
  collection?: string | undefined;
  database?: string | undefined;
  isNew?: boolean | undefined;
  id?: string | undefined;
  document?: Record<string, unknown> | undefined;
  filter?: Record<string, unknown> | undefined;
  update?: Record<string, unknown> | undefined;
  result: TResult;
}

export type HookNextCallback = (err?: unknown) => void;

export type SchemaPreHookFn = (
  ctx: SchemaPreHookContext,
  next: HookNextCallback
) => void | Promise<void>;

export type SchemaPostHookFn<TResult = unknown> = (
  ctx: SchemaPostHookContext<TResult>,
  next: HookNextCallback
) => void | Promise<void>;

function formatHookError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string') return new Error(err);
  try {
    return new Error(JSON.stringify(err));
  } catch {
    return new Error('Hook execution failed with non-serializable error.');
  }
}

function invokeHookFn<TCtx>(
  fn: (ctx: TCtx, next: HookNextCallback) => void | Promise<void>,
  ctx: TCtx
): Promise<void> {
  if (fn.length >= 2) {
    return new Promise<void>((resolve, reject) => {
      let called = false;
      const next: HookNextCallback = (err?: unknown) => {
        if (called) return;
        called = true;
        if (err !== undefined && err !== null) {
          reject(formatHookError(err));
        } else {
          resolve();
        }
      };
      try {
        const res = fn(ctx, next);
        if (res && typeof res.then === 'function') {
          void res.then(undefined, (asyncErr: unknown) => {
            if (!called) {
              called = true;
              reject(formatHookError(asyncErr));
            }
          });
        }
      } catch (syncErr) {
        if (!called) {
          called = true;
          reject(formatHookError(syncErr));
        }
      }
    });
  }
  return Promise.resolve(fn(ctx, () => undefined));
}

/**
 * In-memory lifecycle hook registry attached per `Schema` instance and never serialized to Git.
 */
export class SchemaHookRegistry {
  private readonly preHooks = new Map<SchemaHookName, SchemaPreHookFn[]>();
  private readonly postHooks = new Map<SchemaHookName, Array<SchemaPostHookFn<unknown>>>();

  public addPre(hook: SchemaHookName, fn: SchemaPreHookFn): void {
    const list = this.preHooks.get(hook) ?? [];
    list.push(fn);
    this.preHooks.set(hook, list);
  }

  public addPost<TResult = unknown>(hook: SchemaHookName, fn: SchemaPostHookFn<TResult>): void {
    const list = this.postHooks.get(hook) ?? [];
    list.push(fn as SchemaPostHookFn<unknown>);
    this.postHooks.set(hook, list);
  }

  public hasHooks(hook?: SchemaHookName): boolean {
    if (hook) {
      return (
        (this.preHooks.get(hook)?.length ?? 0) > 0 || (this.postHooks.get(hook)?.length ?? 0) > 0
      );
    }
    return this.preHooks.size > 0 || this.postHooks.size > 0;
  }

  public async runPre(hook: SchemaHookName, ctx: SchemaPreHookContext): Promise<void> {
    const list = this.preHooks.get(hook);
    if (!list || list.length === 0) return;
    for (const fn of list) {
      await invokeHookFn(fn, ctx);
    }
  }

  public async runPost<TResult = unknown>(
    hook: SchemaHookName,
    ctx: SchemaPostHookContext<TResult>
  ): Promise<void> {
    const list = this.postHooks.get(hook);
    if (!list || list.length === 0) return;
    for (const fn of list) {
      await invokeHookFn(fn as SchemaPostHookFn<TResult>, ctx);
    }
  }
}
