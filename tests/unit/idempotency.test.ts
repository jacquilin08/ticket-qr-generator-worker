import { describe, expect, it } from 'vitest';
import {
  buildIdempotencyKey,
  buildInvalidMessageIdempotencyKey,
  evaluateDeduplication,
} from '../../src/domain/idempotency.js';

describe('idempotency', () => {
  describe('buildIdempotencyKey', () => {
    it('builds deterministic tenant:externalTicketId:vN:requestType key', () => {
      expect(
        buildIdempotencyKey({
          tenantId: 'tenant_acme',
          externalTicketId: 'TKT-900142',
          ticketVersion: 1,
          requestType: 'GENERATE',
        }),
      ).toBe('tenant_acme:TKT-900142:v1:GENERATE');
    });

    it('produces distinct keys for different versions or request types', () => {
      const v1Gen = buildIdempotencyKey({
        tenantId: 'tenant_acme',
        externalTicketId: 'TKT-900142',
        ticketVersion: 1,
        requestType: 'GENERATE',
      });
      const v2Regen = buildIdempotencyKey({
        tenantId: 'tenant_acme',
        externalTicketId: 'TKT-900142',
        ticketVersion: 2,
        requestType: 'REGENERATE',
      });
      const v3Inval = buildIdempotencyKey({
        tenantId: 'tenant_acme',
        externalTicketId: 'TKT-900142',
        ticketVersion: 3,
        requestType: 'INVALIDATE',
      });

      expect(v1Gen).not.toBe(v2Regen);
      expect(v2Regen).not.toBe(v3Inval);
    });
  });

  describe('buildInvalidMessageIdempotencyKey', () => {
    it('builds safe key for Case B invalid envelope records', () => {
      expect(buildInvalidMessageIdempotencyKey('evt_123', '9.9')).toBe('invalid:evt_123:9.9');
    });
  });

  describe('evaluateDeduplication (2x2 Layer 1 eventId vs Layer 2 idempotency_key)', () => {
    it('skips exact broker redelivery (same eventId + same idempotencyKey, COMPLETED)', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: true,
        idempotencyKeyMatched: true,
        existingJobStatus: 'COMPLETED',
        leaseActive: false,
      });

      expect(decision).toEqual({
        action: 'DUPLICATE_SKIP',
        layer: 'event_id',
        code: 'DUPLICATE_SKIPPED',
      });
    });

    it('defers exact broker redelivery when existing job is actively leased', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: true,
        idempotencyKeyMatched: true,
        existingJobStatus: 'PROCESSING',
        leaseActive: true,
      });

      expect(decision).toEqual({
        action: 'CONCURRENCY_DEFER',
        layer: 'event_id',
        code: 'CONCURRENCY_CONFLICT',
      });
    });

    it('quarantines reused eventId attached to a different command to DLQ', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: true,
        idempotencyKeyMatched: false,
        existingJobStatus: 'COMPLETED',
        leaseActive: false,
      });

      expect(decision).toEqual({
        action: 'REJECT_EVENT_ID_REUSE',
        layer: 'event_id',
        code: 'SCHEMA_VALIDATION_FAILED',
        offendingFields: ['eventId'],
      });
    });

    it('skips distinct eventId matching a COMPLETED idempotencyKey (Layer 2)', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: false,
        idempotencyKeyMatched: true,
        existingJobStatus: 'COMPLETED',
        leaseActive: false,
      });

      expect(decision).toEqual({
        action: 'DUPLICATE_SKIP',
        layer: 'idempotency_key',
        code: 'DUPLICATE_SKIPPED',
      });
    });

    it('skips distinct eventId matching a SKIPPED idempotencyKey (Layer 2)', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: false,
        idempotencyKeyMatched: true,
        existingJobStatus: 'SKIPPED',
        leaseActive: false,
      });

      expect(decision).toEqual({
        action: 'DUPLICATE_SKIP',
        layer: 'idempotency_key',
        code: 'DUPLICATE_SKIPPED',
      });
    });

    it('defers concurrent distinct eventId for same version while lease is active', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: false,
        idempotencyKeyMatched: true,
        existingJobStatus: 'PROCESSING',
        leaseActive: true,
      });

      expect(decision).toEqual({
        action: 'CONCURRENCY_DEFER',
        layer: 'idempotency_key',
        code: 'CONCURRENCY_CONFLICT',
      });
    });

    it('allows reclaim when existing job lease has expired', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: false,
        idempotencyKeyMatched: true,
        existingJobStatus: 'PROCESSING',
        leaseActive: false,
      });

      expect(decision).toEqual({
        action: 'RECLAIM',
        layer: 'idempotency_key',
      });
    });

    it('processes brand-new command when neither eventId nor idempotencyKey matches', () => {
      const decision = evaluateDeduplication({
        eventIdMatched: false,
        idempotencyKeyMatched: false,
        existingJobStatus: null,
        leaseActive: false,
      });

      expect(decision).toEqual({
        action: 'PROCESS',
        layer: 'none',
      });
    });
  });
});
