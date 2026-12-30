import type { DestinationStream, Logger } from 'pino';
import pino from 'pino';
import { redactSensitiveText } from '../domain/redaction.js';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface CreateLoggerOptions {
  readonly serviceName: string;
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
}

const REDACTED_PATHS = [
  'token',
  'rawToken',
  'qrToken',
  'accessToken',
  'password',
  'secret',
  'privateKey',
  'apiKey',
  'authorization',
  'email',
  'phone',
  'phoneNumber',
  'fullName',
  'cardNumber',
  'rawBody',
  '*.token',
  '*.rawToken',
  '*.qrToken',
  '*.accessToken',
  '*.password',
  '*.secret',
  '*.privateKey',
  '*.apiKey',
  '*.authorization',
  '*.email',
  '*.phone',
  '*.phoneNumber',
  '*.fullName',
  '*.cardNumber',
  '*.rawBody',
];

export function createLogger(options: CreateLoggerOptions): Logger {
  const pinoOptions: pino.LoggerOptions = {
    level: options.level ?? 'info',
    base: { service: options.serviceName },
    redact: {
      paths: REDACTED_PATHS,
      censor: '[REDACTED]',
    },
    formatters: {
      log(obj) {
        const sanitized: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(obj)) {
          sanitized[key] = typeof value === 'string' ? redactSensitiveText(value) : value;
        }
        return sanitized;
      },
    },
    hooks: {
      logMethod(inputArgs, method) {
        const args = [...inputArgs];
        const lastIndex = args.length - 1;
        if (lastIndex >= 0 && typeof args[lastIndex] === 'string') {
          args[lastIndex] = redactSensitiveText(args[lastIndex]);
        }
        method.apply(this, args as Parameters<typeof method>);
      },
    },
  };

  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}

export function createRequestLogger(
  logger: Logger,
  correlationId: string,
  extraBindings: Readonly<Record<string, unknown>> = {},
): Logger {
  return logger.child({ correlationId, ...extraBindings });
}
