import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QrCodeRenderer } from '../../src/adapters/qr/qrcode-renderer.js';
import { NodeCryptoSigner } from '../../src/adapters/signing/node-crypto-signer.js';
import { GenerateQrUseCase } from '../../src/application/generate-qr.usecase.js';
import { InvalidateQrUseCase } from '../../src/application/invalidate-qr.usecase.js';
import { MessageProcessor } from '../../src/application/message-processor.js';
import { FakeMessageBroker } from '../fakes/fake-message-broker.js';
import { FakeObjectStorage } from '../fakes/fake-object-storage.js';
import { PostgresMetadataRepository } from '../../src/adapters/db/postgres-metadata-repository.js';
import { isDockerAvailable } from './docker-available.js';

const hasDocker = isDockerAvailable();

describe.skipIf(!hasDocker)('PostgresMetadataRepository (Testcontainers integration)', () => {
  let container: StartedTestContainer;
  let pool: Pool;
  let repo: PostgresMetadataRepository;

  beforeAll(async () => {
    container = await new GenericContainer('postgres:16-alpine')
      .withEnvironment({
        POSTGRES_DB: 'ticket_qr_test',
        POSTGRES_USER: 'test_user',
        POSTGRES_PASSWORD: 'test_password',
      })
      .withExposedPorts(5432)
      .start();

    pool = new Pool({
      host: container.getHost(),
      port: container.getMappedPort(5432),
      database: 'ticket_qr_test',
      user: 'test_user',
      password: 'test_password',
    });

    const migrationSql = readFileSync(
      resolve(process.cwd(), 'migrations/001_initial_schema.sql'),
      'utf8',
    );
    await pool.query(migrationSql);
    repo = new PostgresMetadataRepository(pool);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it('enforces UNIQUE (idempotency_key) and supports lease claiming', async () => {
    const nowIso = '2026-12-30T12:00:00.000Z';
    const jobId = '11111111-1111-4111-8111-111111111111';
    await repo.createJob({
      id: jobId,
      ticketId: null,
      idempotencyKey: 'acme:TKT-1:v1:GENERATE',
      eventId: 'evt-1',
      correlationId: 'corr-1',
      schemaVersion: '1.0',
      requestType: 'GENERATE',
      requestedVersion: 1,
      status: 'PENDING',
      attemptCount: 0,
      maxAttempts: 5,
      nextRetryAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      requestedAt: nowIso,
      completedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await expect(
      repo.createJob({
        id: '22222222-2222-4222-8222-222222222222',
        ticketId: null,
        idempotencyKey: 'acme:TKT-1:v1:GENERATE',
        eventId: 'evt-2',
        correlationId: 'corr-2',
        schemaVersion: '1.0',
        requestType: 'GENERATE',
        requestedVersion: 1,
        status: 'PENDING',
        attemptCount: 0,
        maxAttempts: 5,
        nextRetryAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        requestedAt: nowIso,
        completedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      }),
    ).rejects.toThrow();

    const claimed = await repo.claimJobLease(jobId, 'worker-1', '2026-12-30T12:01:00.000Z', nowIso);
    expect(claimed?.leaseOwner).toBe('worker-1');
    const secondClaim = await repo.claimJobLease(
      jobId,
      'worker-2',
      '2026-12-30T12:01:00.000Z',
      nowIso,
    );
    expect(secondClaim).toBeNull();
  });

  it('stores a QR version for a named signing key and claims its outbox event once', async () => {
    const nowIso = '2026-12-30T12:00:00.000Z';
    const clock = { now: () => new Date(nowIso) };
    const ids = { nextUuid: () => randomUUID() };
    const key = generateKeyPairSync('ed25519').privateKey;
    await repo.ensureSigningKey('kid_it_1', 'fingerprint-1');
    await expect(repo.ensureSigningKey('kid_it_1', 'fingerprint-2')).rejects.toThrow();

    const generate = new GenerateQrUseCase({
      repository: repo,
      storage: new FakeObjectStorage(),
      signer: new NodeCryptoSigner({
        activeKeyId: 'kid_it_1',
        activePrivateKeyPem: String(key.export({ type: 'pkcs8', format: 'pem' })),
        publicKeys: new Map(),
      }),
      renderer: new QrCodeRenderer(),
      ids,
      clock,
      storageBucket: 'qr-test-bucket',
    });
    const processor = new MessageProcessor({
      repository: repo,
      broker: new FakeMessageBroker(),
      generateQr: generate,
      invalidateQr: new InvalidateQrUseCase({
        repository: repo,
        storage: new FakeObjectStorage(),
        ids,
        clock,
        storageBucket: 'qr-test-bucket',
      }),
      ids,
      clock,
      workerId: 'worker-it',
      maxAttempts: 3,
      leaseDurationMs: 30_000,
    });
    const result = await processor.processMessage(
      'm1',
      JSON.stringify({
        eventId: 'evt-it-1',
        eventType: 'TicketQRRequested',
        schemaVersion: '1.0',
        correlationId: 'corr-it-1',
        occurredAt: nowIso,
        tenantId: 'acme',
        payload: { requestType: 'GENERATE', externalTicketId: 'TKT-IT', ticketVersion: 1 },
      }),
    );
    expect(result.outcome).toBe('COMPLETED');
    const job = await repo.findJobByEventId('evt-it-1');
    expect(job?.status).toBe('COMPLETED');

    const until = '2026-12-30T12:01:00.000Z';
    const [first, second] = await Promise.all([
      repo.claimPendingOutboxEvents(nowIso, until, 10),
      repo.claimPendingOutboxEvents(nowIso, until, 10),
    ]);
    expect(first.length + second.length).toBe(1);

    const jobId = job?.id ?? '';
    const updated = await repo.updateJobStatus(jobId, { status: 'DLQ' });
    expect(updated.completedAt).toBe(nowIso);

    // A replayed job restarts at attempt 1; the log must still accept it.
    await repo.recordAttempt({
      id: randomUUID(),
      jobId,
      attemptNumber: 1,
      workerId: 'worker-it',
      outcome: 'SUCCESS',
      errorCode: null,
      errorDetail: null,
      isRetryable: null,
      startedAt: nowIso,
      finishedAt: nowIso,
      durationMs: 1,
    });
    expect(await repo.listAttemptsByJobId(jobId)).toHaveLength(2);
  });
});
