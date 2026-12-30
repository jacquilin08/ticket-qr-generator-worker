import { describe, expect, it } from 'vitest';
import { buildAccessibleLabel } from '../../src/domain/accessible-label.js';
import {
  FALLBACK_CODE_ALPHABET,
  generateFallbackCode,
  isValidFallbackCode,
} from '../../src/domain/fallback-code.js';

describe('fallback-code (A11Y-004)', () => {
  it('excludes visually ambiguous characters 0, O, 1, I, l', () => {
    expect(FALLBACK_CODE_ALPHABET).not.toMatch(/[0O1Il]/);
  });

  it('generates formatted 8-character unambiguous code like AB7K-9M2P', () => {
    const code = generateFallbackCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(isValidFallbackCode(code)).toBe(true);
  });

  it('rejects ambiguous or invalid fallback codes', () => {
    expect(isValidFallbackCode('AB0K-9M2P')).toBe(false);
    expect(isValidFallbackCode('ab')).toBe(false);
    expect(isValidFallbackCode('<script>')).toBe(false);
  });
});

describe('accessible-label (A11Y-005)', () => {
  it('builds safe default label when none is provided', () => {
    expect(buildAccessibleLabel('TKT-900142', 'ACTIVE')).toBe(
      'QR code for ticket TKT-900142, status active',
    );
  });

  it('sanitizes XSS vectors from supplied custom accessible labels', () => {
    expect(buildAccessibleLabel('TKT-900142', 'ACTIVE', 'QR <script>alert(1)</script> pass')).toBe(
      'QR pass',
    );
  });

  it('falls back to default label if sanitized custom label is empty', () => {
    expect(buildAccessibleLabel('TKT-900142', 'ACTIVE', '<script>alert(1)</script>')).toBe(
      'QR code for ticket TKT-900142, status active',
    );
  });
});
