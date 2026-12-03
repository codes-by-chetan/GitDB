import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitDB, Schema } from '@gitdb/client';
import { createGitDBApp } from '../../apps/server/src/app.js';
import { GracefulShutdownCoordinator } from '../../apps/server/src/lifecycle/shutdown.js';

const pat = process.env['GITDB_E2E_PAT'];
const repoFull = process.env['GITDB_E2E_REPO'];
const runLiveLocalGitE2E = Boolean(
  process.env['GITDB_E2E_LOCAL_GIT'] === '1' && pat && repoFull && repoFull.includes('/')
);

describe.skipIf(!runLiveLocalGitE2E)(
  'Opt-in Disposable Private GitHub Repo Local-Git E2E (TASK-066)',
  () => {
    it('activates local-git against GitHub remote, serves CRUD, syncs, and cleanly falls back to github-api', async () => {
      const [owner, repo] = repoFull!.split('/');
      const dataDir = await mkdtemp(join(tmpdir(), 'gitdb-live-local-git-'));

      const { app, runtime, metrics } = createGitDBApp({
        runtimeOptions: {
          dataDir,
          encryptionKeyRaw: process.env['GITDB_ENCRYPTION_KEY'] ?? randomBytes(32).toString('hex'),
        },
      });

      try {
        await runtime.initializeFromEnvironment();
        await runtime.connectAndHydrateRepository({
          pat,
          owner: owner!,
          repo: repo!,
          initialAdmin: { username: 'e2e-admin', password: 'E2eStrongPassword123!' },
        });

        const preflight = await runtime.runLocalGitPreflight();
        expect(preflight.eligible).toBe(true);

        const actJob = runtime.startLocalGitActivation();
        while (runtime.getModeStateMachine()?.getJob(actJob.jobId)?.status === 'running') {
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(runtime.getActiveStorageMode()).toBe('local-git');

        const noteSchema = new Schema({ label: { type: String, required: true } });
        await runtime.saveCollectionSchema('e2e_local_notes', noteSchema);
        const { plaintextKey } = await runtime.createApiKey({
          name: 'e2e-local-git-key',
          scopes: ['collections:read', 'documents:read', 'documents:write', 'documents:delete'],
        });

        const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
        const db = new GitDB({ endpoint, apiKey: plaintextKey });
        const Note = db.model('e2e_local_notes', noteSchema);

        const created = await Note.create({ label: `local-git-${Date.now()}` });
        const fetched = await Note.findById(created.document._id);
        expect(fetched?.revision).toBe(created.revision);
        await Note.deleteById(created.document._id, { revision: fetched!.revision });

        const deactJob = runtime.startLocalGitDeactivation(true);
        while (runtime.getModeStateMachine()?.getJob(deactJob.jobId)?.status === 'running') {
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(runtime.getActiveStorageMode()).toBe('github-api');

        const shutdown = new GracefulShutdownCoordinator({
          app,
          runtime,
          metrics,
          onBeforeClose: async () => {
            await runtime.drainLocalGitForShutdown(15_000);
          },
        });
        const shutRes = await shutdown.shutdown('SIGTERM');
        expect(shutRes.clean).toBe(true);
      } finally {
        await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }, 120_000);
  }
);
