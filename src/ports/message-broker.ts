export interface DlqMessageHeaders {
  readonly 'x-error-code': string;
  readonly 'x-correlation-id': string;
  readonly 'x-received-at': string;
  readonly 'x-dlq-reason': string;
}

export interface PublishedEventEnvelope {
  readonly eventId: string;
  readonly eventType: string;
  readonly correlationId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface MessageBroker {
  publishEvent(event: PublishedEventEnvelope): Promise<void>;
  sendToDlq(rawMessage: string, headers: DlqMessageHeaders): Promise<void>;
  ack(messageId: string): Promise<void>;
  nack(messageId: string, delayMs: number): Promise<void>;
}
