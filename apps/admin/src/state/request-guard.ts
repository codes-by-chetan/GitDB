export interface RequestToken {
  readonly id: number;
  readonly scope: string | undefined;
  readonly signal: AbortSignal;
}

/**
 * Coordinates async requests across interactive UI transitions (database/collection switches,
 * cursor pagination, detail inspection) so superseded in-flight fetches are aborted and any
 * out-of-order late responses cannot overwrite newer state.
 */
export class ScopeRequestGuard {
  private seq = 0;
  private activeScope: string | undefined;
  private activeController: AbortController | null = null;

  public get currentSeq(): number {
    return this.seq;
  }

  public get scope(): string | undefined {
    return this.activeScope;
  }

  public begin(scope?: string): RequestToken {
    this.activeController?.abort();
    this.seq += 1;
    this.activeScope = scope;
    const controller = new AbortController();
    this.activeController = controller;
    return {
      id: this.seq,
      scope,
      signal: controller.signal,
    };
  }

  public isCurrent(token: Pick<RequestToken, 'id' | 'scope' | 'signal'>): boolean {
    if (token.signal.aborted) {
      return false;
    }
    if (token.id !== this.seq) {
      return false;
    }
    if (token.scope !== undefined && token.scope !== this.activeScope) {
      return false;
    }
    return true;
  }

  public cancelAll(): void {
    this.seq += 1;
    this.activeController?.abort();
    this.activeController = null;
  }
}

export async function runGuardedTask<T>(
  guard: ScopeRequestGuard,
  scope: string | undefined,
  task: (signal: AbortSignal) => Promise<T>,
  handlers: {
    onStart?: () => void;
    onSuccess: (value: T) => void;
    onError?: (error: unknown) => void;
    onSettled?: () => void;
  }
): Promise<boolean> {
  const token = guard.begin(scope);
  handlers.onStart?.();
  try {
    const value = await task(token.signal);
    if (!guard.isCurrent(token)) {
      return false;
    }
    handlers.onSuccess(value);
    return true;
  } catch (err) {
    if (!guard.isCurrent(token)) {
      return false;
    }
    handlers.onError?.(err);
    return false;
  } finally {
    if (guard.isCurrent(token)) {
      handlers.onSettled?.();
    }
  }
}
