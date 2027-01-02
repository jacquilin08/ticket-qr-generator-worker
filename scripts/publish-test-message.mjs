// Sends one GENERATE request to the job queue (start the worker first).
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import amqplib from 'amqplib';

process.loadEnvFile('.env');
const queue = process.env.JOB_QUEUE || 'qr.jobs';
const id = randomUUID();
const message = {
  eventId: `evt_${id}`,
  eventType: 'TicketQRRequested',
  schemaVersion: '1.0',
  correlationId: `corr_${id}`,
  occurredAt: new Date().toISOString(),
  tenantId: 'tenant_local_dev',
  payload: { requestType: 'GENERATE', externalTicketId: `TKT-${id.slice(0, 8)}`, ticketVersion: 1 },
};

const connection = await amqplib.connect(process.env.BROKER_URL);
const channel = await connection.createConfirmChannel();
await channel.assertQueue(queue, { durable: true });
channel.sendToQueue(queue, Buffer.from(JSON.stringify(message)), { persistent: true });
await channel.waitForConfirms();
await connection.close();
process.stdout.write(`Sent ${message.payload.externalTicketId}\n`);
