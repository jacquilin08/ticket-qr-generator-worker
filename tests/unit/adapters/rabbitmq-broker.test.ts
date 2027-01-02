import { describe, expect, it } from 'vitest';
import { RabbitMqBroker, retryTierMs } from '../../../src/adapters/broker/rabbitmq-broker.js';

interface Delivery {
  fields: { deliveryTag: number };
  properties: object;
  content: Buffer;
}

function fakeAmqp() {
  const acked: number[] = [];
  const sent: string[] = [];
  let deliver: (msg: Delivery) => void = () => undefined;
  const channel = {
    on: () => channel,
    prefetch: async () => undefined,
    assertQueue: async () => undefined,
    assertExchange: async () => undefined,
    consume: async (_queue: string, cb: (msg: Delivery) => void) => {
      deliver = cb;
      return { consumerTag: 'c1' };
    },
    sendToQueue: (queue: string, _b: Buffer, _o: object, done: (err: Error | null) => void) => {
      sent.push(queue);
      done(null);
      return true;
    },
    ack: (msg: Delivery) => acked.push(msg.fields.deliveryTag),
  };
  const connection = { on: () => connection, createConfirmChannel: async () => channel };
  return { connection, acked, sent, push: (msg: Delivery) => deliver(msg) };
}

describe('RabbitMqBroker retry delays', () => {
  it('rounds a delay up to the next retry tier', () => {
    expect(retryTierMs(1)).toBe(1000);
    expect(retryTierMs(5000)).toBe(8000);
    expect(retryTierMs(999_999)).toBe(60_000);
  });

  it('parks a nacked message in a TTL queue before acking the original', async () => {
    const amqp = fakeAmqp();
    const broker = new RabbitMqBroker({
      url: 'amqp://unused',
      jobQueue: 'jobs',
      dlqQueue: 'dlq',
      eventsExchange: 'events',
      connect: async () => amqp.connection as never,
    });
    await broker.connect();
    await broker.consume(async (id) => broker.nack(id, 2000));
    amqp.push({ fields: { deliveryTag: 7 }, properties: {}, content: Buffer.from('x') });
    await broker.waitForIdle();
    expect(amqp.sent).toEqual(['jobs.retry.2000']);
    expect(amqp.acked).toEqual([7]);
  });
});
