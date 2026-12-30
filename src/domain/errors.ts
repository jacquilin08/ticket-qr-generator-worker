import { z } from 'zod';
import type { JobStatus } from './enums.js';

export const skipCodeSchema = z.enum([
  'DUPLICATE_SKIPPED',
  'STALE_EVENT_IGNORED',
  'TICKET_INELIGIBLE',
  'TICKET_EXPIRED',
]);
export type SkipCode = z.infer<typeof skipCodeSchema>;

export const errorCodeSchema = z.enum([
  'INVALID_MESSAGE_FORMAT',
  'SCHEMA_VALIDATION_FAILED',
  'UNSUPPORTED_SCHEMA_VERSION',
  'PAYLOAD_TOO_LARGE',
  'INVALID_CHARACTERS',
  'QR_VERIFICATION_FAILED',
  'SIGNING_SERVICE_UNAVAILABLE',
  'STORAGE_UNAVAILABLE',
  'DATABASE_UNAVAILABLE',
  'CONCURRENCY_CONFLICT',
  'MAX_RETRIES_EXCEEDED',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const outcomeCodeSchema = z.union([skipCodeSchema, errorCodeSchema]);
export type OutcomeCode = z.infer<typeof outcomeCodeSchema>;

export interface OutcomeClassification {
  readonly code: OutcomeCode;
  readonly isBusinessSkip: boolean;
  readonly retryable: boolean;
  readonly routeToDlq: boolean;
  readonly emitFailureEvent: boolean;
  readonly jobStatus: JobStatus;
  readonly template: string;
}

const OUTCOME_TABLE: Record<OutcomeCode, OutcomeClassification> = {
  // Non-error business-rule / deduplication outcomes (API_CONTRACTS.md §6.1)
  DUPLICATE_SKIPPED: {
    code: 'DUPLICATE_SKIPPED',
    isBusinessSkip: true,
    retryable: false,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'SKIPPED',
    template: 'Identical request was already processed; existing asset preserved.',
  },
  STALE_EVENT_IGNORED: {
    code: 'STALE_EVENT_IGNORED',
    isBusinessSkip: true,
    retryable: false,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'SKIPPED',
    template: "Inbound ticketVersion is older than the ticket's current version.",
  },
  TICKET_INELIGIBLE: {
    code: 'TICKET_INELIGIBLE',
    isBusinessSkip: true,
    retryable: false,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'SKIPPED',
    template: 'Ticket is cancelled or refunded; QR generation was skipped.',
  },
  TICKET_EXPIRED: {
    code: 'TICKET_EXPIRED',
    isBusinessSkip: true,
    retryable: false,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'SKIPPED',
    template: 'Ticket expiry timestamp is already in the past; QR generation was skipped.',
  },

  // Validation, rendering & technical failures (API_CONTRACTS.md §6.2)
  INVALID_MESSAGE_FORMAT: {
    code: 'INVALID_MESSAGE_FORMAT',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: false,
    jobStatus: 'DLQ',
    template: 'Incoming message could not be parsed as valid JSON.',
  },
  SCHEMA_VALIDATION_FAILED: {
    code: 'SCHEMA_VALIDATION_FAILED',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: true,
    jobStatus: 'DLQ',
    template: 'Message failed schema validation; check missing or invalid fields.',
  },
  UNSUPPORTED_SCHEMA_VERSION: {
    code: 'UNSUPPORTED_SCHEMA_VERSION',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: true,
    jobStatus: 'DLQ',
    template: 'Message schemaVersion is not supported by this worker.',
  },
  PAYLOAD_TOO_LARGE: {
    code: 'PAYLOAD_TOO_LARGE',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: true,
    jobStatus: 'DLQ',
    template: 'Encoded QR payload exceeds capacity for the configured error correction level.',
  },
  INVALID_CHARACTERS: {
    code: 'INVALID_CHARACTERS',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: true,
    jobStatus: 'DLQ',
    template: 'Request contains disallowed control characters or invalid encoding.',
  },
  QR_VERIFICATION_FAILED: {
    code: 'QR_VERIFICATION_FAILED',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: true,
    jobStatus: 'DLQ',
    template: 'Rendered QR code failed post-render decode verification check.',
  },
  SIGNING_SERVICE_UNAVAILABLE: {
    code: 'SIGNING_SERVICE_UNAVAILABLE',
    isBusinessSkip: false,
    retryable: true,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'FAILED_RETRYABLE',
    template: 'Signing key provider is temporarily unavailable.',
  },
  STORAGE_UNAVAILABLE: {
    code: 'STORAGE_UNAVAILABLE',
    isBusinessSkip: false,
    retryable: true,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'FAILED_RETRYABLE',
    template: 'Object storage upload failed or timed out.',
  },
  DATABASE_UNAVAILABLE: {
    code: 'DATABASE_UNAVAILABLE',
    isBusinessSkip: false,
    retryable: true,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'FAILED_RETRYABLE',
    template: 'Metadata store write failed or timed out.',
  },
  CONCURRENCY_CONFLICT: {
    code: 'CONCURRENCY_CONFLICT',
    isBusinessSkip: false,
    retryable: true,
    routeToDlq: false,
    emitFailureEvent: false,
    jobStatus: 'FAILED_RETRYABLE',
    template: 'Another worker holds an active lease or updated the ticket row concurrently.',
  },
  MAX_RETRIES_EXCEEDED: {
    code: 'MAX_RETRIES_EXCEEDED',
    isBusinessSkip: false,
    retryable: false,
    routeToDlq: true,
    emitFailureEvent: true,
    jobStatus: 'DLQ',
    template: 'Job exceeded configured retry attempts and was quarantined to the DLQ.',
  },
};

export function classifyOutcomeCode(code: OutcomeCode): OutcomeClassification {
  return OUTCOME_TABLE[code];
}

export function isRetryableErrorCode(code: OutcomeCode): boolean {
  return OUTCOME_TABLE[code].retryable;
}

export function getErrorTemplate(code: OutcomeCode): string {
  return OUTCOME_TABLE[code].template;
}
