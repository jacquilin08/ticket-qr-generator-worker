import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { Pool } from 'pg';
import { RabbitMqBroker } from './adapters/broker/rabbitmq-broker.js';
import { PostgresMetadataRepository } from './adapters/db/postgres-metadata-repository.js';
import { QrCodeRenderer } from './adapters/qr/qrcode-renderer.js';
import { NodeCryptoSigner } from './adapters/signing/node-crypto-signer.js';
import { S3ObjectStorage } from './adapters/storage/s3-object-storage.js';
import { GenerateQrUseCase } from './application/generate-qr.usecase.js';
import { InvalidateQrUseCase } from './application/invalidate-qr.usecase.js';
import { MessageProcessor, type ProcessMessageResult } from './application/message-processor.js';
import { OutboxRelay } from './application/outbox-relay.js';
import { parseRuntimeEnv } from './config/runtime-env.js';
import { formatSafeErrorDetail } from './domain/redaction.js';
import { createInternalHttpServer } from './http/server.js';
import { createLogger } from './observability/logger.js';
import { createMetrics, type WorkerMetrics } from './observability/metrics.js';
import { startPollLoop } from './runtime/poll-loop.js';
import { createShutdown } from './runtime/shutdown.js';
import { loadSigningKey } from './runtime/signing-key.js';

function describeError(error: unknown): string {
  return formatSafeErrorDetail(error instanceof Error ? error.message : 'Unknown error.');
}

function recordOutcome(metrics: WorkerMetrics, result: ProcessMessageResult): void {
  if (result.outcome === 'SKIPPED') {
    metrics.jobsSkippedTotal.inc({ reason_code: result.code });
  } else if (result.outcome === 'DUPLICATE_SKIPPED') {
    metrics.jobsDuplicateSkippedTotal.inc({ layer: 'unknown' });
  } else if (result.outcome === 'RETRY_SCHEDULED') {
    metrics.retryAttemptsTotal.inc({ error_code: result.code });
  } else if (result.outcome === 'DLQ') {
    metrics.jobsDlqRoutedTotal.inc({ error_code: result.code });
  }
}

async function start(): Promise<void> {
  // Variables already set in the shell take precedence over .env.
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }
  const env = parseRuntimeEnv(process.env);
  const logger = createLogger({ serviceName: env.SERVICE_NAME, level: env.LOG_LEVEL });
  const key = loadSigningKey(env);

  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: Math.min(env.WORKER_CONCURRENCY + 2, 20),
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', (error) => logger.error({ reason: describeError(error) }, 'Database error'));
  const repository = new PostgresMetadataRepository(pool);

  const schema = await pool.query<{ found: string | null }>(
    "SELECT to_regclass('public.outbox_events') AS found",
  );
  if (!schema.rows[0]?.found) {
    throw new Error('Database schema is missing. Apply migrations/001_initial_schema.sql.');
  }
  await repository.ensureSigningKey(env.SIGNING_KEY_ID, key.fingerprint);

  const storageOptions = {
    ...(env.STORAGE_ENDPOINT ? { endpoint: env.STORAGE_ENDPOINT } : {}),
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE === 'true',
  };
  const storage = new S3ObjectStorage({
    ...storageOptions,
    accessKeyId: env.STORAGE_ACCESS_KEY_ID,
    secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
  });
  await storage.ensurePrivateBucket(env.STORAGE_BUCKET);
  const storageProbe = new S3Client({
    ...storageOptions,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  });

  let stopping = false;
  const broker = new RabbitMqBroker({
    url: env.BROKER_URL,
    jobQueue: env.JOB_QUEUE,
    dlqQueue: env.DLQ_QUEUE,
    eventsExchange: env.EVENTS_EXCHANGE,
    prefetch: env.WORKER_CONCURRENCY,
    onUnexpectedClose: () => {
      // No in-process reconnect yet: exit so that a supervisor restarts the worker.
      logger.fatal('Lost the RabbitMQ connection');
      process.exit(1);
    },
  });
  await broker.connect();

  const clock = { now: () => new Date() };
  const ids = { nextUuid: () => randomUUID() };
  const metrics = createMetrics();
  const shared = { repository, storage, ids, clock, storageBucket: env.STORAGE_BUCKET };
  const signer = new NodeCryptoSigner({
    activeKeyId: env.SIGNING_KEY_ID,
    activePrivateKeyPem: key.privatePem,
    publicKeys: new Map([[env.SIGNING_KEY_ID, key.publicPem]]),
  });
  const processor = new MessageProcessor({
    repository,
    broker,
    ids,
    clock,
    generateQr: new GenerateQrUseCase({
      ...shared,
      signer,
      renderer: new QrCodeRenderer(),
      onOrphanedAsset: (bucket, objectKey) =>
        logger.warn({ bucket, objectKey }, 'Possible orphaned asset'),
    }),
    invalidateQr: new InvalidateQrUseCase(shared),
    workerId: `${hostname().slice(0, 100)}-${process.pid}`,
    maxAttempts: env.WORKER_MAX_ATTEMPTS,
    leaseDurationMs: env.WORKER_LEASE_DURATION_MS,
  });

  const server = createInternalHttpServer({
    serviceName: env.SERVICE_NAME,
    metrics,
    isShuttingDown: () => stopping,
    readinessChecks: {
      database: async () => Boolean(await pool.query('SELECT 1')),
      broker: async () => broker.isConnected(),
      objectStorage: async () =>
        Boolean(await storageProbe.send(new HeadBucketCommand({ Bucket: env.STORAGE_BUCKET }))),
      signingKeyProvider: async () => 'UP',
    },
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.HTTP_PORT, env.HTTP_HOST, resolve);
  });

  const relay = new OutboxRelay({ repository, broker, clock });
  const relayLoop = startPollLoop(
    () => relay.relayBatch(),
    env.OUTBOX_POLL_INTERVAL_MS,
    (error) => logger.error({ reason: describeError(error) }, 'Outbox relay failed'),
  );

  const shutdown = createShutdown({
    timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    onError: (step, error) =>
      logger.error({ step, reason: describeError(error) }, 'Shutdown step failed'),
    steps: [
      ['stop-consuming', () => broker.stopConsuming()],
      ['drain-messages', () => broker.waitForIdle()],
      ['stop-relay', () => relayLoop.stop()],
      [
        'close-http',
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ],
      ['close-broker', () => broker.close()],
      ['close-database', () => pool.end()],
      [
        'close-storage',
        async () => {
          storage.destroy();
          storageProbe.destroy();
        },
      ],
    ],
  });
  const onSignal = (signal: string): void => {
    stopping = true;
    logger.info({ signal }, 'Shutting down');
    void shutdown().then((clean) => process.exit(clean ? 0 : 1));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  await broker.consume(async (messageId, rawBody) => {
    const startedAt = performance.now();
    try {
      const result = await processor.processMessage(messageId, rawBody);
      recordOutcome(metrics, result);
      logger.info({ ...result }, 'Message processed');
    } catch (error) {
      logger.error({ reason: describeError(error) }, 'Message processing failed');
      throw error;
    } finally {
      metrics.jobProcessingDurationSeconds.observe(
        { request_type: 'unknown' },
        (performance.now() - startedAt) / 1000,
      );
    }
  });

  logger.info({ httpPort: env.HTTP_PORT, queue: env.JOB_QUEUE }, 'Worker started');
}

start().catch((error: unknown) => {
  process.stderr.write(`Startup failed: ${describeError(error)}\n`);
  process.exit(1);
});
