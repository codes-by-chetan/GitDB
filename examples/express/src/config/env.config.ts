import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface EnvConfig {
  nodeEnv: string;
  isProduction: boolean;
  host: string;
  port: number;
  gitdbUrl: string;
  gitdbDatabase: string;
  gitdbApiKey: string;
  hasConfiguredApiKey: boolean;
  authSecret: string;
  isEphemeralAuthSecret: boolean;
  cookieName: string;
  tokenTtlSeconds: number;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
// Works identically from both src/config/ and dist/config/
const exampleRootDir = resolve(currentDir, '../..');
const workspaceRootDir = resolve(exampleRootDir, '../..');

let cachedEphemeralSecret: string | undefined;

function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {};
  }
  const content = readFileSync(filePath, 'utf8');
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const cleanLine = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = cleanLine.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = cleanLine.slice(0, eqIndex).trim();
    let value = cleanLine.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) {
      parsed[key] = value;
    }
  }
  return parsed;
}

function hydrateSelectiveEnvironment(): void {
  // 1. Load examples/express/.env first if present
  const localEnv = parseEnvFile(resolve(exampleRootDir, '.env'));
  for (const [key, value] of Object.entries(localEnv)) {
    if (process.env[key] === undefined && value !== '') {
      process.env[key] = value;
    }
  }

  // 2. Load only GITDB_* and EXPRESS_* keys from monorepo root .env so root PORT=3000 never hijacks Express
  const rootEnv = parseEnvFile(resolve(workspaceRootDir, '.env'));
  for (const [key, value] of Object.entries(rootEnv)) {
    if (
      (key.startsWith('GITDB_') || key.startsWith('EXPRESS_')) &&
      process.env[key] === undefined &&
      value !== ''
    ) {
      process.env[key] = value;
    }
  }
}

export function loadEnvConfig(overrides: Partial<EnvConfig> = {}): EnvConfig {
  hydrateSelectiveEnvironment();

  const nodeEnv = overrides.nodeEnv ?? process.env['NODE_ENV']?.trim() ?? 'development';
  const isProduction = overrides.isProduction ?? nodeEnv === 'production';
  const host = overrides.host ?? process.env['EXPRESS_HOST']?.trim() ?? '127.0.0.1';

  const rawPort =
    process.env['EXPRESS_PORT']?.trim() ||
    (process.env['PORT']?.trim() !== '3000' ? process.env['PORT']?.trim() : undefined);
  const parsedPort = rawPort ? Number(rawPort) : 4000;
  const port =
    overrides.port ?? (Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 4000);

  const gitdbUrl = (
    overrides.gitdbUrl ??
    process.env['GITDB_URL']?.trim() ??
    'http://127.0.0.1:3000'
  ).replace(/\/+$/, '');
  const gitdbDatabase =
    overrides.gitdbDatabase ?? process.env['GITDB_DATABASE']?.trim() ?? 'express_workbench';
  const gitdbApiKey = overrides.gitdbApiKey ?? process.env['GITDB_API_KEY']?.trim() ?? '';
  const hasConfiguredApiKey =
    overrides.hasConfiguredApiKey ??
    (gitdbApiKey.length > 0 && !gitdbApiKey.startsWith('replace_with'));

  const envSecret = process.env['EXPRESS_AUTH_SECRET']?.trim();
  const isEphemeralAuthSecret =
    overrides.isEphemeralAuthSecret ?? !(overrides.authSecret || envSecret);

  let authSecret = overrides.authSecret ?? envSecret;
  if (!authSecret) {
    cachedEphemeralSecret ??= randomBytes(32).toString('hex');
    authSecret = cachedEphemeralSecret;
  }

  const rawTtl = Number(process.env['EXPRESS_TOKEN_TTL_SECONDS'] ?? 60 * 60 * 24 * 7);
  const tokenTtlSeconds =
    overrides.tokenTtlSeconds ??
    (Number.isFinite(rawTtl) && rawTtl >= 60 ? Math.floor(rawTtl) : 60 * 60 * 24 * 7);

  return {
    nodeEnv,
    isProduction,
    host,
    port,
    gitdbUrl,
    gitdbDatabase,
    gitdbApiKey,
    hasConfiguredApiKey,
    authSecret,
    isEphemeralAuthSecret,
    cookieName: overrides.cookieName ?? 'gitdb_example_session',
    tokenTtlSeconds,
  };
}
