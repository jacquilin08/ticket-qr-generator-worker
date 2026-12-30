import type {
  ObjectStorage,
  UploadAssetInput,
  UploadAssetResult,
} from '../../src/ports/object-storage.js';

export class FakeObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, UploadAssetInput>();
  readonly deletedKeys: string[] = [];

  failNextUploadError: Error | null = null;

  async uploadAsset(input: UploadAssetInput): Promise<UploadAssetResult> {
    if (this.failNextUploadError) {
      const err = this.failNextUploadError;
      this.failNextUploadError = null;
      throw err;
    }
    const mapKey = `${input.bucket}/${input.key}`;
    this.objects.set(mapKey, input);
    return {
      bucket: input.bucket,
      key: input.key,
      checksumSha256: input.checksumSha256,
    };
  }

  async deleteAsset(bucket: string, key: string): Promise<void> {
    const mapKey = `${bucket}/${key}`;
    this.objects.delete(mapKey);
    this.deletedKeys.push(mapKey);
  }

  async assetExists(bucket: string, key: string): Promise<boolean> {
    return this.objects.has(`${bucket}/${key}`);
  }
}
