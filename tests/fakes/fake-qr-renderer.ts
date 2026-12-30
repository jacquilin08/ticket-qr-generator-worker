import { createHash } from 'node:crypto';
import type { QrAssetFormat } from '../../src/domain/enums.js';
import type { RenderOptions } from '../../src/domain/qr-policy.js';
import type { QrRenderer, RenderedQrAsset } from '../../src/ports/qr-renderer.js';

export class FakeQrRenderer implements QrRenderer {
  readonly renderedRequests: { payload: string; format: QrAssetFormat }[] = [];
  failNextRenderError: Error | null = null;

  async render(
    payload: string,
    format: QrAssetFormat,
    options: RenderOptions,
    nowIso: string,
  ): Promise<RenderedQrAsset> {
    if (this.failNextRenderError) {
      const err = this.failNextRenderError;
      this.failNextRenderError = null;
      throw err;
    }
    this.renderedRequests.push({ payload, format });
    const content = Buffer.from(`FAKE_${format}:${payload}`, 'utf8');
    const checksumSha256 = createHash('sha256').update(content).digest('hex');

    return {
      format,
      mimeType: format === 'PNG' ? 'image/png' : 'image/svg+xml',
      content,
      widthPx: format === 'PNG' ? options.widthPx : null,
      heightPx: format === 'PNG' ? options.widthPx : null,
      dpi: format === 'PNG' ? options.dpi : null,
      fileSizeBytes: content.byteLength,
      checksumSha256,
      verifiedAt: nowIso,
    };
  }
}
