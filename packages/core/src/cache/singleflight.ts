interface InFlightEntry<T> {
  promise: Promise<T>;
  subscribers: number;
  controller: AbortController;
  epoch: number;
}

/**
 * Deduplicates concurrent cache-miss reads (`singleflight`) while guarding against stale
 * reads overwriting newer commits and cancelling upstream fetches only when all waiters abort.
 */
export class InFlightDeduplicator {
  private readonly inflight = new Map<string, InFlightEntry<unknown>>();
  private readonly writeEpochs = new Map<string, number>();

  /**
   * Advances the write epoch for `key` so any older in-flight read knows its snapshot predated a mutation.
   */
  public markMutation(key: string): void {
    const current = this.writeEpochs.get(key) ?? 0;
    this.writeEpochs.set(key, current + 1);
    if (this.writeEpochs.size > 4096) {
      const oldest = this.writeEpochs.keys().next().value;
      if (oldest !== undefined) this.writeEpochs.delete(oldest);
    }
  }

  public getEpoch(key: string): number {
    return this.writeEpochs.get(key) ?? 0;
  }

  public async run<T>(
    key: string,
    fn: (signal: AbortSignal, startedAtEpoch: number) => Promise<T>,
    callerSignal?: AbortSignal
  ): Promise<T> {
    if (callerSignal?.aborted) {
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    }

    let entry = this.inflight.get(key) as InFlightEntry<T> | undefined;
    if (!entry) {
      const controller = new AbortController();
      const startedEpoch = this.getEpoch(key);
      const promise = fn(controller.signal, startedEpoch).finally(() => {
        if (this.inflight.get(key)?.promise === promise) {
          this.inflight.delete(key);
        }
      });

      entry = {
        promise,
        subscribers: 0,
        controller,
        epoch: startedEpoch,
      };
      this.inflight.set(key, entry);
    }

    const activeEntry = entry;
    activeEntry.subscribers++;

    if (!callerSignal) {
      try {
        return await activeEntry.promise;
      } finally {
        activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
      }
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;

      const releaseSubscriber = (): void => {
        activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
        if (activeEntry.subscribers === 0 && this.inflight.get(key) === activeEntry) {
          activeEntry.controller.abort();
        }
      };

      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        releaseSubscriber();
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };

      callerSignal.addEventListener('abort', onAbort, { once: true });

      activeEntry.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          callerSignal.removeEventListener('abort', onAbort);
          activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
          resolve(value);
        },
        (err: unknown) => {
          if (settled) return;
          settled = true;
          callerSignal.removeEventListener('abort', onAbort);
          activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      );
    });
  }

  public get activeCount(): number {
    return this.inflight.size;
  }
}
