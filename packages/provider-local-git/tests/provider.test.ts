import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError } from '@gitdb/core';
import { GitCliRunner, LocalGitStorageProvider } from '../src/index.js';

describe('LocalGitStorageProvider CRUD & Non-Fast-Forward Conflict Safety (TASK-064)', () => {
  it('performs filesystem reads, remote-confirmed writes/deletes, and blocks divergence without --force', async () => {
    const tempBase = mkdtempSync(join(tmpdir(), 'gitdb-local-provider-'));
    const bareRepo = join(tempBase, 'origin.git');
    const primaryClone = join(tempBase, 'primary');
    const peerClone = join(tempBase, 'peer');

    try {
      const runner = new GitCliRunner();
      await runner.exec(['init', '--bare', bareRepo], { allowLocalFileProtocol: true });

      // Seed initial commit on main
      await runner.exec(['clone', bareRepo, peerClone], { allowLocalFileProtocol: true });
      await runner.exec(['-C', peerClone, 'checkout', '-b', 'main']);
      await runner.exec(['-C', peerClone, 'config', 'user.email', 'peer@gitdb.local']);
      await runner.exec(['-C', peerClone, 'config', 'user.name', 'Peer']);
      writeFileSync(join(peerClone, 'README.md'), 'init\n', 'utf8');
      await runner.exec(['-C', peerClone, 'add', 'README.md']);
      await runner.exec(['-C', peerClone, 'commit', '-m', 'init main']);
      await runner.exec(['-C', peerClone, 'push', '-u', 'origin', 'main'], {
        allowLocalFileProtocol: true,
      });

      // Clone primary workspace
      await runner.exec(['clone', '-b', 'main', bareRepo, primaryClone], {
        allowLocalFileProtocol: true,
      });

      const provider = new LocalGitStorageProvider({
        repoRoot: primaryClone,
        owner: 'alice',
        repo: 'data',
        branch: 'main',
        runner,
        getPat: () => 'github_pat_local_test',
        allowLocalFileProtocol: true,
      });

      const docPath = 'collections/users/ab/507f1f77bcf86cd799439011.json';
      const created = await provider.putDocument(
        docPath,
        { _id: '507f1f77bcf86cd799439011', name: 'Ada' },
        { kind: 'absent' }
      );
      expect(created.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(created.commitSha).toMatch(/^[0-9a-f]{40}$/);

      // Absent precondition fails 409 on duplicate
      await expect(
        provider.putDocument(
          docPath,
          { _id: '507f1f77bcf86cd799439011', name: 'Dup' },
          { kind: 'absent' }
        )
      ).rejects.toBeInstanceOf(ConflictError);

      // Local read matches committed file
      const fetched = await provider.getDocument(docPath);
      expect(fetched?.revision).toBe(created.revision);
      expect(fetched?.value['name']).toBe('Ada');

      // List finds path cleanly
      const listed = await provider.listPaths('collections/users', undefined, 10);
      expect(listed.paths).toEqual([docPath]);

      // Peer pushes concurrent remote commit -> primary write push rejects with ConflictError (NO --force!)
      await runner.exec(['-C', peerClone, 'pull', 'origin', 'main'], {
        allowLocalFileProtocol: true,
      });
      writeFileSync(join(peerClone, 'external.txt'), 'remote change\n', 'utf8');
      await runner.exec(['-C', peerClone, 'add', 'external.txt']);
      await runner.exec(['-C', peerClone, 'commit', '-m', 'remote advance']);
      await runner.exec(['-C', peerClone, 'push', 'origin', 'main'], {
        allowLocalFileProtocol: true,
      });

      await expect(
        provider.putDocument(
          docPath,
          { _id: '507f1f77bcf86cd799439011', name: 'Diverged' },
          { kind: 'revision', revision: created.revision }
        )
      ).rejects.toBeInstanceOf(ConflictError);

      expect(provider.hasUnresolvedDivergence()).toBe(true);
      // Confirm local file was preserved unpushed and subsequent write blocks until reconciled
      expect(readFileSync(join(primaryClone, docPath), 'utf8')).toContain('Diverged');
      await expect(provider.deleteDocument(docPath, created.revision)).rejects.toBeInstanceOf(
        ConflictError
      );

      // Clean non-diverged repo deletes cleanly
      await runner.exec(['-C', primaryClone, 'reset', '--hard', 'HEAD~1']);
      await provider.fetchOrigin();
      await provider.fastForwardToRemote();
      provider.clearDivergenceFlag();

      await provider.deleteDocument(docPath, created.revision);
      expect(await provider.getDocument(docPath)).toBeNull();
      await expect(provider.deleteDocument(docPath, created.revision)).rejects.toBeInstanceOf(
        NotFoundError
      );

      // Atomic multi-file applyBatch creates doc + index in a single Git commit and cleans up on conflict
      const batchDocPath = 'databases/app/collections/users/aa/507f1f77bcf86cd799439012.json';
      const batchIdxPath = 'databases/app/indexes/uniq_email/aa/idx1.json';
      const batchResult = await provider.applyBatch(
        [
          {
            kind: 'put',
            path: batchDocPath,
            content: { _id: '507f1f77bcf86cd799439012', email: 'grace@example.com' },
            precondition: { kind: 'absent' },
          },
          {
            kind: 'put',
            path: batchIdxPath,
            content: { _id: '507f1f77bcf86cd799439012' },
            precondition: { kind: 'absent' },
          },
        ],
        { commitMessage: 'atomic batch test' }
      );
      expect(batchResult.revisions[batchDocPath]).toBeTruthy();
      expect(batchResult.revisions[batchIdxPath]).toBeTruthy();

      // Failing precondition in second op prevents mutating the first path (clean working tree preserved)
      await expect(
        provider.applyBatch([
          {
            kind: 'put',
            path: batchDocPath,
            content: { _id: '507f1f77bcf86cd799439012', email: 'changed@example.com' },
            precondition: { kind: 'revision', revision: batchResult.revisions[batchDocPath]! },
          },
          {
            kind: 'put',
            path: batchIdxPath,
            content: { _id: '507f1f77bcf86cd799439012' },
            precondition: { kind: 'absent' }, // collides!
          },
        ])
      ).rejects.toBeInstanceOf(ConflictError);

      expect(readFileSync(join(primaryClone, batchDocPath), 'utf8')).toContain('grace@example.com');
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  }, 30_000);
});
