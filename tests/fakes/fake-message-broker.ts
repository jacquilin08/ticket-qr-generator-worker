import type {
  DlqMessageHeaders,
  MessageBroker,
  PublishedEventEnvelope,
} from '../../src/ports/message-broker.js';

export class FakeMessageBroker implements MessageBroker {
  readonly publishedEvents: PublishedEventEnvelope[] = [];
  readonly dlqMessages: { rawMessage: string; headers: DlqMessageHeaders }[] = [];
  readonly ackedMessageIds: string[] = [];
  readonly nackedMessages: { messageId: string; delayMs: number }[] = [];

  failNextPublishError: Error | null = null;

  async publishEvent(event: PublishedEventEnvelope): Promise<void> {
    if (this.failNextPublishError) {
      const err = this.failNextPublishError;
      this.failNextPublishError = null;
      throw err;
    }
    this.publishedEvents.push(event);
  }

  async sendToDlq(rawMessage: string, headers: DlqMessageHeaders): Promise<void> {
    this.dlqMessages.push({ rawMessage, headers });
  }

  async ack(messageId: string): Promise<void> {
    this.ackedMessageIds.push(messageId);
  }

  async nack(messageId: string, delayMs: number): Promise<void> {
    this.nackedMessages.push({ messageId, delayMs });
  }
}
