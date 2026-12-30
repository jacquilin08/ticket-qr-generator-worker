// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_GLOBAL_REGEX = /[\u0000-\u001f\u007f]+/g;
const PATH_TRAVERSAL_REGEX = /(\.\.|[/\\])/;
const SCRIPT_BLOCK_REGEX = /<\s*(script|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const HTML_TAG_REGEX = /<[^>]*>/g;
const DANGEROUS_URI_REGEX = /\b(?:javascript|vbscript|data\s*:\s*text\/html)\s*:[^\s]*/gi;
const INLINE_EVENT_HANDLER_REGEX = /\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

export function containsControlCharacters(value: string): boolean {
  return CONTROL_CHAR_REGEX.test(value);
}

export function containsPathTraversal(value: string): boolean {
  return PATH_TRAVERSAL_REGEX.test(value);
}

export function isSafeIdentifier(value: string, maxLength = 128): boolean {
  if (value.length === 0 || value.length > maxLength) {
    return false;
  }

  return !containsControlCharacters(value) && !containsPathTraversal(value);
}

export function containsXssPattern(value: string): boolean {
  SCRIPT_BLOCK_REGEX.lastIndex = 0;
  HTML_TAG_REGEX.lastIndex = 0;
  DANGEROUS_URI_REGEX.lastIndex = 0;
  INLINE_EVENT_HANDLER_REGEX.lastIndex = 0;

  return (
    SCRIPT_BLOCK_REGEX.test(value) ||
    DANGEROUS_URI_REGEX.test(value) ||
    INLINE_EVENT_HANDLER_REGEX.test(value) ||
    HTML_TAG_REGEX.test(value)
  );
}

/**
 * Strips script/style blocks, HTML tags, inline event handlers, dangerous URI schemes,
 * and ASCII control characters from display-oriented metadata (e.g., accessibleLabel).
 */
export function sanitizeDisplayText(value: string, maxLength = 256): string {
  const cleaned = value
    .replace(SCRIPT_BLOCK_REGEX, ' ')
    .replace(HTML_TAG_REGEX, ' ')
    .replace(DANGEROUS_URI_REGEX, ' ')
    .replace(INLINE_EVENT_HANDLER_REGEX, ' ')
    .replace(CONTROL_CHAR_GLOBAL_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}
