import type { QrAssetFormat, QrErrorCorrectionLevel } from './enums.js';

/**
 * Conservative byte-capacity limits per ISO/IEC 18004 (Version 10 binary/byte mode)
 * keeping QR density comfortably scannable across mobile cameras and handheld scanners.
 */
export const QR_MAX_BYTE_CAPACITY: Record<QrErrorCorrectionLevel, number> = {
  L: 271,
  M: 213,
  Q: 151,
  H: 119,
};

export interface RenderOptions {
  readonly formats: readonly QrAssetFormat[];
  readonly widthPx: number;
  readonly dpi: number;
  readonly errorCorrectionLevel: QrErrorCorrectionLevel;
  readonly quietZoneModules: number;
}

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  formats: ['PNG', 'SVG'],
  widthPx: 400,
  dpi: 300,
  errorCorrectionLevel: 'M',
  quietZoneModules: 4,
};

export interface RenderOptionsInput {
  readonly formats?: readonly QrAssetFormat[] | undefined;
  readonly widthPx?: number | undefined;
  readonly dpi?: number | undefined;
  readonly errorCorrectionLevel?: QrErrorCorrectionLevel | undefined;
  readonly quietZoneModules?: number | undefined;
}

export function resolveRenderOptions(partial?: RenderOptionsInput): RenderOptions {
  if (!partial) {
    return DEFAULT_RENDER_OPTIONS;
  }

  return {
    formats: partial.formats ?? DEFAULT_RENDER_OPTIONS.formats,
    widthPx: partial.widthPx ?? DEFAULT_RENDER_OPTIONS.widthPx,
    dpi: partial.dpi ?? DEFAULT_RENDER_OPTIONS.dpi,
    errorCorrectionLevel:
      partial.errorCorrectionLevel ?? DEFAULT_RENDER_OPTIONS.errorCorrectionLevel,
    quietZoneModules: partial.quietZoneModules ?? DEFAULT_RENDER_OPTIONS.quietZoneModules,
  };
}

export interface PayloadCapacityResult {
  readonly ok: boolean;
  readonly byteLength: number;
  readonly maxBytes: number;
  readonly errorCode?: 'PAYLOAD_TOO_LARGE';
}

export function checkPayloadCapacity(
  payload: string,
  errorCorrectionLevel: QrErrorCorrectionLevel,
): PayloadCapacityResult {
  const byteLength = Buffer.byteLength(payload, 'utf8');
  const maxBytes = QR_MAX_BYTE_CAPACITY[errorCorrectionLevel];

  if (byteLength > maxBytes) {
    return {
      ok: false,
      byteLength,
      maxBytes,
      errorCode: 'PAYLOAD_TOO_LARGE',
    };
  }

  return { ok: true, byteLength, maxBytes };
}

export function isTicketExpired(
  expiresAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!expiresAt) {
    return false;
  }

  const expiryTime = Date.parse(expiresAt);
  if (Number.isNaN(expiryTime)) {
    return false;
  }

  return expiryTime < now.getTime();
}
