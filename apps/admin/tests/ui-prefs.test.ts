import { afterEach, describe, expect, it } from 'vitest';
import { readBooleanPref, writeBooleanPref } from '../src/state/ui-prefs.js';

describe('Admin UI boolean preference persistence', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it('reads and writes boolean preferences via localStorage safely', () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };

    expect(readBooleanPref('gitdb.ui.sidebarCollapsed', false)).toBe(false);
    expect(readBooleanPref('gitdb.ui.sidebarCollapsed', true)).toBe(true);

    writeBooleanPref('gitdb.ui.sidebarCollapsed', true);
    expect(readBooleanPref('gitdb.ui.sidebarCollapsed', false)).toBe(true);

    writeBooleanPref('gitdb.ui.sidebarCollapsed', false);
    expect(readBooleanPref('gitdb.ui.sidebarCollapsed', true)).toBe(false);
  });

  it('falls back gracefully when localStorage is unavailable or throws', () => {
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error('SecurityError');
        },
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      },
    };

    expect(readBooleanPref('gitdb.ui.compassSidebarCollapsed', false)).toBe(false);
    expect(readBooleanPref('gitdb.ui.compassSidebarCollapsed', true)).toBe(true);
    expect(() => writeBooleanPref('gitdb.ui.compassSidebarCollapsed', true)).not.toThrow();
  });
});
