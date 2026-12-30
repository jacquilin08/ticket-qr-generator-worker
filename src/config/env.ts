import { z } from 'zod';

const optionalNonEmptyString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1).default('ticket-qr-generator-worker'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),

  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(1000).default(10),
  WORKER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  WORKER_LEASE_DURATION_MS: z.coerce.number().int().min(1000).max(600000).default(30000),

  QR_DEFAULT_WIDTH_PX: z.coerce.number().int().min(300).max(2048).default(400),
  QR_DEFAULT_DPI: z.coerce.number().int().min(72).max(600).default(300),
  QR_DEFAULT_ERROR_CORRECTION_LEVEL: z.enum(['L', 'M', 'Q', 'H']).default('M'),
  QR_QUIET_ZONE_MODULES: z.coerce.number().int().min(4).max(16).default(4),

  // Unconfirmed infrastructure settings [ASSUMED pending OQ-003, OQ-007, OQ-009, OQ-014, OQ-017]
  DEFAULT_TENANT_ID: optionalNonEmptyString,
  DATABASE_URL: optionalNonEmptyString,
  BROKER_URL: optionalNonEmptyString,
  STORAGE_BUCKET: optionalNonEmptyString,
  SIGNING_KEY_ID: optionalNonEmptyString,
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Validates raw environment variables against `envSchema`.
 * Throws a formatted Error listing only offending variable names (never values).
 */
export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const invalidKeys = Array.from(
      new Set(result.error.issues.map((issue) => issue.path.join('.') || '<root>')),
    ).sort();

    throw new Error(`Invalid environment configuration for: ${invalidKeys.join(', ')}`);
  }

  return result.data;
}
