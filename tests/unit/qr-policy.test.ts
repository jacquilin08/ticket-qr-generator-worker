import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RENDER_OPTIONS,
  QR_MAX_BYTE_CAPACITY,
  checkPayloadCapacity,
  isTicketExpired,
  resolveRenderOptions,
} from '../../src/domain/qr-policy.js';

describe('qr-policy', () => {
  it('applies accessible baseline defaults matching SRS and API contracts', () => {
    expect(DEFAULT_RENDER_OPTIONS).toEqual({
      formats: ['PNG', 'SVG'],
      widthPx: 400,
      dpi: 300,
      errorCorrectionLevel: 'M',
      quietZoneModules: 4,
    });
  });

  it('merges partial render options with defaults', () => {
    expect(resolveRenderOptions({ errorCorrectionLevel: 'Q', formats: ['SVG'] })).toEqual({
      formats: ['SVG'],
      widthPx: 400,
      dpi: 300,
      errorCorrectionLevel: 'Q',
      quietZoneModules: 4,
    });
  });

  it('accepts payloads within byte capacity for the chosen EC level', () => {
    const result = checkPayloadCapacity('TKT-900142.sig.abc123', 'M');
    expect(result.ok).toBe(true);
    expect(result.byteLength).toBe(21);
    expect(result.maxBytes).toBe(QR_MAX_BYTE_CAPACITY.M);
  });

  it('measures UTF-8 byte length accurately for multi-byte characters', () => {
    const multiByte = '🎫'.repeat(40); // 4 bytes each = 160 bytes
    const result = checkPayloadCapacity(multiByte, 'Q');
    expect(result.byteLength).toBe(160);
    expect(result.ok).toBe(result.byteLength <= QR_MAX_BYTE_CAPACITY.Q);
  });

  it('rejects oversized payloads cleanly without silent truncation', () => {
    const oversized = 'A'.repeat(QR_MAX_BYTE_CAPACITY.H + 1);
    const result = checkPayloadCapacity(oversized, 'H');
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('PAYLOAD_TOO_LARGE');
    expect(result.byteLength).toBe(QR_MAX_BYTE_CAPACITY.H + 1);
  });

  it('detects expired tickets using UTC comparison', () => {
    const now = new Date('2026-12-30T12:00:00Z');
    expect(isTicketExpired('2026-12-30T11:59:59Z', now)).toBe(true);
    expect(isTicketExpired('2026-12-30T12:00:00Z', now)).toBe(false);
    expect(isTicketExpired('2027-01-15T23:59:59Z', now)).toBe(false);
    expect(isTicketExpired(undefined, now)).toBe(false);
    expect(isTicketExpired(null, now)).toBe(false);
  });
});
