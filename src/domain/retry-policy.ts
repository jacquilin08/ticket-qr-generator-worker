import type { JobStatus } from './enums.js';
import { classifyOutcomeCode, type OutcomeCode } from './errors.js';

export interface RetryPolicyConfig {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly jitterRatio: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicyConfig = {
  baseDelayMs: 1000,
  maxDelayMs: 60_000,
  jitterRatio: 0.25,
};

/**
 * Computes exponential backoff with bounded jitter, capped at `maxDelayMs`.
 */
export function computeRetryDelayMs(
  attemptCount: number,
  config: RetryPolicyConfig = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, attemptCount);
  const exponential = Math.min(config.maxDelayMs, config.baseDelayMs * 2 ** (safeAttempt - 1));
  const jitter = exponential * config.jitterRatio * Math.max(0, Math.min(1, random()));
  return Math.min(config.maxDelayMs, Math.round(exponential + jitter));
}

export interface RetryDecisionInput {
  readonly errorCode: OutcomeCode;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly now?: Date;
  readonly policy?: RetryPolicyConfig;
  readonly random?: () => number;
}

export interface RetryDecision {
  readonly shouldRetry: boolean;
  readonly nextStatus: JobStatus;
  readonly routeToDlq: boolean;
  readonly emitFailureEvent: boolean;
  readonly nextRetryAt: string | null;
  readonly delayMs: number;
}

export function evaluateRetryDecision(input: RetryDecisionInput): RetryDecision {
  const classification = classifyOutcomeCode(input.errorCode);

  if (classification.isBusinessSkip) {
    return {
      shouldRetry: false,
      nextStatus: 'SKIPPED',
      routeToDlq: false,
      emitFailureEvent: false,
      nextRetryAt: null,
      delayMs: 0,
    };
  }

  if (!classification.retryable || input.attemptCount >= input.maxAttempts) {
    return {
      shouldRetry: false,
      nextStatus: 'DLQ',
      routeToDlq: true,
      emitFailureEvent: true,
      nextRetryAt: null,
      delayMs: 0,
    };
  }

  const now = input.now ?? new Date();
  const delayMs = computeRetryDelayMs(input.attemptCount, input.policy, input.random);
  const nextRetryAt = new Date(now.getTime() + delayMs).toISOString();

  return {
    shouldRetry: true,
    nextStatus: 'FAILED_RETRYABLE',
    routeToDlq: false,
    emitFailureEvent: false,
    nextRetryAt,
    delayMs,
  };
}
