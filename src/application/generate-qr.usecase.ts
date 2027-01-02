import { createHash } from 'node:crypto';
import type { TicketQRRequestedEvent } from '../contracts/inbound.js';
import { buildAccessibleLabel } from '../domain/accessible-label.js';
import type { ErrorCode, SkipCode } from '../domain/errors.js';
import { generateFallbackCode } from '../domain/fallback-code.js';
import {
  checkPayloadCapacity,
  isTicketExpired,
  resolveRenderOptions,
} from '../domain/qr-policy.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type {
  AuditLogRecord,
  GenerationJobRecord,
  MetadataRepository,
  OutboxEventRecord,
  QrAssetRecord,
} from '../ports/metadata-repository.js';
import type { ObjectStorage } from '../ports/object-storage.js';
import type { PayloadSigner } from '../ports/payload-signer.js';
import type { QrRenderer } from '../ports/qr-renderer.js';

export class UseCaseError extends Error {
  constructor(
    readonly code: ErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'UseCaseError';
  }
}

export interface GenerateQrDependencies {
  readonly repository: MetadataRepository;
  readonly storage: ObjectStorage;
  readonly signer: PayloadSigner;
  readonly renderer: QrRenderer;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly storageBucket: string;
  /** Reports an object that may be left in storage without a database row. */
  readonly onOrphanedAsset?: (bucket: string, key: string) => void;
}

export type GenerateQrResult =
  | { readonly status: 'COMPLETED'; readonly qrVersionId: string }
  | { readonly status: 'SKIPPED'; readonly code: SkipCode };

export class GenerateQrUseCase {
  constructor(private readonly deps: GenerateQrDependencies) {}

  async execute(
    job: GenerationJobRecord,
    event: TicketQRRequestedEvent,
  ): Promise<GenerateQrResult> {
    const uploadedKeys: string[] = [];
    try {
      return await this.generate(job, event, uploadedKeys);
    } catch (error) {
      await this.removeUnreferencedAssets(uploadedKeys);
      throw error;
    }
  }

  private async removeUnreferencedAssets(keys: readonly string[]): Promise<void> {
    const bucket = this.deps.storageBucket;
    for (const key of keys) {
      try {
        if (!(await this.deps.repository.isStorageKeyReferenced(bucket, key))) {
          await this.deps.storage.deleteAsset(bucket, key);
        }
      } catch {
        // When in doubt keep the object: a stray file is safer than a broken ticket.
        this.deps.onOrphanedAsset?.(bucket, key);
      }
    }
  }

  private async generate(
    job: GenerationJobRecord,
    event: TicketQRRequestedEvent,
    uploadedKeys: string[],
  ): Promise<GenerateQrResult> {
    if (event.payload.requestType === 'INVALIDATE') {
      throw new UseCaseError('SCHEMA_VALIDATION_FAILED', 'Expected GENERATE or REGENERATE');
    }

    const now = this.deps.clock.now();
    const nowIso = now.toISOString();
    const payload = event.payload;

    if (isTicketExpired(payload.expiresAt, now)) {
      return { status: 'SKIPPED', code: 'TICKET_EXPIRED' };
    }

    const existingTicket = await this.deps.repository.findTicket(
      event.tenantId,
      payload.externalTicketId,
    );

    if (existingTicket) {
      if (existingTicket.lifecycleStatus !== 'ACTIVE') {
        return {
          status: 'SKIPPED',
          code:
            existingTicket.lifecycleStatus === 'EXPIRED' ? 'TICKET_EXPIRED' : 'TICKET_INELIGIBLE',
        };
      }
      if (payload.ticketVersion < existingTicket.currentVersion) {
        return { status: 'SKIPPED', code: 'STALE_EVENT_IGNORED' };
      }
    }

    const renderOptions = resolveRenderOptions(payload.renderOptions);
    const canonicalPayload = JSON.stringify({
      t: event.tenantId,
      k: payload.externalTicketId,
      v: payload.ticketVersion,
      ...(payload.requestType === 'GENERATE' && payload.payloadClaims
        ? { c: payload.payloadClaims }
        : {}),
    });

    const capacityCheck = checkPayloadCapacity(
      canonicalPayload,
      renderOptions.errorCorrectionLevel,
    );
    if (!capacityCheck.ok) {
      throw new UseCaseError('PAYLOAD_TOO_LARGE', 'Canonical payload exceeds QR byte capacity.');
    }

    let signed: { token: string; keyId: string | null };
    try {
      signed = await this.deps.signer.sign(canonicalPayload);
    } catch {
      throw new UseCaseError('SIGNING_SERVICE_UNAVAILABLE', 'Payload signer call failed.');
    }

    const tokenCapacity = checkPayloadCapacity(signed.token, renderOptions.errorCorrectionLevel);
    if (!tokenCapacity.ok) {
      throw new UseCaseError('PAYLOAD_TOO_LARGE', 'Signed QR token exceeds QR byte capacity.');
    }

    const payloadHashSha256 = createHash('sha256').update(signed.token).digest('hex');
    const shortHash = payloadHashSha256.slice(0, 12);
    const eventSegment =
      payload.requestType === 'GENERATE'
        ? (payload.eventRef ?? existingTicket?.eventRef ?? 'default')
        : (existingTicket?.eventRef ?? 'default');

    const qrVersionId = this.deps.ids.nextUuid();
    const ticketId = existingTicket ? existingTicket.id : this.deps.ids.nextUuid();
    const assets: QrAssetRecord[] = [];
    const outboundAssets: Record<string, unknown>[] = [];

    for (const format of renderOptions.formats) {
      let rendered;
      try {
        rendered = await this.deps.renderer.render(signed.token, format, renderOptions, nowIso);
      } catch {
        throw new UseCaseError('QR_VERIFICATION_FAILED', `Failed to render ${format} QR asset.`);
      }

      const ext = format.toLowerCase();
      const storageKey = `${event.tenantId}/${eventSegment}/${payload.externalTicketId}/v${payload.ticketVersion}/${shortHash}.${ext}`;

      uploadedKeys.push(storageKey);
      try {
        await this.deps.storage.uploadAsset({
          bucket: this.deps.storageBucket,
          key: storageKey,
          content: rendered.content,
          mimeType: rendered.mimeType,
          checksumSha256: rendered.checksumSha256,
          format,
        });
      } catch {
        throw new UseCaseError('STORAGE_UNAVAILABLE', `Failed to upload ${format} asset.`);
      }

      assets.push({
        id: this.deps.ids.nextUuid(),
        qrVersionId,
        format,
        mimeType: rendered.mimeType,
        storageBucket: this.deps.storageBucket,
        storageKey,
        widthPx: rendered.widthPx,
        heightPx: rendered.heightPx,
        dpi: rendered.dpi,
        fileSizeBytes: rendered.fileSizeBytes,
        checksumSha256: rendered.checksumSha256,
        storageStatus: 'STORED',
        verifiedAt: rendered.verifiedAt,
        deletedAt: null,
        createdAt: nowIso,
      });

      outboundAssets.push({
        format,
        mimeType: rendered.mimeType,
        storageBucket: this.deps.storageBucket,
        storageKey,
        widthPx: rendered.widthPx,
        heightPx: rendered.heightPx,
        dpi: rendered.dpi,
        fileSizeBytes: rendered.fileSizeBytes,
        checksumSha256: rendered.checksumSha256,
        verifiedAt: rendered.verifiedAt,
      });
    }

    const humanReadableCode =
      payload.requestType === 'GENERATE'
        ? (payload.humanReadableCode ?? generateFallbackCode())
        : generateFallbackCode();
    const accessibleLabel = buildAccessibleLabel(
      payload.externalTicketId,
      'ACTIVE',
      payload.accessibleLabel,
    );

    const existingActive = existingTicket
      ? await this.deps.repository.findActiveQrVersion(existingTicket.id)
      : null;
    const previousVersion = existingActive ? existingActive.ticketVersion : null;

    const auditLogs: AuditLogRecord[] = [];
    if (existingActive) {
      auditLogs.push({
        id: this.deps.ids.nextUuid(),
        ticketId,
        qrVersionId: existingActive.id,
        jobId: job.id,
        action: 'SUPERSEDE',
        outcome: 'SUCCESS',
        actorType: 'SYSTEM',
        actorId: 'ticket-qr-generator-worker',
        previousStatus: 'ACTIVE',
        newStatus: 'SUPERSEDED',
        reasonCode: payload.requestType === 'REGENERATE' ? payload.reasonCode : 'VERSION_UPGRADE',
        correlationId: event.correlationId,
        metadataJson: { supersededByVersion: payload.ticketVersion },
        occurredAt: nowIso,
      });
    }

    const actorId =
      payload.requestType === 'REGENERATE'
        ? (payload.actorId ?? event.producer ?? 'upstream-service')
        : (event.producer ?? 'upstream-service');
    const actorType =
      payload.requestType === 'REGENERATE' && payload.actorId ? 'OPERATOR' : 'SERVICE';

    auditLogs.push({
      id: this.deps.ids.nextUuid(),
      ticketId,
      qrVersionId,
      jobId: job.id,
      action: payload.requestType,
      outcome: 'SUCCESS',
      actorType,
      actorId,
      previousStatus: previousVersion !== null ? 'SUPERSEDED' : null,
      newStatus: 'ACTIVE',
      reasonCode: payload.requestType === 'REGENERATE' ? payload.reasonCode : null,
      correlationId: event.correlationId,
      metadataJson: {
        ticketVersion: payload.ticketVersion,
        signingKeyId: signed.keyId,
        formats: renderOptions.formats,
      },
      occurredAt: nowIso,
    });

    const outboxId = this.deps.ids.nextUuid();
    const outboxEvent: OutboxEventRecord = {
      id: outboxId,
      ticketId,
      jobId: job.id,
      eventType: 'TicketQRGenerated',
      correlationId: event.correlationId,
      payloadJson: {
        eventId: outboxId,
        eventType: 'TicketQRGenerated',
        schemaVersion: '1.0',
        correlationId: event.correlationId,
        occurredAt: nowIso,
        producer: 'ticket-qr-generator-worker',
        tenantId: event.tenantId,
        payload: {
          jobId: job.id,
          externalTicketId: payload.externalTicketId,
          ticketVersion: payload.ticketVersion,
          previousVersion,
          requestType: payload.requestType,
          qrVersionId,
          status: 'ACTIVE',
          signingKeyId: signed.keyId,
          payloadByteLength: tokenCapacity.byteLength,
          errorCorrectionLevel: renderOptions.errorCorrectionLevel,
          quietZoneModules: renderOptions.quietZoneModules,
          humanReadableCode,
          accessibleLabel,
          expiresAt: payload.expiresAt ?? existingTicket?.expiresAt ?? null,
          generatedAt: nowIso,
          assets: outboundAssets,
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
      await this.deps.repository.commitGeneratedQr({
        jobId: job.id,
        ticketId,
        tenantId: event.tenantId,
        eventRef: payload.requestType === 'GENERATE' ? (payload.eventRef ?? null) : null,
        externalTicketId: payload.externalTicketId,
        orderRef: payload.requestType === 'GENERATE' ? (payload.orderRef ?? null) : null,
        expectedRowVersion: existingTicket ? existingTicket.rowVersion : null,
        ticketVersion: payload.ticketVersion,
        expiresAt: payload.expiresAt ?? existingTicket?.expiresAt ?? null,
        qrVersion: {
          id: qrVersionId,
          ticketId,
          ticketVersion: payload.ticketVersion,
          generatedByJobId: job.id,
          signingKeyId: signed.keyId,
          payloadHashSha256,
          payloadByteLength: tokenCapacity.byteLength,
          humanReadableCode,
          accessibleLabel,
          errorCorrectionLevel: renderOptions.errorCorrectionLevel,
          quietZoneModules: renderOptions.quietZoneModules,
          status: 'ACTIVE',
          supersededAt: null,
          invalidatedAt: null,
          invalidationReason: null,
          expiresAt: payload.expiresAt ?? existingTicket?.expiresAt ?? null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        assets,
        auditLogs,
        outboxEvent,
        nowIso,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'OptimisticLockError') {
        throw new UseCaseError('CONCURRENCY_CONFLICT', 'Concurrent ticket version update.');
      }
      throw new UseCaseError('DATABASE_UNAVAILABLE', 'Failed to commit generated QR metadata.');
    }

    return { status: 'COMPLETED', qrVersionId };
  }
}
