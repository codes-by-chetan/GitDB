import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ConfigurationError,
  ForbiddenError,
  RepoCommitCoordinator,
  SchemaRegistry,
  type CommitResult,
  type ControlPlaneFile,
  type ControlPlaneRepoProvider,
  type CreateRepositoryInput,
  type RepositorySummary,
  type WritePrecondition,
} from '@gitdb/core';
import { Schema } from '@gitdb/schema';
import { hashPassword } from '../src/auth/crypto.js';
import { RepoHydrator } from '../src/config/repo-hydrator.js';

class InMemoryControlPlaneProvider implements ControlPlaneRepoProvider {
  public readonly files = new Map<string, { content: string; revision: string }>();
  public isPrivateRepo = true;
  public hasPush = true;
  private seq = 0;

  public async getRepositoryMetadata(owner: string, repo: string): Promise<RepositorySummary> {
    await Promise.resolve();
    return {
      owner,
      name: repo,
      fullName: `${owner}/${repo}`,
      private: this.isPrivateRepo,
      defaultBranch: 'main',
      permissions: { pull: true, push: this.hasPush, admin: true },
    };
  }

  public async listAccessibleRepositories(): Promise<RepositorySummary[]> {
    await Promise.resolve();
    return [await this.getRepositoryMetadata('alice', 'gitdb-data')];
  }

  public async createPrivateRepository(input: CreateRepositoryInput): Promise<RepositorySummary> {
    await Promise.resolve();
    return {
      owner: 'alice',
      name: input.name,
      fullName: `alice/${input.name}`,
      private: true,
      defaultBranch: 'main',
      permissions: { pull: true, push: true, admin: true },
    };
  }

  public async readControlFile(path: string): Promise<ControlPlaneFile | null> {
    await Promise.resolve();
    const f = this.files.get(path);
    if (!f) return null;
    return { path, revision: f.revision, content: f.content };
  }

  public async writeControlFile(
    path: string,
    content: string,
    precondition: WritePrecondition
  ): Promise<CommitResult> {
    await Promise.resolve();
    const existing = this.files.get(path);
    if (precondition.kind === 'absent' && existing) {
      throw new Error(`File ${path} already exists`);
    }
    if (precondition.kind === 'revision' && existing?.revision !== precondition.revision) {
      throw new Error(`Revision mismatch for ${path}`);
    }
    this.seq++;
    const revision = `sha_${this.seq}`;
    this.files.set(path, { content, revision });
    return { revision, commitSha: `c_${this.seq}`, treeSha: `t_${this.seq}` };
  }

  public async listControlFiles(prefix: string): Promise<string[]> {
    await Promise.resolve();
    const normalized = prefix.replace(/\/+$/, '');
    return Array.from(this.files.keys())
      .filter((p) => p.startsWith(`${normalized}/`))
      .sort();
  }
}

describe('RepoHydrator private-repo enforcement and ephemeral recovery', () => {
  it('blocks public repositories from persisting credentials/secrets', async () => {
    const provider = new InMemoryControlPlaneProvider();
    provider.isPrivateRepo = false;

    const hydrator = new RepoHydrator();
    await expect(
      hydrator.connectAndHydrate({
        owner: 'alice',
        repo: 'public-repo',
        provider,
        coordinator: new RepoCommitCoordinator(),
        schemas: new SchemaRegistry(),
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(provider.files.size).toBe(0);
  });

  it('initializes fresh private repo and hydrates state cleanly after simulated ephemeral restart', async () => {
    const provider = new InMemoryControlPlaneProvider();
    const encryptionKey = randomBytes(32);
    const pwHash = await hashPassword('StrongPassword123!');

    // Boot #1: initialize fresh private repository + save custom schema & memory cap
    const schemas1 = new SchemaRegistry();
    const hydrator1 = new RepoHydrator();
    const init = await hydrator1.connectAndHydrate({
      owner: 'alice',
      repo: 'gitdb-data',
      provider,
      coordinator: new RepoCommitCoordinator(),
      schemas: schemas1,
      encryptionKey,
      initialAdminAuth: { username: 'admin', passwordHash: pwHash },
    });

    expect(init.initializedFresh).toBe(true);
    expect(init.secrets.sessionSecret).toBeDefined();

    await hydrator1.saveSchema('users', new Schema({ email: { type: String, required: true } }));
    await hydrator1.saveSettings({
      ...init.settings,
      memory: { mode: 'capped', userCapMb: 800 },
    });

    // Boot #2: brand new ephemeral server instance with empty memory connecting to same repo
    const schemas2 = new SchemaRegistry();
    const hydrator2 = new RepoHydrator();
    const hydrated = await hydrator2.connectAndHydrate({
      owner: 'alice',
      repo: 'gitdb-data',
      provider,
      coordinator: new RepoCommitCoordinator(),
      schemas: schemas2,
      encryptionKey,
    });

    expect(hydrated.initializedFresh).toBe(false);
    expect(hydrated.settings.memory).toEqual({ mode: 'capped', userCapMb: 800 });
    expect(hydrated.auth?.admin.passwordHash).toBe(pwHash);
    expect(hydrated.secrets.sessionSecret).toBe(init.secrets.sessionSecret);
    expect(hydrated.schemaCount).toBe(1);
    expect(schemas2.has('users')).toBe(true);

    // Boot #3 with wrong encryption key must fail cleanly without modifying repo
    const wrongHydrator = new RepoHydrator();
    await expect(
      wrongHydrator.connectAndHydrate({
        owner: 'alice',
        repo: 'gitdb-data',
        provider,
        coordinator: new RepoCommitCoordinator(),
        schemas: new SchemaRegistry(),
        encryptionKey: randomBytes(32),
      })
    ).rejects.toBeInstanceOf(ConfigurationError);
  });
});
