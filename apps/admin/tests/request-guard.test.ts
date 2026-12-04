import { describe, expect, it, vi } from 'vitest';
import { isAbortError } from '../src/api/client.js';
import { runGuardedTask, ScopeRequestGuard } from '../src/state/request-guard.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Admin ScopeRequestGuard & stale-render prevention', () => {
  it('aborts prior scope fetch and ignores late Collection A response after switching to Collection B', async () => {
    const guard = new ScopeRequestGuard();
    const deferredA = createDeferred<{ items: string[] }>();
    const deferredB = createDeferred<{ items: string[] }>();

    const onStartA = vi.fn();
    const onSuccessA = vi.fn();
    const onErrorA = vi.fn();

    const onStartB = vi.fn();
    const onSuccessB = vi.fn();
    const onErrorB = vi.fn();

    let signalA: AbortSignal | undefined;
    let signalB: AbortSignal | undefined;

    const promiseA = runGuardedTask(
      guard,
      'default:users:first',
      async (signal) => {
        signalA = signal;
        return await deferredA.promise;
      },
      {
        onStart: onStartA,
        onSuccess: onSuccessA,
        onError: onErrorA,
      }
    );

    expect(onStartA).toHaveBeenCalledTimes(1);
    expect(signalA?.aborted).toBe(false);

    // Operator immediately switches to Collection B while Collection A is still slow in-flight.
    const promiseB = runGuardedTask(
      guard,
      'default:orders:first',
      async (signal) => {
        signalB = signal;
        return await deferredB.promise;
      },
      {
        onStart: onStartB,
        onSuccess: onSuccessB,
        onError: onErrorB,
      }
    );

    expect(onStartB).toHaveBeenCalledTimes(1);
    expect(signalA?.aborted).toBe(true);
    expect(signalB?.aborted).toBe(false);

    // Collection B completes first; then stale Collection A resolves late out-of-order.
    deferredB.resolve({ items: ['order_1'] });
    expect(await promiseB).toBe(true);
    expect(onSuccessB).toHaveBeenCalledWith({ items: ['order_1'] });

    deferredA.resolve({ items: ['stale_user_1'] });
    expect(await promiseA).toBe(false);
    expect(onSuccessA).not.toHaveBeenCalled();
    expect(onErrorA).not.toHaveBeenCalled();
  });

  it('discards late rejection from superseded database scope without surfacing error banner', async () => {
    const guard = new ScopeRequestGuard();
    const deferredA = createDeferred<string>();
    const onErrorA = vi.fn();
    const onSuccessB = vi.fn();

    const first = runGuardedTask(guard, 'db_one', async () => await deferredA.promise, {
      onSuccess: () => undefined,
      onError: onErrorA,
    });

    const second = runGuardedTask(guard, 'db_two', () => Promise.resolve('db_two_collections'), {
      onSuccess: onSuccessB,
    });

    expect(await second).toBe(true);
    expect(onSuccessB).toHaveBeenCalledWith('db_two_collections');

    deferredA.reject(new Error('late timeout on db_one'));
    expect(await first).toBe(false);
    expect(onErrorA).not.toHaveBeenCalled();
  });

  it('recognizes AbortError values cleanly', () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError(new Error('Other'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});
