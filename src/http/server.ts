import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { WorkerMetrics } from '../observability/metrics.js';

export type DependencyCheck = () => Promise<boolean>;
export type SignerCheck = () => Promise<'UP' | 'DOWN' | 'DISABLED'>;

export interface ReadinessChecks {
  readonly database: DependencyCheck;
  readonly broker: DependencyCheck;
  readonly objectStorage: DependencyCheck;
  readonly signingKeyProvider: SignerCheck;
}

export interface InternalHttpServerOptions {
  readonly serviceName: string;
  readonly metrics: WorkerMetrics;
  readonly isShuttingDown: () => boolean;
  readonly readinessChecks: ReadinessChecks;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload, 'utf8'),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function runCheck(check: DependencyCheck): Promise<'UP' | 'DOWN'> {
  try {
    return (await check()) ? 'UP' : 'DOWN';
  } catch {
    return 'DOWN';
  }
}

async function runSignerCheck(check: SignerCheck): Promise<'UP' | 'DOWN' | 'DISABLED'> {
  try {
    return await check();
  } catch {
    return 'DOWN';
  }
}

/**
 * Internal-only HTTP server serving liveness, readiness, and Prometheus metrics.
 * Optional RBAC ops/DLQ endpoints are intentionally deferred until confirmed (OQ-016).
 */
export function createInternalHttpServer(options: InternalHttpServerOptions): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
      const method = req.method ?? 'GET';
      const nowIso = new Date().toISOString();

      if (method === 'GET' && urlPath === '/health/live') {
        const alive = !options.isShuttingDown();
        sendJson(res, alive ? 200 : 503, {
          status: alive ? 'UP' : 'DOWN',
          service: options.serviceName,
          timestamp: nowIso,
        });
        return;
      }

      if (method === 'GET' && urlPath === '/health/ready') {
        if (options.isShuttingDown()) {
          sendJson(res, 503, {
            status: 'NOT_READY',
            checks: {
              database: 'DOWN',
              broker: 'DOWN',
              objectStorage: 'DOWN',
              signingKeyProvider: 'DOWN',
            },
            timestamp: nowIso,
          });
          return;
        }

        const [database, broker, objectStorage, signingKeyProvider] = await Promise.all([
          runCheck(options.readinessChecks.database),
          runCheck(options.readinessChecks.broker),
          runCheck(options.readinessChecks.objectStorage),
          runSignerCheck(options.readinessChecks.signingKeyProvider),
        ]);

        const ready =
          database === 'UP' &&
          broker === 'UP' &&
          objectStorage === 'UP' &&
          signingKeyProvider !== 'DOWN';

        sendJson(res, ready ? 200 : 503, {
          status: ready ? 'READY' : 'NOT_READY',
          checks: { database, broker, objectStorage, signingKeyProvider },
          timestamp: nowIso,
        });
        return;
      }

      if (method === 'GET' && urlPath === '/metrics') {
        const text = await options.metrics.getMetricsText();
        res.writeHead(200, {
          'content-type': 'text/plain; version=0.0.4; charset=utf-8',
          'content-length': Buffer.byteLength(text, 'utf8'),
          'cache-control': 'no-store',
        });
        res.end(text);
        return;
      }

      sendJson(res, 404, {
        error: {
          code: 'NOT_FOUND',
          message: 'Requested endpoint is not available.',
          correlationId: `corr_http_${randomUUID()}`,
          timestamp: nowIso,
        },
      });
    })();
  });
}
