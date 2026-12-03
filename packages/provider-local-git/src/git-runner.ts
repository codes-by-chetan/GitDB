import { spawn } from 'node:child_process';
import {
  MemoryPressureError,
  ProviderError,
  redactSensitiveStrings,
  ServiceUnavailableError,
  type MemoryPlanner,
  type MemoryWatchdog,
} from '@gitdb/core';
import { withHardenedGitAuth } from './git-security.js';

export interface GitCommandOptions {
  cwd?: string | undefined;
  pat?: string | undefined;
  timeoutMs?: number | undefined;
  maxOutputBytes?: number | undefined;
  includePackMemoryFlags?: boolean | undefined;
  allowLocalFileProtocol?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface GitCliHealth {
  ok: boolean;
  version?: string | undefined;
  error?: string | undefined;
}

export interface GitCliRunnerOptions {
  memoryPlanner?: MemoryPlanner | undefined;
  watchdog?: MemoryWatchdog | undefined;
  defaultTimeoutMs?: number | undefined;
  defaultMaxOutputBytes?: number | undefined;
}

const DEFAULT_PATH_ENV = process.env['PATH'] ?? '';

/**
 * Hardened Git CLI runner enforcing `shell: false`, explicit argument arrays, non-interactive
 * env, ephemeral `GIT_ASKPASS`, bounded stdout/stderr buffers, timeout termination, and
 * `MemoryPlanner` pack memory limits.
 */
export class GitCliRunner {
  private readonly memoryPlanner?: MemoryPlanner | undefined;
  private readonly watchdog?: MemoryWatchdog | undefined;
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxOutputBytes: number;

  constructor(options: GitCliRunnerOptions = {}) {
    this.memoryPlanner = options.memoryPlanner;
    this.watchdog = options.watchdog;
    this.defaultTimeoutMs = Math.max(1000, options.defaultTimeoutMs ?? 30_000);
    this.defaultMaxOutputBytes = Math.max(
      64 * 1024,
      options.defaultMaxOutputBytes ?? 4 * 1024 * 1024
    );
  }

  public async checkGitCli(signal?: AbortSignal): Promise<GitCliHealth> {
    try {
      const res = await this.exec(['--version'], {
        timeoutMs: 5000,
        includePackMemoryFlags: false,
        signal,
      });
      return {
        ok: true,
        version: res.stdout.trim(),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async exec(
    args: readonly string[],
    options: GitCommandOptions = {}
  ): Promise<GitCommandResult> {
    const isHeavyGitOp = Boolean(options.includePackMemoryFlags);
    if (isHeavyGitOp && this.watchdog?.shouldDeferGitProcess()) {
      throw new MemoryPressureError(
        'Deferring heavy Git subprocess execution due to critical server memory pressure.',
        10
      );
    }

    if (options.signal?.aborted) {
      throw new ServiceUnavailableError('Git operation aborted before spawn.');
    }

    const timeoutMs = Math.max(500, options.timeoutMs ?? this.defaultTimeoutMs);
    const maxOutputBytes = Math.max(1024, options.maxOutputBytes ?? this.defaultMaxOutputBytes);
    const packFlags = isHeavyGitOp ? (this.memoryPlanner?.getGitCliFlags() ?? []) : [];
    const extraSecrets = options.pat ? [options.pat] : [];

    return withHardenedGitAuth(options.pat, async ({ env, hardeningConfigArgs }) => {
      const protocolFlags = options.allowLocalFileProtocol
        ? ['-c', 'protocol.file.allow=always']
        : ['-c', 'protocol.file.allow=never'];

      const finalArgs = [...hardeningConfigArgs, ...protocolFlags, ...packFlags, ...args];
      const spawnEnv: Record<string, string> = {
        PATH: DEFAULT_PATH_ENV,
        ...(process.env['SYSTEMROOT'] ? { SYSTEMROOT: process.env['SYSTEMROOT'] } : {}),
        ...(process.env['HOME'] ? { HOME: process.env['HOME'] } : {}),
        ...(process.env['USERPROFILE'] ? { USERPROFILE: process.env['USERPROFILE'] } : {}),
        ...env,
        ...(options.allowLocalFileProtocol ? {} : { GIT_ALLOW_PROTOCOL: 'https' }),
      };

      return new Promise<GitCommandResult>((resolve, reject) => {
        const child = spawn('git', finalArgs, {
          shell: false,
          cwd: options.cwd,
          env: spawnEnv,
          windowsHide: true,
        });

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let capturedBytes = 0;
        let settled = false;
        let outputOverflowed = false;
        let timedOut = false;

        const killGracefully = (): void => {
          child.kill('SIGTERM');
          const hardTimer = setTimeout(() => {
            child.kill('SIGKILL');
          }, 1500);
          hardTimer.unref();
        };

        const timer = setTimeout(() => {
          timedOut = true;
          killGracefully();
        }, timeoutMs);
        timer.unref();

        const onAbort = (): void => {
          killGracefully();
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new ServiceUnavailableError('Git operation aborted by caller signal.'));
          }
        };
        options.signal?.addEventListener('abort', onAbort, { once: true });

        const appendChunk = (target: Buffer[], chunk: Buffer): void => {
          if (settled || outputOverflowed) return;
          capturedBytes += chunk.byteLength;
          if (capturedBytes > maxOutputBytes) {
            outputOverflowed = true;
            killGracefully();
            return;
          }
          target.push(chunk);
        };

        child.stdout.on('data', (chunk: Buffer) => appendChunk(stdoutChunks, chunk));
        child.stderr.on('data', (chunk: Buffer) => appendChunk(stderrChunks, chunk));

        child.once('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', onAbort);
          const safeMsg = redactSensitiveStrings(err.message, extraSecrets);
          reject(new ProviderError(`Failed to spawn git CLI: ${safeMsg}`, { cause: err }));
        });

        child.once('close', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', onAbort);

          if (outputOverflowed) {
            reject(
              new ProviderError(
                `Git CLI output exceeded bounded ${maxOutputBytes}-byte capture cap.`,
                {
                  httpStatus: 500,
                }
              )
            );
            return;
          }

          if (timedOut) {
            reject(
              new ProviderError(`Git CLI command timed out after ${timeoutMs}ms.`, {
                httpStatus: 504,
                retryable: true,
              })
            );
            return;
          }

          const stdout = Buffer.concat(stdoutChunks).toString('utf8');
          const stderr = redactSensitiveStrings(
            Buffer.concat(stderrChunks).toString('utf8'),
            extraSecrets
          );
          const exitCode = code ?? 1;

          if (exitCode !== 0) {
            reject(
              new ProviderError(
                `Git CLI exited with code ${exitCode}: ${stderr.trim() || 'failed'}`,
                {
                  httpStatus: 502,
                  retryable: false,
                  details: { exitCode },
                }
              )
            );
            return;
          }

          resolve({ stdout, stderr, exitCode });
        });
      });
    });
  }
}
