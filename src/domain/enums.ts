import { z } from 'zod';

export const ticketLifecycleStatusSchema = z.enum(['ACTIVE', 'CANCELLED', 'REFUNDED', 'EXPIRED']);
export type TicketLifecycleStatus = z.infer<typeof ticketLifecycleStatusSchema>;

export const signingKeyStatusSchema = z.enum(['ACTIVE', 'VERIFY_ONLY', 'RETIRED']);
export type SigningKeyStatus = z.infer<typeof signingKeyStatusSchema>;

export const qrVersionStatusSchema = z.enum(['ACTIVE', 'SUPERSEDED', 'INVALIDATED', 'EXPIRED']);
export type QrVersionStatus = z.infer<typeof qrVersionStatusSchema>;

export const qrErrorCorrectionLevelSchema = z.enum(['L', 'M', 'Q', 'H']);
export type QrErrorCorrectionLevel = z.infer<typeof qrErrorCorrectionLevelSchema>;

export const qrAssetFormatSchema = z.enum(['PNG', 'SVG']);
export type QrAssetFormat = z.infer<typeof qrAssetFormatSchema>;

export const qrStorageStatusSchema = z.enum(['STORED', 'DELETED', 'EXPIRED']);
export type QrStorageStatus = z.infer<typeof qrStorageStatusSchema>;

export const qrRequestTypeSchema = z.enum(['GENERATE', 'REGENERATE', 'INVALIDATE']);
export type QrRequestType = z.infer<typeof qrRequestTypeSchema>;

export const jobStatusSchema = z.enum([
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'SKIPPED',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
  'DLQ',
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const attemptOutcomeSchema = z.enum([
  'SUCCESS',
  'SKIPPED',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
]);
export type AttemptOutcome = z.infer<typeof attemptOutcomeSchema>;

export const auditActorTypeSchema = z.enum(['SERVICE', 'OPERATOR', 'SYSTEM']);
export type AuditActorType = z.infer<typeof auditActorTypeSchema>;

export const auditActionSchema = z.enum([
  'GENERATE',
  'REGENERATE',
  'SUPERSEDE',
  'INVALIDATE',
  'EXPIRE',
  'ASSET_DELETED',
  'DLQ_REPLAY',
]);
export type AuditAction = z.infer<typeof auditActionSchema>;

export const auditOutcomeSchema = z.enum(['SUCCESS', 'FAILURE', 'SKIPPED']);
export type AuditOutcome = z.infer<typeof auditOutcomeSchema>;

export const outboxStatusSchema = z.enum(['PENDING', 'PUBLISHED', 'FAILED']);
export type OutboxStatus = z.infer<typeof outboxStatusSchema>;
