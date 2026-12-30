import { randomInt } from 'node:crypto';

/**
 * Unambiguous uppercase alphanumeric alphabet excluding 0, O, 1, I (A11Y-004).
 */
export const FALLBACK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const FALLBACK_CODE_REGEX = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

export function generateFallbackCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    const index = randomInt(0, FALLBACK_CODE_ALPHABET.length);
    raw += FALLBACK_CODE_ALPHABET.charAt(index);
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function isValidFallbackCode(code: string): boolean {
  return FALLBACK_CODE_REGEX.test(code);
}
