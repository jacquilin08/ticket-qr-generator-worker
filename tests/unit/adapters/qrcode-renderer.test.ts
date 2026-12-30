import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { QrCodeRenderer } from '../../../src/adapters/qr/qrcode-renderer.js';
import { DEFAULT_RENDER_OPTIONS, QR_MAX_BYTE_CAPACITY } from '../../../src/domain/qr-policy.js';

describe('QrCodeRenderer', () => {
  const renderer = new QrCodeRenderer();
  const nowIso = '2026-12-30T12:00:00Z';

  it('renders valid PNG output with expected MIME type, dimensions, DPI, and SHA-256 checksum', async () => {
    const asset = await renderer.render(
      'TKT-900142.sig.abc123',
      'PNG',
      DEFAULT_RENDER_OPTIONS,
      nowIso,
    );

    expect(asset.format).toBe('PNG');
    expect(asset.mimeType).toBe('image/png');
    expect(asset.widthPx).toBe(400);
    expect(asset.heightPx).toBe(400);
    expect(asset.dpi).toBe(300);
    expect(asset.fileSizeBytes).toBe(asset.content.byteLength);
    // PNG magic bytes: 89 50 4E 47
    expect(asset.content.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    const expectedHash = createHash('sha256').update(asset.content).digest('hex');
    expect(asset.checksumSha256).toBe(expectedHash);
    expect(asset.verifiedAt).toBeNull();
  });

  it('renders valid SVG output with null raster dimensions and high-contrast colors', async () => {
    const asset = await renderer.render(
      'TKT-900142.sig.abc123',
      'SVG',
      DEFAULT_RENDER_OPTIONS,
      nowIso,
    );

    expect(asset.format).toBe('SVG');
    expect(asset.mimeType).toBe('image/svg+xml');
    expect(asset.widthPx).toBeNull();
    expect(asset.heightPx).toBeNull();
    expect(asset.dpi).toBeNull();
    const svg = asset.content.toString('utf8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    expect(svg).toContain('#000000');
    expect(svg).toContain('#ffffff');
  });

  it('sets verifiedAt when optional decodeVerifier succeeds and throws on mismatch', async () => {
    const passingRenderer = new QrCodeRenderer({
      decodeVerifier: async (_content, _format, expected) => expected,
    });
    const okAsset = await passingRenderer.render('TKT-OK', 'PNG', DEFAULT_RENDER_OPTIONS, nowIso);
    expect(okAsset.verifiedAt).toBe(nowIso);

    const failingRenderer = new QrCodeRenderer({
      decodeVerifier: async () => 'WRONG-PAYLOAD',
    });
    await expect(
      failingRenderer.render('TKT-BAD', 'PNG', DEFAULT_RENDER_OPTIONS, nowIso),
    ).rejects.toThrow(/decode verification/i);
  });

  it('rejects empty payload', async () => {
    await expect(renderer.render('', 'PNG', DEFAULT_RENDER_OPTIONS, nowIso)).rejects.toThrow(
      /empty/i,
    );
  });

  it('rejects oversized payload exceeding EC-level capacity', async () => {
    const oversized = 'X'.repeat(QR_MAX_BYTE_CAPACITY.H + 1);
    await expect(
      renderer.render(
        oversized,
        'PNG',
        { ...DEFAULT_RENDER_OPTIONS, errorCorrectionLevel: 'H' },
        nowIso,
      ),
    ).rejects.toThrow(/capacity/i);
  });

  it('rejects invalid quiet zone or out-of-range dimensions/DPI', async () => {
    await expect(
      renderer.render('TKT-1', 'PNG', { ...DEFAULT_RENDER_OPTIONS, quietZoneModules: 2 }, nowIso),
    ).rejects.toThrow(/quiet zone/i);

    await expect(
      renderer.render('TKT-1', 'PNG', { ...DEFAULT_RENDER_OPTIONS, widthPx: 100 }, nowIso),
    ).rejects.toThrow(/widthPx/i);

    await expect(
      renderer.render('TKT-1', 'PNG', { ...DEFAULT_RENDER_OPTIONS, dpi: 1200 }, nowIso),
    ).rejects.toThrow(/dpi/i);
  });
});
