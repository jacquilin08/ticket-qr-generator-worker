import amqplib, {
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
  type Options,
} from 'amqplib';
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
  /** Called when the connection or channel closes without `close()` being called. */
  readonly onUnexpectedClose?: () => void;
  /** Connection factory, replaceable in tests. */
  readonly connect?: (url: string) => Promise<ChannelModel>;
}

/** One queue per tier: a queue-wide TTL avoids long delays blocking short ones. */
const RETRY_TIERS_MS = [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000] as const;

export function retryTierMs(delayMs: number): number {
  return RETRY_TIERS_MS.find((tier) => tier >= delayMs) ?? 60_000;
}

const REDELIVERY_DELAY_MS = 5000;

/**
 * Provisional RabbitMQ adapter using `amqplib`.
 * Pending client confirmation of OQ-003 and OQ-011.
 */
export class RabbitMqBroker implements MessageBroker {
  private connection: ChannelModel | null = null;
  private channel: ConfirmChannel | null = null;
  private consumerTag: string | null = null;
  private closing = false;
  private readonly inFlightMessages = new Map<string, ConsumeMessage>();
  private readonly handlers = new Set<Promise<void>>();

  constructor(private readonly options: RabbitMqBrokerOptions) {}

  async connect(): Promise<void> {
    const open = this.options.connect ?? ((url: string) => amqplib.connect(url));
    const conn = await open(this.options.url);
    // Without an 'error' listener a broker failure would crash the process unreported.
    conn.on('error', () => undefined);
    conn.on('close', () => this.handleClose());
    const ch = await conn.createConfirmChannel();
    ch.on('error', () => undefined);
    ch.on('close', () => this.handleClose());
    await ch.prefetch(this.options.prefetch ?? 10);
    await ch.assertQueue(this.options.jobQueue, { durable: true });
    await ch.assertQueue(this.options.dlqQueue, { durable: true });
    await ch.assertExchange(this.options.eventsExchange, 'topic', { durable: true });
    for (const tier of RETRY_TIERS_MS) {
      await ch.assertQueue(this.retryQueue(tier), {
        durable: true,
        messageTtl: tier,
        deadLetterExchange: '',
        deadLetterRoutingKey: this.options.jobQueue,
      });
    }

    this.connection = conn;
    this.channel = ch;
  }

  isConnected(): boolean {
    return this.channel !== null;
  }

  async consume(handler: (messageId: string, rawBody: string) => Promise<void>): Promise<void> {
    const ch = this.requireChannel();
    const reply = await ch.consume(this.options.jobQueue, (msg) => {
      if (!msg) {
        return;
      }
      // The delivery tag is unique per channel; a producer's messageId need not be.
      const messageId = String(msg.fields.deliveryTag);
      this.inFlightMessages.set(messageId, msg);
      const task: Promise<void> = handler(messageId, msg.content.toString('utf8'))
        .catch(() => this.nack(messageId, REDELIVERY_DELAY_MS))
        // A failure here means the channel is gone, so RabbitMQ redelivers the message.
        .catch(() => undefined)
        .finally(() => {
          this.inFlightMessages.delete(messageId);
          this.handlers.delete(task);
        });
      this.handlers.add(task);
    });
    this.consumerTag = reply.consumerTag;
  }

  async stopConsuming(): Promise<void> {
    if (this.channel && this.consumerTag) {
      await this.channel.cancel(this.consumerTag);
      this.consumerTag = null;
    }
  }

  async waitForIdle(): Promise<void> {
    await Promise.all([...this.handlers]);
  }

  async publishEvent(event: PublishedEventEnvelope): Promise<void> {
    await this.send(
      this.options.eventsExchange,
      event.eventType,
      Buffer.from(JSON.stringify(event.payload), 'utf8'),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: event.eventId,
        correlationId: event.correlationId,
        type: event.eventType,
      },
    );
  }

  async sendToDlq(rawMessage: string, headers: DlqMessageHeaders): Promise<void> {
    await this.send('', this.options.dlqQueue, Buffer.from(rawMessage, 'utf8'), {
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

  /** Redelivers after at least `delayMs` (capped at 60 s) by way of a TTL queue. */
  async nack(messageId: string, delayMs: number): Promise<void> {
    const msg = this.inFlightMessages.get(messageId);
    if (!msg || !this.channel) {
      return;
    }
    await this.send('', this.retryQueue(retryTierMs(delayMs)), msg.content, {
      persistent: true,
      contentType: 'application/json',
    });
    await this.ack(messageId);
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.channel?.close();
    await this.connection?.close();
    this.channel = null;
    this.connection = null;
    this.inFlightMessages.clear();
  }

  private retryQueue(tier: number): string {
    return `${this.options.jobQueue}.retry.${tier}`;
  }

  /** Publishes and waits for the broker to confirm it accepted the message. */
  private send(
    exchange: string,
    routingKey: string,
    body: Buffer,
    options: Options.Publish,
  ): Promise<void> {
    const ch = this.requireChannel();
    return new Promise((resolve, reject) => {
      const done = (error: unknown): void => (error ? reject(error) : resolve());
      if (exchange === '') {
        ch.sendToQueue(routingKey, body, options, done);
      } else {
        ch.publish(exchange, routingKey, body, options, done);
      }
    });
  }

  private handleClose(): void {
    const wasOpen = this.channel !== null;
    this.channel = null;
    if (wasOpen && !this.closing) {
      this.options.onUnexpectedClose?.();
    }
  }

  private requireChannel(): ConfirmChannel {
    if (!this.channel) {
      throw new Error('RabbitMqBroker channel is not connected.');
    }
    return this.channel;
  }
}
