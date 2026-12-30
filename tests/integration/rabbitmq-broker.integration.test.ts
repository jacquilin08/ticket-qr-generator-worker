import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RabbitMqBroker } from '../../src/adapters/broker/rabbitmq-broker.js';
import { isDockerAvailable } from './docker-available.js';

const hasDocker = isDockerAvailable();

describe.skipIf(!hasDocker)('RabbitMqBroker (Testcontainers integration)', () => {
  let container: StartedTestContainer;
  let broker: RabbitMqBroker;

  beforeAll(async () => {
    container = await new GenericContainer('rabbitmq:3.13-alpine').withExposedPorts(5672).start();

    const url = `amqp://${container.getHost()}:${container.getMappedPort(5672)}`;
    broker = new RabbitMqBroker({
      url,
      jobQueue: 'qr.jobs.test',
      dlqQueue: 'qr.jobs.dlq.test',
      eventsExchange: 'qr.events.test',
    });
    await broker.connect();
  }, 60_000);

  afterAll(async () => {
    await broker?.close();
    await container?.stop();
  });

  it('publishes outbound events and routes failed messages to DLQ', async () => {
    await expect(
      broker.publishEvent({
        eventId: 'evt-1',
        eventType: 'TicketQRGenerated',
        correlationId: 'corr-1',
        payload: { ok: true },
      }),
    ).resolves.toBeUndefined();

    await expect(
      broker.sendToDlq('{"bad":true}', {
        'x-error-code': 'SCHEMA_VALIDATION_FAILED',
        'x-correlation-id': 'corr-1',
        'x-received-at': '2026-12-30T12:00:00Z',
        'x-dlq-reason': 'Invalid schema',
      }),
    ).resolves.toBeUndefined();
  });
});
