import { z } from 'zod';
import { envSchema } from './env.js';

const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional());
const required = z.string().min(1);

const runtimeSchema = envSchema.extend({
  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  DATABASE_URL: required,
  BROKER_URL: required,
  JOB_QUEUE: z.string().min(1).default('qr.jobs'),
  DLQ_QUEUE: z.string().min(1).default('qr.jobs.dlq'),
  EVENTS_EXCHANGE: z.string().min(1).default('qr.events'),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
  STORAGE_ENDPOINT: optional,
  STORAGE_REGION: z.string().min(1).default('us-east-1'),
  STORAGE_BUCKET: required,
  STORAGE_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'),
  STORAGE_ACCESS_KEY_ID: required,
  STORAGE_SECRET_ACCESS_KEY: required,
  SIGNING_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  SIGNING_PRIVATE_KEY_PEM: optional,
  SIGNING_PRIVATE_KEY_PATH: optional,
});

export type RuntimeEnv = z.infer<typeof runtimeSchema>;

/** Validates everything the worker needs to start. Errors name variables, never values. */
export function parseRuntimeEnv(raw: Record<string, string | undefined>): RuntimeEnv {
  const result = runtimeSchema.safeParse(raw);
  if (!result.success) {
    const keys = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))].sort();
    throw new Error(`Invalid environment configuration for: ${keys.join(', ')}`);
  }
  if (result.data.NODE_ENV === 'production') {
    throw new Error('NODE_ENV=production is blocked: local signing keys need a KMS (SEC-003).');
  }
  return result.data;
}
