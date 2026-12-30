import { z } from 'zod';
import { attemptOutcomeSchema, jobStatusSchema, qrRequestTypeSchema } from '../domain/enums.js';

const isoUtcSchema = z
  .string()
  .refine((value) => value.endsWith('Z') && !Number.isNaN(Date.parse(value)));

export const healthLiveResponseSchema = z.object({
  status: z.enum(['UP', 'DOWN']),
  service: z.string().min(1),
  timestamp: isoUtcSchema,
});

export const healthReadyResponseSchema = z.object({
  status: z.enum(['READY', 'NOT_READY']),
  checks: z.object({
    database: z.enum(['UP', 'DOWN']),
    broker: z.enum(['UP', 'DOWN']),
    objectStorage: z.enum(['UP', 'DOWN']),
    signingKeyProvider: z.enum(['UP', 'DOWN', 'DISABLED']),
  }),
  timestamp: isoUtcSchema,
});

export const jobAttemptSummarySchema = z.object({
  attemptNumber: z.number().int().min(1),
  workerId: z.string().min(1).max(128),
  outcome: attemptOutcomeSchema,
  errorCode: z.string().min(1).max(64).nullable(),
  errorDetail: z.string().max(1024).nullable(),
  isRetryable: z.boolean().nullable(),
  startedAt: isoUtcSchema,
  finishedAt: isoUtcSchema.nullable(),
  durationMs: z.number().int().min(0).nullable(),
});

export const jobStatusResponseSchema = z.object({
  jobId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(256),
  externalTicketId: z.string().min(1).max(128).nullable(),
  requestedVersion: z.number().int().min(1).nullable(),
  requestType: qrRequestTypeSchema,
  status: jobStatusSchema,
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  lastErrorCode: z.string().min(1).max(64).nullable(),
  lastErrorMessage: z.string().max(256).nullable(),
  correlationId: z.string().min(1).max(128),
  attempts: z.array(jobAttemptSummarySchema),
});

export const dlqReplayRequestSchema = z.object({
  jobIds: z.array(z.string().uuid()).min(1).max(100),
  reasonCode: z.string().min(1).max(64),
  maxBatchRatePerSec: z.number().int().min(1).max(100).optional(),
});

export const dlqReplayResponseSchema = z.object({
  replayBatchId: z.string().min(1).max(64),
  acceptedCount: z.number().int().min(0),
  rejected: z.array(
    z.object({
      jobId: z.string().uuid(),
      reason: z.string().min(1).max(128),
    }),
  ),
  requestedBy: z.string().min(1).max(128),
  acceptedAt: isoUtcSchema,
});

export const httpErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(256),
    correlationId: z.string().min(1).max(128),
    timestamp: isoUtcSchema,
  }),
});
