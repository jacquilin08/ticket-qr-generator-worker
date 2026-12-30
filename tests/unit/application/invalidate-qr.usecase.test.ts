import { describe, expect, it } from 'vitest';
import { GenerateQrUseCase } from '../../../src/application/generate-qr.usecase.js';
import { InvalidateQrUseCase } from '../../../src/application/invalidate-qr.usecase.js';
import { FakeClock } from '../../fakes/fake-clock.js';
import { FakeIdGenerator } from '../../fakes/fake-id-generator.js';
import { FakeObjectStorage } from '../../fakes/fake-object-storage.js';
import { FakePayloadSigner } from '../../fakes/fake-payload-signer.js';
import { FakeQrRenderer } from '../../fakes/fake-qr-renderer.js';
import { InMemoryMetadataRepository } from '../../fakes/in-memory-metadata-repository.js';

function setup() {
  const clock = new FakeClock('2026-12-30T12:00:00Z');
  const ids = new FakeIdGenerator();
  const repo = new InMemoryMetadataRepository();
  const storage = new FakeObjectStorage();
  const signer = new FakePayloadSigner('kid_test');
  const renderer = new FakeQrRenderer();

  const generate = new GenerateQrUseCase({
    repository: repo,
    storage,
    signer,
    renderer,
    ids,
    clock,
    storageBucket: 'bucket-1',
  });
  const invalidate = new InvalidateQrUseCase({
    repository: repo,
    storage,
    ids,
    clock,
    storageBucket: 'bucket-1',
  });

  return { clock, ids, repo, storage, generate, invalidate };
}

describe('InvalidateQrUseCase', () => {
  it('invalidates active QR and deletes assets when deleteAssets=true', async () => {
    const s = setup();
    const genJob = await s.repo.createJob({
      id: 'job-gen',
      ticketId: null,
      idempotencyKey: 't:T1:v1:GENERATE',
      eventId: 'evt_gen',
      correlationId: 'corr_gen',
      schemaVersion: '1.0',
      requestType: 'GENERATE',
      requestedVersion: 1,
      status: 'PROCESSING',
      attemptCount: 1,
      maxAttempts: 5,
      nextRetryAt: null,
      leaseOwner: 'w-1',
      leaseExpiresAt: '2026-12-30T12:01:00Z',
      lastErrorCode: null,
      lastErrorMessage: null,
      requestedAt: '2026-12-30T12:00:00Z',
      completedAt: null,
      createdAt: '2026-12-30T12:00:00Z',
      updatedAt: '2026-12-30T12:00:00Z',
    });

    await s.generate.execute(genJob, {
      eventId: 'evt_gen',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_gen',
      occurredAt: '2026-12-30T12:00:00Z',
      tenantId: 't',
      payload: { requestType: 'GENERATE', externalTicketId: 'T1', ticketVersion: 1 },
    });

    const invJob = await s.repo.createJob({
      id: 'job-inv',
      ticketId: null,
      idempotencyKey: 't:T1:v2:INVALIDATE',
      eventId: 'evt_inv',
      correlationId: 'corr_inv',
      schemaVersion: '1.0',
      requestType: 'INVALIDATE',
      requestedVersion: 2,
      status: 'PROCESSING',
      attemptCount: 1,
      maxAttempts: 5,
      nextRetryAt: null,
      leaseOwner: 'w-1',
      leaseExpiresAt: '2026-12-30T12:01:00Z',
      lastErrorCode: null,
      lastErrorMessage: null,
      requestedAt: '2026-12-30T12:00:00Z',
      completedAt: null,
      createdAt: '2026-12-30T12:00:00Z',
      updatedAt: '2026-12-30T12:00:00Z',
    });

    const res = await s.invalidate.execute(invJob, {
      eventId: 'evt_inv',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_inv',
      occurredAt: '2026-12-30T12:00:00Z',
      tenantId: 't',
      payload: {
        requestType: 'INVALIDATE',
        externalTicketId: 'T1',
        ticketVersion: 2,
        targetLifecycleStatus: 'REFUNDED',
        reasonCode: 'CUSTOMER_REFUND',
        deleteAssets: true,
        actorId: 'refund_workflow',
      },
    });

    expect(res).toEqual({ status: 'COMPLETED', invalidatedQrVersion: 1 });
    expect(s.storage.objects.size).toBe(0);
    expect(s.storage.deletedKeys).toHaveLength(2);
    expect(s.repo.auditLogs.some((a) => a.action === 'INVALIDATE')).toBe(true);
    expect(s.repo.auditLogs.some((a) => a.action === 'ASSET_DELETED')).toBe(true);
  });

  it('creates tombstone ticket when INVALIDATE arrives before GENERATE (GAP-02)', async () => {
    const s = setup();
    const invJob = await s.repo.createJob({
      id: 'job-inv-early',
      ticketId: null,
      idempotencyKey: 't:T9:v3:INVALIDATE',
      eventId: 'evt_inv_early',
      correlationId: 'corr_inv_early',
      schemaVersion: '1.0',
      requestType: 'INVALIDATE',
      requestedVersion: 3,
      status: 'PROCESSING',
      attemptCount: 1,
      maxAttempts: 5,
      nextRetryAt: null,
      leaseOwner: 'w-1',
      leaseExpiresAt: '2026-12-30T12:01:00Z',
      lastErrorCode: null,
      lastErrorMessage: null,
      requestedAt: '2026-12-30T12:00:00Z',
      completedAt: null,
      createdAt: '2026-12-30T12:00:00Z',
      updatedAt: '2026-12-30T12:00:00Z',
    });

    const res = await s.invalidate.execute(invJob, {
      eventId: 'evt_inv_early',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_inv_early',
      occurredAt: '2026-12-30T12:00:00Z',
      tenantId: 't',
      payload: {
        requestType: 'INVALIDATE',
        externalTicketId: 'T9',
        ticketVersion: 3,
        targetLifecycleStatus: 'CANCELLED',
        reasonCode: 'EARLY_CANCEL',
      },
    });

    expect(res).toEqual({ status: 'COMPLETED', invalidatedQrVersion: null });
    const ticket = await s.repo.findTicket('t', 'T9');
    expect(ticket?.lifecycleStatus).toBe('CANCELLED');
    expect(ticket?.currentVersion).toBe(3);
  });
});
