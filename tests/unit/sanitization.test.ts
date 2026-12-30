import { describe, expect, it } from 'vitest';
import {
  containsControlCharacters,
  containsPathTraversal,
  containsXssPattern,
  isSafeIdentifier,
  sanitizeDisplayText,
} from '../../src/domain/sanitization.js';

describe('sanitization and input safety', () => {
  it('detects ASCII control characters while allowing standard printable UTF-8', () => {
    expect(containsControlCharacters('TKT-900142')).toBe(false);
    expect(containsControlCharacters('Ticket café #1')).toBe(false);
    expect(containsControlCharacters('TKT-900\u0000142')).toBe(true);
    expect(containsControlCharacters('TKT-900\r\n142')).toBe(true);
    expect(containsControlCharacters('TKT-900\u007f142')).toBe(true);
  });

  it('detects path traversal sequences', () => {
    expect(containsPathTraversal('tenant_acme')).toBe(false);
    expect(containsPathTraversal('../etc/passwd')).toBe(true);
    expect(containsPathTraversal('foo\\..\\bar')).toBe(true);
    expect(containsPathTraversal('evt/2027')).toBe(true);
  });

  it('validates safe opaque identifiers', () => {
    expect(isSafeIdentifier('TKT-900142')).toBe(true);
    expect(isSafeIdentifier('tenant_acme')).toBe(true);
    expect(isSafeIdentifier('../TKT-1')).toBe(false);
    expect(isSafeIdentifier('TKT\u00001')).toBe(false);
    expect(isSafeIdentifier('')).toBe(false);
    expect(isSafeIdentifier('a'.repeat(129))).toBe(false);
  });

  it('detects common XSS attack vectors', () => {
    expect(containsXssPattern('<script>alert(1)</script>')).toBe(true);
    expect(containsXssPattern('<img src=x onerror=alert(1)>')).toBe(true);
    expect(containsXssPattern('javascript:alert(1)')).toBe(true);
    expect(containsXssPattern('vbscript:msgbox(1)')).toBe(true);
    expect(containsXssPattern('data:text/html,<svg onload=alert(1)>')).toBe(true);
    expect(containsXssPattern('QR code for ticket TKT-900142, status active')).toBe(false);
  });

  it('sanitizes HTML tags, script blocks, event handlers, and control chars in display text', () => {
    expect(sanitizeDisplayText('QR <script>alert(1)</script> for TKT-1')).toBe('QR for TKT-1');
    expect(sanitizeDisplayText('<img src="x" onerror="alert(1)">Ticket #5')).toBe('Ticket #5');
    expect(sanitizeDisplayText('Click javascript:alert(1) now')).toBe('Click now');
    expect(sanitizeDisplayText('Ticket\u0000\nLine')).toBe('Ticket Line');
  });

  it('enforces maximum length after sanitization', () => {
    const cleaned = sanitizeDisplayText('A'.repeat(300), 256);
    expect(cleaned.length).toBe(256);
  });
});
