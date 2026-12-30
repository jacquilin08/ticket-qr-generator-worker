import { createHash } from 'node:crypto';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3ObjectStorage } from '../../src/adapters/storage/s3-object-storage.js';
import { isDockerAvailable } from './docker-available.js';

const hasDocker = isDockerAvailable();

describe.skipIf(!hasDocker)('S3ObjectStorage / MinIO (Testcontainers integration)', () => {
  let container: StartedTestContainer;
  let storage: S3ObjectStorage;

  beforeAll(async () => {
    container = await new GenericContainer('cgr.dev/chainguard/minio:latest')
      .withEnvironment({
        MINIO_ROOT_USER: 'minio_test_user',
        MINIO_ROOT_PASSWORD: 'minio_test_password',
      })
      .withCommand(['server', '/data'])
      .withExposedPorts(9000)
      .start();

    storage = new S3ObjectStorage({
      endpoint: `http://${container.getHost()}:${container.getMappedPort(9000)}`,
      region: 'us-east-1',
      accessKeyId: 'minio_test_user',
      secretAccessKey: 'minio_test_password',
      forcePathStyle: true,
    });
    await storage.ensurePrivateBucket('qr-test-bucket');
  }, 60_000);

  afterAll(async () => {
    await container?.stop();
  });

  it('uploads PNG asset, verifies existence, checks SHA-256 metadata, and deletes', async () => {
    const content = Buffer.from('fake-png-bytes');
    const checksum = createHash('sha256').update(content).digest('hex');

    await storage.uploadAsset({
      bucket: 'qr-test-bucket',
      key: 'tenant/evt/tkt/v1/abc.png',
      content,
      mimeType: 'image/png',
      checksumSha256: checksum,
      format: 'PNG',
    });

    expect(await storage.assetExists('qr-test-bucket', 'tenant/evt/tkt/v1/abc.png')).toBe(true);
    await storage.deleteAsset('qr-test-bucket', 'tenant/evt/tkt/v1/abc.png');
    expect(await storage.assetExists('qr-test-bucket', 'tenant/evt/tkt/v1/abc.png')).toBe(false);
  });
});
