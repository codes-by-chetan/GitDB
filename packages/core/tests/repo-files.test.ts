import { describe, expect, it } from 'vitest';
import {
  ConfigurationError,
  createDefaultRepoConfig,
  createDefaultRepoSettings,
  validateRepoConfig,
  validateRepoSettings,
} from '../src/index.js';

describe('.gitdb repository config and settings validation', () => {
  it('validates default 1x2 and optional 2x2 repo configs', () => {
    const cfg = createDefaultRepoConfig();
    expect(validateRepoConfig(cfg)).toEqual({
      formatVersion: 1,
      idType: 'objectid',
      documentLayout: 'sha256-prefix-1x2',
      collectionsRoot: 'collections',
    });

    const cfg2x2 = validateRepoConfig({
      formatVersion: 1,
      idType: 'objectid',
      documentLayout: 'sha256-prefix-2x2',
      collectionsRoot: '/app_collections/',
    });
    expect(cfg2x2.collectionsRoot).toBe('app_collections');
  });

  it('rejects unsupported versions, traversal roots, and secret fields', () => {
    expect(() =>
      validateRepoConfig({
        formatVersion: 2,
        idType: 'objectid',
        documentLayout: 'sha256-prefix-1x2',
        collectionsRoot: 'collections',
      })
    ).toThrow(ConfigurationError);

    expect(() =>
      validateRepoConfig({
        formatVersion: 1,
        idType: 'objectid',
        documentLayout: 'sha256-prefix-1x2',
        collectionsRoot: '../etc',
      })
    ).toThrow(ConfigurationError);

    expect(() =>
      validateRepoConfig({
        formatVersion: 1,
        idType: 'objectid',
        documentLayout: 'sha256-prefix-1x2',
        collectionsRoot: 'collections',
        pat: 'never-commit-here',
      })
    ).toThrow(ConfigurationError);
  });

  it('validates default, auto, and capped memory settings cleanly', () => {
    const defaults = createDefaultRepoSettings();
    expect(defaults.memory.mode).toBe('constrained');
    expect(defaults.limits.requireIfMatch).toBe(true);

    const capped = validateRepoSettings({
      version: 1,
      memory: { mode: 'capped', userCapMb: 2042 },
    });
    expect(capped.memory).toEqual({ mode: 'capped', userCapMb: 2042 });

    expect(() =>
      validateRepoSettings({ version: 1, memory: { mode: 'capped', userCapMb: 64 } })
    ).toThrow(ConfigurationError);

    expect(() => validateRepoSettings({ version: 1, memory: { mode: 'capped' } })).toThrow(
      ConfigurationError
    );
  });
});
