import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { MetadataRepository } from '../ports/metadata-repository.js';

export interface DlqReplayDependencies {
  readonly repository: MetadataRepository;
  readonly ids: IdGenerator;
  readonly clock: Clock;
}

export interface ReplayJobsInput {
  readonly jobIds: readonly string[];
  readonly reasonCode: string;
  readonly requestedBy: string;
}

export interface ReplayJobsResult {
  readonly replayBatchId: string;
  readonly acceptedCount: number;
  readonly rejected: readonly { readonly jobId: string; readonly reason: string }[];
  readonly requestedBy: string;
  readonly acceptedAt: string;
}

export class DlqReplayService {
  constructor(private readonly deps: DlqReplayDependencies) {}

  async replayJobs(input: ReplayJobsInput): Promise<ReplayJobsResult> {
    const nowIso = this.deps.clock.now().toISOString();
    const replayBatchId = `rpl_${this.deps.ids.nextUuid().replace(/-/g, '').slice(0, 24)}`;
    const rejected: { jobId: string; reason: string }[] = [];
    let acceptedCount = 0;

    for (const jobId of input.jobIds) {
      const job = await this.deps.repository.findJobById(jobId);
      if (!job) {
        rejected.push({ jobId, reason: 'Job not found' });
        continue;
      }

      if (job.status !== 'DLQ') {
        rejected.push({ jobId, reason: `Job status ${job.status} is not eligible for DLQ replay` });
        continue;
      }

      await this.deps.repository.resetJobForReplay(jobId, nowIso);
      await this.deps.repository.appendAuditLog({
        id: this.deps.ids.nextUuid(),
        ticketId: job.ticketId,
        qrVersionId: null,
        jobId: job.id,
        action: 'DLQ_REPLAY',
        outcome: 'SUCCESS',
        actorType: 'OPERATOR',
        actorId: input.requestedBy,
        previousStatus: 'DLQ',
        newStatus: 'PENDING',
        reasonCode: input.reasonCode,
        correlationId: job.correlationId,
        metadataJson: { replayBatchId },
        occurredAt: nowIso,
      });

      acceptedCount += 1;
    }

    return {
      replayBatchId,
      acceptedCount,
      rejected,
      requestedBy: input.requestedBy,
      acceptedAt: nowIso,
    };
  }
}
