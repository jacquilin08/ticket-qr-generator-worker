import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseRuntimeEnv } from '../../../src/config/runtime-env.js';
import { createShutdown } from '../../../src/runtime/shutdown.js';
import { loadSigningKey } from '../../../src/runtime/signing-key.js';

const valid = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
  BROKER_URL: 'amqp://u:p@127.0.0.1:5672',
  STORAGE_BUCKET: 'bucket',
  STORAGE_ACCESS_KEY_ID: 'id',
  STORAGE_SECRET_ACCESS_KEY: 'secret-value',
  SIGNING_KEY_ID: 'kid_1',
  SIGNING_PRIVATE_KEY_PATH: '.keys/k.pem',
};

describe('runtime bootstrap helpers', () => {
  it('accepts a complete environment and applies defaults', () => {
    const env = parseRuntimeEnv(valid);
    expect(env.HTTP_HOST).toBe('127.0.0.1');
    expect(env.JOB_QUEUE).toBe('qr.jobs');
  });

  it('names missing variables without printing values', () => {
    expect(() => parseRuntimeEnv({ ...valid, DATABASE_URL: '' })).toThrow('DATABASE_URL');
  });

  it('refuses to run in production with a local signing key', () => {
    expect(() => parseRuntimeEnv({ ...valid, NODE_ENV: 'production' })).toThrow('production');
  });

  it('derives the same public key from the same private key', () => {
    const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    const first = loadSigningKey({ SIGNING_PRIVATE_KEY_PEM: String(pem) });
    const second = loadSigningKey({ SIGNING_PRIVATE_KEY_PEM: String(pem) });
    expect(second.fingerprint).toBe(first.fingerprint);
  });

  it('runs shutdown steps once, in order, and continues after a failing step', async () => {
    const calls: string[] = [];
    const shutdown = createShutdown({
      timeoutMs: 1000,
      onError: (name) => calls.push(`error:${name}`),
      steps: [
        ['a', async () => Promise.reject(new Error('x'))],
        ['b', async () => void calls.push('b')],
      ],
    });
    const [first, second] = await Promise.all([shutdown(), shutdown()]);
    expect(calls).toEqual(['error:a', 'b']);
    expect([first, second]).toEqual([false, false]);
  });
});
