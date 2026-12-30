import { createHash } from 'node:crypto';
import QRCode from 'qrcode';
import type { QrAssetFormat } from '../../domain/enums.js';
import { checkPayloadCapacity, type RenderOptions } from '../../domain/qr-policy.js';
import type { QrRenderer, RenderedQrAsset } from '../../ports/qr-renderer.js';

export type QrDecodeVerifier = (
  content: Buffer,
  format: QrAssetFormat,
  expectedPayload: string,
) => Promise<string>;

export interface QrCodeRendererOptions {
  /**
   * Optional post-render decode verifier hook (FR-018 is optional / Should Have).
   * The `qrcode` package only encodes QR codes; inject a decoder when required.
   */
  readonly decodeVerifier?: QrDecodeVerifier;
}

const HIGH_CONTRAST_DARK = '#000000';
const HIGH_CONTRAST_LIGHT = '#ffffff';

export class QrCodeRenderer implements QrRenderer {
  constructor(private readonly options: QrCodeRendererOptions = {}) {}

  async render(
    payload: string,
    format: QrAssetFormat,
    renderOptions: RenderOptions,
    nowIso: string,
  ): Promise<RenderedQrAsset> {
    if (payload.length === 0) {
      throw new Error('QR payload must not be empty.');
    }

    if (renderOptions.quietZoneModules < 4) {
      throw new Error('Quiet zone must be at least 4 modules (A11Y-002).');
    }

    if (renderOptions.widthPx < 300 || renderOptions.widthPx > 2048) {
      throw new Error('widthPx must be between 300 and 2048 (A11Y-003).');
    }

    if (renderOptions.dpi < 72 || renderOptions.dpi > 600) {
      throw new Error('dpi must be between 72 and 600.');
    }

    const capacity = checkPayloadCapacity(payload, renderOptions.errorCorrectionLevel);
    if (!capacity.ok) {
      throw new Error(
        `QR payload exceeds byte capacity (${capacity.byteLength} > ${capacity.maxBytes}).`,
      );
    }

    const commonOptions = {
      errorCorrectionLevel: renderOptions.errorCorrectionLevel,
      margin: renderOptions.quietZoneModules,
      color: {
        dark: HIGH_CONTRAST_DARK,
        light: HIGH_CONTRAST_LIGHT,
      },
    };

    let content: Buffer;
    let mimeType: 'image/png' | 'image/svg+xml';
    let widthPx: number | null;
    let heightPx: number | null;
    let dpi: number | null;

    if (format === 'PNG') {
      content = await QRCode.toBuffer(payload, {
        ...commonOptions,
        type: 'png',
        width: renderOptions.widthPx,
      });
      mimeType = 'image/png';
      widthPx = renderOptions.widthPx;
      heightPx = renderOptions.widthPx;
      dpi = renderOptions.dpi;
    } else if (format === 'SVG') {
      const svgString = await QRCode.toString(payload, {
        ...commonOptions,
        type: 'svg',
      });
      content = Buffer.from(svgString, 'utf8');
      mimeType = 'image/svg+xml';
      widthPx = null;
      heightPx = null;
      dpi = null;
    } else {
      throw new Error(`Unsupported QR asset format: ${String(format)}`);
    }

    if (content.byteLength === 0) {
      throw new Error('Rendered QR asset is empty.');
    }

    let verifiedAt: string | null = null;
    if (this.options.decodeVerifier) {
      const decoded = await this.options.decodeVerifier(content, format, payload);
      if (decoded !== payload) {
        throw new Error('QR post-render decode verification mismatch.');
      }
      verifiedAt = nowIso;
    }

    const checksumSha256 = createHash('sha256').update(content).digest('hex');

    return {
      format,
      mimeType,
      content,
      widthPx,
      heightPx,
      dpi,
      fileSizeBytes: content.byteLength,
      checksumSha256,
      verifiedAt,
    };
  }
}
