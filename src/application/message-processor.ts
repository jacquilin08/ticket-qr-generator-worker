import { parseInboundMessage } from '../contracts/inbound.js';
import type { ErrorCode, SkipCode } from '../domain/errors.js';
import {
  buildIdempotencyKey,
  buildInvalidMessageIdempotencyKey,
  evaluateDeduplication,
} from '../domain/idempotency.js';
import { formatSafeErrorDetail, formatSafeErrorMessage } from '../domain/redaction.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { MessageBroker } from '../ports/message-broker.js';
import type {
  GenerationJobRecord,
  MetadataRepository,
  OutboxEventRecord,
} from '../ports/metadata-repository.js';
import { type GenerateQrUseCase, UseCaseError } from './generate-qr.usecase.js';
import type { InvalidateQrUseCase } from './invalidate-qr.usecase.js';
import { evaluateRetryDecision } from './retry-policy.js';

export interface MessageProcessorDependencies {
  readonly repository: MetadataRepository;
  readonly broker: MessageBroker;
  readonly generateQr: GenerateQrUseCase;
  readonly invalidateQr: InvalidateQrUseCase;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly workerId: string;
  readonly maxAttempts: number;
  readonly leaseDurationMs: number;
}

export type ProcessMessageResult =
  | { readonly outcome: 'COMPLETED'; readonly jobId: string }
  | { readonly outcome: 'DUPLICATE_SKIPPED'; readonly code: 'DUPLICATE_SKIPPED' }
  | { readonly outcome: 'SKIPPED'; readonly code: SkipCode; readonly jobId: string }
  | { readonly outcome: 'DEFERRED'; readonly code: 'CONCURRENCY_CONFLICT' }
  | { readonly outcome: 'RETRY_SCHEDULED'; readonly code: ErrorCode; readonly delayMs: number }
  | { readonly outcome: 'DLQ'; readonly code: ErrorCode };

export class MessageProcessor {
  constructor(private readonly deps: MessageProcessorDependencies) {}

  async processMessage(messageId: string, rawBody: string): Promise<ProcessMessageResult> {
    const now = this.deps.clock.now();
    const nowIso = now.toISOString();
    const parsed = parseInboundMessage(rawBody);

    if (!parsed.ok) {
      if (parsed.shouldPersistJob && parsed.eventId && parsed.tenantId) {
        const jobId = this.deps.ids.nextUuid();
        const safeIdempotencyKey = buildInvalidMessageIdempotencyKey(parsed.eventId, 'invalid');
        const existingInvalid =
          await this.deps.repository.findJobByIdempotencyKey(safeIdempotencyKey);

        if (!existingInvalid) {
          await this.deps.repository.createJob({
            id: jobId,
            ticketId: null,
            idempotencyKey: safeIdempotencyKey,
            eventId: parsed.eventId,
            correlationId: parsed.correlationId,
            schemaVersion: 'invalid',
            requestType: 'GENERATE',
            requestedVersion: null,
            status: 'DLQ',
            attemptCount: 1,
            maxAttempts: this.deps.maxAttempts,
            nextRetryAt: null,
            leaseOwner: null,
            leaseExpiresAt: null,
            lastErrorCode: parsed.errorCode,
            lastErrorMessage: parsed.errorMessage,
            requestedAt: nowIso,
            completedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

          if (parsed.shouldEmitFailureEvent) {
            await this.enqueueFailureOutbox({
              jobId,
              tenantId: parsed.tenantId,
              correlationId: parsed.correlationId,
              externalTicketId: parsed.externalTicketId,
              requestedVersion: null,
              requestType: 'GENERATE',
              errorCode: parsed.errorCode,
              offendingFields: parsed.offendingFields,
              retryable: false,
              attemptCount: 1,
              nowIso,
            });
          }
        }
      }

      await this.deps.broker.sendToDlq(rawBody, {
        'x-error-code': parsed.errorCode,
        'x-correlation-id': parsed.correlationId,
        'x-received-at': nowIso,
        'x-dlq-reason': parsed.errorMessage,
      });
      await this.deps.broker.ack(messageId);
      return { outcome: 'DLQ', code: parsed.errorCode };
    }

    const event = parsed.message;
    const idempotencyKey = buildIdempotencyKey({
      tenantId: event.tenantId,
      externalTicketId: event.payload.externalTicketId,
      ticketVersion: event.payload.ticketVersion,
      requestType: event.payload.requestType,
    });

    const byEventId = await this.deps.repository.findJobByEventId(event.eventId);
    const byKey = await this.deps.repository.findJobByIdempotencyKey(idempotencyKey);
    const existing = byKey ?? byEventId;

    const leaseActive =
      existing !== null &&
      existing.status === 'PROCESSING' &&
      existing.leaseExpiresAt !== null &&
      Date.parse(existing.leaseExpiresAt) > now.getTime();

    const decision = evaluateDeduplication({
      eventIdMatched: byEventId !== null,
      idempotencyKeyMatched: byKey !== null,
      existingJobStatus: existing ? existing.status : null,
      leaseActive,
    });

    if (decision.action === 'REJECT_EVENT_ID_REUSE') {
      await this.deps.broker.sendToDlq(rawBody, {
        'x-error-code': decision.code,
        'x-correlation-id': event.correlationId,
        'x-received-at': nowIso,
        'x-dlq-reason': formatSafeErrorMessage(decision.code),
      });
      await this.deps.broker.ack(messageId);
      return { outcome: 'DLQ', code: decision.code };
    }

    if (decision.action === 'DUPLICATE_SKIP') {
      await this.deps.broker.ack(messageId);
      return { outcome: 'DUPLICATE_SKIPPED', code: 'DUPLICATE_SKIPPED' };
    }

    if (decision.action === 'CONCURRENCY_DEFER') {
      await this.deps.broker.nack(messageId, 5000);
      return { outcome: 'DEFERRED', code: 'CONCURRENCY_CONFLICT' };
    }

    let job: GenerationJobRecord;
    if (!existing) {
      job = await this.deps.repository.createJob({
        id: this.deps.ids.nextUuid(),
        ticketId: null,
        idempotencyKey,
        eventId: event.eventId,
        correlationId: event.correlationId,
        schemaVersion: event.schemaVersion,
        requestType: event.payload.requestType,
        requestedVersion: event.payload.ticketVersion,
        status: 'PENDING',
        attemptCount: 0,
        maxAttempts: this.deps.maxAttempts,
        nextRetryAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        requestedAt: event.occurredAt,
        completedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } else {
      job = existing;
    }

    const leaseExpiresAt = new Date(now.getTime() + this.deps.leaseDurationMs).toISOString();
    const claimed = await this.deps.repository.claimJobLease(
      job.id,
      this.deps.workerId,
      leaseExpiresAt,
      nowIso,
    );

    if (!claimed) {
      await this.deps.broker.nack(messageId, 5000);
      return { outcome: 'DEFERRED', code: 'CONCURRENCY_CONFLICT' };
    }

    const startedAtMs = this.deps.clock.now().getTime();

    // Only the use case is guarded. A failure while recording a committed result must not
    // flip the job back to a failed state; the redelivery is then skipped as a duplicate.
    let useCaseResult;
    try {
      useCaseResult =
        event.payload.requestType === 'INVALIDATE'
          ? await this.deps.invalidateQr.execute(claimed, event)
          : await this.deps.generateQr.execute(claimed, event);
    } catch (error) {
      const finishedAtIso = this.deps.clock.now().toISOString();
      const durationMs = Math.max(0, Date.parse(finishedAtIso) - startedAtMs);
      const errorCode: ErrorCode =
        error instanceof UseCaseError ? error.code : 'DATABASE_UNAVAILABLE';
      const detail = formatSafeErrorDetail(
        error instanceof Error ? error.message : 'Unexpected processing error.',
      );

      const retryDecision = evaluateRetryDecision({
        errorCode,
        attemptCount: claimed.attemptCount,
        maxAttempts: claimed.maxAttempts,
        now: this.deps.clock.now(),
      });

      await this.deps.repository.recordAttempt({
        id: this.deps.ids.nextUuid(),
        jobId: claimed.id,
        attemptNumber: claimed.attemptCount,
        workerId: this.deps.workerId,
        outcome: retryDecision.shouldRetry ? 'FAILED_RETRYABLE' : 'FAILED_PERMANENT',
        errorCode,
        errorDetail: detail,
        isRetryable: retryDecision.shouldRetry,
        startedAt: nowIso,
        finishedAt: finishedAtIso,
        durationMs,
      });

      const safeMessage = formatSafeErrorMessage(errorCode);
      await this.deps.repository.updateJobStatus(claimed.id, {
        status: retryDecision.nextStatus,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRetryAt: retryDecision.nextRetryAt,
        lastErrorCode: errorCode,
        lastErrorMessage: safeMessage,
        updatedAt: finishedAtIso,
      });

      if (retryDecision.routeToDlq) {
        if (retryDecision.emitFailureEvent) {
          await this.enqueueFailureOutbox({
            jobId: claimed.id,
            tenantId: event.tenantId,
            correlationId: event.correlationId,
            externalTicketId: event.payload.externalTicketId,
            requestedVersion: event.payload.ticketVersion,
            requestType: event.payload.requestType,
            errorCode,
            offendingFields: [],
            retryable: error instanceof UseCaseError ? retryDecision.shouldRetry : true,
            attemptCount: claimed.attemptCount,
            nowIso: finishedAtIso,
          });
        }
        await this.deps.broker.sendToDlq(rawBody, {
          'x-error-code': errorCode,
          'x-correlation-id': event.correlationId,
          'x-received-at': finishedAtIso,
          'x-dlq-reason': safeMessage,
        });
        await this.deps.broker.ack(messageId);
        return { outcome: 'DLQ', code: errorCode };
      }

      await this.deps.broker.nack(messageId, retryDecision.delayMs);
      return { outcome: 'RETRY_SCHEDULED', code: errorCode, delayMs: retryDecision.delayMs };
    }

    const finishedAtIso = this.deps.clock.now().toISOString();
    const durationMs = Math.max(0, Date.parse(finishedAtIso) - startedAtMs);

    if (useCaseResult.status === 'SKIPPED') {
      await this.deps.repository.updateJobStatus(claimed.id, {
        status: 'SKIPPED',
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRetryAt: null,
        lastErrorCode: useCaseResult.code,
        lastErrorMessage: formatSafeErrorMessage(useCaseResult.code),
        completedAt: finishedAtIso,
        updatedAt: finishedAtIso,
      });
      await this.deps.repository.recordAttempt({
        id: this.deps.ids.nextUuid(),
        jobId: claimed.id,
        attemptNumber: claimed.attemptCount,
        workerId: this.deps.workerId,
        outcome: 'SKIPPED',
        errorCode: useCaseResult.code,
        errorDetail: formatSafeErrorMessage(useCaseResult.code),
        isRetryable: false,
        startedAt: nowIso,
        finishedAt: finishedAtIso,
        durationMs,
      });
      await this.deps.broker.ack(messageId);
      return { outcome: 'SKIPPED', code: useCaseResult.code, jobId: claimed.id };
    }

    await this.deps.repository.recordAttempt({
      id: this.deps.ids.nextUuid(),
      jobId: claimed.id,
      attemptNumber: claimed.attemptCount,
      workerId: this.deps.workerId,
      outcome: 'SUCCESS',
      errorCode: null,
      errorDetail: null,
      isRetryable: null,
      startedAt: nowIso,
      finishedAt: finishedAtIso,
      durationMs,
    });
    await this.deps.broker.ack(messageId);
    return { outcome: 'COMPLETED', jobId: claimed.id };
  }

  private async enqueueFailureOutbox(input: {
    readonly jobId: string;
    readonly tenantId: string;
    readonly correlationId: string;
    readonly externalTicketId: string | null;
    readonly requestedVersion: number | null;
    readonly requestType: 'GENERATE' | 'REGENERATE' | 'INVALIDATE';
    readonly errorCode: ErrorCode;
    readonly offendingFields: readonly string[];
    readonly retryable: boolean;
    readonly attemptCount: number;
    readonly nowIso: string;
  }): Promise<void> {
    const outboxId = this.deps.ids.nextUuid();
    const record: OutboxEventRecord = {
      id: outboxId,
      ticketId: null,
      jobId: input.jobId,
      eventType: 'TicketQRGenerationFailed',
      correlationId: input.correlationId,
      payloadJson: {
        eventId: outboxId,
        eventType: 'TicketQRGenerationFailed',
        schemaVersion: '1.0',
        correlationId: input.correlationId,
        occurredAt: input.nowIso,
        producer: 'ticket-qr-generator-worker',
        tenantId: input.tenantId,
        payload: {
          jobId: input.jobId,
          externalTicketId: input.externalTicketId,
          requestedVersion: input.requestedVersion,
          requestType: input.requestType,
          jobStatus: 'DLQ',
          errorCode: input.errorCode,
          errorMessage: formatSafeErrorMessage(input.errorCode),
          offendingFields: [...input.offendingFields],
          retryable: input.retryable,
          attemptCount: input.attemptCount,
          maxAttempts: this.deps.maxAttempts,
          routedToDlq: true,
          failedAt: input.nowIso,
        },
      },
      status: 'PENDING',
      publishAttempts: 0,
      nextAttemptAt: null,
      publishedAt: null,
      lastErrorMessage: null,
      createdAt: input.nowIso,
    };

    await this.deps.repository.enqueueOutboxEvent(record);
  }
}
