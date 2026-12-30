import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETRY_POLICY,
  computeRetryDelayMs,
  evaluateRetryDecision,
} from '../../src/domain/retry-policy.js';

describe('retry-policy', () => {
  it('computes exponential backoff with bounded jitter', () => {
    const delay1 = computeRetryDelayMs(1, DEFAULT_RETRY_POLICY, () => 0);
    const delay2 = computeRetryDelayMs(2, DEFAULT_RETRY_POLICY, () => 0);
    const delay3 = computeRetryDelayMs(3, DEFAULT_RETRY_POLICY, () => 0);

    expect(delay1).toBe(DEFAULT_RETRY_POLICY.baseDelayMs);
    expect(delay2).toBe(DEFAULT_RETRY_POLICY.baseDelayMs * 2);
    expect(delay3).toBe(DEFAULT_RETRY_POLICY.baseDelayMs * 4);
  });

  it('caps backoff at maxDelayMs even with high attempt numbers and max jitter', () => {
    const delay = computeRetryDelayMs(10, DEFAULT_RETRY_POLICY, () => 1);
    expect(delay).toBeLessThanOrEqual(DEFAULT_RETRY_POLICY.maxDelayMs);
  });

  it('retries transient error when attempts remain', () => {
    const now = new Date('2026-12-30T12:00:00Z');
    const decision = evaluateRetryDecision({
      errorCode: 'STORAGE_UNAVAILABLE',
      attemptCount: 2,
      maxAttempts: 5,
      now,
      random: () => 0.5,
    });

    expect(decision.shouldRetry).toBe(true);
    expect(decision.nextStatus).toBe('FAILED_RETRYABLE');
    expect(decision.routeToDlq).toBe(false);
    expect(decision.nextRetryAt).not.toBeNull();
    expect(new Date(decision.nextRetryAt ?? 0).getTime()).toBeGreaterThan(now.getTime());
  });

  it('routes transient error to DLQ once maxAttempts is reached', () => {
    const decision = evaluateRetryDecision({
      errorCode: 'STORAGE_UNAVAILABLE',
      attemptCount: 5,
      maxAttempts: 5,
      now: new Date('2026-12-30T12:00:00Z'),
    });

    expect(decision).toEqual({
      shouldRetry: false,
      nextStatus: 'DLQ',
      routeToDlq: true,
      emitFailureEvent: true,
      nextRetryAt: null,
      delayMs: 0,
    });
  });

  it('routes permanent validation error directly to DLQ on attempt 1', () => {
    const decision = evaluateRetryDecision({
      errorCode: 'SCHEMA_VALIDATION_FAILED',
      attemptCount: 1,
      maxAttempts: 5,
      now: new Date('2026-12-30T12:00:00Z'),
    });

    expect(decision.shouldRetry).toBe(false);
    expect(decision.nextStatus).toBe('DLQ');
    expect(decision.routeToDlq).toBe(true);
    expect(decision.emitFailureEvent).toBe(true);
    expect(decision.nextRetryAt).toBeNull();
  });

  it('never retries or DLQs business-rule skip codes', () => {
    const decision = evaluateRetryDecision({
      errorCode: 'TICKET_EXPIRED',
      attemptCount: 1,
      maxAttempts: 5,
      now: new Date('2026-12-30T12:00:00Z'),
    });

    expect(decision).toEqual({
      shouldRetry: false,
      nextStatus: 'SKIPPED',
      routeToDlq: false,
      emitFailureEvent: false,
      nextRetryAt: null,
      delayMs: 0,
    });
  });
});
