import type { TicketQRRequestedEvent } from '../contracts/inbound.js';
import type { SkipCode } from '../domain/errors.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type {
  AuditLogRecord,
  GenerationJobRecord,
  MetadataRepository,
  OutboxEventRecord,
} from '../ports/metadata-repository.js';
import type { ObjectStorage } from '../ports/object-storage.js';
import { UseCaseError } from './generate-qr.usecase.js';

export interface InvalidateQrDependencies {
  readonly repository: MetadataRepository;
  readonly storage: ObjectStorage;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly storageBucket: string;
}

export type InvalidateQrResult =
  | { readonly status: 'COMPLETED'; readonly invalidatedQrVersion: number | null }
  | { readonly status: 'SKIPPED'; readonly code: SkipCode };

export class InvalidateQrUseCase {
  constructor(private readonly deps: InvalidateQrDependencies) {}

  async execute(
    job: GenerationJobRecord,
    event: TicketQRRequestedEvent,
  ): Promise<InvalidateQrResult> {
    if (event.payload.requestType !== 'INVALIDATE') {
      throw new UseCaseError('SCHEMA_VALIDATION_FAILED', 'Expected INVALIDATE request.');
    }

    const nowIso = this.deps.clock.now().toISOString();
    const payload = event.payload;
    const existingTicket = await this.deps.repository.findTicket(
      event.tenantId,
      payload.externalTicketId,
    );

    if (existingTicket && payload.ticketVersion < existingTicket.currentVersion) {
      return { status: 'SKIPPED', code: 'STALE_EVENT_IGNORED' };
    }

    const ticketId = existingTicket ? existingTicket.id : this.deps.ids.nextUuid();
    const activeQr = existingTicket
      ? await this.deps.repository.findActiveQrVersion(existingTicket.id)
      : null;

    const assetsDeleted = Boolean(payload.deleteAssets && activeQr);
    if (assetsDeleted && activeQr) {
      const assets = await this.deps.repository.listAssetsByQrVersionId(activeQr.id);
      for (const asset of assets) {
        if (asset.storageStatus !== 'DELETED') {
          try {
            await this.deps.storage.deleteAsset(asset.storageBucket, asset.storageKey);
          } catch {
            throw new UseCaseError('STORAGE_UNAVAILABLE', 'Failed to delete invalidated asset.');
          }
        }
      }
    }

    const actorId = payload.actorId ?? event.producer ?? 'upstream-service';
    const actorType = payload.actorId ? 'OPERATOR' : 'SERVICE';
    const auditLogs: AuditLogRecord[] = [
      {
        id: this.deps.ids.nextUuid(),
        ticketId,
        qrVersionId: activeQr ? activeQr.id : null,
        jobId: job.id,
        action: 'INVALIDATE',
        outcome: 'SUCCESS',
        actorType,
        actorId,
        previousStatus: existingTicket ? existingTicket.lifecycleStatus : null,
        newStatus: payload.targetLifecycleStatus,
        reasonCode: payload.reasonCode,
        correlationId: event.correlationId,
        metadataJson: {
          commandVersion: payload.ticketVersion,
          invalidatedQrVersion: activeQr ? activeQr.ticketVersion : null,
          assetsDeleted,
        },
        occurredAt: nowIso,
      },
    ];

    if (assetsDeleted && activeQr) {
      auditLogs.push({
        id: this.deps.ids.nextUuid(),
        ticketId,
        qrVersionId: activeQr.id,
        jobId: job.id,
        action: 'ASSET_DELETED',
        outcome: 'SUCCESS',
        actorType: 'SYSTEM',
        actorId: 'ticket-qr-generator-worker',
        previousStatus: 'STORED',
        newStatus: 'DELETED',
        reasonCode: payload.reasonCode,
        correlationId: event.correlationId,
        metadataJson: { bucket: this.deps.storageBucket },
        occurredAt: nowIso,
      });
    }

    const outboxId = this.deps.ids.nextUuid();
    const outboxEvent: OutboxEventRecord = {
      id: outboxId,
      ticketId,
      jobId: job.id,
      eventType: 'TicketQRInvalidated',
      correlationId: event.correlationId,
      payloadJson: {
        eventId: outboxId,
        eventType: 'TicketQRInvalidated',
        schemaVersion: '1.0',
        correlationId: event.correlationId,
        occurredAt: nowIso,
        producer: 'ticket-qr-generator-worker',
        tenantId: event.tenantId,
        payload: {
          jobId: job.id,
          externalTicketId: payload.externalTicketId,
          ticketVersion: payload.ticketVersion,
          invalidatedQrVersion: activeQr ? activeQr.ticketVersion : null,
          ticketLifecycleStatus: payload.targetLifecycleStatus,
          qrStatus: 'INVALIDATED',
          reasonCode: payload.reasonCode,
          assetsDeleted,
          invalidatedAt: nowIso,
        },
      },
      status: 'PENDING',
      publishAttempts: 0,
      nextAttemptAt: null,
      publishedAt: null,
      lastErrorMessage: null,
      createdAt: nowIso,
    };

    try {
      const committed = await this.deps.repository.commitInvalidation({
        jobId: job.id,
        ticketId,
        tenantId: event.tenantId,
        externalTicketId: payload.externalTicketId,
        commandVersion: payload.ticketVersion,
        expectedRowVersion: existingTicket ? existingTicket.rowVersion : null,
        targetLifecycleStatus: payload.targetLifecycleStatus,
        reasonCode: payload.reasonCode,
        assetsDeleted,
        auditLogs,
        outboxEvent,
        nowIso,
      });

      return { status: 'COMPLETED', invalidatedQrVersion: committed.invalidatedQrVersion };
    } catch (error) {
      if (error instanceof Error && error.name === 'OptimisticLockError') {
        throw new UseCaseError('CONCURRENCY_CONFLICT', 'Concurrent ticket update.');
      }
      throw new UseCaseError('DATABASE_UNAVAILABLE', 'Failed to commit invalidation.');
    }
  }
}
