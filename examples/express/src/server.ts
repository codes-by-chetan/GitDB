import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExpressApp } from './app.js';

const bundle = createExpressApp();

export const expressApp = bundle.app;
export { createExpressApp } from './app.js';

function isDirectEntrypoint(): boolean {
  const argPath = process.argv[1];
  if (!argPath) {
    return false;
  }
  const currentFile = fileURLToPath(import.meta.url);
  return resolve(argPath) === resolve(currentFile) || argPath.endsWith('server.js');
}

if (isDirectEntrypoint()) {
  const { port, host, gitdbUrl, hasConfiguredApiKey, isEphemeralAuthSecret } = bundle.config;

  const server = expressApp.listen(port, host, () => {
    console.info(`[express-example] Web UI & API listening on http://${host}:${port}`);
    console.info(`[express-example] Configured GitDB server: ${gitdbUrl}`);
    if (!hasConfiguredApiKey) {
      console.warn(
        '[express-example] GITDB_API_KEY is missing or still a placeholder. Create a scoped API key in GitDB Studio -> API Access Keys and add it to .env.'
      );
    }
    if (isEphemeralAuthSecret) {
      console.info(
        '[express-example] Using ephemeral EXPRESS_AUTH_SECRET for this dev run (set EXPRESS_AUTH_SECRET in .env to preserve sessions across restarts).'
      );
    }
  });

  const shutdown = (signal: string): void => {
    console.info(`[express-example] Received ${signal}, shutting down HTTP server...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
