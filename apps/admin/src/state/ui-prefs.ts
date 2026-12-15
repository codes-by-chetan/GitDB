import { useCallback, useState } from 'react';

/** Reads a persisted boolean UI preference without throwing in restricted storage contexts. */
export function readBooleanPref(key: string, fallback = false): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

/** Persists a boolean UI preference safely when localStorage is available. */
export function writeBooleanPref(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/** React state hook backed by localStorage for boolean layout preferences. */
export function usePersistedBoolean(
  key: string,
  fallback = false
): [boolean, () => void, (next: boolean) => void] {
  const [value, setValue] = useState<boolean>(() => readBooleanPref(key, fallback));

  const setPersisted = useCallback(
    (next: boolean): void => {
      setValue(next);
      writeBooleanPref(key, next);
    },
    [key]
  );

  const toggle = useCallback((): void => {
    setValue((prev) => {
      const next = !prev;
      writeBooleanPref(key, next);
      return next;
    });
  }, [key]);

  return [value, toggle, setPersisted];
}
