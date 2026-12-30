import type { JobStatus, QrRequestType } from './enums.js';

export interface IdempotencyKeyInput {
  readonly tenantId: string;
  readonly externalTicketId: string;
  readonly ticketVersion: number;
  readonly requestType: QrRequestType;
}

export function buildIdempotencyKey(input: IdempotencyKeyInput): string {
  return `${input.tenantId}:${input.externalTicketId}:v${input.ticketVersion}:${input.requestType}`;
}

export function buildInvalidMessageIdempotencyKey(eventId: string, schemaVersion: string): string {
  return `invalid:${eventId}:${schemaVersion}`;
}

export interface DeduplicationInput {
  readonly eventIdMatched: boolean;
  readonly idempotencyKeyMatched: boolean;
  readonly existingJobStatus: JobStatus | null;
  readonly leaseActive: boolean;
}

export type DeduplicationDecision =
  | { readonly action: 'PROCESS'; readonly layer: 'none' }
  | {
      readonly action: 'DUPLICATE_SKIP';
      readonly layer: 'event_id' | 'idempotency_key';
      readonly code: 'DUPLICATE_SKIPPED';
    }
  | {
      readonly action: 'CONCURRENCY_DEFER';
      readonly layer: 'event_id' | 'idempotency_key';
      readonly code: 'CONCURRENCY_CONFLICT';
    }
  | { readonly action: 'RECLAIM'; readonly layer: 'event_id' | 'idempotency_key' }
  | {
      readonly action: 'REJECT_EVENT_ID_REUSE';
      readonly layer: 'event_id';
      readonly code: 'SCHEMA_VALIDATION_FAILED';
      readonly offendingFields: readonly ['eventId'];
    };

/**
 * Implements the two-layer deduplication truth table from API_CONTRACTS.md v0.2 §3.5
 * and concurrent same-version regeneration rules from §3.3.1.
 */
export function evaluateDeduplication(input: DeduplicationInput): DeduplicationDecision {
  if (input.eventIdMatched && !input.idempotencyKeyMatched) {
    return {
      action: 'REJECT_EVENT_ID_REUSE',
      layer: 'event_id',
      code: 'SCHEMA_VALIDATION_FAILED',
      offendingFields: ['eventId'],
    };
  }

  if (!input.eventIdMatched && !input.idempotencyKeyMatched) {
    return { action: 'PROCESS', layer: 'none' };
  }

  const layer = input.eventIdMatched ? 'event_id' : 'idempotency_key';

  if (input.existingJobStatus === 'COMPLETED' || input.existingJobStatus === 'SKIPPED') {
    return {
      action: 'DUPLICATE_SKIP',
      layer,
      code: 'DUPLICATE_SKIPPED',
    };
  }

  if (input.existingJobStatus === 'PROCESSING' && input.leaseActive) {
    return {
      action: 'CONCURRENCY_DEFER',
      layer,
      code: 'CONCURRENCY_CONFLICT',
    };
  }

  return { action: 'RECLAIM', layer };
}
