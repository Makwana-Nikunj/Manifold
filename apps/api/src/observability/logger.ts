/**
 * Logger — pino with redaction paths for secrets.
 * Never logs: authorization headers, apiKey, credentials, cookies, prompts.
 *
 * Rule R-6: Secrets never appear in logs.
 * FR-8.2: Prompts and completions are not logged.
 * FR-8.6: Structured logs carry request ID.
 */

import pino from 'pino';
import { getConfig } from '../config/index.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'apiKey',
  'credential',
  'credentials',
  'credentials_enc',
  'password',
  'passwordHash',
  'secret',
  'sessionSecret',
  'encKeys',
  'key_hash',
  // OAuth secret fields (Task 16.10, R-58)
  'access_token',
  'accessToken',
  'refresh_token',
  'refreshToken',
  'code',
  'code_verifier',
  'codeVerifier',
  'device_code',
  'deviceCode',
  'user_code',
  'userCode',
  'client_secret',
  'clientSecret',
  'pkce_verifier_enc',
  'pkceVerifierEnc',
];

export function createLogger(destination?: pino.DestinationStream) {
  let config: { NODE_ENV: string };
  try {
    config = getConfig();
  } catch {
    config = { NODE_ENV: 'development' };
  }

  const transport =
    !destination && config.NODE_ENV !== 'production'
      ? {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard' },
        }
      : undefined;

  return pino(
    {
      level: config.NODE_ENV === 'production' ? 'info' : 'debug',
      redact: {
        paths: REDACT_PATHS,
        censor: '[REDACTED]',
      },
      transport,
      serializers: {
        req: (req: unknown) => {
          const r = req as {
            method?: string;
            url?: string;
            headers?: Record<string, string | undefined>;
          };
          return {
            method: r.method,
            url: r.url,
            // Never log the full headers object — only safe ones
            host: r.headers?.['host'],
            'user-agent': r.headers?.['user-agent'],
            'content-type': r.headers?.['content-type'],
          };
        },
        res: (res: unknown) => {
          const r = res as { statusCode?: number };
          return {
            statusCode: r.statusCode,
          };
        },
      },
    },
    destination,
  );
}

/** Singleton logger instance */
export const logger = createLogger();
