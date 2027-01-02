// Adds the missing local settings to .env and creates a development signing key.
// Existing values are never changed and no secret is printed.
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { parseEnv } from 'node:util';

const current = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
const need = (name) => {
  if (!current[name]) throw new Error(`Add ${name} to .env first.`);
  return current[name];
};
const pgUser = current.POSTGRES_USER || 'postgres_dev';
const pgDb = current.POSTGRES_DB || 'ticket_qr_worker';
const mqUser = current.RABBITMQ_USER || 'rabbitmq_dev';
const s3User = current.MINIO_ROOT_USER || 'minio_dev';
const enc = encodeURIComponent;
const keyPath = '.keys/signing-ed25519.pem';

const wanted = {
  DATABASE_URL: `postgres://${enc(pgUser)}:${enc(need('POSTGRES_PASSWORD'))}@127.0.0.1:5432/${pgDb}`,
  BROKER_URL: `amqp://${enc(mqUser)}:${enc(need('RABBITMQ_PASSWORD'))}@127.0.0.1:5672`,
  STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
  STORAGE_BUCKET: 'ticket-qr-assets-dev',
  STORAGE_ACCESS_KEY_ID: s3User,
  STORAGE_SECRET_ACCESS_KEY: need('MINIO_ROOT_PASSWORD'),
  SIGNING_KEY_ID: 'kid_dev_local_1',
  SIGNING_PRIVATE_KEY_PATH: keyPath,
};

if (!existsSync(keyPath)) {
  mkdirSync('.keys', { recursive: true });
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
    flag: 'wx',
  });
}

const missing = Object.entries(wanted).filter(([name]) => !current[name]);
const lines = missing.map(([name, value]) => `${name}='${value}'`);
if (lines.length) appendFileSync('.env', `\n${lines.join('\n')}\n`);
process.stdout.write(`Added: ${missing.map(([name]) => name).join(', ') || 'nothing'}\n`);
