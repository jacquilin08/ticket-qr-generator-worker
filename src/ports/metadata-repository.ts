import type {
  AttemptOutcome,
  AuditAction,
  AuditActorType,
  AuditOutcome,
  JobStatus,
  OutboxStatus,
  QrAssetFormat,
  QrErrorCorrectionLevel,
  QrRequestType,
  QrStorageStatus,
  QrVersionStatus,
  TicketLifecycleStatus,
} from '../domain/enums.js';

export interface TicketRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly eventRef: string | null;
  readonly externalTicketId: string;
  readonly orderRef: string | null;
  readonly currentVersion: number;
  readonly lifecycleStatus: TicketLifecycleStatus;
  readonly expiresAt: string | null;
  readonly rowVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QrVersionRecord {
  readonly id: string;
  readonly ticketId: string;
  readonly ticketVersion: number;
  readonly generatedByJobId: string | null;
  readonly signingKeyId: string | null;
  readonly payloadHashSha256: string;
  readonly payloadByteLength: number;
  readonly humanReadableCode: string | null;
  readonly accessibleLabel: string;
  readonly errorCorrectionLevel: QrErrorCorrectionLevel;
  readonly quietZoneModules: number;
  readonly status: QrVersionStatus;
  readonly supersededAt: string | null;
  readonly invalidatedAt: string | null;
  readonly invalidationReason: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QrAssetRecord {
  readonly id: string;
  readonly qrVersionId: string;
  readonly format: QrAssetFormat;
  readonly mimeType: 'image/png' | 'image/svg+xml';
  readonly storageBucket: string;
  readonly storageKey: string;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly dpi: number | null;
  readonly fileSizeBytes: number;
  readonly checksumSha256: string;
  readonly storageStatus: QrStorageStatus;
  readonly verifiedAt: string | null;
  readonly deletedAt: string | null;
  readonly createdAt: string;
}

export interface GenerationJobRecord {
  readonly id: string;
  readonly ticketId: string | null;
  readonly idempotencyKey: string;
  readonly eventId: string;
  readonly correlationId: string;
  readonly schemaVersion: string;
  readonly requestType: QrRequestType;
  readonly requestedVersion: number | null;
  readonly status: JobStatus;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly nextRetryAt: string | null;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly requestedAt: string;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface JobAttemptLogRecord {
  readonly id: string;
  readonly jobId: string;
  readonly attemptNumber: number;
  readonly workerId: string;
  readonly outcome: AttemptOutcome;
  readonly errorCode: string | null;
  readonly errorDetail: string | null;
  readonly isRetryable: boolean | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
}

export interface AuditLogRecord {
  readonly id: string;
  readonly ticketId: string | null;
  readonly qrVersionId: string | null;
  readonly jobId: string | null;
  readonly action: AuditAction;
  readonly outcome: AuditOutcome;
  readonly actorType: AuditActorType;
  readonly actorId: string;
  readonly previousStatus: string | null;
  readonly newStatus: string | null;
  readonly reasonCode: string | null;
  readonly correlationId: string;
  readonly metadataJson: Readonly<Record<string, unknown>> | null;
  readonly occurredAt: string;
}

export interface OutboxEventRecord {
  readonly id: string;
  readonly ticketId: string | null;
  readonly jobId: string;
  readonly eventType: string;
  readonly correlationId: string;
  readonly payloadJson: Readonly<Record<string, unknown>>;
  readonly status: OutboxStatus;
  readonly publishAttempts: number;
  readonly nextAttemptAt: string | null;
  readonly publishedAt: string | null;
  readonly lastErrorMessage: string | null;
  readonly createdAt: string;
}

export interface CommitGeneratedQrInput {
  readonly jobId: string;
  readonly ticketId: string;
  readonly tenantId: string;
  readonly eventRef: string | null;
  readonly externalTicketId: string;
  readonly orderRef: string | null;
  readonly expectedRowVersion: number | null;
  readonly ticketVersion: number;
  readonly expiresAt: string | null;
  readonly qrVersion: QrVersionRecord;
  readonly assets: readonly QrAssetRecord[];
  readonly auditLogs: readonly AuditLogRecord[];
  readonly outboxEvent: OutboxEventRecord;
  readonly nowIso: string;
}

export interface CommitInvalidationInput {
  readonly jobId: string;
  readonly ticketId: string;
  readonly tenantId: string;
  readonly externalTicketId: string;
  readonly commandVersion: number;
  readonly expectedRowVersion: number | null;
  readonly targetLifecycleStatus: Exclude<TicketLifecycleStatus, 'ACTIVE'>;
  readonly reasonCode: string;
  readonly assetsDeleted: boolean;
  readonly auditLogs: readonly AuditLogRecord[];
  readonly outboxEvent: OutboxEventRecord;
  readonly nowIso: string;
}

export interface MetadataRepository {
  findJobByEventId(eventId: string): Promise<GenerationJobRecord | null>;
  findJobByIdempotencyKey(idempotencyKey: string): Promise<GenerationJobRecord | null>;
  findJobById(jobId: string): Promise<GenerationJobRecord | null>;
  createJob(job: GenerationJobRecord): Promise<GenerationJobRecord>;
  claimJobLease(
    jobId: string,
    workerId: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<GenerationJobRecord | null>;
  updateJobStatus(
    jobId: string,
    patch: Partial<
      Pick<
        GenerationJobRecord,
        | 'status'
        | 'attemptCount'
        | 'nextRetryAt'
        | 'leaseOwner'
        | 'leaseExpiresAt'
        | 'lastErrorCode'
        | 'lastErrorMessage'
        | 'completedAt'
        | 'ticketId'
        | 'updatedAt'
      >
    >,
  ): Promise<GenerationJobRecord>;
  resetJobForReplay(jobId: string, nowIso: string): Promise<GenerationJobRecord>;
  recordAttempt(attempt: JobAttemptLogRecord): Promise<void>;
  listAttemptsByJobId(jobId: string): Promise<readonly JobAttemptLogRecord[]>;

  findTicket(tenantId: string, externalTicketId: string): Promise<TicketRecord | null>;
  findActiveQrVersion(ticketId: string): Promise<QrVersionRecord | null>;
  listAssetsByQrVersionId(qrVersionId: string): Promise<readonly QrAssetRecord[]>;

  commitGeneratedQr(input: CommitGeneratedQrInput): Promise<{
    readonly ticket: TicketRecord;
    readonly previousActiveVersion: number | null;
    readonly qrVersion: QrVersionRecord;
  }>;
  commitInvalidation(input: CommitInvalidationInput): Promise<{
    readonly ticket: TicketRecord;
    readonly invalidatedQrVersion: number | null;
  }>;

  appendAuditLog(entry: AuditLogRecord): Promise<void>;
  listAuditLogsByTicketId(ticketId: string): Promise<readonly AuditLogRecord[]>;

  enqueueOutboxEvent(event: OutboxEventRecord): Promise<void>;
  listPendingOutboxEvents(nowIso: string, limit: number): Promise<readonly OutboxEventRecord[]>;
  /**
   * Atomically reserves due events until `claimUntilIso`, so that concurrent relays never
   * pick up the same row. Unfinished claims become due again after that time.
   */
  claimPendingOutboxEvents(
    nowIso: string,
    claimUntilIso: string,
    limit: number,
  ): Promise<readonly OutboxEventRecord[]>;
  /** True when a stored asset row already points at this object. */
  isStorageKeyReferenced(bucket: string, key: string): Promise<boolean>;
  markOutboxPublished(eventId: string, publishedAt: string): Promise<void>;
  markOutboxFailed(
    eventId: string,
    publishAttempts: number,
    nextAttemptAt: string,
    errorMessage: string,
  ): Promise<void>;
}
