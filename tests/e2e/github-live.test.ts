import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GitDB, Schema } from '@gitdb/client';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GracefulShutdownCoordinator } from '../../apps/server/src/lifecycle/shutdown.js';

const pat = process.env['GITDB_E2E_PAT'];
const repoFull = process.env['GITDB_E2E_REPO'];
const runLiveE2E = Boolean(pat && repoFull && repoFull.includes('/'));

describe.skipIf(!runLiveE2E)('Opt-in Disposable Private GitHub Repo E2E (TASK-057)', () => {
  it('verifies real GitHub API CRUD, restart hydration recovery, and graceful shutdown', async () => {
    const [owner, repo] = repoFull!.split('/');
    const encKeyHex = process.env['GITDB_ENCRYPTION_KEY'] ?? randomBytes(32).toString('hex');

    const { app, runtime, metrics } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: encKeyHex,
      },
    });
    await runtime.initializeFromEnvironment();
    await runtime.connectAndHydrateRepository({
      pat,
      owner: owner!,
      repo: repo!,
      initialAdmin: { username: 'e2e-admin', password: 'E2eStrongPassword123!' },
    });

    const itemSchema = new Schema({ label: { type: String, required: true } });
    await runtime.saveCollectionSchema('e2e_items', itemSchema);
    const { plaintextKey } = await runtime.createApiKey({
      name: 'e2e-ci-key',
      scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
    });

    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const db = new GitDB({ endpoint, apiKey: plaintextKey });
    const Item = db.model('e2e_items', itemSchema);

    const created = await Item.create({ label: `e2e-${Date.now()}` });
    const fetched = await Item.findById(created.document._id);
    expect(fetched?.revision).toBe(created.revision);

    const shutdown = new GracefulShutdownCoordinator({ app, runtime, metrics });
    const shutRes = await shutdown.shutdown('SIGTERM');
    expect(shutRes.clean).toBe(true);

    // Re-hydrate from clean restarted instance without local disk using same key + PAT
    const { app: app2, runtime: runtime2 } = createGitDBApp({
      runtimeOptions: {
        encryptionKeyRaw: encKeyHex,
      },
    });
    await runtime2.initializeFromEnvironment();
    await runtime2.connectAndHydrateRepository({
      pat,
      owner: owner!,
      repo: repo!,
    });

    const endpoint2 = await app2.listen({ port: 0, host: '127.0.0.1' });
    const db2 = new GitDB({ endpoint: endpoint2, apiKey: plaintextKey });
    const Item2 = db2.model('e2e_items', itemSchema);
    const reloaded = await Item2.findById(created.document._id);
    expect(reloaded?.revision).toBe(created.revision);

    await Item2.deleteById(created.document._id, { revision: reloaded!.revision });
    await app2.close();
  });
});
