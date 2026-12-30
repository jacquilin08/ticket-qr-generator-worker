import { z } from 'zod';
import {
  qrAssetFormatSchema,
  qrErrorCorrectionLevelSchema,
  qrRequestTypeSchema,
  ticketLifecycleStatusSchema,
} from '../domain/enums.js';
import { errorCodeSchema } from '../domain/errors.js';

const isoUtcSchema = z
  .string()
  .refine((value) => value.endsWith('Z') && !Number.isNaN(Date.parse(value)));

const sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/);

const outboundEnvelopeBase = {
  eventId: z.string().uuid(),
  schemaVersion: z.string().regex(/^\d+\.\d+(?:\.\d+)?$/),
  correlationId: z.string().min(1).max(128),
  occurredAt: isoUtcSchema,
  producer: z.literal('ticket-qr-generator-worker'),
  tenantId: z.string().min(1).max(64),
};

export const qrAssetPayloadSchema = z.object({
  format: qrAssetFormatSchema,
  mimeType: z.enum(['image/png', 'image/svg+xml']),
  storageBucket: z.string().min(1).max(128),
  storageKey: z.string().min(1).max(512),
  widthPx: z.number().int().min(300).max(2048).nullable(),
  heightPx: z.number().int().min(300).max(2048).nullable(),
  dpi: z.number().int().min(72).max(600).nullable(),
  fileSizeBytes: z.number().int().positive(),
  checksumSha256: sha256HexSchema,
  verifiedAt: isoUtcSchema.nullable(),
});

export const ticketQRGeneratedEventSchema = z.object({
  ...outboundEnvelopeBase,
  eventType: z.literal('TicketQRGenerated'),
  payload: z.object({
    jobId: z.string().uuid(),
    externalTicketId: z.string().min(1).max(128),
    ticketVersion: z.number().int().min(1),
    previousVersion: z.number().int().min(1).nullable(),
    requestType: z.enum(['GENERATE', 'REGENERATE']),
    qrVersionId: z.string().uuid(),
    status: z.literal('ACTIVE'),
    signingKeyId: z.string().min(1).max(64).nullable(),
    payloadByteLength: z.number().int().positive(),
    errorCorrectionLevel: qrErrorCorrectionLevelSchema,
    quietZoneModules: z.number().int().min(4),
    humanReadableCode: z.string().min(4).max(32).nullable(),
    accessibleLabel: z.string().min(1).max(256),
    expiresAt: isoUtcSchema.nullable(),
    generatedAt: isoUtcSchema,
    assets: z.array(qrAssetPayloadSchema).min(1),
  }),
});
export type TicketQRGeneratedEvent = z.infer<typeof ticketQRGeneratedEventSchema>;

export const ticketQRInvalidatedEventSchema = z.object({
  ...outboundEnvelopeBase,
  eventType: z.literal('TicketQRInvalidated'),
  payload: z.object({
    jobId: z.string().uuid(),
    externalTicketId: z.string().min(1).max(128),
    ticketVersion: z.number().int().min(1),
    invalidatedQrVersion: z.number().int().min(1).nullable(),
    ticketLifecycleStatus: ticketLifecycleStatusSchema.exclude(['ACTIVE']),
    qrStatus: z.literal('INVALIDATED'),
    reasonCode: z.string().min(1).max(64),
    assetsDeleted: z.boolean(),
    invalidatedAt: isoUtcSchema,
  }),
});
export type TicketQRInvalidatedEvent = z.infer<typeof ticketQRInvalidatedEventSchema>;

export const ticketQRGenerationFailedEventSchema = z.object({
  ...outboundEnvelopeBase,
  eventType: z.literal('TicketQRGenerationFailed'),
  payload: z.object({
    jobId: z.string().uuid(),
    externalTicketId: z.string().min(1).max(128).nullable(),
    requestedVersion: z.number().int().min(1).nullable(),
    requestType: qrRequestTypeSchema,
    jobStatus: z.literal('DLQ'),
    errorCode: errorCodeSchema,
    errorMessage: z.string().min(1).max(256),
    offendingFields: z.array(z.string()),
    retryable: z.boolean(),
    attemptCount: z.number().int().min(0),
    maxAttempts: z.number().int().min(1),
    routedToDlq: z.literal(true),
    failedAt: isoUtcSchema,
  }),
});
export type TicketQRGenerationFailedEvent = z.infer<typeof ticketQRGenerationFailedEventSchema>;
