import type { QrAssetFormat } from '../domain/enums.js';
import type { RenderOptions } from '../domain/qr-policy.js';

export interface RenderedQrAsset {
  readonly format: QrAssetFormat;
  readonly mimeType: 'image/png' | 'image/svg+xml';
  readonly content: Buffer;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly dpi: number | null;
  readonly fileSizeBytes: number;
  readonly checksumSha256: string;
  readonly verifiedAt: string | null;
}

export interface QrRenderer {
  render(
    payload: string,
    format: QrAssetFormat,
    options: RenderOptions,
    nowIso: string,
  ): Promise<RenderedQrAsset>;
}
