import { describe, expect, it } from 'vitest';
import { GenerateQrUseCase } from '../../../src/application/generate-qr.usecase.js';
import { InvalidateQrUseCase } from '../../../src/application/invalidate-qr.usecase.js';
import { MessageProcessor } from '../../../src/application/message-processor.js';
import { OutboxRelay } from '../../../src/application/outbox-relay.js';
import { FakeClock } from '../../fakes/fake-clock.js';
import { FakeIdGenerator } from '../../fakes/fake-id-generator.js';
import { FakeMessageBroker } from '../../fakes/fake-message-broker.js';
import { FakeObjectStorage } from '../../fakes/fake-object-storage.js';
import { FakePayloadSigner } from '../../fakes/fake-payload-signer.js';
import { FakeQrRenderer } from '../../fakes/fake-qr-renderer.js';
import { InMemoryMetadataRepository } from '../../fakes/in-memory-metadata-repository.js';

const message = JSON.stringify({
  eventId: 'evt_1',
  eventType: 'TicketQRRequested',
  schemaVersion: '1.0',
  correlationId: 'corr_1',
  occurredAt: '2026-12-30T11:59:00Z',
  tenantId: 'tenant_acme',
  payload: { requestType: 'GENERATE', externalTicketId: 'TKT-1', ticketVersion: 1 },
});

function harness() {
  const clock = new FakeClock('2026-12-30T12:00:00Z');
  const ids = new FakeIdGenerator();
  const repository = new InMemoryMetadataRepository();
  const broker = new FakeMessageBroker();
  const storage = new FakeObjectStorage();
  const deleted: string[] = [];
  const originalDelete = storage.deleteAsset.bind(storage);
  storage.deleteAsset = async (bucket, key) => {
    deleted.push(key);
    await originalDelete(bucket, key);
  };
  const shared = { repository, storage, ids, clock, storageBucket: 'b' };
  const generateQr = new GenerateQrUseCase({
    ...shared,
    signer: new FakePayloadSigner('kid_test_1'),
    renderer: new FakeQrRenderer(),
  });
  const processor = new MessageProcessor({
    repository,
    broker,
    generateQr,
    invalidateQr: new InvalidateQrUseCase(shared),
    ids,
    clock,
    workerId: 'w1',
    maxAttempts: 3,
    leaseDurationMs: 30_000,
  });
  return { clock, repository, broker, storage, deleted, processor };
}

describe('reliability', () => {
  it('deletes uploaded assets when the database commit fails', async () => {
    const h = harness();
    h.repository.commitGeneratedQr = async () => {
      throw new Error('db down');
    };
    const result = await h.processor.processMessage('m1', message);
    expect(result.outcome).toBe('RETRY_SCHEDULED');
    expect(h.deleted).toHaveLength(2);
  });

  it('keeps uploaded assets when they cannot be confirmed as unreferenced', async () => {
    const h = harness();
    h.repository.commitGeneratedQr = async () => {
      throw new Error('db down');
    };
    h.repository.isStorageKeyReferenced = async () => {
      throw new Error('db down');
    };
    await h.processor.processMessage('m1', message);
    expect(h.deleted).toHaveLength(0);
  });

  it('does not mark a committed job failed when attempt logging fails', async () => {
    const h = harness();
    h.repository.recordAttempt = async () => {
      throw new Error('log insert failed');
    };
    await expect(h.processor.processMessage('m1', message)).rejects.toThrow('log insert failed');
    const job = await h.repository.findJobByEventId('evt_1');
    expect(job?.status).toBe('COMPLETED');
  });

  it('lets only one of two concurrent relays publish an outbox event', async () => {
    const h = harness();
    await h.processor.processMessage('m1', message);
    const deps = { repository: h.repository, broker: h.broker, clock: h.clock };
    await Promise.all([new OutboxRelay(deps).relayBatch(), new OutboxRelay(deps).relayBatch()]);
    expect(h.broker.publishedEvents).toHaveLength(1);
  });
});
