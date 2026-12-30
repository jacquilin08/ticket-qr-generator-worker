import type { QrVersionStatus } from './enums.js';
import { sanitizeDisplayText } from './sanitization.js';

export const MAX_ACCESSIBLE_LABEL_LENGTH = 256;

export function buildAccessibleLabel(
  externalTicketId: string,
  status: QrVersionStatus,
  customLabel?: string | null,
): string {
  if (customLabel) {
    const sanitized = sanitizeDisplayText(customLabel, MAX_ACCESSIBLE_LABEL_LENGTH);
    if (sanitized.length > 0) {
      return sanitized;
    }
  }

  const safeTicketId = sanitizeDisplayText(externalTicketId, 128);
  const statusText = status.toLowerCase();
  return sanitizeDisplayText(
    `QR code for ticket ${safeTicketId}, status ${statusText}`,
    MAX_ACCESSIBLE_LABEL_LENGTH,
  );
}
