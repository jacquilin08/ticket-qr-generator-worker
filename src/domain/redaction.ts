import { getErrorTemplate, type OutcomeCode } from './errors.js';

export const MAX_ERROR_MESSAGE_LENGTH = 256;
export const MAX_ERROR_DETAIL_LENGTH = 1024;

const PROHIBITED_FIELD_NAMES = new Set([
  'email',
  'fullname',
  'firstname',
  'lastname',
  'name',
  'phone',
  'phonenumber',
  'mobile',
  'address',
  'cardnumber',
  'cvv',
  'ssn',
  'password',
  'secret',
  'privatekey',
  'apikey',
  'accesstoken',
  'rawtoken',
  'qrtoken',
  'token',
  'authorization',
]);

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const BEARER_REGEX = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_REGEX = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const KMS_ARN_REGEX = /\barn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:[A-Za-z0-9:/_-]+/gi;
const URL_QUERY_REGEX = /\?[^\s"'<>]+/g;
const CARD_REGEX = /\b(?:\d[ -]*?){13,19}\b/g;
const STACK_LINE_REGEX = /\n\s*at\s+.+/g;
const SQL_STATEMENT_REGEX = /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER)\b[\s\S]*?(?=\n|$)/gi;

export function isProhibitedFieldName(fieldName: string): boolean {
  return PROHIBITED_FIELD_NAMES.has(fieldName.toLowerCase());
}

/**
 * Redacts PII, tokens, credentials, KMS ARNs, and URL query strings per API_CONTRACTS.md §7.1.
 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(BEARER_REGEX, 'Bearer [REDACTED]')
    .replace(JWT_REGEX, '[REDACTED]')
    .replace(EMAIL_REGEX, '[REDACTED]')
    .replace(KMS_ARN_REGEX, '[REDACTED]')
    .replace(URL_QUERY_REGEX, '?[REDACTED]')
    .replace(CARD_REGEX, '[REDACTED]');
}

export function formatSafeErrorMessage(code: OutcomeCode): string {
  const template = getErrorTemplate(code);
  return template.length > MAX_ERROR_MESSAGE_LENGTH
    ? template.slice(0, MAX_ERROR_MESSAGE_LENGTH)
    : template;
}

/**
 * Produces a redacted, stack-free, SQL-free diagnostic string capped at 1024 chars.
 */
export function formatSafeErrorDetail(rawDetail: string): string {
  const stripped = rawDetail
    .replace(STACK_LINE_REGEX, '')
    .replace(SQL_STATEMENT_REGEX, '[REDACTED]')
    .trim();

  const redacted = redactSensitiveText(stripped).replace(/\s+/g, ' ').trim();
  const safe = redacted.length > 0 ? redacted : 'Internal processing error.';

  return safe.length > MAX_ERROR_DETAIL_LENGTH ? safe.slice(0, MAX_ERROR_DETAIL_LENGTH) : safe;
}
