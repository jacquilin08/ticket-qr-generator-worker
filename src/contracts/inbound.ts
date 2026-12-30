import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  qrAssetFormatSchema,
  qrErrorCorrectionLevelSchema,
  ticketLifecycleStatusSchema,
} from '../domain/enums.js';
import { formatSafeErrorMessage, isProhibitedFieldName } from '../domain/redaction.js';
import {
  containsControlCharacters,
  isSafeIdentifier,
  sanitizeDisplayText,
} from '../domain/sanitization.js';

const SUPPORTED_SCHEMA_MAJOR = '1';

const safeIdSchema = (maxLength = 128) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => isSafeIdentifier(value, maxLength), {
      message: 'INVALID_CHARACTERS',
    });

const safeIsoUtcSchema = z
  .string()
  .refine((value) => value.endsWith('Z') && !Number.isNaN(Date.parse(value)), {
    message: 'Must be a valid UTC ISO-8601 timestamp ending with Z.',
  });

const sanitizedLabelSchema = z
  .string()
  .max(256)
  .transform((value) => sanitizeDisplayText(value, 256));

const renderOptionsSchema = z.object({
  formats: z.array(qrAssetFormatSchema).min(1).max(2).optional(),
  widthPx: z.number().int().min(300).max(2048).optional(),
  dpi: z.number().int().min(72).max(600).optional(),
  errorCorrectionLevel: qrErrorCorrectionLevelSchema.optional(),
  quietZoneModules: z.number().int().min(4).max(16).optional(),
});

const scalarClaimSchema = z.union([z.string().max(128), z.number(), z.boolean()]);

const payloadClaimsSchema = z.record(z.string(), scalarClaimSchema).superRefine((claims, ctx) => {
  for (const key of Object.keys(claims)) {
    if (isProhibitedFieldName(key)) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: 'Prohibited sensitive or PII field.',
      });
    }
  }
});

const generatePayloadSchema = z.object({
  requestType: z.literal('GENERATE'),
  externalTicketId: safeIdSchema(128),
  ticketVersion: z.number().int().min(1),
  eventRef: safeIdSchema(128).optional(),
  orderRef: safeIdSchema(128).optional(),
  expiresAt: safeIsoUtcSchema.nullable().optional(),
  humanReadableCode: z.string().min(4).max(32).optional(),
  accessibleLabel: sanitizedLabelSchema.optional(),
  renderOptions: renderOptionsSchema.optional(),
  payloadClaims: payloadClaimsSchema.optional(),
});

const regeneratePayloadSchema = z.object({
  requestType: z.literal('REGENERATE'),
  externalTicketId: safeIdSchema(128),
  ticketVersion: z.number().int().min(1),
  reasonCode: safeIdSchema(64),
  actorId: safeIdSchema(128).optional(),
  expiresAt: safeIsoUtcSchema.nullable().optional(),
  accessibleLabel: sanitizedLabelSchema.optional(),
  renderOptions: renderOptionsSchema.optional(),
});

const invalidatePayloadSchema = z.object({
  requestType: z.literal('INVALIDATE'),
  externalTicketId: safeIdSchema(128),
  ticketVersion: z.number().int().min(1),
  targetLifecycleStatus: ticketLifecycleStatusSchema.exclude(['ACTIVE']),
  reasonCode: safeIdSchema(64),
  deleteAssets: z.boolean().optional(),
  actorId: safeIdSchema(128).optional(),
});

export const ticketQRRequestedPayloadSchema = z.discriminatedUnion('requestType', [
  generatePayloadSchema,
  regeneratePayloadSchema,
  invalidatePayloadSchema,
]);

export const inboundEnvelopeSchema = z.object({
  eventId: safeIdSchema(128),
  eventType: z.literal('TicketQRRequested'),
  schemaVersion: z
    .string()
    .regex(/^\d+\.\d+(?:\.\d+)?$/)
    .refine((v) => v.split('.')[0] === SUPPORTED_SCHEMA_MAJOR, {
      message: 'UNSUPPORTED_SCHEMA_VERSION',
    }),
  correlationId: safeIdSchema(128),
  occurredAt: safeIsoUtcSchema,
  producer: safeIdSchema(64).optional(),
  tenantId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  payload: z.unknown(),
});

export const ticketQRRequestedEventSchema = inboundEnvelopeSchema.extend({
  payload: ticketQRRequestedPayloadSchema,
});

export type TicketQRRequestedEvent = z.infer<typeof ticketQRRequestedEventSchema>;

export type ParsedInboundResult =
  | { readonly ok: true; readonly message: TicketQRRequestedEvent }
  | {
      readonly ok: false;
      readonly failureCase: 'A' | 'B' | 'C';
      readonly errorCode:
        | 'INVALID_MESSAGE_FORMAT'
        | 'SCHEMA_VALIDATION_FAILED'
        | 'UNSUPPORTED_SCHEMA_VERSION'
        | 'INVALID_CHARACTERS';
      readonly errorMessage: string;
      readonly correlationId: string;
      readonly eventId: string | null;
      readonly tenantId: string | null;
      readonly externalTicketId: string | null;
      readonly offendingFields: readonly string[];
      readonly shouldPersistJob: boolean;
      readonly shouldEmitFailureEvent: boolean;
    };

function extractPaths(issues: readonly z.core.$ZodIssue[], prefix = ''): string[] {
  const paths = issues.map((issue) => {
    const joined = issue.path.map(String).join('.');
    if (prefix && joined) {
      return `${prefix}.${joined}`;
    }
    return prefix || joined || '<root>';
  });
  return Array.from(new Set(paths)).sort();
}

function readSafeString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  if (typeof value === 'string' && value.length > 0 && !containsControlCharacters(value)) {
    return value;
  }
  return null;
}

/**
 * Parses and validates an inbound queue message implementing Cases A, B, and C
 * from API_CONTRACTS.md v0.2 §3.6 without ever exposing raw message bodies or values.
 */
export function parseInboundMessage(rawInput: string): ParsedInboundResult {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawInput);
  } catch {
    return {
      ok: false,
      failureCase: 'A',
      errorCode: 'INVALID_MESSAGE_FORMAT',
      errorMessage: formatSafeErrorMessage('INVALID_MESSAGE_FORMAT'),
      correlationId: `corr_synth_${randomUUID()}`,
      eventId: null,
      tenantId: null,
      externalTicketId: null,
      offendingFields: [],
      shouldPersistJob: false,
      shouldEmitFailureEvent: false,
    };
  }

  if (parsedJson === null || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      ok: false,
      failureCase: 'A',
      errorCode: 'INVALID_MESSAGE_FORMAT',
      errorMessage: formatSafeErrorMessage('INVALID_MESSAGE_FORMAT'),
      correlationId: `corr_synth_${randomUUID()}`,
      eventId: null,
      tenantId: null,
      externalTicketId: null,
      offendingFields: [],
      shouldPersistJob: false,
      shouldEmitFailureEvent: false,
    };
  }

  const record = parsedJson as Record<string, unknown>;
  const correlationId = readSafeString(record, 'correlationId') ?? `corr_synth_${randomUUID()}`;
  const eventId = readSafeString(record, 'eventId');
  const tenantId = readSafeString(record, 'tenantId');

  // Case A: missing core envelope identifiers needed to identify/quarantine a job
  if (!eventId || !tenantId) {
    return {
      ok: false,
      failureCase: 'A',
      errorCode: 'INVALID_MESSAGE_FORMAT',
      errorMessage: formatSafeErrorMessage('INVALID_MESSAGE_FORMAT'),
      correlationId,
      eventId,
      tenantId,
      externalTicketId: null,
      offendingFields: [!eventId ? 'eventId' : null, !tenantId ? 'tenantId' : null].filter(
        (v): v is string => v !== null,
      ),
      shouldPersistJob: false,
      shouldEmitFailureEvent: false,
    };
  }

  // Case B: envelope invalid or unsupported schemaVersion
  const envelopeResult = inboundEnvelopeSchema.safeParse(parsedJson);
  if (!envelopeResult.success) {
    const hasUnsupportedVersion = envelopeResult.error.issues.some(
      (issue) => issue.message === 'UNSUPPORTED_SCHEMA_VERSION',
    );
    const errorCode = hasUnsupportedVersion
      ? 'UNSUPPORTED_SCHEMA_VERSION'
      : envelopeResult.error.issues.some((issue) => issue.message === 'INVALID_CHARACTERS')
        ? 'INVALID_CHARACTERS'
        : 'SCHEMA_VALIDATION_FAILED';

    return {
      ok: false,
      failureCase: 'B',
      errorCode,
      errorMessage: formatSafeErrorMessage(errorCode),
      correlationId,
      eventId,
      tenantId,
      externalTicketId: null,
      offendingFields: extractPaths(envelopeResult.error.issues),
      shouldPersistJob: true,
      shouldEmitFailureEvent: false,
    };
  }

  // Case C: envelope valid, validate payload
  const payloadResult = ticketQRRequestedPayloadSchema.safeParse(envelopeResult.data.payload);
  if (!payloadResult.success) {
    const payloadObj =
      envelopeResult.data.payload &&
      typeof envelopeResult.data.payload === 'object' &&
      !Array.isArray(envelopeResult.data.payload)
        ? (envelopeResult.data.payload as Record<string, unknown>)
        : {};
    const externalTicketId = readSafeString(payloadObj, 'externalTicketId');
    const hasInvalidChars = payloadResult.error.issues.some(
      (issue) => issue.message === 'INVALID_CHARACTERS',
    );
    const errorCode = hasInvalidChars ? 'INVALID_CHARACTERS' : 'SCHEMA_VALIDATION_FAILED';
    const isCaseC = externalTicketId !== null;

    return {
      ok: false,
      failureCase: isCaseC ? 'C' : 'B',
      errorCode,
      errorMessage: formatSafeErrorMessage(errorCode),
      correlationId: envelopeResult.data.correlationId,
      eventId: envelopeResult.data.eventId,
      tenantId: envelopeResult.data.tenantId,
      externalTicketId,
      offendingFields: extractPaths(payloadResult.error.issues, 'payload'),
      shouldPersistJob: true,
      shouldEmitFailureEvent: isCaseC,
    };
  }

  return {
    ok: true,
    message: {
      ...envelopeResult.data,
      payload: payloadResult.data,
    },
  };
}
