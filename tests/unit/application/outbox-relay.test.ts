import { describe, expect, it } from 'vitest';
import { OutboxRelay } from '../../../src/application/outbox-relay.js';
import { FakeClock } from '../../fakes/fake-clock.js';
import { FakeMessageBroker } from '../../fakes/fake-message-broker.js';
import { InMemoryMetadataRepository } from '../../fakes/in-memory-metadata-repository.js';

describe('OutboxRelay', () => {
  it('publishes pending outbox events and marks them PUBLISHED', async () => {
    const repo = new InMemoryMetadataRepository();
    const broker = new FakeMessageBroker();
    const clock = new FakeClock('2026-12-30T12:00:00Z');
    const relay = new OutboxRelay({ repository: repo, broker, clock });

    await repo.enqueueOutboxEvent({
      id: 'out-1',
      ticketId: 'tkt-1',
      jobId: 'job-1',
      eventType: 'TicketQRGenerated',
      correlationId: 'corr-1',
      payloadJson: { eventId: 'out-1', eventType: 'TicketQRGenerated' },
      status: 'PENDING',
      publishAttempts: 0,
      nextAttemptAt: null,
      publishedAt: null,
      lastErrorMessage: null,
      createdAt: '2026-12-30T12:00:00Z',
    });

    const stats = await relay.relayBatch(10);
    expect(stats).toEqual({ published: 1, failed: 0 });
    expect(broker.publishedEvents).toHaveLength(1);
    expect(repo.outboxEvents.get('out-1')?.status).toBe('PUBLISHED');
  });

  it('schedules retry backoff when broker publish fails', async () => {
    const repo = new InMemoryMetadataRepository();
    const broker = new FakeMessageBroker();
    const clock = new FakeClock('2026-12-30T12:00:00Z');
    const relay = new OutboxRelay({ repository: repo, broker, clock });

    await repo.enqueueOutboxEvent({
      id: 'out-1',
      ticketId: 'tkt-1',
      jobId: 'job-1',
      eventType: 'TicketQRGenerated',
      correlationId: 'corr-1',
      payloadJson: { eventId: 'out-1', eventType: 'TicketQRGenerated' },
      status: 'PENDING',
      publishAttempts: 0,
      nextAttemptAt: null,
      publishedAt: null,
      lastErrorMessage: null,
      createdAt: '2026-12-30T12:00:00Z',
    });

    broker.failNextPublishError = new Error('broker unavailable');
    const stats = await relay.relayBatch(10);
    expect(stats).toEqual({ published: 0, failed: 1 });
    const record = repo.outboxEvents.get('out-1');
    expect(record?.status).toBe('PENDING');
    expect(record?.publishAttempts).toBe(1);
    expect(record?.nextAttemptAt).not.toBeNull();
  });
});
