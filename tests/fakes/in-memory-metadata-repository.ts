import type {
  AuditLogRecord,
  CommitGeneratedQrInput,
  CommitInvalidationInput,
  GenerationJobRecord,
  JobAttemptLogRecord,
  MetadataRepository,
  OutboxEventRecord,
  QrAssetRecord,
  QrVersionRecord,
  TicketRecord,
} from '../../src/ports/metadata-repository.js';

export class UniqueConstraintError extends Error {
  constructor(constraint: string) {
    super(`Unique constraint violation: ${constraint}`);
    this.name = 'UniqueConstraintError';
  }
}

export class OptimisticLockError extends Error {
  constructor() {
    super('Optimistic concurrency conflict');
    this.name = 'OptimisticLockError';
  }
}

/**
 * In-memory MetadataRepository simulating PostgreSQL uniqueness constraints,
 * partial unique ACTIVE QR index, optimistic row_version locking, leases, and outbox.
 */
export class InMemoryMetadataRepository implements MetadataRepository {
  readonly tickets = new Map<string, TicketRecord>();
  readonly qrVersions = new Map<string, QrVersionRecord>();
  readonly qrAssets = new Map<string, QrAssetRecord>();
  readonly jobs = new Map<string, GenerationJobRecord>();
  readonly attempts: JobAttemptLogRecord[] = [];
  readonly auditLogs: AuditLogRecord[] = [];
  readonly outboxEvents = new Map<string, OutboxEventRecord>();

  failNextCommitError: Error | null = null;

  async findJobByEventId(eventId: string): Promise<GenerationJobRecord | null> {
    for (const job of this.jobs.values()) {
      if (job.eventId === eventId) {
        return job;
      }
    }
    return null;
  }

  async findJobByIdempotencyKey(idempotencyKey: string): Promise<GenerationJobRecord | null> {
    for (const job of this.jobs.values()) {
      if (job.idempotencyKey === idempotencyKey) {
        return job;
      }
    }
    return null;
  }

  async findJobById(jobId: string): Promise<GenerationJobRecord | null> {
    return this.jobs.get(jobId) ?? null;
  }

  async createJob(job: GenerationJobRecord): Promise<GenerationJobRecord> {
    const existing = await this.findJobByIdempotencyKey(job.idempotencyKey);
    if (existing) {
      throw new UniqueConstraintError('uq_jobs_idempotency_key');
    }
    this.jobs.set(job.id, job);
    return job;
  }

  async claimJobLease(
    jobId: string,
    workerId: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<GenerationJobRecord | null> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return null;
    }

    const leaseActive =
      job.status === 'PROCESSING' &&
      job.leaseExpiresAt !== null &&
      Date.parse(job.leaseExpiresAt) > Date.parse(nowIso);

    if (leaseActive) {
      return null;
    }

    if (job.status === 'COMPLETED' || job.status === 'SKIPPED') {
      return null;
    }

    const updated: GenerationJobRecord = {
      ...job,
      status: 'PROCESSING',
      leaseOwner: workerId,
      leaseExpiresAt,
      attemptCount: job.attemptCount + 1,
      updatedAt: nowIso,
    };
    this.jobs.set(jobId, updated);
    return updated;
  }

  async updateJobStatus(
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
  ): Promise<GenerationJobRecord> {
    const existing = this.jobs.get(jobId);
    if (!existing) {
      throw new Error(`Job not found: ${jobId}`);
    }
    const updated: GenerationJobRecord = { ...existing, ...patch };
    this.jobs.set(jobId, updated);
    return updated;
  }

  async resetJobForReplay(jobId: string, nowIso: string): Promise<GenerationJobRecord> {
    const existing = this.jobs.get(jobId);
    if (!existing) {
      throw new Error(`Job not found: ${jobId}`);
    }
    const updated: GenerationJobRecord = {
      ...existing,
      status: 'PENDING',
      attemptCount: 0,
      nextRetryAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      completedAt: null,
      updatedAt: nowIso,
    };
    this.jobs.set(jobId, updated);
    return updated;
  }

  async recordAttempt(attempt: JobAttemptLogRecord): Promise<void> {
    this.attempts.push(attempt);
  }

  async listAttemptsByJobId(jobId: string): Promise<readonly JobAttemptLogRecord[]> {
    return this.attempts.filter((attempt) => attempt.jobId === jobId);
  }

  async findTicket(tenantId: string, externalTicketId: string): Promise<TicketRecord | null> {
    for (const ticket of this.tickets.values()) {
      if (ticket.tenantId === tenantId && ticket.externalTicketId === externalTicketId) {
        return ticket;
      }
    }
    return null;
  }

  async findActiveQrVersion(ticketId: string): Promise<QrVersionRecord | null> {
    for (const qr of this.qrVersions.values()) {
      if (qr.ticketId === ticketId && qr.status === 'ACTIVE') {
        return qr;
      }
    }
    return null;
  }

  async listAssetsByQrVersionId(qrVersionId: string): Promise<readonly QrAssetRecord[]> {
    return Array.from(this.qrAssets.values()).filter((asset) => asset.qrVersionId === qrVersionId);
  }

  async commitGeneratedQr(input: CommitGeneratedQrInput): Promise<{
    readonly ticket: TicketRecord;
    readonly previousActiveVersion: number | null;
    readonly qrVersion: QrVersionRecord;
  }> {
    if (this.failNextCommitError) {
      const err = this.failNextCommitError;
      this.failNextCommitError = null;
      throw err;
    }

    const existingTicket = await this.findTicket(input.tenantId, input.externalTicketId);
    if (
      existingTicket &&
      input.expectedRowVersion !== null &&
      existingTicket.rowVersion !== input.expectedRowVersion
    ) {
      throw new OptimisticLockError();
    }

    // Supersede existing active QR version if present
    let previousActiveVersion: number | null = null;
    const effectiveTicketId = existingTicket ? existingTicket.id : input.ticketId;

    for (const qr of this.qrVersions.values()) {
      if (qr.ticketId === effectiveTicketId && qr.status === 'ACTIVE') {
        previousActiveVersion = qr.ticketVersion;
        this.qrVersions.set(qr.id, {
          ...qr,
          status: 'SUPERSEDED',
          supersededAt: input.nowIso,
          updatedAt: input.nowIso,
        });
      }
    }

    const ticket: TicketRecord = existingTicket
      ? {
          ...existingTicket,
          eventRef: input.eventRef ?? existingTicket.eventRef,
          orderRef: input.orderRef ?? existingTicket.orderRef,
          currentVersion: Math.max(existingTicket.currentVersion, input.ticketVersion),
          expiresAt: input.expiresAt ?? existingTicket.expiresAt,
          rowVersion: existingTicket.rowVersion + 1,
          updatedAt: input.nowIso,
        }
      : {
          id: input.ticketId,
          tenantId: input.tenantId,
          eventRef: input.eventRef,
          externalTicketId: input.externalTicketId,
          orderRef: input.orderRef,
          currentVersion: input.ticketVersion,
          lifecycleStatus: 'ACTIVE',
          expiresAt: input.expiresAt,
          rowVersion: 1,
          createdAt: input.nowIso,
          updatedAt: input.nowIso,
        };

    this.tickets.set(ticket.id, ticket);

    const qrVersion: QrVersionRecord = { ...input.qrVersion, ticketId: ticket.id };
    this.qrVersions.set(qrVersion.id, qrVersion);

    for (const asset of input.assets) {
      this.qrAssets.set(asset.id, asset);
    }

    await this.updateJobStatus(input.jobId, {
      ticketId: ticket.id,
      status: 'COMPLETED',
      leaseOwner: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      completedAt: input.nowIso,
      updatedAt: input.nowIso,
    });

    for (const audit of input.auditLogs) {
      this.auditLogs.push({ ...audit, ticketId: ticket.id });
    }

    this.outboxEvents.set(input.outboxEvent.id, {
      ...input.outboxEvent,
      ticketId: ticket.id,
    });

    return { ticket, previousActiveVersion, qrVersion };
  }

  async commitInvalidation(input: CommitInvalidationInput): Promise<{
    readonly ticket: TicketRecord;
    readonly invalidatedQrVersion: number | null;
  }> {
    if (this.failNextCommitError) {
      const err = this.failNextCommitError;
      this.failNextCommitError = null;
      throw err;
    }

    const existingTicket = await this.findTicket(input.tenantId, input.externalTicketId);
    if (
      existingTicket &&
      input.expectedRowVersion !== null &&
      existingTicket.rowVersion !== input.expectedRowVersion
    ) {
      throw new OptimisticLockError();
    }

    const effectiveTicketId = existingTicket ? existingTicket.id : input.ticketId;

    const ticket: TicketRecord = existingTicket
      ? {
          ...existingTicket,
          currentVersion: Math.max(existingTicket.currentVersion, input.commandVersion),
          lifecycleStatus: input.targetLifecycleStatus,
          rowVersion: existingTicket.rowVersion + 1,
          updatedAt: input.nowIso,
        }
      : {
          id: input.ticketId,
          tenantId: input.tenantId,
          eventRef: null,
          externalTicketId: input.externalTicketId,
          orderRef: null,
          currentVersion: input.commandVersion,
          lifecycleStatus: input.targetLifecycleStatus,
          expiresAt: null,
          rowVersion: 1,
          createdAt: input.nowIso,
          updatedAt: input.nowIso,
        };

    this.tickets.set(ticket.id, ticket);

    let invalidatedQrVersion: number | null = null;
    for (const qr of this.qrVersions.values()) {
      if (qr.ticketId === effectiveTicketId && qr.status === 'ACTIVE') {
        invalidatedQrVersion = qr.ticketVersion;
        this.qrVersions.set(qr.id, {
          ...qr,
          status: 'INVALIDATED',
          invalidatedAt: input.nowIso,
          invalidationReason: input.reasonCode,
          updatedAt: input.nowIso,
        });

        if (input.assetsDeleted) {
          for (const asset of this.qrAssets.values()) {
            if (asset.qrVersionId === qr.id && asset.storageStatus !== 'DELETED') {
              this.qrAssets.set(asset.id, {
                ...asset,
                storageStatus: 'DELETED',
                deletedAt: input.nowIso,
              });
            }
          }
        }
      }
    }

    await this.updateJobStatus(input.jobId, {
      ticketId: ticket.id,
      status: 'COMPLETED',
      leaseOwner: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      completedAt: input.nowIso,
      updatedAt: input.nowIso,
    });

    for (const audit of input.auditLogs) {
      this.auditLogs.push({ ...audit, ticketId: ticket.id });
    }

    this.outboxEvents.set(input.outboxEvent.id, {
      ...input.outboxEvent,
      ticketId: ticket.id,
    });

    return { ticket, invalidatedQrVersion };
  }

  async appendAuditLog(entry: AuditLogRecord): Promise<void> {
    this.auditLogs.push(entry);
  }

  async listAuditLogsByTicketId(ticketId: string): Promise<readonly AuditLogRecord[]> {
    return this.auditLogs.filter((entry) => entry.ticketId === ticketId);
  }

  async enqueueOutboxEvent(event: OutboxEventRecord): Promise<void> {
    this.outboxEvents.set(event.id, event);
  }

  async listPendingOutboxEvents(
    nowIso: string,
    limit: number,
  ): Promise<readonly OutboxEventRecord[]> {
    const nowMs = Date.parse(nowIso);
    return Array.from(this.outboxEvents.values())
      .filter((event) => {
        if (event.status !== 'PENDING') {
          return false;
        }
        return event.nextAttemptAt === null || Date.parse(event.nextAttemptAt) <= nowMs;
      })
      .slice(0, limit);
  }

  async claimPendingOutboxEvents(
    nowIso: string,
    claimUntilIso: string,
    limit: number,
  ): Promise<readonly OutboxEventRecord[]> {
    // Select and mark without awaiting, which mirrors the atomic SQL claim.
    const nowMs = Date.parse(nowIso);
    const due = Array.from(this.outboxEvents.values())
      .filter(
        (e) =>
          e.status === 'PENDING' &&
          (e.nextAttemptAt === null || Date.parse(e.nextAttemptAt) <= nowMs),
      )
      .slice(0, limit);
    for (const event of due) {
      this.outboxEvents.set(event.id, { ...event, nextAttemptAt: claimUntilIso });
    }
    return due;
  }

  async isStorageKeyReferenced(bucket: string, key: string): Promise<boolean> {
    return Array.from(this.qrAssets.values()).some(
      (a) => a.storageBucket === bucket && a.storageKey === key,
    );
  }

  async markOutboxPublished(eventId: string, publishedAt: string): Promise<void> {
    const existing = this.outboxEvents.get(eventId);
    if (!existing) {
      return;
    }
    this.outboxEvents.set(eventId, {
      ...existing,
      status: 'PUBLISHED',
      publishedAt,
      lastErrorMessage: null,
    });
  }

  async markOutboxFailed(
    eventId: string,
    publishAttempts: number,
    nextAttemptAt: string,
    errorMessage: string,
  ): Promise<void> {
    const existing = this.outboxEvents.get(eventId);
    if (!existing) {
      return;
    }
    this.outboxEvents.set(eventId, {
      ...existing,
      status: 'PENDING',
      publishAttempts,
      nextAttemptAt,
      lastErrorMessage: errorMessage,
    });
  }
}
