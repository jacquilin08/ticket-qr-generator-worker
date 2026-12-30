import type { QrAssetFormat } from '../domain/enums.js';

export interface UploadAssetInput {
  readonly bucket: string;
  readonly key: string;
  readonly content: Buffer;
  readonly mimeType: 'image/png' | 'image/svg+xml';
  readonly checksumSha256: string;
  readonly format: QrAssetFormat;
}

export interface UploadAssetResult {
  readonly bucket: string;
  readonly key: string;
  readonly checksumSha256: string;
}

export interface ObjectStorage {
  uploadAsset(input: UploadAssetInput): Promise<UploadAssetResult>;
  deleteAsset(bucket: string, key: string): Promise<void>;
  assetExists?(bucket: string, key: string): Promise<boolean>;
}
