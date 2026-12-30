import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  healthLiveResponseSchema,
  healthReadyResponseSchema,
  httpErrorResponseSchema,
} from '../../../src/contracts/http.js';
import { createInternalHttpServer } from '../../../src/http/server.js';
import { createMetrics } from '../../../src/observability/metrics.js';

describe('internal operational HTTP server', () => {
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeServer) {
      await closeServer();
      closeServer = null;
    }
  });

  async function startServer(
    options: {
      isShuttingDown?: () => boolean;
      checkDatabase?: () => Promise<boolean>;
      checkBroker?: () => Promise<boolean>;
      checkStorage?: () => Promise<boolean>;
      checkSigner?: () => Promise<'UP' | 'DOWN' | 'DISABLED'>;
    } = {},
  ) {
    const metrics = createMetrics();
    metrics.jobsProcessedTotal.inc({ request_type: 'GENERATE', outcome: 'COMPLETED' });

    const server = createInternalHttpServer({
      serviceName: 'ticket-qr-generator-worker',
      metrics,
      isShuttingDown: options.isShuttingDown ?? (() => false),
      readinessChecks: {
        database: options.checkDatabase ?? (async () => true),
        broker: options.checkBroker ?? (async () => true),
        objectStorage: options.checkStorage ?? (async () => true),
        signingKeyProvider: options.checkSigner ?? (async () => 'DISABLED'),
      },
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    closeServer = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });

    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  it('returns 200 UP on GET /health/live and 503 DOWN when shutting down', async () => {
    const baseUp = await startServer({ isShuttingDown: () => false });
    const resUp = await fetch(`${baseUp}/health/live`);
    expect(resUp.status).toBe(200);
    const bodyUp = await resUp.json();
    expect(healthLiveResponseSchema.safeParse(bodyUp).success).toBe(true);
    expect(bodyUp.status).toBe('UP');

    await closeServer?.();
    closeServer = null;

    const baseDown = await startServer({ isShuttingDown: () => true });
    const resDown = await fetch(`${baseDown}/health/live`);
    expect(resDown.status).toBe(503);
    const bodyDown = await resDown.json();
    expect(bodyDown.status).toBe('DOWN');
  });

  it('returns 200 READY when all dependencies are up', async () => {
    const base = await startServer();
    const res = await fetch(`${base}/health/ready`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(healthReadyResponseSchema.safeParse(body).success).toBe(true);
    expect(body.status).toBe('READY');
  });

  it('returns 503 NOT_READY without leaking exception details when a dependency fails', async () => {
    const base = await startServer({
      checkDatabase: async () => {
        throw new Error('postgres://admin:supersecret@db:5432/prod refused');
      },
    });

    const res = await fetch(`${base}/health/ready`);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain('supersecret');
    expect(text).not.toContain('postgres://');
    const body = JSON.parse(text);
    expect(healthReadyResponseSchema.safeParse(body).success).toBe(true);
    expect(body.status).toBe('NOT_READY');
    expect(body.checks.database).toBe('DOWN');
  });

  it('returns Prometheus exposition metrics on GET /metrics', async () => {
    const base = await startServer();
    const res = await fetch(`${base}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toContain('qr_jobs_processed_total');
  });

  it('returns 404 standard error JSON for unknown or unimplemented ops routes', async () => {
    const base = await startServer();
    const res = await fetch(`${base}/internal/v1/dlq/replay`, { method: 'POST' });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(httpErrorResponseSchema.safeParse(body).success).toBe(true);
    expect(body.error.code).toBe('NOT_FOUND');
  });
});
