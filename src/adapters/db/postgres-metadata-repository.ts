import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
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
} from '../../ports/metadata-repository.js';

function toIso(value: Date | string | null): string | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : value;
}

function mapJob(row: Record<string, unknown>): GenerationJobRecord {
  return {
    id: String(row['id']),
    ticketId: (row['ticket_id'] as string | null) ?? null,
    idempotencyKey: String(row['idempotency_key']),
    eventId: String(row['event_id']),
    correlationId: String(row['correlation_id']),
    schemaVersion: String(row['schema_version']),
    requestType: row['request_type'] as GenerationJobRecord['requestType'],
    requestedVersion: (row['requested_version'] as number | null) ?? null,
    status: row['status'] as GenerationJobRecord['status'],
    attemptCount: Number(row['attempt_count']),
    maxAttempts: Number(row['max_attempts']),
    nextRetryAt: toIso(row['next_retry_at'] as Date | string | null),
    leaseOwner: (row['lease_owner'] as string | null) ?? null,
    leaseExpiresAt: toIso(row['lease_expires_at'] as Date | string | null),
    lastErrorCode: (row['last_error_code'] as string | null) ?? null,
    lastErrorMessage: (row['last_error_message'] as string | null) ?? null,
    requestedAt: toIso(row['requested_at'] as Date | string) ?? '',
    completedAt: toIso(row['completed_at'] as Date | string | null),
    createdAt: toIso(row['created_at'] as Date | string) ?? '',
    updatedAt: toIso(row['updated_at'] as Date | string) ?? '',
  };
}

function mapTicket(row: Record<string, unknown>): TicketRecord {
  return {
    id: String(row['id']),
    tenantId: String(row['tenant_id']),
    eventRef: (row['event_ref'] as string | null) ?? null,
    externalTicketId: String(row['external_ticket_id']),
    orderRef: (row['order_ref'] as string | null) ?? null,
    currentVersion: Number(row['current_version']),
    lifecycleStatus: row['lifecycle_status'] as TicketRecord['lifecycleStatus'],
    expiresAt: toIso(row['expires_at'] as Date | string | null),
    rowVersion: Number(row['row_version']),
    createdAt: toIso(row['created_at'] as Date | string) ?? '',
    updatedAt: toIso(row['updated_at'] as Date | string) ?? '',
  };
}

function mapQrVersion(row: Record<string, unknown>): QrVersionRecord {
  return {
    id: String(row['id']),
    ticketId: String(row['ticket_id']),
    ticketVersion: Number(row['ticket_version']),
    generatedByJobId: (row['generated_by_job_id'] as string | null) ?? null,
    signingKeyId: (row['signing_key_id'] as string | null) ?? null,
    payloadHashSha256: String(row['payload_hash_sha256']),
    payloadByteLength: Number(row['payload_byte_length']),
    humanReadableCode: (row['human_readable_code'] as string | null) ?? null,
    accessibleLabel: String(row['accessible_label']),
    errorCorrectionLevel: row['error_correction_level'] as QrVersionRecord['errorCorrectionLevel'],
    quietZoneModules: Number(row['quiet_zone_modules']),
    status: row['status'] as QrVersionRecord['status'],
    supersededAt: toIso(row['superseded_at'] as Date | string | null),
    invalidatedAt: toIso(row['invalidated_at'] as Date | string | null),
    invalidationReason: (row['invalidation_reason'] as string | null) ?? null,
    expiresAt: toIso(row['expires_at'] as Date | string | null),
    createdAt: toIso(row['created_at'] as Date | string) ?? '',
    updatedAt: toIso(row['updated_at'] as Date | string) ?? '',
  };
}

function mapAsset(row: Record<string, unknown>): QrAssetRecord {
  return {
    id: String(row['id']),
    qrVersionId: String(row['qr_version_id']),
    format: row['format'] as QrAssetRecord['format'],
    mimeType: row['mime_type'] as QrAssetRecord['mimeType'],
    storageBucket: String(row['storage_bucket']),
    storageKey: String(row['storage_key']),
    widthPx: (row['width_px'] as number | null) ?? null,
    heightPx: (row['height_px'] as number | null) ?? null,
    dpi: (row['dpi'] as number | null) ?? null,
    fileSizeBytes: Number(row['file_size_bytes']),
    checksumSha256: String(row['checksum_sha256']),
    storageStatus: row['storage_status'] as QrAssetRecord['storageStatus'],
    verifiedAt: toIso(row['verified_at'] as Date | string | null),
    deletedAt: toIso(row['deleted_at'] as Date | string | null),
    createdAt: toIso(row['created_at'] as Date | string) ?? '',
  };
}

function mapOutbox(r: Record<string, unknown>): OutboxEventRecord {
  return {
    id: String(r['id']),
    ticketId: (r['ticket_id'] as string | null) ?? null,
    jobId: String(r['job_id']),
    eventType: String(r['event_type']),
    correlationId: String(r['correlation_id']),
    payloadJson: r['payload_json'] as Readonly<Record<string, unknown>>,
    status: r['status'] as OutboxEventRecord['status'],
    publishAttempts: Number(r['publish_attempts']),
    nextAttemptAt: toIso(r['next_attempt_at'] as Date | string | null),
    publishedAt: toIso(r['published_at'] as Date | string | null),
    lastErrorMessage: (r['last_error_message'] as string | null) ?? null,
    createdAt: toIso(r['created_at'] as Date | string) ?? '',
  };
}

/**
 * Provisional PostgreSQL MetadataRepository using parameterized queries via `pg`.
 * Pending client confirmation of OQ-017.
 */
export class PostgresMetadataRepository implements MetadataRepository {
  constructor(private readonly pool: Pool) {}

  async findJobByEventId(eventId: string): Promise<GenerationJobRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM qr_generation_jobs WHERE event_id = $1 LIMIT 1',
      [eventId],
    );
    return res.rows[0] ? mapJob(res.rows[0] as Record<string, unknown>) : null;
  }

  async findJobByIdempotencyKey(idempotencyKey: string): Promise<GenerationJobRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM qr_generation_jobs WHERE idempotency_key = $1 LIMIT 1',
      [idempotencyKey],
    );
    return res.rows[0] ? mapJob(res.rows[0] as Record<string, unknown>) : null;
  }

  async findJobById(jobId: string): Promise<GenerationJobRecord | null> {
    const res = await this.pool.query('SELECT * FROM qr_generation_jobs WHERE id = $1 LIMIT 1', [
      jobId,
    ]);
    return res.rows[0] ? mapJob(res.rows[0] as Record<string, unknown>) : null;
  }

  async createJob(job: GenerationJobRecord): Promise<GenerationJobRecord> {
    const res = await this.pool.query(
      `INSERT INTO qr_generation_jobs (
        id, ticket_id, idempotency_key, event_id, correlation_id, schema_version,
        request_type, requested_version, status, attempt_count, max_attempts,
        next_retry_at, lease_owner, lease_expires_at, last_error_code, last_error_message,
        requested_at, completed_at, created_at, updated_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
      ) RETURNING *`,
      [
        job.id,
        job.ticketId,
        job.idempotencyKey,
        job.eventId,
        job.correlationId,
        job.schemaVersion,
        job.requestType,
        job.requestedVersion,
        job.status,
        job.attemptCount,
        job.maxAttempts,
        job.nextRetryAt,
        job.leaseOwner,
        job.leaseExpiresAt,
        job.lastErrorCode,
        job.lastErrorMessage,
        job.requestedAt,
        job.completedAt,
        job.createdAt,
        job.updatedAt,
      ],
    );
    return mapJob(res.rows[0] as Record<string, unknown>);
  }

  async claimJobLease(
    jobId: string,
    workerId: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<GenerationJobRecord | null> {
    const res = await this.pool.query(
      `UPDATE qr_generation_jobs
       SET status = 'PROCESSING',
           lease_owner = $2,
           lease_expires_at = $3,
           attempt_count = attempt_count + 1,
           updated_at = $4
       WHERE id = $1
         AND status NOT IN ('COMPLETED', 'SKIPPED')
         AND (status <> 'PROCESSING' OR lease_expires_at IS NULL OR lease_expires_at <= $4)
       RETURNING *`,
      [jobId, workerId, leaseExpiresAt, nowIso],
    );
    return res.rows[0] ? mapJob(res.rows[0] as Record<string, unknown>) : null;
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
    // Write only the fields present in the patch; an explicit null clears a column.
    const columns = {
      status: 'status',
      attemptCount: 'attempt_count',
      nextRetryAt: 'next_retry_at',
      leaseOwner: 'lease_owner',
      leaseExpiresAt: 'lease_expires_at',
      lastErrorCode: 'last_error_code',
      lastErrorMessage: 'last_error_message',
      completedAt: 'completed_at',
      ticketId: 'ticket_id',
      updatedAt: 'updated_at',
    } as const;
    const values: unknown[] = [jobId];
    const assignments: string[] = [];
    for (const [field, column] of Object.entries(columns)) {
      const value = patch[field as keyof typeof columns];
      if (value !== undefined) {
        values.push(value);
        assignments.push(`${column} = $${values.length}`);
      }
    }
    if (patch.updatedAt === undefined) {
      assignments.push('updated_at = NOW()');
    }
    const res = await this.pool.query(
      `UPDATE qr_generation_jobs SET ${assignments.join(', ')} WHERE id = $1 RETURNING *`,
      values,
    );
    if (!res.rows[0]) {
      throw new Error(`Job not found: ${jobId}`);
    }
    return mapJob(res.rows[0] as Record<string, unknown>);
  }

  async resetJobForReplay(jobId: string, nowIso: string): Promise<GenerationJobRecord> {
    const res = await this.pool.query(
      `UPDATE qr_generation_jobs
       SET status = 'PENDING',
           attempt_count = 0,
           next_retry_at = NULL,
           lease_owner = NULL,
           lease_expires_at = NULL,
           completed_at = NULL,
           updated_at = $2
       WHERE id = $1
       RETURNING *`,
      [jobId, nowIso],
    );
    if (!res.rows[0]) {
      throw new Error(`Job not found: ${jobId}`);
    }
    return mapJob(res.rows[0] as Record<string, unknown>);
  }

  async recordAttempt(attempt: JobAttemptLogRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO job_attempt_logs (
        id, job_id, attempt_number, worker_id, outcome, error_code,
        error_detail, is_retryable, started_at, finished_at, duration_ms
      ) VALUES (
        $1, $2,
        GREATEST($3::int, COALESCE(
          (SELECT MAX(attempt_number) + 1 FROM job_attempt_logs WHERE job_id = $2::uuid), 1)),
        $4,$5,$6,$7,$8,$9,$10,$11
      )`,
      [
        attempt.id,
        attempt.jobId,
        attempt.attemptNumber,
        attempt.workerId,
        attempt.outcome,
        attempt.errorCode,
        attempt.errorDetail,
        attempt.isRetryable,
        attempt.startedAt,
        attempt.finishedAt,
        attempt.durationMs,
      ],
    );
  }

  async listAttemptsByJobId(jobId: string): Promise<readonly JobAttemptLogRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM job_attempt_logs WHERE job_id = $1 ORDER BY attempt_number ASC',
      [jobId],
    );
    return res.rows.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        id: String(r['id']),
        jobId: String(r['job_id']),
        attemptNumber: Number(r['attempt_number']),
        workerId: String(r['worker_id']),
        outcome: r['outcome'] as JobAttemptLogRecord['outcome'],
        errorCode: (r['error_code'] as string | null) ?? null,
        errorDetail: (r['error_detail'] as string | null) ?? null,
        isRetryable: (r['is_retryable'] as boolean | null) ?? null,
        startedAt: toIso(r['started_at'] as Date | string) ?? '',
        finishedAt: toIso(r['finished_at'] as Date | string | null),
        durationMs: (r['duration_ms'] as number | null) ?? null,
      };
    });
  }

  async findTicket(tenantId: string, externalTicketId: string): Promise<TicketRecord | null> {
    const res = await this.pool.query(
      'SELECT * FROM tickets WHERE tenant_id = $1 AND external_ticket_id = $2 LIMIT 1',
      [tenantId, externalTicketId],
    );
    return res.rows[0] ? mapTicket(res.rows[0] as Record<string, unknown>) : null;
  }

  async findActiveQrVersion(ticketId: string): Promise<QrVersionRecord | null> {
    const res = await this.pool.query(
      "SELECT * FROM ticket_qr_versions WHERE ticket_id = $1 AND status = 'ACTIVE' LIMIT 1",
      [ticketId],
    );
    return res.rows[0] ? mapQrVersion(res.rows[0] as Record<string, unknown>) : null;
  }

  async listAssetsByQrVersionId(qrVersionId: string): Promise<readonly QrAssetRecord[]> {
    const res = await this.pool.query('SELECT * FROM qr_assets WHERE qr_version_id = $1', [
      qrVersionId,
    ]);
    return res.rows.map((row) => mapAsset(row as Record<string, unknown>));
  }

  async commitGeneratedQr(input: CommitGeneratedQrInput): Promise<{
    readonly ticket: TicketRecord;
    readonly previousActiveVersion: number | null;
    readonly qrVersion: QrVersionRecord;
  }> {
    return this.withTransaction(async (client) => {
      const existingRes = await client.query(
        'SELECT * FROM tickets WHERE tenant_id = $1 AND external_ticket_id = $2 FOR UPDATE',
        [input.tenantId, input.externalTicketId],
      );

      let ticket: TicketRecord;
      if (existingRes.rows[0]) {
        const current = mapTicket(existingRes.rows[0] as Record<string, unknown>);
        if (input.expectedRowVersion !== null && current.rowVersion !== input.expectedRowVersion) {
          const err = new Error('Optimistic concurrency conflict');
          err.name = 'OptimisticLockError';
          throw err;
        }
        const updated = await client.query(
          `UPDATE tickets
           SET current_version = GREATEST(current_version, $2),
               event_ref = COALESCE($3, event_ref),
               order_ref = COALESCE($4, order_ref),
               expires_at = COALESCE($5, expires_at),
               row_version = row_version + 1,
               updated_at = $6
           WHERE id = $1
           RETURNING *`,
          [
            current.id,
            input.ticketVersion,
            input.eventRef,
            input.orderRef,
            input.expiresAt,
            input.nowIso,
          ],
        );
        ticket = mapTicket(updated.rows[0] as Record<string, unknown>);
      } else {
        const inserted = await client.query(
          `INSERT INTO tickets (
            id, tenant_id, event_ref, external_ticket_id, order_ref,
            current_version, lifecycle_status, expires_at, row_version, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7,1,$8,$8)
          RETURNING *`,
          [
            input.ticketId,
            input.tenantId,
            input.eventRef,
            input.externalTicketId,
            input.orderRef,
            input.ticketVersion,
            input.expiresAt,
            input.nowIso,
          ],
        );
        ticket = mapTicket(inserted.rows[0] as Record<string, unknown>);
      }

      const prevRes = await client.query(
        `UPDATE ticket_qr_versions
         SET status = 'SUPERSEDED', superseded_at = $2, updated_at = $2
         WHERE ticket_id = $1 AND status = 'ACTIVE'
         RETURNING ticket_version`,
        [ticket.id, input.nowIso],
      );
      const previousActiveVersion = prevRes.rows[0]
        ? Number((prevRes.rows[0] as Record<string, unknown>)['ticket_version'])
        : null;

      const qrRes = await client.query(
        `INSERT INTO ticket_qr_versions (
          id, ticket_id, ticket_version, generated_by_job_id, signing_key_id,
          payload_hash_sha256, payload_byte_length, human_readable_code, accessible_label,
          error_correction_level, quiet_zone_modules, status, expires_at, created_at, updated_at
        ) VALUES (
          $1,$2,$3,$4,(SELECT id FROM signing_keys WHERE key_id = $5),
          $6,$7,$8,$9,$10,$11,'ACTIVE',$12,$13,$13
        )
        RETURNING *`,
        [
          input.qrVersion.id,
          ticket.id,
          input.qrVersion.ticketVersion,
          input.qrVersion.generatedByJobId,
          input.qrVersion.signingKeyId,
          input.qrVersion.payloadHashSha256,
          input.qrVersion.payloadByteLength,
          input.qrVersion.humanReadableCode,
          input.qrVersion.accessibleLabel,
          input.qrVersion.errorCorrectionLevel,
          input.qrVersion.quietZoneModules,
          input.qrVersion.expiresAt,
          input.nowIso,
        ],
      );

      for (const asset of input.assets) {
        await client.query(
          `INSERT INTO qr_assets (
            id, qr_version_id, format, mime_type, storage_bucket, storage_key,
            width_px, height_px, dpi, file_size_bytes, checksum_sha256,
            storage_status, verified_at, deleted_at, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'STORED',$12,NULL,$13)`,
          [
            asset.id,
            input.qrVersion.id,
            asset.format,
            asset.mimeType,
            asset.storageBucket,
            asset.storageKey,
            asset.widthPx,
            asset.heightPx,
            asset.dpi,
            asset.fileSizeBytes,
            asset.checksumSha256,
            asset.verifiedAt,
            input.nowIso,
          ],
        );
      }

      await client.query(
        `UPDATE qr_generation_jobs
         SET ticket_id = $2, status = 'COMPLETED', lease_owner = NULL, lease_expires_at = NULL,
             next_retry_at = NULL, last_error_code = NULL, last_error_message = NULL,
             completed_at = $3, updated_at = $3
         WHERE id = $1`,
        [input.jobId, ticket.id, input.nowIso],
      );

      for (const audit of input.auditLogs) {
        await this.insertAudit(client, { ...audit, ticketId: ticket.id });
      }

      await this.insertOutbox(client, { ...input.outboxEvent, ticketId: ticket.id });

      return {
        ticket,
        previousActiveVersion,
        qrVersion: {
          ...mapQrVersion(qrRes.rows[0] as Record<string, unknown>),
          signingKeyId: input.qrVersion.signingKeyId,
        },
      };
    });
  }

  async commitInvalidation(input: CommitInvalidationInput): Promise<{
    readonly ticket: TicketRecord;
    readonly invalidatedQrVersion: number | null;
  }> {
    return this.withTransaction(async (client) => {
      const existingRes = await client.query(
        'SELECT * FROM tickets WHERE tenant_id = $1 AND external_ticket_id = $2 FOR UPDATE',
        [input.tenantId, input.externalTicketId],
      );

      let ticket: TicketRecord;
      if (existingRes.rows[0]) {
        const current = mapTicket(existingRes.rows[0] as Record<string, unknown>);
        if (input.expectedRowVersion !== null && current.rowVersion !== input.expectedRowVersion) {
          const err = new Error('Optimistic concurrency conflict');
          err.name = 'OptimisticLockError';
          throw err;
        }
        const updated = await client.query(
          `UPDATE tickets
           SET current_version = GREATEST(current_version, $2),
               lifecycle_status = $3,
               row_version = row_version + 1,
               updated_at = $4
           WHERE id = $1
           RETURNING *`,
          [current.id, input.commandVersion, input.targetLifecycleStatus, input.nowIso],
        );
        ticket = mapTicket(updated.rows[0] as Record<string, unknown>);
      } else {
        const inserted = await client.query(
          `INSERT INTO tickets (
            id, tenant_id, external_ticket_id, current_version, lifecycle_status,
            row_version, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,1,$6,$6)
          RETURNING *`,
          [
            input.ticketId,
            input.tenantId,
            input.externalTicketId,
            input.commandVersion,
            input.targetLifecycleStatus,
            input.nowIso,
          ],
        );
        ticket = mapTicket(inserted.rows[0] as Record<string, unknown>);
      }

      const invRes = await client.query(
        `UPDATE ticket_qr_versions
         SET status = 'INVALIDATED', invalidated_at = $2, invalidation_reason = $3, updated_at = $2
         WHERE ticket_id = $1 AND status = 'ACTIVE'
         RETURNING id, ticket_version`,
        [ticket.id, input.nowIso, input.reasonCode],
      );

      let invalidatedQrVersion: number | null = null;
      if (invRes.rows[0]) {
        const invRow = invRes.rows[0] as Record<string, unknown>;
        invalidatedQrVersion = Number(invRow['ticket_version']);
        if (input.assetsDeleted) {
          await client.query(
            `UPDATE qr_assets
             SET storage_status = 'DELETED', deleted_at = $2
             WHERE qr_version_id = $1 AND storage_status <> 'DELETED'`,
            [String(invRow['id']), input.nowIso],
          );
        }
      }

      await client.query(
        `UPDATE qr_generation_jobs
         SET ticket_id = $2, status = 'COMPLETED', lease_owner = NULL, lease_expires_at = NULL,
             next_retry_at = NULL, last_error_code = NULL, last_error_message = NULL,
             completed_at = $3, updated_at = $3
         WHERE id = $1`,
        [input.jobId, ticket.id, input.nowIso],
      );

      for (const audit of input.auditLogs) {
        await this.insertAudit(client, { ...audit, ticketId: ticket.id });
      }

      await this.insertOutbox(client, { ...input.outboxEvent, ticketId: ticket.id });

      return { ticket, invalidatedQrVersion };
    });
  }

  async appendAuditLog(entry: AuditLogRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO qr_audit_logs (
        id, ticket_id, qr_version_id, job_id, action, outcome, actor_type, actor_id,
        previous_status, new_status, reason_code, correlation_id, metadata_json, occurred_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        entry.id,
        entry.ticketId,
        entry.qrVersionId,
        entry.jobId,
        entry.action,
        entry.outcome,
        entry.actorType,
        entry.actorId,
        entry.previousStatus,
        entry.newStatus,
        entry.reasonCode,
        entry.correlationId,
        entry.metadataJson ? JSON.stringify(entry.metadataJson) : null,
        entry.occurredAt,
      ],
    );
  }

  async listAuditLogsByTicketId(ticketId: string): Promise<readonly AuditLogRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM qr_audit_logs WHERE ticket_id = $1 ORDER BY occurred_at ASC',
      [ticketId],
    );
    return res.rows.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        id: String(r['id']),
        ticketId: (r['ticket_id'] as string | null) ?? null,
        qrVersionId: (r['qr_version_id'] as string | null) ?? null,
        jobId: (r['job_id'] as string | null) ?? null,
        action: r['action'] as AuditLogRecord['action'],
        outcome: r['outcome'] as AuditLogRecord['outcome'],
        actorType: r['actor_type'] as AuditLogRecord['actorType'],
        actorId: String(r['actor_id']),
        previousStatus: (r['previous_status'] as string | null) ?? null,
        newStatus: (r['new_status'] as string | null) ?? null,
        reasonCode: (r['reason_code'] as string | null) ?? null,
        correlationId: String(r['correlation_id']),
        metadataJson: (r['metadata_json'] as Readonly<Record<string, unknown>> | null) ?? null,
        occurredAt: toIso(r['occurred_at'] as Date | string) ?? '',
      };
    });
  }

  async enqueueOutboxEvent(event: OutboxEventRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO outbox_events (
        id, ticket_id, job_id, event_type, correlation_id, payload_json,
        status, publish_attempts, next_attempt_at, published_at, last_error_message, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        event.id,
        event.ticketId,
        event.jobId,
        event.eventType,
        event.correlationId,
        JSON.stringify(event.payloadJson),
        event.status,
        event.publishAttempts,
        event.nextAttemptAt,
        event.publishedAt,
        event.lastErrorMessage,
        event.createdAt,
      ],
    );
  }

  async listPendingOutboxEvents(
    nowIso: string,
    limit: number,
  ): Promise<readonly OutboxEventRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM outbox_events
       WHERE status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
       ORDER BY created_at ASC
       LIMIT $2`,
      [nowIso, limit],
    );
    return res.rows.map((row) => mapOutbox(row as Record<string, unknown>));
  }

  async claimPendingOutboxEvents(
    nowIso: string,
    claimUntilIso: string,
    limit: number,
  ): Promise<readonly OutboxEventRecord[]> {
    const res = await this.pool.query(
      `UPDATE outbox_events SET next_attempt_at = $2
       WHERE id IN (
         SELECT id FROM outbox_events
         WHERE status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
         ORDER BY created_at ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [nowIso, claimUntilIso, limit],
    );
    return res.rows
      .map((row) => mapOutbox(row as Record<string, unknown>))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async isStorageKeyReferenced(bucket: string, key: string): Promise<boolean> {
    const res = await this.pool.query(
      'SELECT 1 FROM qr_assets WHERE storage_bucket = $1 AND storage_key = $2 LIMIT 1',
      [bucket, key],
    );
    return res.rows.length > 0;
  }

  /** Registers the active key so QR versions can reference it; rejects a changed key. */
  async ensureSigningKey(keyId: string, fingerprint: string): Promise<void> {
    const ref = `local-file:sha256:${fingerprint}`;
    await this.pool.query(
      `INSERT INTO signing_keys
         (id, key_id, algorithm, kms_key_ref, status, valid_from, created_at, updated_at)
       VALUES ($1, $2, 'Ed25519', $3, 'ACTIVE', NOW(), NOW(), NOW())
       ON CONFLICT (key_id) DO NOTHING`,
      [randomUUID(), keyId, ref],
    );
    const res = await this.pool.query('SELECT kms_key_ref FROM signing_keys WHERE key_id = $1', [
      keyId,
    ]);
    if ((res.rows[0] as Record<string, unknown> | undefined)?.['kms_key_ref'] !== ref) {
      throw new Error(`Signing key ${keyId} does not match the registered key. Use a new key id.`);
    }
  }

  async markOutboxPublished(eventId: string, publishedAt: string): Promise<void> {
    await this.pool.query(
      `UPDATE outbox_events
       SET status = 'PUBLISHED', published_at = $2, last_error_message = NULL
       WHERE id = $1`,
      [eventId, publishedAt],
    );
  }

  async markOutboxFailed(
    eventId: string,
    publishAttempts: number,
    nextAttemptAt: string,
    errorMessage: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE outbox_events
       SET publish_attempts = $2, next_attempt_at = $3, last_error_message = $4
       WHERE id = $1`,
      [eventId, publishAttempts, nextAttemptAt, errorMessage],
    );
  }

  private async insertAudit(client: PoolClient, entry: AuditLogRecord): Promise<void> {
    await client.query(
      `INSERT INTO qr_audit_logs (
        id, ticket_id, qr_version_id, job_id, action, outcome, actor_type, actor_id,
        previous_status, new_status, reason_code, correlation_id, metadata_json, occurred_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        entry.id,
        entry.ticketId,
        entry.qrVersionId,
        entry.jobId,
        entry.action,
        entry.outcome,
        entry.actorType,
        entry.actorId,
        entry.previousStatus,
        entry.newStatus,
        entry.reasonCode,
        entry.correlationId,
        entry.metadataJson ? JSON.stringify(entry.metadataJson) : null,
        entry.occurredAt,
      ],
    );
  }

  private async insertOutbox(client: PoolClient, event: OutboxEventRecord): Promise<void> {
    await client.query(
      `INSERT INTO outbox_events (
        id, ticket_id, job_id, event_type, correlation_id, payload_json,
        status, publish_attempts, next_attempt_at, published_at, last_error_message, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        event.id,
        event.ticketId,
        event.jobId,
        event.eventType,
        event.correlationId,
        JSON.stringify(event.payloadJson),
        event.status,
        event.publishAttempts,
        event.nextAttemptAt,
        event.publishedAt,
        event.lastErrorMessage,
        event.createdAt,
      ],
    );
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
