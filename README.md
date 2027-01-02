# Ticket QR Generator Worker (ENG-139055)

An asynchronous worker that consumes ticket requests from RabbitMQ, renders signed QR codes
(PNG and SVG), stores them in private S3-compatible storage, records them in PostgreSQL and
publishes result events through a transactional outbox.

> **Status: development build, not production ready.** Signing uses a local key file (a KMS is
> still required, SEC-003), so the worker refuses to start with `NODE_ENV=production`.

## Architecture

```
src/domain        business rules, no I/O
src/contracts     inbound, outbound and HTTP schemas
src/ports         interfaces
src/application   use cases, message processor, outbox relay
src/adapters      PostgreSQL, RabbitMQ, S3/MinIO, QR renderer, Ed25519 signer
src/runtime       signing key loading, poll loop, shutdown
src/main.ts       wiring and startup
```

## Requirements

Node.js 20.12 or later and Docker Desktop.

## Setup (PowerShell)

```powershell
npm ci
Copy-Item .env.example .env      # only if you have no .env yet
```

In `.env`, set `POSTGRES_PASSWORD`, `RABBITMQ_PASSWORD` and `MINIO_ROOT_PASSWORD`. Delete any
other line that still says `replace_with_`. Then:

```powershell
npm run setup:local              # adds missing settings and creates .keys/signing-ed25519.pem
docker compose up -d
```

The migration runs automatically only when the PostgreSQL volume is first created. If startup
reports a missing schema:

```powershell
Get-Content migrations/001_initial_schema.sql | docker exec -i qr-worker-postgres psql -U postgres_dev -d ticket_qr_worker
```

## Run

```powershell
npm run build
npm start                        # or: npm run dev
```

In a second terminal:

```powershell
npm run smoke:publish
curl.exe http://127.0.0.1:3000/health/ready
curl.exe http://127.0.0.1:3000/metrics
```

The worker should log `"outcome":"COMPLETED"`, and the assets appear in the MinIO console at
http://127.0.0.1:9001. Stop with Ctrl+C: it stops consuming, finishes in-flight messages and
closes connections within `SHUTDOWN_TIMEOUT_MS`.

## Configuration

See `.env.example`. Variables already set in the shell override `.env`. Never commit `.env` or
`.keys/`. Keep the signing key: if it changes, use a new `SIGNING_KEY_ID`, otherwise startup
fails.

## Checks

```powershell
npm run check                    # typecheck, lint, format, tests
npm run build
npm audit
```

Integration tests use Testcontainers and are skipped when Docker is unavailable, so confirm
that the output reports no skipped tests.

## Reliability behaviour

- Retries wait in TTL queues (`<queue>.retry.<ms>`), rounded up to 1, 2, 4, 8, 16, 32 or 60 s.
- Published messages use broker confirms.
- Outbox rows are claimed with `FOR UPDATE SKIP LOCKED` for 60 s. Delivery is at least once,
  so consumers must deduplicate on `eventId`.
- Uploaded assets are deleted if generation fails before the database records them.

## Known limitations

- Result events go to the `qr.events` topic exchange. With no queue bound, RabbitMQ discards
  them, so consumers must bind their queues before the worker publishes.
- No in-process reconnect: the worker exits if RabbitMQ drops, so run it under a supervisor.
- Errors raised before a job is claimed (for example, the database being down) are retried
  without an attempt limit.
- A crash between upload and commit can leave an orphaned object. There is no sweeper.
- Invalidation with `deleteAssets` deletes files before the database commit.
- Regenerating an already issued `ticketVersion` conflicts with the schema's unique constraints.
- `QR_DEFAULT_*` variables are validated but not yet applied.
- The processed-jobs, upload-duration and outbox-pending metrics are not yet recorded.
