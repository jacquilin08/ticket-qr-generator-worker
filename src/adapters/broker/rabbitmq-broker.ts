import amqplib, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import type {
  DlqMessageHeaders,
  MessageBroker,
  PublishedEventEnvelope,
} from '../../ports/message-broker.js';

export interface RabbitMqBrokerOptions {
  readonly url: string;
  readonly jobQueue: string;
  readonly dlqQueue: string;
  readonly eventsExchange: string;
  readonly prefetch?: number;
}

/**
 * Provisional RabbitMQ adapter using `amqplib`.
 * Pending client confirmation of OQ-003 and OQ-011.
 */
export class RabbitMqBroker implements MessageBroker {
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private readonly inFlightMessages = new Map<string, ConsumeMessage>();

  constructor(private readonly options: RabbitMqBrokerOptions) {}

  async connect(): Promise<void> {
    const conn = await amqplib.connect(this.options.url);
    const ch = await conn.createChannel();
    await ch.prefetch(this.options.prefetch ?? 10);
    await ch.assertQueue(this.options.jobQueue, { durable: true });
    await ch.assertQueue(this.options.dlqQueue, { durable: true });
    await ch.assertExchange(this.options.eventsExchange, 'topic', { durable: true });

    this.connection = conn;
    this.channel = ch;
  }

  async consume(handler: (messageId: string, rawBody: string) => Promise<void>): Promise<void> {
    const ch = this.requireChannel();
    await ch.consume(this.options.jobQueue, (msg) => {
      if (!msg) {
        return;
      }
      const messageId = msg.properties.messageId ?? msg.fields.deliveryTag.toString();
      this.inFlightMessages.set(messageId, msg);
      const rawBody = msg.content.toString('utf8');
      void handler(messageId, rawBody).finally(() => {
        this.inFlightMessages.delete(messageId);
      });
    });
  }

  async publishEvent(event: PublishedEventEnvelope): Promise<void> {
    const ch = this.requireChannel();
    const body = Buffer.from(JSON.stringify(event.payload), 'utf8');
    ch.publish(this.options.eventsExchange, event.eventType, body, {
      persistent: true,
      contentType: 'application/json',
      messageId: event.eventId,
      correlationId: event.correlationId,
      type: event.eventType,
    });
  }

  async sendToDlq(rawMessage: string, headers: DlqMessageHeaders): Promise<void> {
    const ch = this.requireChannel();
    const body = Buffer.from(rawMessage, 'utf8');
    ch.sendToQueue(this.options.dlqQueue, body, {
      persistent: true,
      contentType: 'application/json',
      headers: { ...headers },
    });
  }

  async ack(messageId: string): Promise<void> {
    const msg = this.inFlightMessages.get(messageId);
    if (msg && this.channel) {
      this.channel.ack(msg);
      this.inFlightMessages.delete(messageId);
    }
  }

  async nack(messageId: string, _delayMs: number): Promise<void> {
    const msg = this.inFlightMessages.get(messageId);
    if (msg && this.channel) {
      this.channel.nack(msg, false, true);
      this.inFlightMessages.delete(messageId);
    }
  }

  async close(): Promise<void> {
    await this.channel?.close();
    await this.connection?.close();
    this.channel = null;
    this.connection = null;
    this.inFlightMessages.clear();
  }

  private requireChannel(): Channel {
    if (!this.channel) {
      throw new Error('RabbitMqBroker channel is not connected.');
    }
    return this.channel;
  }
}
