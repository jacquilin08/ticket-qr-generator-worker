import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, createRequestLogger } from '../../../src/observability/logger.js';

function createMemoryStream() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { lines, stream };
}

describe('structured logger (Pino)', () => {
  it('writes structured JSON logs with service name and correlationId', () => {
    const { lines, stream } = createMemoryStream();
    const logger = createLogger({
      serviceName: 'qr-worker-test',
      level: 'info',
      destination: stream,
    });
    const reqLogger = createRequestLogger(logger, 'corr_abc_123');

    reqLogger.info({ ticketId: 'TKT-100' }, 'Processing ticket');

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(parsed['service']).toBe('qr-worker-test');
    expect(parsed['correlationId']).toBe('corr_abc_123');
    expect(parsed['ticketId']).toBe('TKT-100');
    expect(parsed['msg']).toBe('Processing ticket');
  });

  it('redacts sensitive fields and raw message bodies from log records', () => {
    const { lines, stream } = createMemoryStream();
    const logger = createLogger({
      serviceName: 'qr-worker-test',
      level: 'info',
      destination: stream,
    });

    logger.info(
      {
        token: 'secret-qr-token',
        rawToken: 'raw-qr-token',
        email: 'holder@example.com',
        phone: '+1-555-0100',
        authorization: 'Bearer abc.def.ghi',
        privateKey: 'PEM-KEY',
        rawBody: '{"secret":"payload"}',
        safeField: 'visible',
      },
      'Contact holder@example.com with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    );

    const output = lines[0] ?? '';
    expect(output).not.toContain('secret-qr-token');
    expect(output).not.toContain('raw-qr-token');
    expect(output).not.toContain('holder@example.com');
    expect(output).not.toContain('+1-555-0100');
    expect(output).not.toContain('PEM-KEY');
    expect(output).not.toContain('{"secret":"payload"}');
    expect(output).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(output).toContain('[REDACTED]');
    expect(output).toContain('visible');
  });
});
