import { lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { ConfigurationError, ForbiddenError, ValidationError } from '@gitdb/core';

const SAFE_OWNER_OR_REPO_REGEX = /^[a-zA-Z0-9._-]+$/;

export interface ValidatedCloneTarget {
  url: string;
  owner: string;
  repo: string;
}

/**
 * Strictly validates that a clone URL targets `https://github.com/<owner>/<repo>.git` with
 * zero embedded credentials, query strings, private IP targets, or non-HTTPS protocols.
 */
export function validateGitHubCloneUrl(rawUrl: string): ValidatedCloneTarget {
  if (rawUrl.includes('..') || rawUrl.includes('\\')) {
    throw new ForbiddenError('GitHub clone URL blocked: path traversal sequences are disallowed.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigurationError('Invalid GitHub repository URL.');
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
    throw new ForbiddenError(
      'GitHub clone URL blocked by SSRF allowlist; only https://github.com/<owner>/<repo>.git is permitted.'
    );
  }

  if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) {
    throw new ForbiddenError(
      'GitHub clone URL must not contain embedded credentials, ports, query params, or fragments.'
    );
  }

  const trimmedPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
  const parts = trimmedPath.split('/');
  if (parts.length !== 2) {
    throw new ValidationError(
      'GitHub clone URL must be in the format https://github.com/<owner>/<repo>.git.'
    );
  }

  const owner = parts[0]!;
  const rawRepo = parts[1]!;
  const repo = rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo;

  if (
    !SAFE_OWNER_OR_REPO_REGEX.test(owner) ||
    !SAFE_OWNER_OR_REPO_REGEX.test(repo) ||
    owner.includes('..') ||
    repo.includes('..')
  ) {
    throw new ValidationError('Invalid GitHub owner or repository name in clone URL.');
  }

  return {
    url: `https://github.com/${owner}/${repo}.git`,
    owner,
    repo,
  };
}

/**
 * Confinement guard ensuring a file path stays strictly inside `repoRoot` and cannot follow
 * symlinks outside the repository clone directory.
 */
export function resolveSafeRepoPath(repoRoot: string, relativePath: string): string {
  if (!relativePath || relativePath.startsWith('/') || relativePath.includes('\0')) {
    throw new ValidationError(
      'Repository relative path cannot be empty, absolute, or contain NUL.'
    );
  }

  const canonicalRoot = realpathSync(resolve(repoRoot));
  const target = resolve(canonicalRoot, relativePath);
  const rel = relative(canonicalRoot, target);

  if (!rel || rel.startsWith('..') || resolve(canonicalRoot, rel) !== target) {
    throw new ForbiddenError(`Path "${relativePath}" escapes managed repository workspace root.`);
  }

  // Walk existing ancestors + leaf (if present) using lstatSync to reject symlinks escaping root.
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  let cursor = canonicalRoot;
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new ForbiddenError(`Path traversal segment "${seg}" rejected.`);
    }
    cursor = join(cursor, seg);
    try {
      const stat = lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        const linkedReal = realpathSync(cursor);
        const linkedRel = relative(canonicalRoot, linkedReal);
        if (linkedRel.startsWith('..') || linkedReal === '..' || /^[a-zA-Z]:/.test(linkedRel)) {
          throw new ForbiddenError(
            `Symlink "${relativePath}" resolves outside managed repository root.`
          );
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        break;
      }
      throw err;
    }
  }

  return target;
}

export interface HardenedGitContext {
  env: Record<string, string>;
  hardeningConfigArgs: string[];
}

/**
 * Allocates an ephemeral cross-platform `GIT_ASKPASS` helper script and empty hooks directory,
 * executes `fn`, and deletes all temporary credential artifacts immediately in `finally`.
 * Guarantees PAT never appears in process CLI arguments or `.git/config`.
 */
export async function withHardenedGitAuth<T>(
  pat: string | undefined,
  fn: (ctx: HardenedGitContext) => Promise<T>
): Promise<T> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'gitdb-git-auth-'));
  const emptyHooksDir = join(tempRoot, 'empty-hooks');
  mkdirSync(emptyHooksDir, { recursive: true, mode: 0o700 });

  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'https:http:file', // Overridden below per CLI flags when untrusted
  };

  if (pat && pat.trim().length > 0) {
    env['GITDB_GIT_ASKPASS_SECRET'] = pat.trim();
    if (process.platform === 'win32') {
      const askpassJs = join(tempRoot, 'askpass.mjs');
      const askpassCmd = join(tempRoot, 'askpass.cmd');
      writeFileSync(
        askpassJs,
        "const prompt = (process.argv[2] || '').toLowerCase();\n" +
          "process.stdout.write(prompt.includes('username') ? 'x-access-token\\n' : (process.env.GITDB_GIT_ASKPASS_SECRET || '') + '\\n');\n",
        { encoding: 'utf8', mode: 0o600 }
      );
      writeFileSync(askpassCmd, `@echo off\r\n"${process.execPath}" "${askpassJs}" %*\r\n`, {
        encoding: 'utf8',
        mode: 0o700,
      });
      env['GIT_ASKPASS'] = askpassCmd;
      env['SSH_ASKPASS'] = askpassCmd;
    } else {
      const askpassSh = join(tempRoot, 'askpass.sh');
      writeFileSync(
        askpassSh,
        '#!/bin/sh\n' +
          'case "$1" in\n' +
          '  *sername*|*USERNAME*) printf "%s\\n" "x-access-token" ;;\n' +
          '  *) printf "%s\\n" "$GITDB_GIT_ASKPASS_SECRET" ;;\n' +
          'esac\n',
        { encoding: 'utf8', mode: 0o700 }
      );
      env['GIT_ASKPASS'] = askpassSh;
      env['SSH_ASKPASS'] = askpassSh;
    }
  }

  const hardeningConfigArgs = [
    '-c',
    'core.symlinks=false',
    '-c',
    `core.hooksPath=${emptyHooksDir}`,
    '-c',
    'credential.helper=',
  ];

  try {
    return await fn({ env, hardeningConfigArgs });
  } finally {
    delete env['GITDB_GIT_ASKPASS_SECRET'];
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
