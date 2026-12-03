import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { maskToken, PatStore } from '../src/config/pat-store.js';

describe('PatStore resolution and host encryption', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prefers env PAT over host cache and masks token safely', async () => {
    const store = new PatStore({ envPat: 'github_pat_11TEST_ABCDEFG1234' });
    await store.initializeFromHostCache();
    expect(store.hasPat()).toBe(true);
    expect(store.getSource()).toBe('env');
    expect(store.isEnvLocked()).toBe(true);
    expect(store.getMaskedPat()).toBe('github_pat_...1234');
    expect(maskToken('short')).toBe('****');
  });

  it('persists encrypted PAT to GITDB_DATA_DIR when key exists and falls back to memory on ephemeral hosts', async () => {
    const ephemeral = new PatStore();
    await ephemeral.initializeFromHostCache();
    expect(ephemeral.hasPat()).toBe(false);
    const ephemRes = await ephemeral.setRuntimePat('github_pat_11EPHEM_XYZ9876');
    expect(ephemRes.persistedToHostDisk).toBe(false);
    expect(ephemeral.getSource()).toBe('runtime-memory');

    const dir = await mkdtemp(join(tmpdir(), 'gitdb-pat-'));
    tempDirs.push(dir);
    const key = randomBytes(32);

    const diskStore = new PatStore({ dataDir: dir, encryptionKey: key });
    const saved = await diskStore.setRuntimePat('github_pat_11DISK_ABCD5678');
    expect(saved.persistedToHostDisk).toBe(true);
    expect(diskStore.getSource()).toBe('host-disk');

    const reloaded = new PatStore({ dataDir: dir, encryptionKey: key });
    await reloaded.initializeFromHostCache();
    expect(reloaded.getPat()).toBe('github_pat_11DISK_ABCD5678');
    expect(reloaded.getSource()).toBe('host-disk');
  });
});
