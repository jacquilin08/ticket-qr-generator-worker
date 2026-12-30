import { describe, expect, it } from 'vitest';
import { createMetrics } from '../../../src/observability/metrics.js';

describe('observability metrics (prom-client)', () => {
  it('records processed, skipped, duplicate, DLQ, retry, and duration metrics', async () => {
    const metrics = createMetrics();

    metrics.jobsProcessedTotal.inc({ request_type: 'GENERATE', outcome: 'COMPLETED' });
    metrics.jobsSkippedTotal.inc({ reason_code: 'TICKET_EXPIRED' });
    metrics.jobsDuplicateSkippedTotal.inc({ layer: 'event_id' });
    metrics.jobsDlqRoutedTotal.inc({ error_code: 'STORAGE_UNAVAILABLE' });
    metrics.retryAttemptsTotal.inc({ error_code: 'STORAGE_UNAVAILABLE' });
    metrics.jobProcessingDurationSeconds.observe({ request_type: 'GENERATE' }, 0.42);
    metrics.storageUploadDurationSeconds.observe({ format: 'PNG' }, 0.12);
    metrics.outboxPendingCount.set(3);

    const output = await metrics.getMetricsText();

    expect(output).toContain(
      'qr_jobs_processed_total{request_type="GENERATE",outcome="COMPLETED"} 1',
    );
    expect(output).toContain('qr_jobs_skipped_total{reason_code="TICKET_EXPIRED"} 1');
    expect(output).toContain('qr_jobs_duplicate_skipped_total{layer="event_id"} 1');
    expect(output).toContain('qr_jobs_dlq_routed_total{error_code="STORAGE_UNAVAILABLE"} 1');
    expect(output).toContain('qr_retry_attempts_total{error_code="STORAGE_UNAVAILABLE"} 1');
    expect(output).toContain('qr_job_processing_duration_seconds_count{request_type="GENERATE"} 1');
    expect(output).toContain('qr_storage_upload_duration_seconds_count{format="PNG"} 1');
    expect(output).toContain('qr_outbox_pending_count 3');
  });
});
