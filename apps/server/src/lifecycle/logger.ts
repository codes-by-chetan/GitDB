import type { PinoLoggerOptions } from 'fastify/types/logger.js';
import { redactSensitiveStrings } from '@gitdb/core';

/**
 * Configures Fastify's structured Pino logger with strict redaction of HTTP credentials,
 * cookies, PATs, passwords, and document payloads.
 */
export function createFastifyLoggerOptions(
  enabled: boolean,
  getExtraSecrets: () => readonly string[]
): boolean | PinoLoggerOptions {
  if (!enabled) {
    return false;
  }

  return {
    level: process.env['LOG_LEVEL'] ?? 'info',
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-gitdb-api-key"]',
        'req.headers["x-csrf-token"]',
        'body.pat',
        'body.password',
        'body.currentPassword',
        'body.newPassword',
        'body.adminPassword',
        'body.bootstrapToken',
        'body.value',
      ],
      censor: '[REDACTED]',
    },
    serializers: {
      req(req: { method?: string; url?: string; ip?: string }) {
        return {
          method: req.method,
          url: req.url ? redactSensitiveStrings(req.url, getExtraSecrets()) : undefined,
          remoteAddress: req.ip,
        };
      },
      err(err: { type?: string; message?: string }) {
        return {
          type: err.type ?? 'Error',
          message: err.message
            ? redactSensitiveStrings(err.message, getExtraSecrets())
            : 'Unknown error',
        };
      },
    },
  };
}
