import { formatSafeErrorDetail } from '../domain/redaction.js';
import type { Clock } from '../ports/clock.js';
import type { MessageBroker } from '../ports/message-broker.js';
import type { MetadataRepository } from '../ports/metadata-repository.js';
import { computeRetryDelayMs } from './retry-policy.js';

export interface OutboxRelayDependencies {
  readonly repository: MetadataRepository;
  readonly broker: MessageBroker;
  readonly clock: Clock;
}

export interface RelayBatchResult {
  readonly published: number;
  readonly failed: number;
}

const OUTBOX_CLAIM_MS = 60_000;

export class OutboxRelay {
  constructor(private readonly deps: OutboxRelayDependencies) {}

  async relayBatch(limit = 50): Promise<RelayBatchResult> {
    const now = this.deps.clock.now();
    const nowIso = now.toISOString();
    const pending = await this.deps.repository.claimPendingOutboxEvents(
      nowIso,
      new Date(now.getTime() + OUTBOX_CLAIM_MS).toISOString(),
      limit,
    );

    let published = 0;
    let failed = 0;

    for (const event of pending) {
      try {
        await this.deps.broker.publishEvent({
          eventId: event.id,
          eventType: event.eventType,
          correlationId: event.correlationId,
          payload: event.payloadJson,
        });
        await this.deps.repository.markOutboxPublished(event.id, nowIso);
        published += 1;
      } catch (error) {
        const nextAttempts = event.publishAttempts + 1;
        const delayMs = computeRetryDelayMs(nextAttempts);
        const nextAttemptAt = new Date(now.getTime() + delayMs).toISOString();
        const safeErr = formatSafeErrorDetail(
          error instanceof Error ? error.message : 'Outbox publish failed.',
        );
        await this.deps.repository.markOutboxFailed(event.id, nextAttempts, nextAttemptAt, safeErr);
        failed += 1;
      }
    }

    return { published, failed };
  }
}
