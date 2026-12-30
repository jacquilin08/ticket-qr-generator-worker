import { Counter, Gauge, Histogram, Registry } from 'prom-client';

export interface WorkerMetrics {
  readonly registry: Registry;
  readonly jobsProcessedTotal: Counter<'request_type' | 'outcome'>;
  readonly jobsSkippedTotal: Counter<'reason_code'>;
  readonly jobsDuplicateSkippedTotal: Counter<'layer'>;
  readonly jobsDlqRoutedTotal: Counter<'error_code'>;
  readonly retryAttemptsTotal: Counter<'error_code'>;
  readonly jobProcessingDurationSeconds: Histogram<'request_type'>;
  readonly storageUploadDurationSeconds: Histogram<'format'>;
  readonly outboxPendingCount: Gauge;
  getMetricsText(): Promise<string>;
}

/**
 * Creates an isolated Prometheus metrics registry aligned to API_CONTRACTS.md v0.2 §5.3.
 */
export function createMetrics(): WorkerMetrics {
  const registry = new Registry();

  const jobsProcessedTotal = new Counter({
    name: 'qr_jobs_processed_total',
    help: 'Total ticket QR jobs processed by request type and outcome.',
    labelNames: ['request_type', 'outcome'] as const,
    registers: [registry],
  });

  const jobsSkippedTotal = new Counter({
    name: 'qr_jobs_skipped_total',
    help: 'Total ticket QR jobs skipped due to non-error business rules.',
    labelNames: ['reason_code'] as const,
    registers: [registry],
  });

  const jobsDuplicateSkippedTotal = new Counter({
    name: 'qr_jobs_duplicate_skipped_total',
    help: 'Total duplicate requests skipped by deduplication layer.',
    labelNames: ['layer'] as const,
    registers: [registry],
  });

  const jobsDlqRoutedTotal = new Counter({
    name: 'qr_jobs_dlq_routed_total',
    help: 'Total failed jobs routed to the Dead Letter Queue.',
    labelNames: ['error_code'] as const,
    registers: [registry],
  });

  const retryAttemptsTotal = new Counter({
    name: 'qr_retry_attempts_total',
    help: 'Total retry attempts triggered by error code.',
    labelNames: ['error_code'] as const,
    registers: [registry],
  });

  const jobProcessingDurationSeconds = new Histogram({
    name: 'qr_job_processing_duration_seconds',
    help: 'End-to-end worker job processing duration in seconds.',
    labelNames: ['request_type'] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2.5, 5, 10],
    registers: [registry],
  });

  const storageUploadDurationSeconds = new Histogram({
    name: 'qr_storage_upload_duration_seconds',
    help: 'Object storage asset upload duration in seconds.',
    labelNames: ['format'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  const outboxPendingCount = new Gauge({
    name: 'qr_outbox_pending_count',
    help: 'Current number of pending transactional outbox events.',
    registers: [registry],
  });

  return {
    registry,
    jobsProcessedTotal,
    jobsSkippedTotal,
    jobsDuplicateSkippedTotal,
    jobsDlqRoutedTotal,
    retryAttemptsTotal,
    jobProcessingDurationSeconds,
    storageUploadDurationSeconds,
    outboxPendingCount,
    getMetricsText: () => registry.metrics(),
  };
}
