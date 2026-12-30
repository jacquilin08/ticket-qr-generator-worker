import { describe, expect, it } from 'vitest';
import { DlqReplayService } from '../../../src/application/dlq-replay.service.js';
import { FakeClock } from '../../fakes/fake-clock.js';
import { FakeIdGenerator } from '../../fakes/fake-id-generator.js';
import { InMemoryMetadataRepository } from '../../fakes/in-memory-metadata-repository.js';

describe('DlqReplayService', () => {
  it('resets DLQ jobs to PENDING and records immutable DLQ_REPLAY audit logs', async () => {
    const repo = new InMemoryMetadataRepository();
    const ids = new FakeIdGenerator();
    const clock = new FakeClock('2026-12-30T12:00:00Z');
    const service = new DlqReplayService({ repository: repo, ids, clock });

    await repo.createJob({
      id: 'job-dlq',
      ticketId: 'tkt-1',
      idempotencyKey: 't:T1:v1:GENERATE',
      eventId: 'evt-1',
      correlationId: 'corr-1',
      schemaVersion: '1.0',
      requestType: 'GENERATE',
      requestedVersion: 1,
      status: 'DLQ',
      attemptCount: 5,
      maxAttempts: 5,
      nextRetryAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastErrorCode: 'STORAGE_UNAVAILABLE',
      lastErrorMessage: 'Object storage upload failed or timed out.',
      requestedAt: '2026-12-30T11:00:00Z',
      completedAt: null,
      createdAt: '2026-12-30T11:00:00Z',
      updatedAt: '2026-12-30T11:30:00Z',
    });

    await repo.createJob({
      id: 'job-done',
      ticketId: 'tkt-2',
      idempotencyKey: 't:T2:v1:GENERATE',
      eventId: 'evt-2',
      correlationId: 'corr-2',
      schemaVersion: '1.0',
      requestType: 'GENERATE',
      requestedVersion: 1,
      status: 'COMPLETED',
      attemptCount: 1,
      maxAttempts: 5,
      nextRetryAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      requestedAt: '2026-12-30T11:00:00Z',
      completedAt: '2026-12-30T11:00:01Z',
      createdAt: '2026-12-30T11:00:00Z',
      updatedAt: '2026-12-30T11:00:01Z',
    });

    const response = await service.replayJobs({
      jobIds: ['job-dlq', 'job-done', 'job-missing'],
      reasonCode: 'OUTAGE_RECOVERY',
      requestedBy: 'ops_user_109',
    });

    expect(response.acceptedCount).toBe(1);
    expect(response.rejected).toHaveLength(2);
    expect(repo.jobs.get('job-dlq')?.status).toBe('PENDING');
    expect(repo.jobs.get('job-dlq')?.attemptCount).toBe(0);
    expect(repo.auditLogs).toHaveLength(1);
    expect(repo.auditLogs[0]?.action).toBe('DLQ_REPLAY');
    expect(repo.auditLogs[0]?.actorType).toBe('OPERATOR');
    expect(repo.auditLogs[0]?.actorId).toBe('ops_user_109');
  });
});
