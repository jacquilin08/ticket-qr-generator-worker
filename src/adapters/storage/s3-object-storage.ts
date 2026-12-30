import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type {
  ObjectStorage,
  UploadAssetInput,
  UploadAssetResult,
} from '../../ports/object-storage.js';

export interface S3ObjectStorageOptions {
  readonly endpoint?: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle?: boolean;
}

/**
 * Provisional S3-compatible private object storage adapter (MinIO for local dev).
 * Pending client confirmation of OQ-009.
 */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;

  constructor(options: S3ObjectStorageOptions) {
    this.client = new S3Client({
      region: options.region,
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      forcePathStyle: options.forcePathStyle ?? false,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async ensurePrivateBucket(bucket: string): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: bucket, ACL: 'private' }));
    }
  }

  async uploadAsset(input: UploadAssetInput): Promise<UploadAssetResult> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        Body: input.content,
        ContentType: input.mimeType,
        Metadata: {
          'checksum-sha256': input.checksumSha256,
          format: input.format,
        },
        CacheControl: 'private, max-age=31536000, immutable',
      }),
    );

    const head = await this.client.send(
      new HeadObjectCommand({ Bucket: input.bucket, Key: input.key }),
    );
    const storedChecksum = head.Metadata?.['checksum-sha256'];
    if (storedChecksum && storedChecksum !== input.checksumSha256) {
      throw new Error('Uploaded asset SHA-256 metadata mismatch.');
    }

    return {
      bucket: input.bucket,
      key: input.key,
      checksumSha256: input.checksumSha256,
    };
  }

  async assetExists(bucket: string, key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  async deleteAsset(bucket: string, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  destroy(): void {
    this.client.destroy();
  }
}
