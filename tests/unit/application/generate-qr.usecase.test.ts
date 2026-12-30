import { describe, expect, it } from 'vitest';
import { GenerateQrUseCase } from '../../../src/application/generate-qr.usecase.js';
import type { TicketQRRequestedEvent } from '../../../src/contracts/inbound.js';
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
  const signer = new FakePayloadSigner('kid_primary');
  const renderer = new FakeQrRenderer();

  const useCase = new GenerateQrUseCase({
    repository: repo,
    storage,
    signer,
    renderer,
    ids,
    clock,
    storageBucket: 'acme-qr-prod',
  });

  return { clock, ids, repo, storage, signer, renderer, useCase };
}

async function seedJob(repo: InMemoryMetadataRepository, id: string, key: string, version: number) {
  return repo.createJob({
    id,
    ticketId: null,
    idempotencyKey: key,
    eventId: `evt_${id}`,
    correlationId: `corr_${id}`,
    schemaVersion: '1.0',
    requestType: version === 1 ? 'GENERATE' : 'REGENERATE',
    requestedVersion: version,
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
}

describe('GenerateQrUseCase', () => {
  it('generates v1 and atomically supersedes v1 when regenerating v2', async () => {
    const s = setup();
    const job1 = await seedJob(s.repo, 'job-1', 't:T1:v1:GENERATE', 1);
    const ev1: TicketQRRequestedEvent = {
      eventId: 'evt_job-1',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_job-1',
      occurredAt: '2026-12-30T12:00:00Z',
      producer: 'order-service',
      tenantId: 't',
      payload: {
        requestType: 'GENERATE',
        externalTicketId: 'T1',
        ticketVersion: 1,
        expiresAt: '2027-01-15T23:59:59Z',
      },
    };

    const res1 = await s.useCase.execute(job1, ev1);
    expect(res1.status).toBe('COMPLETED');
    expect(s.storage.objects.size).toBe(2);

    const job2 = await seedJob(s.repo, 'job-2', 't:T1:v2:REGENERATE', 2);
    const ev2: TicketQRRequestedEvent = {
      ...ev1,
      eventId: 'evt_job-2',
      payload: {
        requestType: 'REGENERATE',
        externalTicketId: 'T1',
        ticketVersion: 2,
        reasonCode: 'SUSPECTED_LEAK',
        actorId: 'agent_1',
      },
    };

    const res2 = await s.useCase.execute(job2, ev2);
    expect(res2.status).toBe('COMPLETED');
    const versions = Array.from(s.repo.qrVersions.values());
    expect(versions).toHaveLength(2);
    expect(versions.find((v) => v.ticketVersion === 1)?.status).toBe('SUPERSEDED');
    expect(versions.find((v) => v.ticketVersion === 2)?.status).toBe('ACTIVE');
    // v1 GENERATE audit + v1 SUPERSEDE audit + v2 REGENERATE audit = 3
    expect(s.repo.auditLogs).toHaveLength(3);
  });

  it('skips stale REGENERATE event when requested version is older than current_version', async () => {
    const s = setup();
    const job1 = await seedJob(s.repo, 'job-1', 't:T1:v3:GENERATE', 3);
    await s.useCase.execute(job1, {
      eventId: 'evt_1',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_1',
      occurredAt: '2026-12-30T12:00:00Z',
      tenantId: 't',
      payload: {
        requestType: 'GENERATE',
        externalTicketId: 'T1',
        ticketVersion: 3,
      },
    });

    const job2 = await seedJob(s.repo, 'job-2', 't:T1:v2:REGENERATE', 2);
    const res = await s.useCase.execute(job2, {
      eventId: 'evt_2',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_2',
      occurredAt: '2026-12-30T12:00:00Z',
      tenantId: 't',
      payload: {
        requestType: 'REGENERATE',
        externalTicketId: 'T1',
        ticketVersion: 2,
        reasonCode: 'LATE_EVENT',
      },
    });

    expect(res).toEqual({ status: 'SKIPPED', code: 'STALE_EVENT_IGNORED' });
  });

  it('skips GENERATE when ticket is already cancelled/refunded', async () => {
    const s = setup();
    s.repo.tickets.set('tkt-1', {
      id: 'tkt-1',
      tenantId: 't',
      eventRef: null,
      externalTicketId: 'T1',
      orderRef: null,
      currentVersion: 1,
      lifecycleStatus: 'REFUNDED',
      expiresAt: null,
      rowVersion: 1,
      createdAt: '2026-12-30T11:00:00Z',
      updatedAt: '2026-12-30T11:00:00Z',
    });

    const job = await seedJob(s.repo, 'job-1', 't:T1:v2:REGENERATE', 2);
    const res = await s.useCase.execute(job, {
      eventId: 'evt_1',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_1',
      occurredAt: '2026-12-30T12:00:00Z',
      tenantId: 't',
      payload: {
        requestType: 'REGENERATE',
        externalTicketId: 'T1',
        ticketVersion: 2,
        reasonCode: 'REISSUE',
      },
    });

    expect(res).toEqual({ status: 'SKIPPED', code: 'TICKET_INELIGIBLE' });
  });
});
