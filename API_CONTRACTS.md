# API and Event Contracts Specification
## Ticket QR Code Generator Worker (`ENG-139055`)

> [!IMPORTANT]
> **Document Status — Draft Baseline (v0.2 — Reviewed & Revised):** Prepared from [SRS-ENG-139055.md](./SRS-ENG-139055.md) (`v0.1`) and [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) (`v0.1`). Because `ENG-139055` is an asynchronous, headless background worker (`ASM-001`) and client infrastructure choices (broker, webhook vs. event bus, asset delivery, metrics stack, auth model, and internal ops endpoints) are pending confirmation (`OQ-003`–`OQ-017`), every unconfirmed infrastructure or transport decision is explicitly marked `[ASSUMED]`. **No application code, API implementation, migration, or database schema change is included.**

| Field | Value |
| :--- | :--- |
| **Document ID** | `API-ENG-139055` |
| **Source Documents** | `SRS-ENG-139055` (`v0.1`), `DB-DESIGN-ENG-139055` (`v0.1`) |
| **Version** | `0.2 (Reviewed Draft Baseline — Pending Client Sign-Off)` |
| **Prepared By** | Senior Systems / API Architect |
| **Date** | 2026-12-22 |

### Revision History

| Version | Date | Summary of Changes |
| :--- | :--- | :--- |
| `0.1` | 2026-12-22 | Initial draft API and event contracts aligned to SRS and DB design. |
| `0.2` | 2026-12-22 | Added malformed-message handling, concurrent same-version regeneration rules, consistent `TICKET_EXPIRED` / business-skip semantics, explicit outbound error redaction policy, separate `eventId` vs. `idempotency_key` deduplication rules, JSON example consistency fixes, and comprehensive `[ASSUMED]` tags. |

---

## 1. Communication Overview

The worker is **event-driven first** (`ASM-001`). Core business flows run asynchronously over a durable message broker `[ASSUMED]` (`OQ-003`); HTTP endpoints are strictly limited to orchestration probes, observability metrics, and optional internal operations tooling `[ASSUMED]` (`OQ-016`).

```mermaid
flowchart LR
    Up["Upstream Ticketing Service"] -->|"TicketQRRequested (Queue)"| QIn["Inbound Job Queue"]
    QIn --> Worker["QR Code Generator Worker"]
    Worker -->|"TicketQRGenerated / Invalidated / Failed"| Outbox["Transactional Outbox"]
    Outbox -->|"Relay"| QOut["Outbound Event Topic"]
    QOut --> Down["Downstream Notification / Pass Services"]
    Worker -.->|"Malformed / Exhausted Retries"| DLQ["Dead Letter Queue (DLQ)"]
    K8s["Orchestrator / Monitoring"] -->|"GET /health/live, /health/ready, /metrics"| Worker
    Ops["Authorized Support / Ops"] -.->|"GET /internal/v1/jobs, POST /internal/v1/dlq/replay"| Worker
```

### Summary of Contract Channels

| Channel | Transport `[ASSUMED]` | Direction | Primary Purpose | Conditional / OQ Ref |
| :--- | :--- | :--- | :--- | :--- |
| Inbound Job Queue | Durable message broker queue (e.g., SQS / RabbitMQ / Kafka / Pub/Sub) `[ASSUMED]` | Upstream → Worker | Deliver `TicketQRRequested` commands (`GENERATE`, `REGENERATE`, `INVALIDATE`) | `OQ-003`, `OQ-004`, `OQ-005` |
| Outbound Event Topic | Durable message broker topic via `outbox_events` `[ASSUMED]` | Worker → Downstream | Publish `TicketQRGenerated`, `TicketQRInvalidated`, `TicketQRGenerationFailed` | `OQ-011` |
| Dead Letter Queue (DLQ) | Broker DLQ `[ASSUMED]` | Worker → Ops | Quarantine unparseable/poison-pill or retry-exhausted messages | `OQ-016` |
| Health & Metrics HTTP | HTTP/1.1 internal cluster port `[ASSUMED]` | Platform → Worker | Liveness, readiness, and Prometheus/OpenTelemetry scrape | `FR-027`, `NFR-009`, `OQ-017` |
| Internal Ops HTTP | HTTPS internal network (RBAC) `[ASSUMED]` | Ops → Worker | Inspect job status/attempts; trigger audited DLQ replay | `[ASSUMED]` (`OQ-016`) |
| Outbound Webhook *(Optional)* | HTTPS POST (HMAC-signed) `[ASSUMED]` | Worker → Upstream | Alternative to broker topic if HTTP callbacks are required | `[ASSUMED]` (`OQ-011`) |

---

## 2. Global Contract Conventions

| Convention | Rule | Reference |
| :--- | :--- | :--- |
| **Content Type & Encoding** | `application/json; charset=utf-8` `[ASSUMED]` | `FR-019`, `ASM-013` |
| **Field Naming** | JSON payloads use **`camelCase`**; maps directly to **`snake_case`** relational columns in `DATABASE_DESIGN.md`. | Standard |
| **Timestamps** | UTC ISO-8601 extended format with `Z` suffix (e.g., `2026-12-22T09:15:00Z`). | `ASM-013`, `EC-16` |
| **Identifiers** | Internal IDs (`jobId`, `qrVersionId`, outbound `eventId` from `outbox_events.id`) are UUID strings `[ASSUMED]` (`DB-ASM-08`); upstream IDs (`eventId`, `externalTicketId`, `correlationId`) are opaque strings `1..128` chars with no control characters. | `DB-ASM-08`, `EC-04` |
| **Contract Versioning** | Every message envelope carries `schemaVersion` (SemVer string, e.g., `"1.0"`). | `FR-003`, `FR-007` |
| **Correlation & Tracing** | Every valid inbound message **must** supply `correlationId` (propagated unchanged to logs, `qr_generation_jobs`, `qr_audit_logs`, `outbox_events`, and outbound events). If missing on a malformed message, worker generates a synthetic `corr_synth_<uuid>`. Optional W3C `traceparent` header supported `[ASSUMED]`. | `FR-026`, `OBJ-06` |
| **Multi-Tenancy** | `tenantId` scopes uniqueness and storage prefixes `[ASSUMED]`. | `ASM-012`, `DB-ASM-07` |
| **PII & Secret Redaction** | Message envelopes, outbound events, error messages, logs, and HTTP responses **must never** contain plaintext PII (name, email, phone, payment data), raw signed QR tokens, or private signing keys. | `FR-012`, `SEC-001`, `SEC-009` |
| **Null Handling** | Optional fields may be omitted or `null`; unknown additional fields are ignored gracefully during minor-version upgrades (unless strict validation mode is enabled). | Section 8 |

---

## 3. Inbound Event Contracts (Upstream → Worker)

### 3.1 Common Message Envelope

All inbound messages share this top-level envelope (`schemaVersion: "1.0"`):

```json
{
  "eventId": "evt_01JFV3K8A9B2C3D4E5F6G7H8J9",
  "eventType": "TicketQRRequested",
  "schemaVersion": "1.0",
  "correlationId": "corr_8f14e45f-ceea-467f-a8c1-1234567890ab",
  "occurredAt": "2026-12-22T09:15:00Z",
  "producer": "ticketing-order-service",
  "tenantId": "tenant_acme",
  "payload": {}
}
```

| Field | Type | Required | Constraints | DB Mapping |
| :--- | :--- | :---: | :--- | :--- |
| `eventId` | `string` | Yes | `1..128` chars; no control chars | `qr_generation_jobs.event_id` |
| `eventType` | `string` | Yes | Must be `"TicketQRRequested"` | Validation router |
| `schemaVersion` | `string` | Yes | Supported SemVer major (e.g., `"1.0"`) | `qr_generation_jobs.schema_version` |
| `correlationId` | `string` | Yes | `1..128` chars; propagated end-to-end | `qr_generation_jobs.correlation_id` |
| `occurredAt` | `string` (ISO-8601 UTC) | Yes | Valid UTC timestamp | `qr_generation_jobs.requested_at` |
| `producer` | `string` | No | `1..64` chars | `qr_audit_logs.actor_id` |
| `tenantId` | `string` | Yes `[ASSUMED]` | `1..64` chars; path-safe (`[A-Za-z0-9_-]+`) | `tickets.tenant_id` |
| `payload` | `object` | Yes | Schema defined by `payload.requestType` | See Sections 3.2–3.4 |

> **Idempotency Key Rule:** Worker derives `idempotency_key = "{tenantId}:{externalTicketId}:v{ticketVersion}:{requestType}"` (`FR-008`, `DATABASE_DESIGN.md` §6.1).

---

### 3.2 `GENERATE` — Initial Ticket QR Generation

Creates version `1` (or specified initial version) QR assets for a newly issued active ticket (`HP-01`).

```json
{
  "eventId": "evt_01JFV3K8A9B2C3D4E5F6G7H8J9",
  "eventType": "TicketQRRequested",
  "schemaVersion": "1.0",
  "correlationId": "corr_8f14e45f-ceea-467f-a8c1-1234567890ab",
  "occurredAt": "2026-12-22T09:15:00Z",
  "producer": "ticketing-order-service",
  "tenantId": "tenant_acme",
  "payload": {
    "requestType": "GENERATE",
    "externalTicketId": "TKT-900142",
    "ticketVersion": 1,
    "eventRef": "EVT-CONCERT-2027-01",
    "orderRef": "ORD-445566",
    "expiresAt": "2027-01-15T23:59:59Z",
    "humanReadableCode": "AB7K-9M2P",
    "accessibleLabel": "QR code for ticket TKT-900142, status active",
    "renderOptions": {
      "formats": ["PNG", "SVG"],
      "widthPx": 400,
      "dpi": 300,
      "errorCorrectionLevel": "M",
      "quietZoneModules": 4
    },
    "payloadClaims": {
      "issuer": "acme-ticketing",
      "scope": "entry"
    }
  }
}
```

#### Field Validation Rules

| Field | Type | Required | Validation / Notes | DB Mapping |
| :--- | :--- | :---: | :--- | :--- |
| `requestType` | `enum` | Yes | `"GENERATE"` | `qr_generation_jobs.request_type` |
| `externalTicketId` | `string` | Yes | `1..128` chars; no `../` or control chars | `tickets.external_ticket_id` |
| `ticketVersion` | `integer` | Yes | `>= 1` | `qr_generation_jobs.requested_version`, `ticket_qr_versions.ticket_version` |
| `eventRef` | `string` | No | `1..128` chars; path-safe | `tickets.event_ref` |
| `orderRef` | `string` | No | `1..128` chars (for batch orders `HP-02`) | `tickets.order_ref` |
| `expiresAt` | `string` (ISO-8601 UTC) | No | If present and `< now()`, classify as business skip `TICKET_EXPIRED` (`job_status = 'SKIPPED'`, non-error, not DLQ'd; see §6.1) | `tickets.expires_at`, `ticket_qr_versions.expires_at` |
| `humanReadableCode` | `string` | No `[ASSUMED]` | `4..32` chars; if omitted, worker generates unambiguous code (`OQ-010`, `A11Y-004`) | `ticket_qr_versions.human_readable_code` |
| `accessibleLabel` | `string` | No | `<= 256` chars; must not contain raw tokens/PII; defaults to `"QR code for ticket {externalTicketId}, status active"` (`A11Y-005`) | `ticket_qr_versions.accessible_label` |
| `renderOptions.formats` | `array<enum>` | No | Subset of `["PNG", "SVG"]`; defaults from worker config `[ASSUMED]` (`OQ-008`) | `qr_assets.format` |
| `renderOptions.widthPx` | `integer` | No | `300..2048` px (`A11Y-003`) | `qr_assets.width_px`, `qr_assets.height_px` |
| `renderOptions.dpi` | `integer` | No | `72..600` (default `300` for print) | `qr_assets.dpi` |
| `renderOptions.errorCorrectionLevel` | `enum` | No | `"L" \| "M" \| "Q" \| "H"` (default `"M"`, recommend `"Q"` for print; `A11Y-007`) | `ticket_qr_versions.error_correction_level` |
| `renderOptions.quietZoneModules` | `integer` | No | `>= 4` (`A11Y-002`) | `ticket_qr_versions.quiet_zone_modules` |
| `payloadClaims` | `object` | No | Allow-listed non-PII scalar claims only; total encoded QR payload must fit configured QR byte limit (`FR-017`, `EC-03`) | Encoded & hashed → `payload_hash_sha256` |

> **Batch / Multi-Ticket Orders (`HP-02`, `OQ-004`):** Baseline assumes `[ASSUMED]` upstream publishes **one `TicketQRRequested` message per ticket**, sharing `orderRef` and `correlationId`. If the client confirms envelope-batched arrays, an upstream fan-out adapter will unpack each item into the exact per-ticket contract above so failures remain isolated per ticket (`EC-13`).

---

### 3.3 `REGENERATE` — Ticket Reissue / QR Rotation

Reissues a ticket with a strictly higher `ticketVersion`, atomically marking the prior `ACTIVE` QR version as `SUPERSEDED` (`FR-022`, `HP-04`).

```json
{
  "eventId": "evt_01JFV5X2M8N4P6Q8R0S2T4V6W8",
  "eventType": "TicketQRRequested",
  "schemaVersion": "1.0",
  "correlationId": "corr_3c9b12de-77aa-41bb-9201-abcdef123456",
  "occurredAt": "2026-12-23T14:20:00Z",
  "producer": "ticketing-support-service",
  "tenantId": "tenant_acme",
  "payload": {
    "requestType": "REGENERATE",
    "externalTicketId": "TKT-900142",
    "ticketVersion": 2,
    "reasonCode": "SUSPECTED_LEAK",
    "actorId": "agent_4821",
    "expiresAt": "2027-01-15T23:59:59Z",
    "accessibleLabel": "QR code for ticket TKT-900142, status active",
    "renderOptions": {
      "formats": ["PNG", "SVG"],
      "widthPx": 400,
      "dpi": 300,
      "errorCorrectionLevel": "Q",
      "quietZoneModules": 4
    }
  }
}
```

#### Additional Rules
- `ticketVersion` must be `> tickets.current_version`. If `ticketVersion < tickets.current_version`, job is marked `SKIPPED` with `STALE_EVENT_IGNORED` (`EC-05`).
- If `tickets.lifecycle_status` is `CANCELLED`, `REFUNDED`, or `EXPIRED`, job is marked `SKIPPED` with `TICKET_INELIGIBLE` or `TICKET_EXPIRED` (`FR-009`, `EC-07`).
- `reasonCode` (`string`, `1..64` chars, required): e.g., `SUSPECTED_LEAK`, `TICKET_TRANSFER`, `FORMAT_UPGRADE`, `KEY_ROTATION`. Stored in `qr_audit_logs.reason_code`.
- `actorId` (`string`, optional): logged in `qr_audit_logs.actor_id` (defaults to envelope `producer`).

#### 3.3.1 Concurrent Regeneration Requests Using the Same `ticketVersion` (`EC-06`)

Because multiple workers consume concurrently, two regeneration requests may target the same ticket version at the same time:

| Scenario | Behavior | DB Protection | Outcome |
| :--- | :--- | :--- | :--- |
| **Same `eventId` + same `ticketVersion` (`v2`)** | Transport redelivery; recognized at Layer 1 (`eventId` lookup). | `idx_jobs_event_id` | ACK immediately as `DUPLICATE_SKIPPED`; no new job or asset. |
| **Different `eventId` + same `ticketVersion` (`v2`)** | Same `idempotency_key` (`tenant:ticket:v2:REGENERATE`); recognized at Layer 2. | `UNIQUE (idempotency_key)` + `lease_owner`/`lease_expires_at` | **First job owns `v2`.** Losing worker sees active lease (`CONCURRENCY_CONFLICT`, brief backoff/ACK) or finished job (`DUPLICATE_SKIPPED`). The second request **does not** overwrite `v2` even if `reasonCode`/`renderOptions` differ. Upstream **must** increment to `v3` for a new reissue. |
| **Different `ticketVersion`s (`v2` and `v3`) racing** | Both have distinct `idempotency_key`s. Protected during commit transaction. | `tickets.row_version` + partial unique index `UNIQUE (ticket_id) WHERE status = 'ACTIVE'` | If `v3` commits first (`current_version = 3`), the slower `v2` sees `requested_version < current_version` and transitions cleanly to `SKIPPED` (`STALE_EVENT_IGNORED`). Never creates two active QRs or downgrades `v3`. |

---

### 3.4 `INVALIDATE` — Cancel / Refund / Revoke Active QR

Marks the ticket lifecycle as inactive, invalidates the active QR version, and optionally schedules/executes storage asset deletion (`FR-023`, `OQ-012`).

```json
{
  "eventId": "evt_01JFV9Z1Y3X5W7V9T1R3P5N7M9",
  "eventType": "TicketQRRequested",
  "schemaVersion": "1.0",
  "correlationId": "corr_9a8b7c6d-5e4f-3a2b-1c0d-fedcba987654",
  "occurredAt": "2026-12-24T08:00:00Z",
  "producer": "ticketing-refund-service",
  "tenantId": "tenant_acme",
  "payload": {
    "requestType": "INVALIDATE",
    "externalTicketId": "TKT-900142",
    "ticketVersion": 3,
    "targetLifecycleStatus": "REFUNDED",
    "reasonCode": "CUSTOMER_REFUND",
    "deleteAssets": false,
    "actorId": "refund_workflow"
  }
}
```

#### Additional Fields
- `targetLifecycleStatus` (`enum`, required): `"CANCELLED" | "REFUNDED" | "EXPIRED"` → updates `tickets.lifecycle_status`.
- `reasonCode` (`string`, required): stored in `ticket_qr_versions.invalidation_reason` and `qr_audit_logs.reason_code`.
- `deleteAssets` (`boolean`, optional, default from retention policy `[ASSUMED]` `OQ-012`): if `true`, deletes object storage files and updates `qr_assets.storage_status = 'DELETED'`, logging `ASSET_DELETED` in `qr_audit_logs`.
- Note on version semantics: `payload.ticketVersion` (`3`) is the command version of the `INVALIDATE` event advancing `tickets.current_version`, while the previously active QR row (e.g., `v2`) is marked `INVALIDATED` and reported as `invalidatedQrVersion` in `TicketQRInvalidated` (§4.2).

---

### 3.5 Deduplication: `eventId` vs. `idempotency_key`

The worker enforces **two separate deduplication checks** in order — without requiring any schema change to `DATABASE_DESIGN.md`:

1. **Layer 1 — Transport Deduplication (`eventId`):**
   - Catches exact broker redeliveries or producer network retries of the *same* message (`qr_generation_jobs.event_id`, indexed via `idx_jobs_event_id`).
   - Does **not** create a second job row or duplicate `qr_audit_logs` entry.
   - If the existing job is `COMPLETED`/`SKIPPED`, ensure any `PENDING` `outbox_events` row for that job is left for relay, emit `DUPLICATE_SKIPPED` log + `qr_jobs_duplicate_skipped_total{layer="event_id"}`, and `ACK` immediately.
   - If the existing job is `PROCESSING` with an active lease, `ACK`/defer without re-running work.
2. **Layer 2 — Business Command Deduplication (`idempotency_key`):**
   - Derived as `"{tenantId}:{externalTicketId}:v{ticketVersion}:{requestType}"` and enforced atomically by `UNIQUE (idempotency_key)` on `qr_generation_jobs`.
   - Catches *distinct* `eventId`s requesting the *same logical ticket version action* (e.g., double-click reissue or upstream bug emitting two `v1` `GENERATE` events).

| `eventId` Match? | `idempotency_key` Match? | Interpretation | Worker Action |
| :---: | :---: | :--- | :--- |
| Yes | Yes | Exact message redelivery | Layer 1 hit → ACK as `DUPLICATE_SKIPPED` (no new job/audit row). |
| Yes | No | Upstream bug reusing `eventId` for a different command | Quarantine to DLQ with `SCHEMA_VALIDATION_FAILED` (offending field: `eventId`) and alert. |
| No | Yes | New event ID repeating an already-seen ticket version command | Layer 2 hit → unique constraint rejects duplicate insert; if prior job `COMPLETED`/`SKIPPED`, ACK as `DUPLICATE_SKIPPED`; if `PROCESSING` with active lease, treat as `CONCURRENCY_CONFLICT`. |
| No | No | New distinct command | Insert `qr_generation_jobs` row (`PENDING` → `PROCESSING`) and process normally. |

---

### 3.6 Safe Handling of Malformed & Unparseable Messages (`EC-01`, `EC-02`)

Messages that cannot be parsed or converted into a valid job **never** enter retry loops and **never** crash the worker pool:

| Failure Class | Example | Write `qr_generation_jobs`? | Emit `TicketQRGenerationFailed`? | Raw Body Logged? | Action |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Case A: Unparseable / Corrupt Payload** | Invalid UTF-8, truncated/non-JSON bytes, empty body, or JSON missing `eventId`/`tenantId` | **No** *(cannot safely form a valid job or `idempotency_key`)* | **No** *(no safe tenant/ticket routing target)* | **Never** | Generate synthetic `correlationId` (`corr_synth_<uuid>`), emit redacted structured log + increment `qr_jobs_dlq_routed_total{error_code="INVALID_MESSAGE_FORMAT"}`, route raw message to broker DLQ `[ASSUMED]` with sanitized headers (`x-error-code`, `x-correlation-id`, `x-received-at`, `x-dlq-reason`), and `ACK` original. |
| **Case B: Parseable JSON, Invalid Contract (Unresolvable Ticket)** | Valid `eventId`, `tenantId`, `correlationId`, but unknown `schemaVersion` or invalid/missing `externalTicketId` | **Optional `[ASSUMED]`** (`ticket_id = NULL`, `idempotency_key = "invalid:{eventId}:{schemaVersion}"`, `status = 'DLQ'`, `job_attempt_logs` `FAILED_PERMANENT`) | **No** *(if `externalTicketId` missing)* / **Yes** *(if valid routing fields exist)* | **Never** | Include **only offending field names** (JSON paths, never values) in `last_error_message`. Route to broker DLQ and `ACK` original. |
| **Case C: Parseable JSON, Valid Envelope & Ticket ID, Invalid Payload Field** | Valid `externalTicketId`, but `ticketVersion: 0`, bad `renderOptions.widthPx: 10`, or invalid enum | **Yes** (`status = 'DLQ'`, `ticket_id` nullable if ticket row not yet created, `job_attempt_logs` `FAILED_PERMANENT`, `is_retryable = false`) | **Yes** (`routedToDlq = true`, `errorCode = "SCHEMA_VALIDATION_FAILED"`) | **Never** | Enqueue `TicketQRGenerationFailed` via `outbox_events`, route message to broker DLQ, and `ACK` original. |

> **Safety Rule:** DLQ routing headers and worker logs must **never** copy raw message bodies or offending field values (which may accidentally contain PII or credentials sent by a buggy producer).

---

## 4. Outbound Event Contracts (Worker → Downstream)

Published reliably from `outbox_events` (`[ASSUMED]`, `OQ-011`). All outbound events share the same envelope structure:
- `eventId`: `outbox_events.id` (UUID string for downstream idempotency)
- `eventType`: `"TicketQRGenerated" | "TicketQRInvalidated" | "TicketQRGenerationFailed"`
- `schemaVersion`: `"1.0"`
- `correlationId`: propagated from inbound event
- `occurredAt`: UTC ISO-8601 timestamp
- `producer`: `"ticket-qr-generator-worker"`
- `tenantId`: propagated from inbound event

### 4.1 `TicketQRGenerated`

Emitted upon successful atomic commit of `GENERATE` or `REGENERATE` (`FR-024`, `HP-01`, `HP-04`).

```json
{
  "eventId": "5e9a3d20-4b11-4c7e-9c2a-77a1b2c3d4e5",
  "eventType": "TicketQRGenerated",
  "schemaVersion": "1.0",
  "correlationId": "corr_8f14e45f-ceea-467f-a8c1-1234567890ab",
  "occurredAt": "2026-12-22T09:15:01Z",
  "producer": "ticket-qr-generator-worker",
  "tenantId": "tenant_acme",
  "payload": {
    "jobId": "11111111-2222-4333-8444-555555555555",
    "externalTicketId": "TKT-900142",
    "ticketVersion": 1,
    "previousVersion": null,
    "requestType": "GENERATE",
    "qrVersionId": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "status": "ACTIVE",
    "signingKeyId": "kid_2026_12_primary",
    "payloadByteLength": 118,
    "errorCorrectionLevel": "M",
    "quietZoneModules": 4,
    "humanReadableCode": "AB7K-9M2P",
    "accessibleLabel": "QR code for ticket TKT-900142, status active",
    "expiresAt": "2027-01-15T23:59:59Z",
    "generatedAt": "2026-12-22T09:15:01Z",
    "assets": [
      {
        "format": "PNG",
        "mimeType": "image/png",
        "storageBucket": "acme-ticket-qr-prod",
        "storageKey": "tenant_acme/EVT-CONCERT-2027-01/TKT-900142/v1/9f86d081884c.png",
        "widthPx": 400,
        "heightPx": 400,
        "dpi": 300,
        "fileSizeBytes": 6412,
        "checksumSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "verifiedAt": "2026-12-22T09:15:01Z"
      },
      {
        "format": "SVG",
        "mimeType": "image/svg+xml",
        "storageBucket": "acme-ticket-qr-prod",
        "storageKey": "tenant_acme/EVT-CONCERT-2027-01/TKT-900142/v1/9f86d081884c.svg",
        "widthPx": null,
        "heightPx": null,
        "dpi": null,
        "fileSizeBytes": 4280,
        "checksumSha256": "4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a",
        "verifiedAt": "2026-12-22T09:15:01Z"
      }
    ]
  }
}
```

> **Field Consistency Notes:**
> - `signingKeyId` is `null` if opaque-token-only mode is selected (`OQ-007`).
> - `previousVersion` is `null` on initial `GENERATE`, and holds the superseded version integer (e.g., `1`) on `REGENERATE`.
> - Private storage paths (`storageBucket`, `storageKey`) are returned instead of public anonymous URLs `[ASSUMED]` (`SEC-006`, `OQ-009`).

---

### 4.2 `TicketQRInvalidated`

Emitted when an `INVALIDATE` command succeeds (`FR-023`).

```json
{
  "eventId": "7a2c4f80-1122-4333-9444-6677889900aa",
  "eventType": "TicketQRInvalidated",
  "schemaVersion": "1.0",
  "correlationId": "corr_9a8b7c6d-5e4f-3a2b-1c0d-fedcba987654",
  "occurredAt": "2026-12-24T08:00:01Z",
  "producer": "ticket-qr-generator-worker",
  "tenantId": "tenant_acme",
  "payload": {
    "jobId": "22222222-3333-4444-8555-666666666666",
    "externalTicketId": "TKT-900142",
    "ticketVersion": 3,
    "invalidatedQrVersion": 2,
    "ticketLifecycleStatus": "REFUNDED",
    "qrStatus": "INVALIDATED",
    "reasonCode": "CUSTOMER_REFUND",
    "assetsDeleted": false,
    "invalidatedAt": "2026-12-24T08:00:01Z"
  }
}
```

- `invalidatedQrVersion` is `null` if no prior `ACTIVE` QR version existed for the ticket.

---

### 4.3 `TicketQRGenerationFailed`

Emitted **only** for technical, validation, quality, or DLQ failures (`job_status = 'DLQ'`, `FR-025`, `EC-01`–`EC-16`). **Not** emitted for business-rule skips (`TICKET_EXPIRED`, `STALE_EVENT_IGNORED`, `TICKET_INELIGIBLE`, `DUPLICATE_SKIPPED` — see §6.1).

```json
{
  "eventId": "9c3e5a10-9988-4777-8666-554433221100",
  "eventType": "TicketQRGenerationFailed",
  "schemaVersion": "1.0",
  "correlationId": "corr_11223344-5566-4777-8888-999900001111",
  "occurredAt": "2026-12-22T09:20:14Z",
  "producer": "ticket-qr-generator-worker",
  "tenantId": "tenant_acme",
  "payload": {
    "jobId": "33333333-4444-4555-8666-777777777777",
    "externalTicketId": "TKT-900999",
    "requestedVersion": 1,
    "requestType": "GENERATE",
    "jobStatus": "DLQ",
    "errorCode": "STORAGE_UNAVAILABLE",
    "errorMessage": "Object storage upload timed out after maximum retry attempts.",
    "offendingFields": [],
    "retryable": true,
    "attemptCount": 5,
    "maxAttempts": 5,
    "routedToDlq": true,
    "failedAt": "2026-12-22T09:20:14Z"
  }
}
```

- `externalTicketId` and `requestedVersion` may be `null` only in validation edge cases where they could not be resolved safely.
- `offendingFields` lists JSON field paths only (e.g., `["payload.renderOptions.widthPx"]`) — **never** field values.
- `errorMessage` is strictly generated from approved plain-language templates subject to the **Outbound Error Redaction Policy** (§7.1).

> **Optional Business-Skip Event `[ASSUMED]` (`OQ-011`):** If upstream later confirms it requires an explicit event when a ticket is skipped due to `TICKET_EXPIRED`, `STALE_EVENT_IGNORED`, or `TICKET_INELIGIBLE`, an additive `TicketQRSkipped` event can be introduced in `schemaVersion: "1.1"` without changing `TicketQRGenerationFailed`.
>
> **Optional Webhook Delivery `[ASSUMED]` (`OQ-011`):** If the client selects HTTPS callbacks instead of a broker topic, the exact JSON envelopes above are sent via `POST <configuredCallbackUrl>` with headers `X-Signature-256` (HMAC-SHA256 of raw body), `X-Event-Id`, `X-Event-Type`, and `X-Correlation-Id`. Receiver must respond `2xx` within `5s` or delivery is retried by the outbox relay.

---

## 5. Internal Operational HTTP Contracts

Bound **only** to an internal private network/cluster port `[ASSUMED]` — never exposed publicly.

### 5.1 `GET /health/live` — Liveness Probe (`FR-027`)

- **Auth:** None (internal cluster network only `[ASSUMED]`).
- **200 OK:**
```json
{
  "status": "UP",
  "service": "ticket-qr-generator-worker",
  "timestamp": "2026-12-22T09:15:00Z"
}
```
- **503 Service Unavailable:** Process unhealthy or shutting down (`SIGTERM`).

### 5.2 `GET /health/ready` — Readiness Probe (`FR-027`)

Checks critical dependency reachability (metadata DB, queue consumer connection, object storage, and KMS health if enabled).

- **Auth:** None (internal cluster network only `[ASSUMED]`).
- **200 OK** (ready) / **503 Service Unavailable** (not ready):
```json
{
  "status": "READY",
  "checks": {
    "database": "UP",
    "broker": "UP",
    "objectStorage": "UP",
    "signingKeyProvider": "UP"
  },
  "timestamp": "2026-12-22T09:15:00Z"
}
```

### 5.3 `GET /metrics` — Telemetry Scrape Endpoint `[ASSUMED]` (`NFR-009`, `OQ-017`)

Returns Prometheus/OpenTelemetry text exposition format (`text/plain; version=0.0.4`) `[ASSUMED]`.

Key exported metrics:
- `qr_jobs_processed_total{request_type, outcome}` (counter)
- `qr_jobs_skipped_total{reason_code}` (counter — business skips such as `TICKET_EXPIRED`, `STALE_EVENT_IGNORED`, `TICKET_INELIGIBLE`)
- `qr_jobs_duplicate_skipped_total{layer}` (counter — `layer="event_id" | "idempotency_key"`)
- `qr_jobs_dlq_routed_total{error_code}` (counter — validation/technical failures only)
- `qr_job_processing_duration_seconds{request_type}` (histogram)
- `qr_storage_upload_duration_seconds{format}` (histogram)
- `qr_outbox_pending_count` (gauge)
- `qr_retry_attempts_total{error_code}` (counter)

### 5.4 `GET /internal/v1/jobs/{jobId}` *(Conditional `[ASSUMED]` — `OQ-016`)*

Allows authorized support/ops tools to inspect redacted job state and attempt history.

- **Auth:** Internal RBAC (`Bearer` JWT or mTLS `[ASSUMED]`), scope `qr-worker:jobs:read`.
- **200 OK:**
```json
{
  "jobId": "33333333-4444-4555-8666-777777777777",
  "idempotencyKey": "tenant_acme:TKT-900999:v1:GENERATE",
  "externalTicketId": "TKT-900999",
  "requestedVersion": 1,
  "requestType": "GENERATE",
  "status": "DLQ",
  "attemptCount": 5,
  "maxAttempts": 5,
  "lastErrorCode": "STORAGE_UNAVAILABLE",
  "lastErrorMessage": "Object storage upload timed out after maximum retry attempts.",
  "correlationId": "corr_11223344-5566-4777-8888-999900001111",
  "attempts": [
    {
      "attemptNumber": 1,
      "workerId": "qr-worker-pod-7f8a9",
      "outcome": "FAILED_RETRYABLE",
      "errorCode": "STORAGE_UNAVAILABLE",
      "errorDetail": "Upload timed out after 5000ms.",
      "isRetryable": true,
      "startedAt": "2026-12-22T09:15:00Z",
      "finishedAt": "2026-12-22T09:15:05Z",
      "durationMs": 5012
    }
  ]
}
```
- `externalTicketId` and `requestedVersion` may be `null` for jobs linked to unresolvable records (`ticket_id IS NULL`).
- **Error Responses:** `401 Unauthorized`, `403 Forbidden`, `404 Not Found`.

### 5.5 `POST /internal/v1/dlq/replay` *(Conditional `[ASSUMED]` — `HP-05`, `OQ-016`)*

Triggers a controlled, rate-limited, audited replay of specific DLQ jobs. Every replayed job appends a `DLQ_REPLAY` record to `qr_audit_logs` (`SEC-012`).

- **Auth:** Internal RBAC (`Bearer` JWT or mTLS `[ASSUMED]`), scope `qr-worker:dlq:replay`.
- **Request Body:**
```json
{
  "jobIds": [
    "33333333-4444-4555-8666-777777777777"
  ],
  "reasonCode": "OUTAGE_RECOVERY",
  "maxBatchRatePerSec": 10
}
```
- **202 Accepted:**
```json
{
  "replayBatchId": "rpl_01JFV99K2M4N6P8Q0R2S4T6V8W",
  "acceptedCount": 1,
  "rejected": [],
  "requestedBy": "ops_user_109",
  "acceptedAt": "2026-12-22T09:45:00Z"
}
```
- **Error Responses:** `400 Bad Request` (empty/oversized `jobIds` or missing `reasonCode`), `401 Unauthorized`, `403 Forbidden`, `409 Conflict` (job is currently `PROCESSING`, `COMPLETED`, or `SKIPPED`), `429 Too Many Requests`.

> **Standard HTTP Error Format** (used across all `/internal/v1/*` endpoints; subject to §7.1 redaction rules):
> ```json
> {
>   "error": {
>     "code": "INVALID_REQUEST",
>     "message": "Field 'reasonCode' is required.",
>     "correlationId": "corr_11223344-5566-4777-8888-999900001111",
>     "timestamp": "2026-12-22T09:45:00Z"
>   }
> }
> ```

---

## 6. Standardized Outcome & Error Code Registry

Paired machine codes and plain-language descriptions per `FR-026` and `A11Y-009`. **Business skips are strictly separated from technical/validation failures.**

### 6.1 Business-Rule / Deduplication Outcomes (Non-Error — NOT Routed to DLQ)

| Code | `job_status` | Retryable? | Emit `TicketQRGenerationFailed`? | Alerting? | Plain-Language Message | SRS Ref |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| `DUPLICATE_SKIPPED` | Existing (`COMPLETED`/`SKIPPED`) | No | No | None (metric only) | Identical request was already processed; existing asset preserved. | `FR-008`, `HP-03` |
| `STALE_EVENT_IGNORED` | `SKIPPED` | No | No | Info metric | Inbound `ticketVersion` is older than the ticket's current version. | `EC-05` |
| `TICKET_INELIGIBLE` | `SKIPPED` | No | No | Info metric | Ticket is cancelled or refunded; QR generation was skipped. | `FR-009`, `EC-07` |
| `TICKET_EXPIRED` | `SKIPPED` | No | No | Info metric | Ticket expiry timestamp is already in the past; QR generation was skipped. | `EC-16` |

### 6.2 Validation, Rendering & Technical Failures (Error Path)

| Error Code | Category | Retryable? | Resulting `job_status` | Route to DLQ? | Plain-Language Message | SRS / DB Ref |
| :--- | :--- | :---: | :--- | :---: | :--- | :--- |
| `INVALID_MESSAGE_FORMAT` | Validation | No | *(no job row; see §3.6)* | Yes (immediately) | Incoming message could not be parsed as valid JSON. | `EC-01` |
| `SCHEMA_VALIDATION_FAILED` | Validation | No | `DLQ` | Yes (immediately) | Message failed schema validation; check missing or invalid fields. | `EC-02`, `FR-007` |
| `UNSUPPORTED_SCHEMA_VERSION` | Validation | No | `DLQ` | Yes (immediately) | Message `schemaVersion` is not supported by this worker. | `EC-02`, `FR-007` |
| `PAYLOAD_TOO_LARGE` | Rendering | No | `DLQ` | Yes (immediately) | Encoded QR payload exceeds capacity for the configured error correction level. | `EC-03`, `FR-017` |
| `INVALID_CHARACTERS` | Rendering | No | `DLQ` | Yes (immediately) | Request contains disallowed control characters or invalid encoding. | `EC-04`, `FR-019` |
| `QR_VERIFICATION_FAILED` | Quality | Limited / Alert | `DLQ` | Yes | Rendered QR code failed post-render decode verification check. | `EC-12`, `FR-018` |
| `SIGNING_SERVICE_UNAVAILABLE` | Security / KMS | Yes | `FAILED_RETRYABLE` → `DLQ` | On exhaustion | Signing key provider is temporarily unavailable. | `EC-11`, `SEC-003` |
| `STORAGE_UNAVAILABLE` | Infrastructure | Yes | `FAILED_RETRYABLE` → `DLQ` | On exhaustion | Object storage upload failed or timed out. | `EC-08`, `FR-020` |
| `DATABASE_UNAVAILABLE` | Infrastructure | Yes | `FAILED_RETRYABLE` → `DLQ` | On exhaustion | Metadata store write failed or timed out. | `EC-09` |
| `CONCURRENCY_CONFLICT` | Concurrency | Conditional | Backoff / Retry | On exhaustion | Another worker holds an active lease or updated the ticket row concurrently. | `EC-06`, `EC-14` |
| `MAX_RETRIES_EXCEEDED` | Resilience | No | `DLQ` | Yes | Job exceeded configured retry attempts and was quarantined to the DLQ. | `EC-15`, `FR-025` |

---

## 7. Security & Redaction Rules for Contracts

| Rule | Description | Ref |
| :--- | :--- | :--- |
| **Transport Encryption** | TLS 1.2+ (prefer TLS 1.3) required for broker connections, object storage, database, KMS, internal ops HTTPS, and webhooks `[ASSUMED]`. | `SEC-004` |
| **Authentication** | IAM role / mTLS / scoped credentials for broker `[ASSUMED]`; RBAC JWT or mTLS for `/internal/v1/*` `[ASSUMED]`. | `SEC-007` |
| **Webhook Integrity** | Outbound webhooks (if enabled) carry `X-Signature-256` HMAC-SHA256 signature verified with constant-time comparison `[ASSUMED]`. | `SEC-002`, `OQ-011` |
| **Private Asset Storage** | Never expose public bucket URLs in outbound events; return `storageBucket` + `storageKey` only `[ASSUMED]` (`OQ-009`). | `SEC-006` |
| **Prohibited Wire Fields** | Reject or strip plaintext PII (`fullName`, `email`, `phone`, `cardNumber`), raw signed QR tokens, private keys, and credentials from all events, errors, and logs. | `SEC-001`, `SEC-009` |
| **Audit Coverage** | Every `POST /internal/v1/dlq/replay`, `INVALIDATE`, `GENERATE`, and `REGENERATE` event produces an immutable `qr_audit_logs` entry. | `SEC-012` |

### 7.1 Explicit Outbound Error Message Redaction Policy

Applies to `TicketQRGenerationFailed.payload.errorMessage`, `GET /internal/v1/jobs/{jobId}` (`lastErrorMessage`, `attempts[].errorDetail`), HTTP error responses, and structured logs:

| Data Type | Allowed in Error Output? | Required Handling |
| :--- | :---: | :--- |
| Standardized `errorCode` + approved template message | **Yes** | Use fixed, human-readable templates (`<= 256` chars for `errorMessage`; `<= 1024` chars for `errorDetail`). |
| Offending field names / JSON paths | **Yes** | List field names only (e.g., `payload.ticketVersion`); **never** include the offending value. |
| Raw inbound message body / raw invalid values | **No** | Strip completely; replace with `[REDACTED]` if a placeholder is needed. |
| Stack traces, source file paths, SQL queries, DB constraints | **No** | Keep internal only; emit generic category description externally. |
| Pre-signed URLs, query-string tokens, Bearer/API keys | **No** | Strip query strings and credentials before persisting or publishing. |
| Raw signed QR tokens, payload claims, signing keys, KMS ARNs | **No** | Never include in any error field or metric label. |
| PII (names, emails, phones, addresses, payment numbers) | **No** | Reject/redact completely per `SEC-001` and `SEC-009`. |

---

## 8. Schema Evolution & Compatibility Policy

- **Patch / Minor updates (`1.0` → `1.1`):** Strictly **additive** and backwards-compatible (new optional fields or new additive event types such as `TicketQRSkipped`). Existing producers and consumers continue operating without coordinated downtime.
- **Breaking / Major updates (`1.x` → `2.0`):** Removing/renaming required fields, changing enum meanings, or altering idempotency key semantics requires bumping the major version and running dual-version support during a client-approved migration window.
- **Unknown `schemaVersion`:** Messages with an unsupported major version fail immediately with `UNSUPPORTED_SCHEMA_VERSION` and route to the DLQ (`EC-02`).

---

## 9. Contract Summary Matrix

| Contract / Endpoint | Direction | Transport `[ASSUMED]` | Auth `[ASSUMED]` | DB Tables Touched |
| :--- | :--- | :--- | :--- | :--- |
| `TicketQRRequested` (`GENERATE`) | Upstream → Worker | Job Queue | Broker IAM / mTLS | `tickets`, `qr_generation_jobs`, `job_attempt_logs`, `signing_keys`, `ticket_qr_versions`, `qr_assets`, `qr_audit_logs`, `outbox_events` |
| `TicketQRRequested` (`REGENERATE`) | Upstream → Worker | Job Queue | Broker IAM / mTLS | Same + atomically supersedes prior `ticket_qr_versions` row |
| `TicketQRRequested` (`INVALIDATE`) | Upstream → Worker | Job Queue | Broker IAM / mTLS | `tickets`, `qr_generation_jobs`, `job_attempt_logs`, `ticket_qr_versions`, `qr_assets` *(optional delete)*, `qr_audit_logs`, `outbox_events` |
| `TicketQRGenerated` | Worker → Downstream | Event Topic / Webhook | Broker IAM / HMAC | Reads `outbox_events` |
| `TicketQRInvalidated` | Worker → Downstream | Event Topic / Webhook | Broker IAM / HMAC | Reads `outbox_events` |
| `TicketQRGenerationFailed` | Worker → Downstream | Event Topic / Webhook | Broker IAM / HMAC | Reads `outbox_events` *(errors/DLQ only, never business skips)* |
| `GET /health/live` | Platform → Worker | HTTP (internal) | Cluster network | None |
| `GET /health/ready` | Platform → Worker | HTTP (internal) | Cluster network | Ping DB / Broker / Storage / KMS |
| `GET /metrics` | Monitoring → Worker | HTTP (internal) | Cluster network | None (in-memory metrics) |
| `GET /internal/v1/jobs/{jobId}` *(conditional)* | Ops → Worker | HTTPS (internal) | RBAC (`jobs:read`) | Reads `qr_generation_jobs`, `job_attempt_logs` |
| `POST /internal/v1/dlq/replay` *(conditional)* | Ops → Worker | HTTPS (internal) | RBAC (`dlq:replay`) | Updates `qr_generation_jobs`, writes `qr_audit_logs` |
