import { describe, expect, it } from 'vitest';
import { GenerateQrUseCase } from '../../../src/application/generate-qr.usecase.js';
import { InvalidateQrUseCase } from '../../../src/application/invalidate-qr.usecase.js';
import { MessageProcessor } from '../../../src/application/message-processor.js';
import { FakeClock } from '../../fakes/fake-clock.js';
import { FakeIdGenerator } from '../../fakes/fake-id-generator.js';
import { FakeMessageBroker } from '../../fakes/fake-message-broker.js';
import { FakeObjectStorage } from '../../fakes/fake-object-storage.js';
import { FakePayloadSigner } from '../../fakes/fake-payload-signer.js';
import { FakeQrRenderer } from '../../fakes/fake-qr-renderer.js';
import { InMemoryMetadataRepository } from '../../fakes/in-memory-metadata-repository.js';

function createHarness(maxAttempts = 3) {
  const clock = new FakeClock('2026-12-30T12:00:00Z');
  const ids = new FakeIdGenerator();
  const repo = new InMemoryMetadataRepository();
  const broker = new FakeMessageBroker();
  const storage = new FakeObjectStorage();
  const signer = new FakePayloadSigner('kid_test_1');
  const renderer = new FakeQrRenderer();

  const generateQr = new GenerateQrUseCase({
    repository: repo,
    storage,
    signer,
    renderer,
    ids,
    clock,
    storageBucket: 'test-bucket',
  });
  const invalidateQr = new InvalidateQrUseCase({
    repository: repo,
    storage,
    ids,
    clock,
    storageBucket: 'test-bucket',
  });
  const processor = new MessageProcessor({
    repository: repo,
    broker,
    generateQr,
    invalidateQr,
    ids,
    clock,
    workerId: 'worker-1',
    maxAttempts,
    leaseDurationMs: 30_000,
  });

  return { clock, ids, repo, broker, storage, signer, renderer, processor };
}

function makeGenerateRaw(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    eventId: 'evt_100',
    eventType: 'TicketQRRequested',
    schemaVersion: '1.0',
    correlationId: 'corr_100',
    occurredAt: '2026-12-30T11:59:00Z',
    producer: 'order-service',
    tenantId: 'tenant_acme',
    payload: {
      requestType: 'GENERATE',
      externalTicketId: 'TKT-100',
      ticketVersion: 1,
      expiresAt: '2027-01-15T23:59:59Z',
      ...overrides,
    },
  });
}

describe('MessageProcessor', () => {
  it('processes valid GENERATE end-to-end and queues TicketQRGenerated outbox event', async () => {
    const h = createHarness();
    const result = await h.processor.processMessage('msg-1', makeGenerateRaw());

    expect(result.outcome).toBe('COMPLETED');
    expect(h.broker.ackedMessageIds).toEqual(['msg-1']);
    expect(h.repo.tickets.size).toBe(1);
    expect(h.repo.qrVersions.size).toBe(1);
    expect(h.repo.qrAssets.size).toBe(2);
    expect(h.repo.auditLogs).toHaveLength(1);
    expect(h.repo.outboxEvents.size).toBe(1);
    const outbox = Array.from(h.repo.outboxEvents.values())[0];
    expect(outbox?.eventType).toBe('TicketQRGenerated');
  });

  it('skips exact duplicate eventId (Layer 1) without creating extra jobs or audits', async () => {
    const h = createHarness();
    await h.processor.processMessage('msg-1', makeGenerateRaw());
    const result = await h.processor.processMessage('msg-2', makeGenerateRaw());

    expect(result.outcome).toBe('DUPLICATE_SKIPPED');
    expect(h.repo.jobs.size).toBe(1);
    expect(h.repo.auditLogs).toHaveLength(1);
    expect(h.broker.ackedMessageIds).toEqual(['msg-1', 'msg-2']);
  });

  it('skips distinct eventId with duplicate idempotency_key (Layer 2)', async () => {
    const h = createHarness();
    await h.processor.processMessage('msg-1', makeGenerateRaw());
    const dupPayload = JSON.stringify({
      ...JSON.parse(makeGenerateRaw()),
      eventId: 'evt_101',
    });
    const result = await h.processor.processMessage('msg-2', dupPayload);

    expect(result.outcome).toBe('DUPLICATE_SKIPPED');
    expect(h.repo.jobs.size).toBe(1);
    expect(h.repo.qrVersions.size).toBe(1);
  });

  it('quarantines reused eventId pointing to a different command to DLQ', async () => {
    const h = createHarness();
    await h.processor.processMessage('msg-1', makeGenerateRaw());
    const reused = makeGenerateRaw({ externalTicketId: 'TKT-OTHER' });
    const result = await h.processor.processMessage('msg-2', reused);

    expect(result.outcome).toBe('DLQ');
    expect(h.broker.dlqMessages).toHaveLength(1);
    expect(h.broker.dlqMessages[0]?.headers['x-error-code']).toBe('SCHEMA_VALIDATION_FAILED');
  });

  it('routes unparseable Case A message directly to DLQ without DB row or failure event', async () => {
    const h = createHarness();
    const result = await h.processor.processMessage('msg-bad', '{not-valid-json');

    expect(result.outcome).toBe('DLQ');
    expect(h.repo.jobs.size).toBe(0);
    expect(h.repo.outboxEvents.size).toBe(0);
    expect(h.broker.dlqMessages).toHaveLength(1);
    expect(h.broker.dlqMessages[0]?.headers['x-error-code']).toBe('INVALID_MESSAGE_FORMAT');
    expect(h.broker.ackedMessageIds).toEqual(['msg-bad']);
  });

  it('persists DLQ job and emits TicketQRGenerationFailed for Case C invalid payload', async () => {
    const h = createHarness();
    const bad = makeGenerateRaw({ ticketVersion: 0 });
    const result = await h.processor.processMessage('msg-bad', bad);

    expect(result.outcome).toBe('DLQ');
    expect(h.repo.jobs.size).toBe(1);
    expect(h.broker.dlqMessages).toHaveLength(1);
    const outbox = Array.from(h.repo.outboxEvents.values())[0];
    expect(outbox?.eventType).toBe('TicketQRGenerationFailed');
    const eventPayload = outbox?.payloadJson['payload'] as Record<string, unknown>;
    expect(eventPayload['offendingFields']).toEqual(['payload.ticketVersion']);
  });

  it('handles TICKET_EXPIRED as non-error SKIPPED (no DLQ, no failure event)', async () => {
    const h = createHarness();
    const expired = makeGenerateRaw({ expiresAt: '2026-01-01T00:00:00Z' });
    const result = await h.processor.processMessage('msg-exp', expired);

    expect(result.outcome).toBe('SKIPPED');
    expect(result.code).toBe('TICKET_EXPIRED');
    expect(h.broker.dlqMessages).toHaveLength(0);
    expect(h.repo.outboxEvents.size).toBe(0);
    expect(h.broker.ackedMessageIds).toEqual(['msg-exp']);
  });

  it('retries transient storage failure with backoff and moves to DLQ after maxAttempts', async () => {
    const h = createHarness(2);
    h.storage.failNextUploadError = new Error('timeout');

    const first = await h.processor.processMessage('msg-1', makeGenerateRaw());
    expect(first.outcome).toBe('RETRY_SCHEDULED');
    expect(h.broker.nackedMessages).toHaveLength(1);
    expect(h.broker.dlqMessages).toHaveLength(0);

    // Exhaust retry on attempt 2
    h.storage.failNextUploadError = new Error('timeout again');
    const second = await h.processor.processMessage('msg-2', makeGenerateRaw());
    expect(second.outcome).toBe('DLQ');
    expect(h.broker.dlqMessages).toHaveLength(1);
    const outbox = Array.from(h.repo.outboxEvents.values())[0];
    expect(outbox?.eventType).toBe('TicketQRGenerationFailed');
    const eventPayload = outbox?.payloadJson['payload'] as Record<string, unknown>;
    expect(eventPayload['errorCode']).toBe('STORAGE_UNAVAILABLE');
    expect(h.repo.attempts).toHaveLength(2);
  });

  it('handles concurrent regeneration with same ticketVersion by skipping losing duplicate', async () => {
    const h = createHarness();
    await h.processor.processMessage('msg-1', makeGenerateRaw());

    const regenV2a = JSON.stringify({
      eventId: 'evt_200',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_200',
      occurredAt: '2026-12-30T12:01:00Z',
      producer: 'support-service',
      tenantId: 'tenant_acme',
      payload: {
        requestType: 'REGENERATE',
        externalTicketId: 'TKT-100',
        ticketVersion: 2,
        reasonCode: 'SUSPECTED_LEAK',
      },
    });
    const regenV2b = JSON.stringify({
      ...JSON.parse(regenV2a),
      eventId: 'evt_201',
      payload: {
        ...JSON.parse(regenV2a).payload,
        reasonCode: 'TICKET_TRANSFER',
      },
    });

    const first = await h.processor.processMessage('msg-2a', regenV2a);
    const second = await h.processor.processMessage('msg-2b', regenV2b);

    expect(first.outcome).toBe('COMPLETED');
    expect(second.outcome).toBe('DUPLICATE_SKIPPED');
    const active = Array.from(h.repo.qrVersions.values()).filter((q) => q.status === 'ACTIVE');
    expect(active).toHaveLength(1);
    expect(active[0]?.ticketVersion).toBe(2);
  });

  it('defers when lease is active and reclaims when lease expires', async () => {
    const h = createHarness();
    await h.repo.createJob({
      id: 'job-existing',
      ticketId: null,
      idempotencyKey: 'tenant_acme:TKT-100:v1:GENERATE',
      eventId: 'evt_100',
      correlationId: 'corr_100',
      schemaVersion: '1.0',
      requestType: 'GENERATE',
      requestedVersion: 1,
      status: 'PROCESSING',
      attemptCount: 1,
      maxAttempts: 3,
      nextRetryAt: null,
      leaseOwner: 'other-worker',
      leaseExpiresAt: '2026-12-30T12:00:30Z',
      lastErrorCode: null,
      lastErrorMessage: null,
      requestedAt: '2026-12-30T12:00:00Z',
      completedAt: null,
      createdAt: '2026-12-30T12:00:00Z',
      updatedAt: '2026-12-30T12:00:00Z',
    });

    const deferred = await h.processor.processMessage('msg-1', makeGenerateRaw());
    expect(deferred.outcome).toBe('DEFERRED');

    // Advance past lease expiry
    h.clock.advanceMs(31_000);
    const reclaimed = await h.processor.processMessage('msg-2', makeGenerateRaw());
    expect(reclaimed.outcome).toBe('COMPLETED');
  });
});
