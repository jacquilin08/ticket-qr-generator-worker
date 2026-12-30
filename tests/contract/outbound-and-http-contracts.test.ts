import { describe, expect, it } from 'vitest';
import {
  dlqReplayRequestSchema,
  dlqReplayResponseSchema,
  healthLiveResponseSchema,
  healthReadyResponseSchema,
  httpErrorResponseSchema,
  jobStatusResponseSchema,
} from '../../src/contracts/http.js';
import {
  ticketQRGeneratedEventSchema,
  ticketQRGenerationFailedEventSchema,
  ticketQRInvalidatedEventSchema,
} from '../../src/contracts/outbound.js';

describe('outbound event contracts (API_CONTRACTS.md v0.2 §4)', () => {
  it('validates TicketQRGenerated example with PNG and SVG assets', () => {
    const event = {
      eventId: '5e9a3d20-4b11-4c7e-9c2a-77a1b2c3d4e5',
      eventType: 'TicketQRGenerated',
      schemaVersion: '1.0',
      correlationId: 'corr_8f14e45f-ceea-467f-a8c1-1234567890ab',
      occurredAt: '2026-12-22T09:15:01Z',
      producer: 'ticket-qr-generator-worker',
      tenantId: 'tenant_acme',
      payload: {
        jobId: '11111111-2222-4333-8444-555555555555',
        externalTicketId: 'TKT-900142',
        ticketVersion: 1,
        previousVersion: null,
        requestType: 'GENERATE',
        qrVersionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        status: 'ACTIVE',
        signingKeyId: 'kid_2026_12_primary',
        payloadByteLength: 118,
        errorCorrectionLevel: 'M',
        quietZoneModules: 4,
        humanReadableCode: 'AB7K-9M2P',
        accessibleLabel: 'QR code for ticket TKT-900142, status active',
        expiresAt: '2027-01-15T23:59:59Z',
        generatedAt: '2026-12-22T09:15:01Z',
        assets: [
          {
            format: 'PNG',
            mimeType: 'image/png',
            storageBucket: 'acme-ticket-qr-prod',
            storageKey: 'tenant_acme/EVT-CONCERT-2027-01/TKT-900142/v1/9f86d081884c.png',
            widthPx: 400,
            heightPx: 400,
            dpi: 300,
            fileSizeBytes: 6412,
            checksumSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            verifiedAt: '2026-12-22T09:15:01Z',
          },
          {
            format: 'SVG',
            mimeType: 'image/svg+xml',
            storageBucket: 'acme-ticket-qr-prod',
            storageKey: 'tenant_acme/EVT-CONCERT-2027-01/TKT-900142/v1/9f86d081884c.svg',
            widthPx: null,
            heightPx: null,
            dpi: null,
            fileSizeBytes: 4280,
            checksumSha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
            verifiedAt: '2026-12-22T09:15:01Z',
          },
        ],
      },
    };

    expect(ticketQRGeneratedEventSchema.safeParse(event).success).toBe(true);
  });

  it('validates TicketQRInvalidated example', () => {
    const event = {
      eventId: '7a2c4f80-1122-4333-9444-6677889900aa',
      eventType: 'TicketQRInvalidated',
      schemaVersion: '1.0',
      correlationId: 'corr_9a8b7c6d-5e4f-3a2b-1c0d-fedcba987654',
      occurredAt: '2026-12-24T08:00:01Z',
      producer: 'ticket-qr-generator-worker',
      tenantId: 'tenant_acme',
      payload: {
        jobId: '22222222-3333-4444-8555-666666666666',
        externalTicketId: 'TKT-900142',
        ticketVersion: 3,
        invalidatedQrVersion: 2,
        ticketLifecycleStatus: 'REFUNDED',
        qrStatus: 'INVALIDATED',
        reasonCode: 'CUSTOMER_REFUND',
        assetsDeleted: false,
        invalidatedAt: '2026-12-24T08:00:01Z',
      },
    };

    expect(ticketQRInvalidatedEventSchema.safeParse(event).success).toBe(true);
  });

  it('validates TicketQRGenerationFailed example and rejects business skip codes', () => {
    const event = {
      eventId: '9c3e5a10-9988-4777-8666-554433221100',
      eventType: 'TicketQRGenerationFailed',
      schemaVersion: '1.0',
      correlationId: 'corr_11223344-5566-4777-8888-999900001111',
      occurredAt: '2026-12-22T09:20:14Z',
      producer: 'ticket-qr-generator-worker',
      tenantId: 'tenant_acme',
      payload: {
        jobId: '33333333-4444-4555-8666-777777777777',
        externalTicketId: 'TKT-900999',
        requestedVersion: 1,
        requestType: 'GENERATE',
        jobStatus: 'DLQ',
        errorCode: 'STORAGE_UNAVAILABLE',
        errorMessage: 'Object storage upload timed out after maximum retry attempts.',
        offendingFields: [],
        retryable: true,
        attemptCount: 5,
        maxAttempts: 5,
        routedToDlq: true,
        failedAt: '2026-12-22T09:20:14Z',
      },
    };

    expect(ticketQRGenerationFailedEventSchema.safeParse(event).success).toBe(true);

    const invalidSkipAsFailure = {
      ...event,
      payload: { ...event.payload, errorCode: 'TICKET_EXPIRED' },
    };
    expect(ticketQRGenerationFailedEventSchema.safeParse(invalidSkipAsFailure).success).toBe(false);
  });
});

describe('internal HTTP contracts (API_CONTRACTS.md v0.2 §5)', () => {
  it('validates health live and ready responses', () => {
    expect(
      healthLiveResponseSchema.safeParse({
        status: 'UP',
        service: 'ticket-qr-generator-worker',
        timestamp: '2026-12-22T09:15:00Z',
      }).success,
    ).toBe(true);

    expect(
      healthReadyResponseSchema.safeParse({
        status: 'READY',
        checks: {
          database: 'UP',
          broker: 'UP',
          objectStorage: 'UP',
          signingKeyProvider: 'UP',
        },
        timestamp: '2026-12-22T09:15:00Z',
      }).success,
    ).toBe(true);
  });

  it('validates job status, DLQ replay, and standard HTTP error responses', () => {
    expect(
      jobStatusResponseSchema.safeParse({
        jobId: '33333333-4444-4555-8666-777777777777',
        idempotencyKey: 'tenant_acme:TKT-900999:v1:GENERATE',
        externalTicketId: 'TKT-900999',
        requestedVersion: 1,
        requestType: 'GENERATE',
        status: 'DLQ',
        attemptCount: 5,
        maxAttempts: 5,
        lastErrorCode: 'STORAGE_UNAVAILABLE',
        lastErrorMessage: 'Object storage upload timed out after maximum retry attempts.',
        correlationId: 'corr_11223344-5566-4777-8888-999900001111',
        attempts: [
          {
            attemptNumber: 1,
            workerId: 'qr-worker-pod-7f8a9',
            outcome: 'FAILED_RETRYABLE',
            errorCode: 'STORAGE_UNAVAILABLE',
            errorDetail: 'Upload timed out after 5000ms.',
            isRetryable: true,
            startedAt: '2026-12-22T09:15:00Z',
            finishedAt: '2026-12-22T09:15:05Z',
            durationMs: 5012,
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      dlqReplayRequestSchema.safeParse({
        jobIds: ['33333333-4444-4555-8666-777777777777'],
        reasonCode: 'OUTAGE_RECOVERY',
        maxBatchRatePerSec: 10,
      }).success,
    ).toBe(true);

    expect(
      dlqReplayResponseSchema.safeParse({
        replayBatchId: 'rpl_01JFV99K2M4N6P8Q0R2S4T6V8W',
        acceptedCount: 1,
        rejected: [],
        requestedBy: 'ops_user_109',
        acceptedAt: '2026-12-22T09:45:00Z',
      }).success,
    ).toBe(true);

    expect(
      httpErrorResponseSchema.safeParse({
        error: {
          code: 'INVALID_REQUEST',
          message: "Field 'reasonCode' is required.",
          correlationId: 'corr_11223344-5566-4777-8888-999900001111',
          timestamp: '2026-12-22T09:45:00Z',
        },
      }).success,
    ).toBe(true);
  });
});
