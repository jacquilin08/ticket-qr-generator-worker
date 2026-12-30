import { describe, expect, it } from 'vitest';
import { parseInboundMessage } from '../../src/contracts/inbound.js';

const validGenerate = {
  eventId: 'evt_01JFV3K8A9B2C3D4E5F6G7H8J9',
  eventType: 'TicketQRRequested',
  schemaVersion: '1.0',
  correlationId: 'corr_8f14e45f-ceea-467f-a8c1-1234567890ab',
  occurredAt: '2026-12-22T09:15:00Z',
  producer: 'ticketing-order-service',
  tenantId: 'tenant_acme',
  payload: {
    requestType: 'GENERATE',
    externalTicketId: 'TKT-900142',
    ticketVersion: 1,
    eventRef: 'EVT-CONCERT-2027-01',
    orderRef: 'ORD-445566',
    expiresAt: '2027-01-15T23:59:59Z',
    humanReadableCode: 'AB7K-9M2P',
    accessibleLabel: 'QR code for ticket TKT-900142, status active',
    renderOptions: {
      formats: ['PNG', 'SVG'],
      widthPx: 400,
      dpi: 300,
      errorCorrectionLevel: 'M',
      quietZoneModules: 4,
    },
    payloadClaims: {
      issuer: 'acme-ticketing',
      scope: 'entry',
    },
  },
};

describe('inbound contracts (API_CONTRACTS.md v0.2 §3)', () => {
  it('accepts valid GENERATE example from API_CONTRACTS.md v0.2', () => {
    const result = parseInboundMessage(JSON.stringify(validGenerate));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.payload.requestType).toBe('GENERATE');
      expect(result.message.payload.externalTicketId).toBe('TKT-900142');
    }
  });

  it('accepts valid REGENERATE example from API_CONTRACTS.md v0.2', () => {
    const regen = {
      eventId: 'evt_01JFV5X2M8N4P6Q8R0S2T4V6W8',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_3c9b12de-77aa-41bb-9201-abcdef123456',
      occurredAt: '2026-12-23T14:20:00Z',
      producer: 'ticketing-support-service',
      tenantId: 'tenant_acme',
      payload: {
        requestType: 'REGENERATE',
        externalTicketId: 'TKT-900142',
        ticketVersion: 2,
        reasonCode: 'SUSPECTED_LEAK',
        actorId: 'agent_4821',
        expiresAt: '2027-01-15T23:59:59Z',
        accessibleLabel: 'QR code for ticket TKT-900142, status active',
        renderOptions: {
          formats: ['PNG', 'SVG'],
          widthPx: 400,
          dpi: 300,
          errorCorrectionLevel: 'Q',
          quietZoneModules: 4,
        },
      },
    };

    const result = parseInboundMessage(JSON.stringify(regen));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.payload.requestType).toBe('REGENERATE');
    }
  });

  it('accepts valid INVALIDATE example from API_CONTRACTS.md v0.2', () => {
    const invalidate = {
      eventId: 'evt_01JFV9Z1Y3X5W7V9T1R3P5N7M9',
      eventType: 'TicketQRRequested',
      schemaVersion: '1.0',
      correlationId: 'corr_9a8b7c6d-5e4f-3a2b-1c0d-fedcba987654',
      occurredAt: '2026-12-24T08:00:00Z',
      producer: 'ticketing-refund-service',
      tenantId: 'tenant_acme',
      payload: {
        requestType: 'INVALIDATE',
        externalTicketId: 'TKT-900142',
        ticketVersion: 3,
        targetLifecycleStatus: 'REFUNDED',
        reasonCode: 'CUSTOMER_REFUND',
        deleteAssets: false,
        actorId: 'refund_workflow',
      },
    };

    const result = parseInboundMessage(JSON.stringify(invalidate));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.payload.requestType).toBe('INVALIDATE');
    }
  });

  it('classifies unparseable JSON as Case A malformed message without leaking raw body', () => {
    const result = parseInboundMessage('{"email":"secret@example.com", broken');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failureCase).toBe('A');
      expect(result.errorCode).toBe('INVALID_MESSAGE_FORMAT');
      expect(result.shouldPersistJob).toBe(false);
      expect(result.shouldEmitFailureEvent).toBe(false);
      expect(result.correlationId).toMatch(/^corr_synth_/);
      expect(result.errorMessage).not.toContain('secret@example.com');
    }
  });

  it('classifies unsupported schemaVersion as Case B with UNSUPPORTED_SCHEMA_VERSION', () => {
    const badVersion = { ...validGenerate, schemaVersion: '2.0' };
    const result = parseInboundMessage(JSON.stringify(badVersion));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failureCase).toBe('B');
      expect(result.errorCode).toBe('UNSUPPORTED_SCHEMA_VERSION');
      expect(result.offendingFields).toContain('schemaVersion');
    }
  });

  it('classifies invalid payload fields as Case C with offending field paths only (never values)', () => {
    const badPayload = {
      ...validGenerate,
      payload: {
        ...validGenerate.payload,
        ticketVersion: 0,
        renderOptions: {
          widthPx: 10,
          quietZoneModules: 1,
        },
      },
    };
    const result = parseInboundMessage(JSON.stringify(badPayload));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failureCase).toBe('C');
      expect(result.errorCode).toBe('SCHEMA_VALIDATION_FAILED');
      expect(result.shouldPersistJob).toBe(true);
      expect(result.shouldEmitFailureEvent).toBe(true);
      expect(result.offendingFields).toContain('payload.ticketVersion');
      expect(result.offendingFields).toContain('payload.renderOptions.widthPx');
      expect(result.offendingFields).toContain('payload.renderOptions.quietZoneModules');
    }
  });

  it('rejects prohibited PII fields inside payloadClaims (FR-012, SEC-001)', () => {
    const piiPayload = {
      ...validGenerate,
      payload: {
        ...validGenerate.payload,
        payloadClaims: {
          issuer: 'acme-ticketing',
          email: 'holder@example.com',
        },
      },
    };
    const result = parseInboundMessage(JSON.stringify(piiPayload));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorCode).toBe('SCHEMA_VALIDATION_FAILED');
      expect(result.offendingFields).toContain('payload.payloadClaims.email');
      expect(result.errorMessage).not.toContain('holder@example.com');
    }
  });

  it('sanitizes XSS vectors in accessibleLabel on parse', () => {
    const xssPayload = {
      ...validGenerate,
      payload: {
        ...validGenerate.payload,
        accessibleLabel: 'Pass <script>alert(1)</script> TKT-900142',
      },
    };
    const result = parseInboundMessage(JSON.stringify(xssPayload));
    expect(result.ok).toBe(true);
    if (result.ok && result.message.payload.requestType === 'GENERATE') {
      expect(result.message.payload.accessibleLabel).toBe('Pass TKT-900142');
    }
  });

  it('rejects path traversal and control characters in externalTicketId', () => {
    const badId = {
      ...validGenerate,
      payload: {
        ...validGenerate.payload,
        externalTicketId: '../secret/ticket',
      },
    };
    const result = parseInboundMessage(JSON.stringify(badId));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorCode).toBe('INVALID_CHARACTERS');
      expect(result.offendingFields).toContain('payload.externalTicketId');
    }
  });
});
