import { describe, expect, it } from 'vitest';
import {
  classifyOutcomeCode,
  getErrorTemplate,
  isRetryableErrorCode,
} from '../../src/domain/errors.js';
import {
  MAX_ERROR_DETAIL_LENGTH,
  MAX_ERROR_MESSAGE_LENGTH,
  formatSafeErrorDetail,
  formatSafeErrorMessage,
  isProhibitedFieldName,
  redactSensitiveText,
} from '../../src/domain/redaction.js';

describe('error classification and skipped states', () => {
  it('classifies business-rule skips as non-error SKIPPED (never DLQ)', () => {
    const skips = [
      'DUPLICATE_SKIPPED',
      'STALE_EVENT_IGNORED',
      'TICKET_INELIGIBLE',
      'TICKET_EXPIRED',
    ] as const;

    for (const code of skips) {
      const info = classifyOutcomeCode(code);
      expect(info.isBusinessSkip).toBe(true);
      expect(info.retryable).toBe(false);
      expect(info.routeToDlq).toBe(false);
      expect(info.emitFailureEvent).toBe(false);
      expect(info.jobStatus).toBe('SKIPPED');
    }
  });

  it('classifies permanent validation and rendering failures as non-retryable DLQ', () => {
    const permanent = [
      'INVALID_MESSAGE_FORMAT',
      'SCHEMA_VALIDATION_FAILED',
      'UNSUPPORTED_SCHEMA_VERSION',
      'PAYLOAD_TOO_LARGE',
      'INVALID_CHARACTERS',
      'MAX_RETRIES_EXCEEDED',
    ] as const;

    for (const code of permanent) {
      const info = classifyOutcomeCode(code);
      expect(info.isBusinessSkip).toBe(false);
      expect(info.retryable).toBe(false);
      expect(info.routeToDlq).toBe(true);
      expect(isRetryableErrorCode(code)).toBe(false);
    }
  });

  it('classifies transient infrastructure errors as retryable', () => {
    const retryable = [
      'SIGNING_SERVICE_UNAVAILABLE',
      'STORAGE_UNAVAILABLE',
      'DATABASE_UNAVAILABLE',
    ] as const;

    for (const code of retryable) {
      const info = classifyOutcomeCode(code);
      expect(info.isBusinessSkip).toBe(false);
      expect(info.retryable).toBe(true);
      expect(isRetryableErrorCode(code)).toBe(true);
    }
  });

  it('provides plain-language templates for every error code (A11Y-009)', () => {
    expect(getErrorTemplate('TICKET_EXPIRED')).toContain('expiry');
    expect(getErrorTemplate('PAYLOAD_TOO_LARGE')).toContain('capacity');
    expect(getErrorTemplate('STORAGE_UNAVAILABLE')).toContain('Object storage');
  });
});

describe('sensitive-data redaction (API §7.1, SEC-009)', () => {
  it('redacts emails, JWTs, Bearer tokens, AWS/KMS ARNs, query strings, and card-like digits', () => {
    const dirty = [
      'user alice@example.com failed',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abcDEF123',
      'url https://bucket.s3.amazonaws.com/key.png?X-Amz-Signature=secret123&token=xyz',
      'arn:aws:kms:us-east-1:123456789012:key/abcdef-1234',
      'card 4111-1111-1111-1111',
    ].join(' | ');

    const clean = redactSensitiveText(dirty);
    expect(clean).not.toContain('alice@example.com');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('secret123');
    expect(clean).not.toContain('123456789012');
    expect(clean).not.toContain('4111-1111-1111-1111');
    expect(clean).toContain('[REDACTED]');
  });

  it('strips stack traces and SQL internals from error details', () => {
    const raw =
      'SELECT * FROM ticket_qr_versions WHERE id = 1\n    at Repository.save (/app/src/db.ts:42:9)';
    const safe = formatSafeErrorDetail(raw);
    expect(safe).not.toContain('SELECT * FROM');
    expect(safe).not.toContain('/app/src/db.ts');
    expect(safe.length).toBeLessThanOrEqual(MAX_ERROR_DETAIL_LENGTH);
  });

  it('formats outbound error messages from approved template capped at 256 chars', () => {
    const msg = formatSafeErrorMessage('STORAGE_UNAVAILABLE');
    expect(msg.length).toBeLessThanOrEqual(MAX_ERROR_MESSAGE_LENGTH);
    expect(msg).toBe(getErrorTemplate('STORAGE_UNAVAILABLE'));
  });

  it('flags prohibited PII and secret field names', () => {
    expect(isProhibitedFieldName('email')).toBe(true);
    expect(isProhibitedFieldName('fullName')).toBe(true);
    expect(isProhibitedFieldName('phone')).toBe(true);
    expect(isProhibitedFieldName('cardNumber')).toBe(true);
    expect(isProhibitedFieldName('privateKey')).toBe(true);
    expect(isProhibitedFieldName('rawToken')).toBe(true);
    expect(isProhibitedFieldName('issuer')).toBe(false);
    expect(isProhibitedFieldName('scope')).toBe(false);
  });
});
