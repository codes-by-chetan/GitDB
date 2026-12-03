import { MemoryPressureError, type MemoryWatchdog } from '@gitdb/core';

/**
 * Throws `503 MemoryPressureError` for non-essential read traffic during critical RSS pressure,
 * while permitting health probes, admin memory controls, and active write drains.
 */
export function assertMemoryAllowsRead(
  watchdog: MemoryWatchdog | undefined,
  urlPath: string
): void {
  if (!watchdog || !watchdog.shouldShedNonEssentialRead()) {
    return;
  }
  if (
    urlPath.startsWith('/health/') ||
    urlPath.startsWith('/admin/system/memory') ||
    urlPath.startsWith('/admin/settings/memory')
  ) {
    return;
  }
  throw new MemoryPressureError(
    'Server is shedding non-essential read requests due to critical memory pressure.',
    5
  );
}
