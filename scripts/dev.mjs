import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const tscBin = require.resolve('typescript/bin/tsc');

const rawPort = process.env['PORT']?.trim();
const serverPort = rawPort && Number.isFinite(Number(rawPort)) ? Number(rawPort) : 3000;
const serverHost = process.env['HOST']?.trim() || '127.0.0.1';

const devEnv = {
  ...process.env,
  NODE_ENV: process.env['NODE_ENV']?.trim() || 'development',
  HOST: serverHost,
  PORT: String(serverPort),
};

const viteScriptCandidates = [
  join(rootDir, 'apps/admin/node_modules/vite/bin/vite.js'),
  join(rootDir, 'node_modules/vite/bin/vite.js'),
];
const viteBin = viteScriptCandidates.find((p) => existsSync(p));
const npmExecPath = process.env['npm_execpath'];

const children = [];
let stopping = false;
let runtimeStarted = false;

function spawnManaged(name, command, args, cwd, stdioMode = 'inherit') {
  const child = spawn(command, args, {
    cwd,
    env: devEnv,
    stdio: stdioMode,
    shell: false,
  });
  children.push(child);

  child.once('exit', (code, signal) => {
    if (stopping) return;
    console.error(
      `[gitdb-dev] Process "${name}" exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`
    );
    shutdown(code && code !== 0 ? code : 1);
  });

  return child;
}

function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => {
    for (const child of children) {
      if (!child.killed) {
        child.kill('SIGKILL');
      }
    }
    process.exit(exitCode);
  }, 1500).unref();
}

function startServerAndAdmin() {
  if (runtimeStarted || stopping) return;
  runtimeStarted = true;

  console.info(`[gitdb-dev] Starting API server on http://127.0.0.1:${serverPort}`);
  console.info('[gitdb-dev] Starting Admin UI (Vite HMR) on http://localhost:5173');

  spawnManaged(
    'server',
    process.execPath,
    ['--env-file-if-exists=.env', '--watch', join(rootDir, 'apps/server/dist/main.js')],
    rootDir
  );

  if (viteBin) {
    spawnManaged(
      'admin-vite',
      process.execPath,
      [viteBin, '--clearScreen', 'false'],
      join(rootDir, 'apps/admin')
    );
  } else if (npmExecPath) {
    spawnManaged(
      'admin-vite',
      process.execPath,
      [npmExecPath, '--filter', '@gitdb/admin', 'exec', 'vite', '--clearScreen', 'false'],
      rootDir
    );
  } else {
    console.error('[gitdb-dev] Could not locate Vite binary for @gitdb/admin.');
    shutdown(1);
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.info('[gitdb-dev] Starting TypeScript watch compiler across monorepo...');
const tscChild = spawnManaged(
  'tsc-watch',
  process.execPath,
  [tscBin, '-b', '--watch', '--preserveWatchOutput'],
  rootDir,
  ['ignore', 'pipe', 'pipe']
);

let tscBuffer = '';
tscChild.stdout?.on('data', (chunk) => {
  const text = chunk.toString('utf8');
  process.stdout.write(text);
  if (!runtimeStarted) {
    tscBuffer += text;
    if (/Found 0 errors\. Watching for file changes\./.test(tscBuffer)) {
      tscBuffer = '';
      // Wait briefly for filesystem timestamps to settle before starting node --watch.
      setTimeout(startServerAndAdmin, 250).unref();
    } else if (tscBuffer.length > 8192) {
      tscBuffer = tscBuffer.slice(-4096);
    }
  }
});

tscChild.stderr?.on('data', (chunk) => {
  process.stderr.write(chunk);
});
