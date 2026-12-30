# Proposed Relational Database Design
## Ticket QR Code Generator Worker (`ENG-139055`)

> [!IMPORTANT]
> **Document Status — Draft Baseline (v0.1):** Derived from [SRS-ENG-139055.md](./SRS-ENG-139055.md) (`v0.1 Draft Baseline`). Because the client has not yet confirmed infrastructure choices (e.g., database engine, broker, signing model, storage delivery, or outbox pattern — see SRS `OQ-003` to `OQ-017`), this schema is **not implemented** and marks all client-dependent design choices as `[ASSUMED]`.

| Field | Value |
| :--- | :--- |
| **Document ID** | `DB-DESIGN-ENG-139055` |
| **Source SRS** | `SRS-ENG-139055` (`v0.1`) |
| **Database Style** | Relational (3NF) — PostgreSQL-oriented types `[ASSUMED]`, portable to MySQL/SQL Server/Oracle |
| **Version** | `0.1 (Proposed Schema — Pending Client Sign-Off)` |
| **Prepared By** | Senior Database Architect |
| **Date** | 2026-12-22 |

---

## 1. Design Scope & Architectural Assumptions

This database belongs strictly to the **Ticket QR Code Generator Worker** (`MOD-06: Metadata & State Repository`). It does **not** duplicate upstream ticketing, order, payment, venue, or customer PII tables (`ASM-003`, `SEC-001`).

### Key Assumptions `[ASSUMED]`

| ID | Assumption | SRS Reference | Impact if Client Chooses Differently |
| :--- | :--- | :--- | :--- |
| `DB-ASM-01` | A relational RDBMS (e.g., PostgreSQL) is used as the worker metadata store, providing ACID transactions, unique constraints, and conditional/partial indexes. | `ASM-004`, `OQ-017` | A NoSQL store (e.g., DynamoDB) would require single-table/GSI redesign and conditional put expressions. |
| `DB-ASM-02` | Each ticket has **at most one `ACTIVE` QR version** at a time; regeneration supersedes the prior version. | `ASM-008`, `FR-022`, `OQ-006` | Companion/multi-device QR tickets would require replacing the single-active-per-ticket constraint. |
| `DB-ASM-03` | QR payloads contain **no plaintext PII** and the DB stores only a cryptographic **hash/digest** (`payload_hash_sha256`), never raw signed QR tokens. | `FR-012`, `SEC-001`, `SEC-009` | If the worker must support raw-token re-delivery without regeneration, an encrypted column (KMS envelope encryption) would be required. |
| `DB-ASM-04` | Signed QR tokens with `kid` rotation are supported; private signing keys live in KMS/Secrets Manager, **never** in this database. | `FR-013`, `SEC-003`, `OQ-007`, `OQ-014` | If only opaque random tokens (online DB validation) are used, `signing_keys` can be omitted. |
| `DB-ASM-05` | A ticket QR version may have multiple rendered assets (e.g., `PNG` and `SVG`). | `FR-016`, `A11Y-003`, `OQ-008` | If only one format is ever produced, `qr_assets` could be folded into `ticket_qr_versions` (trading extensibility for 1 fewer join). |
| `DB-ASM-06` | Transactional Outbox (`outbox_events`) is included to guarantee completion/failure events are never lost after DB commit. | `EC-10`, `HP-03`, `OQ-011` | If the client uses direct broker-only publishing or shared-DB polling, `outbox_events` can be omitted. |
| `DB-ASM-07` | All timestamps are stored in UTC (`timestamptz`), and multi-tenancy is modeled via `tenant_id` scoping. | `ASM-012`, `ASM-013`, `EC-16` | Single-tenant deployments can simplify unique keys by dropping `tenant_id` or fixing a default value. |
| `DB-ASM-08` | Surrogate UUIDv4/UUIDv7 primary keys (`id`) are used across all tables to prevent ID enumeration and simplify distributed generation. | `SEC-001`, `NFR-003` | Integer/BIGINT identity keys can be substituted if required by internal DB standards. |

---

## 2. Entity-Relationship Overview

```mermaid
erDiagram
    tickets ||--o{ ticket_qr_versions : "has versions"
    tickets ||--o{ qr_generation_jobs : "tracked by jobs"
    tickets ||--o{ qr_audit_logs : "audited in"
    tickets ||--o{ outbox_events : "emits events for"

    signing_keys ||--o{ ticket_qr_versions : "signs (optional)"
    ticket_qr_versions ||--o{ qr_assets : "rendered as"
    ticket_qr_versions ||--o{ qr_audit_logs : "audited in"
    qr_generation_jobs ||--o| ticket_qr_versions : "produces (1:0..1)"
    qr_generation_jobs ||--o{ job_attempt_logs : "records attempts"
    qr_generation_jobs ||--o{ qr_audit_logs : "referenced by"
    qr_generation_jobs ||--o{ outbox_events : "queues events"
```

### Entities Identified (8 Tables — Minimal, Purpose-Built)

| # | Table | Conditional? | Purpose |
| :-: | :--- | :---: | :--- |
| 1 | `tickets` | Core | Local canonical tracking record per upstream ticket: tenant/event reference, latest `current_version`, upstream lifecycle eligibility, and expiry. |
| 2 | `signing_keys` | `[ASSUMED]` (`OQ-007`, `OQ-014`) | Registry of cryptographic key **metadata** (`kid`, algorithm, rotation window). Never stores private key material. |
| 3 | `ticket_qr_versions` | Core | Versioned QR lifecycle record (`v1`, `v2`, ...), payload digest, human-readable fallback code, accessible label metadata, and active/superseded/invalidated status. |
| 4 | `qr_assets` | Core (`OQ-008`) | Metadata for each rendered file (`PNG`, `SVG`) in object storage, including deterministic key, dimensions/DPI, SHA-256 checksum, and decode verification timestamp. |
| 5 | `qr_generation_jobs` | Core | Idempotent job inbox & execution state machine: prevents duplicate processing, holds optimistic/lease locks for concurrency, tracks retry counts and latest failure reason. |
| 6 | `job_attempt_logs` | Core | Append-only history of every processing attempt for a job (start/end, duration, worker ID, retryable vs. permanent error details). |
| 7 | `qr_audit_logs` | Core (`SEC-012`) | Immutable audit trail of lifecycle and operational actions (`GENERATE`, `REGENERATE`, `SUPERSEDE`, `INVALIDATE`, `EXPIRE`, `ASSET_DELETED`, `DLQ_REPLAY`). |
| 8 | `outbox_events` | `[ASSUMED]` (`OQ-011`) | Transactional outbox guaranteeing downstream `TicketQRGenerated` / `TicketQRGenerationFailed` events are published reliably even if the broker blips after DB commit. |

> **Why no extra tables?** Order, payment, customer, venue, event catalog, and user-auth tables belong to upstream systems (`ASM-003`). DLQ payloads remain in the message broker's DLQ (or in `qr_generation_jobs` status `DLQ`), avoiding unnecessary duplication.

---

## 3. Relationships Analysis

### One-to-One (`1:1` / `1:0..1`)
- **`qr_generation_jobs` (1) — (0..1) `ticket_qr_versions`** (`ticket_qr_versions.generated_by_job_id`):
  Each QR version is produced by **at most one** generation/regeneration job (unique nullable FK). Not every job creates a QR version (for example, `INVALIDATE`, `SKIPPED`, or permanently failed jobs produce zero rows in `ticket_qr_versions`).

### One-to-Many (`1:N`)
- **`tickets` (1) → (N) `ticket_qr_versions`**: A ticket starts at `v1` and gains new version rows on reissue/regeneration (`v2`, `v3`, ...).
- **`tickets` (1) → (N) `qr_generation_jobs`**: A ticket can have multiple jobs over its lifetime (initial `GENERATE`, later `REGENERATE`, later `INVALIDATE`).
- **`tickets` (1) → (N) `qr_audit_logs`**: All lifecycle transitions for a ticket are recorded as append-only audit entries.
- **`tickets` (1) → (N) `outbox_events`**: Multiple lifecycle events may be emitted for a ticket over time.
- **`signing_keys` (1) → (N) `ticket_qr_versions`**: One active signing key signs many QR versions during its rotation window. Nullable FK supports opaque-token-only mode.
- **`ticket_qr_versions` (1) → (N) `qr_assets`**: A single QR version can be rendered into multiple formats (e.g., `PNG` + `SVG`).
- **`ticket_qr_versions` (1) → (N) `qr_audit_logs`**: Tracks every state change affecting a specific QR version (`ACTIVE` → `SUPERSEDED` / `INVALIDATED` / `EXPIRED`).
- **`qr_generation_jobs` (1) → (N) `job_attempt_logs`**: Each retry appends a new attempt row without overwriting prior failure diagnostics.
- **`qr_generation_jobs` (1) → (N) `qr_audit_logs`**: Links audit entries (including `DLQ_REPLAY`) to the originating job.
- **`qr_generation_jobs` (1) → (N) `outbox_events`**: A job may emit completion, failure, or re-emitted outbox records.

### Many-to-Many (`M:N`)
- **Intentionally none in v1.** Within the worker's boundary, every relationship is strictly hierarchical (`1:N`) or `1:0..1`. Introducing junction tables would add unnecessary complexity without an SRS requirement.
- *Future extension note:* If client clarification (`OQ-006`) reveals **group/multi-ticket QR passes** (one QR unlocking multiple tickets) or **many-to-many reusable branding templates**, an explicit junction table (e.g., `ticket_qr_version_members`) should be added in `v1.1`.

---

## 4. Detailed Table Specifications

### 4.1 Enumerated Types (Reference Domains)

| Enum Name | Values | Notes |
| :--- | :--- | :--- |
| `ticket_lifecycle_status` | `ACTIVE`, `CANCELLED`, `REFUNDED`, `EXPIRED` | Upstream eligibility snapshot tracked locally (`FR-009`, `EC-07`). |
| `signing_key_status` | `ACTIVE`, `VERIFY_ONLY`, `RETIRED` | Enables zero-downtime key rotation (`SEC-003`, `EC-11`). |
| `qr_version_status` | `ACTIVE`, `SUPERSEDED`, `INVALIDATED`, `EXPIRED` | Ticket QR lifecycle states (`FR-022`, `FR-023`, `MOD-06`). |
| `qr_error_correction_level` | `L`, `M`, `Q`, `H` | ISO/IEC 18004 EC levels (`FR-016`, `A11Y-007`). |
| `qr_asset_format` | `PNG`, `SVG` | Output image formats (`FR-016`, `OQ-008`). |
| `qr_storage_status` | `STORED`, `DELETED`, `EXPIRED` | Storage lifecycle for invalidation/retention (`FR-023`, `OQ-012`). |
| `qr_request_type` | `GENERATE`, `REGENERATE`, `INVALIDATE` | Inbound command type (`FR-003`). |
| `job_status` | `PENDING`, `PROCESSING`, `COMPLETED`, `SKIPPED`, `FAILED_RETRYABLE`, `FAILED_PERMANENT`, `DLQ` | Worker execution state machine (`FR-025`, `EC-01`–`EC-16`). |
| `attempt_outcome` | `SUCCESS`, `SKIPPED`, `FAILED_RETRYABLE`, `FAILED_PERMANENT` | Per-attempt execution result. |
| `audit_actor_type` | `SERVICE`, `OPERATOR`, `SYSTEM` | Actor initiating lifecycle or replay event (`SEC-012`). |
| `audit_action` | `GENERATE`, `REGENERATE`, `SUPERSEDE`, `INVALIDATE`, `EXPIRE`, `ASSET_DELETED`, `DLQ_REPLAY` | Standardized audit action vocabulary. |
| `audit_outcome` | `SUCCESS`, `FAILURE`, `SKIPPED` | Result of the audited action. |
| `outbox_status` | `PENDING`, `PUBLISHED`, `FAILED` | Outbox relay state (`EC-10`). |

---

### 4.2 Table: `tickets`
Local ticket lifecycle anchor representing each ticket known to the worker.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate identifier. |
| `tenant_id` | `varchar(64)` | `NOT NULL` | Tenant/organization scope `[ASSUMED]` (`ASM-012`). |
| `event_ref` | `varchar(128)` | `NULL` | Upstream event/trip/batch grouping reference for storage prefixing and queries. |
| `external_ticket_id` | `varchar(128)` | `NOT NULL` | Upstream ticketing system's canonical ticket ID. |
| `order_ref` | `varchar(128)` | `NULL` | Optional upstream order reference for batch order correlation (`HP-02`). |
| `current_version` | `integer` | `NOT NULL`, default `1` | Highest accepted `ticketVersion` seen; guards against out-of-order stale events (`EC-05`). |
| `lifecycle_status` | `ticket_lifecycle_status` | `NOT NULL`, default `'ACTIVE'` | Eligibility status mirrored from upstream events (`FR-009`). |
| `expires_at` | `timestamptz` | `NULL` | Ticket expiry in UTC (`EC-16`). |
| `row_version` | `integer` | `NOT NULL`, default `1` | Optimistic concurrency token incremented on every update (`EC-06`). |
| `created_at` | `timestamptz` | `NOT NULL` | Record creation timestamp (UTC). |
| `updated_at` | `timestamptz` | `NOT NULL` | Last update timestamp (UTC). |

- **Unique Constraints:** `UNIQUE (tenant_id, external_ticket_id)`
- **Indexes:**
  - `(tenant_id, event_ref)` — operational lookups & lifecycle cleanup per event.
  - `(order_ref)` — correlating multi-ticket batch orders (`HP-02`).
  - `(lifecycle_status, expires_at)` — batch expiry / retention sweeps (`NFR-015`).

---

### 4.3 Table: `signing_keys` *(Conditional — `OQ-007`, `OQ-014`)*
Metadata registry for asymmetric/HMAC signing keys managed externally in KMS/Secrets Manager.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate identifier. |
| `key_id` | `varchar(64)` | `NOT NULL`, **UNIQUE** | Public key identifier (`kid`) embedded in signed QR header/metadata (`FR-013`). |
| `algorithm` | `varchar(32)` | `NOT NULL` | Signing algorithm (e.g., `ED25519`, `ES256`, `HS256`). |
| `kms_key_ref` | `varchar(256)` | `NOT NULL` | External KMS ARN/URI/secret name — **never** the secret/private key itself (`SEC-003`). |
| `status` | `signing_key_status` | `NOT NULL`, default `'ACTIVE'` | Rotation state (`ACTIVE`, `VERIFY_ONLY`, `RETIRED`). |
| `valid_from` | `timestamptz` | `NOT NULL` | Rotation window start (UTC). |
| `valid_until` | `timestamptz` | `NULL` | End of signing/verification window (UTC). |
| `created_at` | `timestamptz` | `NOT NULL` | Record creation timestamp (UTC). |
| `updated_at` | `timestamptz` | `NOT NULL` | Last update timestamp (UTC). |

- **Unique Constraints:** `UNIQUE (key_id)`
- **Indexes:** `(status, valid_from, valid_until)` — fast lookup of the current active signing key.

---

### 4.4 Table: `ticket_qr_versions`
Versioned QR lifecycle metadata. Stores zero PII and zero plaintext signed tokens.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate identifier. |
| `ticket_id` | `uuid` | **FK** → `tickets.id`, `NOT NULL` | Owning ticket. |
| `ticket_version` | `integer` | `NOT NULL` | Monotonic ticket QR version (`1`, `2`, `3`, ...). |
| `generated_by_job_id` | `uuid` | **FK** → `qr_generation_jobs.id`, `NULL`, **UNIQUE** | Originating job (`1:0..1` traceability). |
| `signing_key_id` | `uuid` | **FK** → `signing_keys.id`, `NULL` | Signing key metadata used (`NULL` when opaque-token-only mode). |
| `payload_hash_sha256` | `char(64)` | `NOT NULL` | Hex SHA-256 digest of the canonical QR payload (enables uniqueness & integrity checks without storing raw token; `SEC-001`, `SEC-009`). |
| `payload_byte_length` | `integer` | `NOT NULL` | Recorded byte length for capacity diagnostics (`FR-017`, `EC-03`). |
| `human_readable_code` | `varchar(32)` | `NULL` | Unambiguous alphanumeric fallback code (`FR-014`, `A11Y-004`). |
| `accessible_label` | `varchar(256)` | `NOT NULL` | Screen-reader alt-text template guidance (`A11Y-005`, no token/PII). |
| `error_correction_level` | `qr_error_correction_level` | `NOT NULL`, default `'M'` | ISO/IEC 18004 EC level used (`FR-016`, `A11Y-007`). |
| `quiet_zone_modules` | `smallint` | `NOT NULL`, default `4` | Quiet zone width in modules (`>= 4` per `A11Y-002`). |
| `status` | `qr_version_status` | `NOT NULL`, default `'ACTIVE'` | Lifecycle status (`ACTIVE`, `SUPERSEDED`, `INVALIDATED`, `EXPIRED`). |
| `superseded_at` | `timestamptz` | `NULL` | Timestamp when replaced by a newer version (`FR-022`). |
| `invalidated_at` | `timestamptz` | `NULL` | Timestamp when invalidated due to cancel/refund (`FR-023`). |
| `invalidation_reason` | `varchar(128)` | `NULL` | Standardized reason code (e.g., `REFUNDED`, `SUSPECTED_LEAK`, `CANCELLED`). |
| `expires_at` | `timestamptz` | `NULL` | Effective QR expiry timestamp (UTC). |
| `created_at` | `timestamptz` | `NOT NULL` | Record creation timestamp (UTC). |
| `updated_at` | `timestamptz` | `NOT NULL` | Last update timestamp (UTC). |

- **Unique Constraints:**
  - `UNIQUE (ticket_id, ticket_version)` — prevents duplicate version records for the same ticket.
  - `UNIQUE (generated_by_job_id)` — enforces `1:0..1` link to originating job.
  - `UNIQUE (payload_hash_sha256)` — prevents accidental payload collisions across QR codes.
  - **Partial Unique Index (DB-engine enforced):** `UNIQUE (ticket_id) WHERE status = 'ACTIVE'` — mathematically guarantees **at most one active QR per ticket** (`ASM-008`, `FR-022`). *(Documented via note in DBML since `dbdiagram.io` does not parse `WHERE` clauses inside index blocks.)*
- **Indexes:**
  - `(ticket_id, status)` — fast lookup of current active QR for a ticket.
  - `(human_readable_code)` — manual fallback lookup (consider scoping with `tenant_id` if codes are not globally unique).
  - `(status, expires_at)` — scheduled expiry sweep.

---

### 4.5 Table: `qr_assets`
Metadata for each rendered image file persisted in durable object storage.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate identifier. |
| `qr_version_id` | `uuid` | **FK** → `ticket_qr_versions.id`, `NOT NULL` | Owning QR version. |
| `format` | `qr_asset_format` | `NOT NULL` | Rendered format (`PNG`, `SVG`). |
| `mime_type` | `varchar(64)` | `NOT NULL` | e.g., `image/png`, `image/svg+xml`. |
| `storage_bucket` | `varchar(128)` | `NOT NULL` | Object storage bucket/container name. |
| `storage_key` | `varchar(512)` | `NOT NULL` | Deterministic, non-guessable object key (e.g., `tenant/event/ticket/vN/<hash>.png`). |
| `width_px` | `integer` | `NULL` | Pixel width for raster formats (`>= 300 px` per `A11Y-003`). |
| `height_px` | `integer` | `NULL` | Pixel height for raster formats (`>= 300 px` per `A11Y-003`). |
| `dpi` | `integer` | `NULL` | Print density metadata (e.g., `300` DPI). |
| `file_size_bytes` | `bigint` | `NOT NULL` | Asset byte size (`> 0`). |
| `checksum_sha256` | `char(64)` | `NOT NULL` | SHA-256 checksum for storage integrity validation (`NFR-006`). |
| `storage_status` | `qr_storage_status` | `NOT NULL`, default `'STORED'` | Current storage lifecycle (`STORED`, `DELETED`, `EXPIRED`). |
| `verified_at` | `timestamptz` | `NULL` | Timestamp when automated post-render decode check passed (`FR-018`). |
| `deleted_at` | `timestamptz` | `NULL` | Timestamp when removed per retention/invalidation policy (`FR-023`, `OQ-012`). |
| `created_at` | `timestamptz` | `NOT NULL` | Upload metadata creation timestamp (UTC). |

- **Unique Constraints:**
  - `UNIQUE (qr_version_id, format)` — one asset per format per QR version.
  - `UNIQUE (storage_bucket, storage_key)` — prevents two records pointing to the same storage object.
- **Indexes:**
  - `(storage_status, created_at)` — cleanup/retention lifecycle job.

---

### 4.6 Table: `qr_generation_jobs`
Idempotency guard, concurrency lock, status tracker, and retry/failure summary for every worker command.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate job ID. |
| `ticket_id` | `uuid` | **FK** → `tickets.id`, `NULL` | Linked ticket. Nullable **only** for unresolvable/schema-invalid events (`EC-01`, `EC-02`). |
| `idempotency_key` | `varchar(256)` | `NOT NULL`, **UNIQUE** | Deterministic key (e.g., `tenant:externalTicketId:vN:requestType`) preventing duplicate processing (`FR-008`). |
| `event_id` | `varchar(128)` | `NOT NULL` | Upstream message/event ID (`FR-003`). |
| `correlation_id` | `varchar(128)` | `NOT NULL` | End-to-end distributed trace ID (`FR-026`). |
| `schema_version` | `varchar(32)` | `NOT NULL` | Inbound contract version (`FR-007`). |
| `request_type` | `qr_request_type` | `NOT NULL` | `GENERATE`, `REGENERATE`, or `INVALIDATE`. |
| `requested_version` | `integer` | `NULL` | Requested `ticketVersion` from inbound event (`NULL` if malformed). |
| `status` | `job_status` | `NOT NULL`, default `'PENDING'` | Current execution state. |
| `attempt_count` | `integer` | `NOT NULL`, default `0` | Completed/started attempts so far (`FR-025`). |
| `max_attempts` | `integer` | `NOT NULL`, default `5` | Configurable max retry threshold (`EC-15`, `OQ-016`). |
| `next_retry_at` | `timestamptz` | `NULL` | Scheduled backoff timestamp for next retry (`FR-025`). |
| `lease_owner` | `varchar(128)` | `NULL` | Active worker instance ID holding processing lease (`EC-06`, `EC-14`). |
| `lease_expires_at` | `timestamptz` | `NULL` | Lease expiry enabling automatic crash recovery (`EC-14`). |
| `last_error_code` | `varchar(64)` | `NULL` | Standardized code (e.g., `STORAGE_TIMEOUT`, `PAYLOAD_TOO_LARGE`). |
| `last_error_message` | `text` | `NULL` | Redacted, plain-language failure summary (`SEC-009`, `A11Y-009`). |
| `requested_at` | `timestamptz` | `NOT NULL` | Upstream request timestamp (UTC). |
| `completed_at` | `timestamptz` | `NULL` | Terminal completion/skip timestamp (UTC). |
| `created_at` | `timestamptz` | `NOT NULL` | Job row creation timestamp (UTC). |
| `updated_at` | `timestamptz` | `NOT NULL` | Last state update timestamp (UTC). |

- **Unique Constraints:**
  - `UNIQUE (idempotency_key)` — core duplicate prevention guarantee.
- **Indexes:**
  - `(ticket_id, requested_version)` — trace all jobs for a ticket version.
  - `(status, next_retry_at)` — efficient polling of retryable jobs.
  - `(status, lease_expires_at)` — stale lease / crashed worker recovery.
  - `(correlation_id)` — end-to-end support troubleshooting (`OBJ-06`, `FR-026`).
  - `(event_id)` — deduplication / upstream event lookup.

---

### 4.7 Table: `job_attempt_logs`
Append-only log of each individual execution attempt for a job.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate ID. |
| `job_id` | `uuid` | **FK** → `qr_generation_jobs.id`, `NOT NULL` | Parent job record. |
| `attempt_number` | `integer` | `NOT NULL` | Sequential attempt number (`1`, `2`, `3`, ...). |
| `worker_id` | `varchar(128)` | `NOT NULL` | Worker pod/instance identifier. |
| `outcome` | `attempt_outcome` | `NOT NULL` | `SUCCESS`, `SKIPPED`, `FAILED_RETRYABLE`, or `FAILED_PERMANENT`. |
| `error_code` | `varchar(64)` | `NULL` | Standardized machine error code (null on success). |
| `error_detail` | `text` | `NULL` | Redacted diagnostic message (no raw tokens/PII; `SEC-009`). |
| `is_retryable` | `boolean` | `NULL` | Whether this failure classified as transient/retryable. |
| `started_at` | `timestamptz` | `NOT NULL` | Attempt start time (UTC). |
| `finished_at` | `timestamptz` | `NULL` | Attempt end time (UTC). |
| `duration_ms` | `integer` | `NULL` | Execution duration in milliseconds (`NFR-001`, `NFR-009`). |

- **Unique Constraints:** `UNIQUE (job_id, attempt_number)`
- **Indexes:**
  - `(job_id, started_at)` — ordered attempt timeline.
  - `(error_code, started_at)` — error-rate analysis and incident triage.

---

### 4.8 Table: `qr_audit_logs`
Immutable, append-only audit trail for compliance and operational accountability (`SEC-012`).

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Internal surrogate ID. |
| `ticket_id` | `uuid` | **FK** → `tickets.id`, `NULL` | Target ticket (`NULL` only for unmatched system/DLQ events). |
| `qr_version_id` | `uuid` | **FK** → `ticket_qr_versions.id`, `NULL` | Specific QR version affected, if applicable. |
| `job_id` | `uuid` | **FK** → `qr_generation_jobs.id`, `NULL` | Originating job / replay job, if applicable. |
| `action` | `audit_action` | `NOT NULL` | `GENERATE`, `REGENERATE`, `SUPERSEDE`, `INVALIDATE`, `EXPIRE`, `ASSET_DELETED`, `DLQ_REPLAY`. |
| `outcome` | `audit_outcome` | `NOT NULL` | `SUCCESS`, `FAILURE`, or `SKIPPED`. |
| `actor_type` | `audit_actor_type` | `NOT NULL` | `SERVICE`, `OPERATOR`, or `SYSTEM`. |
| `actor_id` | `varchar(128)` | `NOT NULL` | Service identity or authorized operator ID. |
| `previous_status` | `varchar(32)` | `NULL` | Prior state before transition. |
| `new_status` | `varchar(32)` | `NULL` | New state after transition. |
| `reason_code` | `varchar(64)` | `NULL` | Business/operational reason (e.g., `REFUND`, `OUTAGE_REPLAY`). |
| `correlation_id` | `varchar(128)` | `NOT NULL` | Distributed correlation ID (`FR-026`). |
| `metadata_json` | `jsonb` | `NULL` | Structured redacted context (e.g., `format`, `keyId`, `replayBatchId`). **Never** contains tokens or PII. |
| `occurred_at` | `timestamptz` | `NOT NULL` | Immutable event timestamp (UTC). |

- **Indexes:**
  - `(ticket_id, occurred_at)` — full ticket lifecycle history.
  - `(action, occurred_at)` — compliance/security reporting.
  - `(correlation_id)` — end-to-end trace lookup.
  - `(actor_id, occurred_at)` — operator replay accountability.

---

### 4.9 Table: `outbox_events` *(Conditional — `OQ-011`)*
Transactional outbox guaranteeing reliable publication of downstream completion/failure events.

| Column | Type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | **PK**, `NOT NULL` | Unique event ID for downstream idempotency. |
| `ticket_id` | `uuid` | **FK** → `tickets.id`, `NULL` | Associated ticket. |
| `job_id` | `uuid` | **FK** → `qr_generation_jobs.id`, `NOT NULL` | Job that produced this event. |
| `event_type` | `varchar(64)` | `NOT NULL` | e.g., `TicketQRGenerated`, `TicketQRGenerationFailed`. |
| `correlation_id` | `varchar(128)` | `NOT NULL` | Propagated correlation ID. |
| `payload_json` | `jsonb` | `NOT NULL` | Outbound event envelope (asset URI/key, checksum, fallback code, accessible label, status — **no raw token/PII**). |
| `status` | `outbox_status` | `NOT NULL`, default `'PENDING'` | Relay state. |
| `publish_attempts` | `integer` | `NOT NULL`, default `0` | Relay retry counter. |
| `next_attempt_at` | `timestamptz` | `NULL` | Backoff timestamp for relay retries. |
| `published_at` | `timestamptz` | `NULL` | Broker/callback confirmation timestamp (UTC). |
| `last_error_message` | `text` | `NULL` | Redacted relay error summary. |
| `created_at` | `timestamptz` | `NOT NULL` | Creation timestamp (UTC). |

- **Indexes:**
  - `(status, next_attempt_at)` — fast polling by the outbox relay.
  - `(job_id)` — traceability & cleanup.
  - `(correlation_id)` — end-to-end event tracing.

---

## 5. Normalization Verification

| Normal Form | How This Schema Complies |
| :--- | :--- |
| **1NF (Atomic Values, No Repeating Groups)** | Every column holds a single atomic value. Multi-format outputs (`PNG`, `SVG`) live in separate rows in `qr_assets` instead of `png_url`/`svg_url` columns. Retry diagnostics live as individual rows in `job_attempt_logs` instead of delimited error strings. |
| **2NF (No Partial Dependencies)** | All tables use single-column surrogate UUID primary keys (`id`), so no non-key attribute depends on a subset of a composite primary key. |
| **3NF (No Transitive Dependencies)** | Signing key properties (`algorithm`, `kms_key_ref`, `status`, validity window) live in `signing_keys` rather than repeating on `ticket_qr_versions`. Ticket identity and lifecycle properties (`tenant_id`, `external_ticket_id`, `current_version`, `lifecycle_status`) live exclusively in `tickets` rather than repeating across versions, jobs, audits, and outbox rows. |
| **Intentional Operational Snapshots** | `qr_generation_jobs.idempotency_key` stores the deterministic command key for atomic uniqueness locking; `qr_audit_logs.previous_status`/`new_status` and `outbox_events.payload_json` are immutable historical snapshots required for audit integrity and reliable event replay. |

---

## 6. How the Schema Handles Core Operational Scenarios

### 6.1 Duplicate Messages (`FR-008`, `HP-03`)
1. Worker computes `idempotency_key = tenant_id:external_ticket_id:v{version}:{request_type}`.
2. Worker performs an atomic insert-or-conflict against `qr_generation_jobs` protected by `UNIQUE (idempotency_key)`.
3. If a row already exists with status `COMPLETED` (or `SKIPPED`):
   - The worker **does not** re-sign, re-render, or overwrite storage assets.
   - It records a `DUPLICATE_SKIPPED` metric/log, verifies `outbox_events` has a `PUBLISHED` or `PENDING` record (re-ensuring downstream notification if needed), and acknowledges the queue message.

### 6.2 Concurrent Processing (`EC-06`, `EC-14`)
Two mechanisms prevent race conditions across horizontally scaled worker instances:
1. **Job Claiming & Lease Lock:** Workers atomically transition a `qr_generation_jobs` row from `PENDING`/`FAILED_RETRYABLE` (or expired `lease_expires_at`) to `PROCESSING`, setting `lease_owner` and `lease_expires_at`. Only one worker wins the claim; losing workers see `PROCESSING` with an active lease and back off / ACK safely.
2. **Optimistic Locking & Partial Unique Index on State:** Updating `tickets` checks `row_version` (preventing stale overwrite of `current_version`/`lifecycle_status`). Inserting an `ACTIVE` QR version relies on the DB-level partial unique index `UNIQUE (ticket_id) WHERE status = 'ACTIVE'`, guaranteeing at most one active QR even under bugs or extreme races.
3. **Crash Recovery:** If a worker dies mid-flight (`EC-14`), `lease_expires_at` passes and another healthy worker safely reclaims the job. Deterministic object storage keys prevent orphan duplicate uploads (`EC-09`).

### 6.3 Failed Jobs, Retries & DLQ (`FR-025`, `EC-01`–`EC-03`, `EC-08`–`EC-15`)
1. **Permanent Validation Failures (`EC-01`, `EC-02`, `EC-03`):** Classified with `is_retryable = false`. Worker inserts a `job_attempt_logs` row (`FAILED_PERMANENT`), sets `qr_generation_jobs.status = 'DLQ'`, records redacted `last_error_code`/`last_error_message`, queues `TicketQRGenerationFailed` in `outbox_events` (if resolvable), and routes the message to the broker DLQ without burning retries.
2. **Transient Failures (`EC-08`, `EC-09`, `EC-11`):** Classified with `is_retryable = true`. Worker increments `attempt_count`, appends a `job_attempt_logs` row (`FAILED_RETRYABLE`), computes exponential backoff with jitter into `next_retry_at`, clears `lease_owner`, and sets status `FAILED_RETRYABLE`.
3. **Retry Exhaustion (`EC-15`):** Once `attempt_count >= max_attempts`, status transitions to `DLQ`, `TicketQRGenerationFailed` is enqueued in `outbox_events`, and the message moves to the broker DLQ.
4. **Authorized Replay (`HP-05`):** Support replays a DLQ message; the worker logs `DLQ_REPLAY` in `qr_audit_logs`, resets retry window as authorized, and re-processes safely under the same idempotency guarantees.

### 6.4 Ticket Regeneration & Out-of-Order Events (`FR-022`, `HP-04`, `EC-05`, `EC-07`)
1. **Version Check (Out-of-Order Protection):** Worker locks/reads `tickets`. If `requested_version < tickets.current_version`, or if `tickets.lifecycle_status` is `CANCELLED`/`REFUNDED` for a `GENERATE`/`REGENERATE` request, the job is marked `SKIPPED` (`STALE_EVENT_IGNORED` or `TICKET_INELIGIBLE`) and audited without modifying the active QR.
2. **Atomic Version Swap (Single Transaction):** When regenerating `v1` → `v2`:
   - New `v2` QR payload is signed, rendered, verified, and uploaded to deterministic `v2` storage key.
   - Inside **one DB transaction**:
     1. Existing `ACTIVE` `v1` row in `ticket_qr_versions` is updated to `SUPERSEDED` (`superseded_at = now()`).
     2. New `v2` row is inserted as `ACTIVE` (referencing `generated_by_job_id`).
     3. New `qr_assets` rows (`PNG`/`SVG`) are inserted for `v2`.
     4. `tickets.current_version` advances to `2` and `row_version` increments.
     5. `qr_generation_jobs` transitions to `COMPLETED`.
     6. Two `qr_audit_logs` rows are appended (`SUPERSEDE` for `v1`, `REGENERATE` for `v2`).
     7. `TicketQRGenerated` for `v2` is inserted into `outbox_events`.
3. Because steps 1–7 commit atomically, scanners and downstream services never observe either **two active QRs** or **zero active QRs** during regeneration.

---

## 7. Complete DBML Schema (`dbdiagram.io` Compatible)

Paste the block below directly into [dbdiagram.io](https://dbdiagram.io/d) to render the interactive ERD.

```dbml
// Ticket QR Code Generator Worker (ENG-139055)
// Proposed Relational Database Schema — Draft Baseline v0.1
// Source: SRS-ENG-139055.md
// Dialect assumptions: PostgreSQL-style types (uuid, varchar, integer, bigint, timestamptz, jsonb) [ASSUMED]

Enum ticket_lifecycle_status {
  ACTIVE
  CANCELLED
  REFUNDED
  EXPIRED
}

Enum signing_key_status {
  ACTIVE
  VERIFY_ONLY
  RETIRED
}

Enum qr_version_status {
  ACTIVE
  SUPERSEDED
  INVALIDATED
  EXPIRED
}

Enum qr_error_correction_level {
  L
  M
  Q
  H
}

Enum qr_asset_format {
  PNG
  SVG
}

Enum qr_storage_status {
  STORED
  DELETED
  EXPIRED
}

Enum qr_request_type {
  GENERATE
  REGENERATE
  INVALIDATE
}

Enum job_status {
  PENDING
  PROCESSING
  COMPLETED
  SKIPPED
  FAILED_RETRYABLE
  FAILED_PERMANENT
  DLQ
}

Enum attempt_outcome {
  SUCCESS
  SKIPPED
  FAILED_RETRYABLE
  FAILED_PERMANENT
}

Enum audit_actor_type {
  SERVICE
  OPERATOR
  SYSTEM
}

Enum audit_action {
  GENERATE
  REGENERATE
  SUPERSEDE
  INVALIDATE
  EXPIRE
  ASSET_DELETED
  DLQ_REPLAY
}

Enum audit_outcome {
  SUCCESS
  FAILURE
  SKIPPED
}

Enum outbox_status {
  PENDING
  PUBLISHED
  FAILED
}

Table tickets {
  id uuid [pk, not null]
  tenant_id varchar(64) [not null, note: 'Tenant/organization isolation scope [ASSUMED ASM-012]']
  event_ref varchar(128) [note: 'Optional upstream event/trip grouping reference']
  external_ticket_id varchar(128) [not null, note: 'Canonical ticket ID from upstream ticketing service']
  order_ref varchar(128) [note: 'Optional upstream order reference for batch correlation']
  current_version integer [not null, default: 1, note: 'Highest accepted ticketVersion; blocks stale out-of-order events']
  lifecycle_status ticket_lifecycle_status [not null, default: 'ACTIVE', note: 'Upstream ticket eligibility mirror']
  expires_at timestamptz [note: 'Ticket expiry in UTC']
  row_version integer [not null, default: 1, note: 'Optimistic concurrency lock counter']
  created_at timestamptz [not null]
  updated_at timestamptz [not null]

  indexes {
    (tenant_id, external_ticket_id) [unique, name: 'uq_tickets_tenant_external']
    (tenant_id, event_ref) [name: 'idx_tickets_tenant_event']
    (order_ref) [name: 'idx_tickets_order_ref']
    (lifecycle_status, expires_at) [name: 'idx_tickets_status_expiry']
  }

  note: 'Local canonical ticket lifecycle pointer (not upstream checkout source of truth).'
}

Table signing_keys {
  id uuid [pk, not null]
  key_id varchar(64) [unique, not null, note: 'Public key identifier (kid) for rotation']
  algorithm varchar(32) [not null, note: 'e.g. ED25519, ES256, HS256']
  kms_key_ref varchar(256) [not null, note: 'External KMS/Secret Manager URI; never stores secret key material']
  status signing_key_status [not null, default: 'ACTIVE']
  valid_from timestamptz [not null]
  valid_until timestamptz
  created_at timestamptz [not null]
  updated_at timestamptz [not null]

  indexes {
    (status, valid_from, valid_until) [name: 'idx_signing_keys_active_window']
  }

  note: '[ASSUMED / CONDITIONAL OQ-007, OQ-014] Cryptographic key metadata registry; omit if opaque-token-only mode is selected.'
}

Table qr_generation_jobs {
  id uuid [pk, not null]
  ticket_id uuid [note: 'Nullable only for unresolvable/schema-invalid poison-pill messages']
  idempotency_key varchar(256) [unique, not null, note: 'Deterministic key: tenant:externalTicketId:vN:requestType']
  event_id varchar(128) [not null, note: 'Inbound event/message ID']
  correlation_id varchar(128) [not null, note: 'Distributed trace/correlation ID']
  schema_version varchar(32) [not null, note: 'Inbound message contract version']
  request_type qr_request_type [not null]
  requested_version integer [note: 'Requested ticketVersion from inbound event']
  status job_status [not null, default: 'PENDING']
  attempt_count integer [not null, default: 0]
  max_attempts integer [not null, default: 5]
  next_retry_at timestamptz [note: 'Scheduled backoff time for next retry']
  lease_owner varchar(128) [note: 'Active worker instance ID holding lease']
  lease_expires_at timestamptz [note: 'Lease expiry for crashed-worker recovery']
  last_error_code varchar(64) [note: 'Standardized error code (e.g. STORAGE_TIMEOUT)']
  last_error_message text [note: 'Redacted, plain-language error diagnostic']
  requested_at timestamptz [not null]
  completed_at timestamptz
  created_at timestamptz [not null]
  updated_at timestamptz [not null]

  indexes {
    (ticket_id, requested_version) [name: 'idx_jobs_ticket_version']
    (status, next_retry_at) [name: 'idx_jobs_status_retry']
    (status, lease_expires_at) [name: 'idx_jobs_status_lease']
    (correlation_id) [name: 'idx_jobs_correlation_id']
    (event_id) [name: 'idx_jobs_event_id']
  }

  note: 'Idempotent job inbox, concurrency lease lock, processing state, retry counters, and latest failure summary.'
}

Table ticket_qr_versions {
  id uuid [pk, not null]
  ticket_id uuid [not null]
  ticket_version integer [not null]
  generated_by_job_id uuid [unique, note: '1:0..1 link to originating generation/regeneration job']
  signing_key_id uuid [note: 'Nullable if opaque-token-only mode is used']
  payload_hash_sha256 char(64) [unique, not null, note: 'SHA-256 hash of canonical QR payload; raw token is not stored']
  payload_byte_length integer [not null, note: 'Byte length for QR capacity validation']
  human_readable_code varchar(32) [note: 'Unambiguous alphanumeric fallback code (A11Y-004)']
  accessible_label varchar(256) [not null, note: 'Screen-reader alt-text metadata without token or PII (A11Y-005)']
  error_correction_level qr_error_correction_level [not null, default: 'M']
  quiet_zone_modules smallint [not null, default: 4, note: 'Minimum 4 modules per ISO/IEC 18004 and A11Y-002']
  status qr_version_status [not null, default: 'ACTIVE']
  superseded_at timestamptz
  invalidated_at timestamptz
  invalidation_reason varchar(128)
  expires_at timestamptz
  created_at timestamptz [not null]
  updated_at timestamptz [not null]

  indexes {
    (ticket_id, ticket_version) [unique, name: 'uq_qr_versions_ticket_version']
    (ticket_id, status) [name: 'idx_qr_versions_ticket_status']
    (human_readable_code) [name: 'idx_qr_versions_fallback_code']
    (status, expires_at) [name: 'idx_qr_versions_status_expiry']
  }

  note: 'Enforce DB-level partial unique index: UNIQUE (ticket_id) WHERE status = ACTIVE so at most one active QR exists per ticket (ASM-008).'
}

Table qr_assets {
  id uuid [pk, not null]
  qr_version_id uuid [not null]
  format qr_asset_format [not null]
  mime_type varchar(64) [not null]
  storage_bucket varchar(128) [not null]
  storage_key varchar(512) [not null, note: 'Deterministic non-guessable object path']
  width_px integer [note: 'Raster width in px (>= 300 recommended)']
  height_px integer [note: 'Raster height in px (>= 300 recommended)']
  dpi integer [note: 'Print density metadata (e.g. 300)']
  file_size_bytes bigint [not null]
  checksum_sha256 char(64) [not null, note: 'Object integrity checksum (NFR-006)']
  storage_status qr_storage_status [not null, default: 'STORED']
  verified_at timestamptz [note: 'Timestamp of automated post-render decode check (FR-018)']
  deleted_at timestamptz
  created_at timestamptz [not null]

  indexes {
    (qr_version_id, format) [unique, name: 'uq_qr_assets_version_format']
    (storage_bucket, storage_key) [unique, name: 'uq_qr_assets_bucket_key']
    (storage_status, created_at) [name: 'idx_qr_assets_status_created']
  }

  note: 'Rendered QR image artifacts stored in durable private object storage.'
}

Table job_attempt_logs {
  id uuid [pk, not null]
  job_id uuid [not null]
  attempt_number integer [not null]
  worker_id varchar(128) [not null]
  outcome attempt_outcome [not null]
  error_code varchar(64)
  error_detail text [note: 'Redacted error detail; no tokens or PII']
  is_retryable boolean
  started_at timestamptz [not null]
  finished_at timestamptz
  duration_ms integer

  indexes {
    (job_id, attempt_number) [unique, name: 'uq_job_attempts_job_num']
    (job_id, started_at) [name: 'idx_job_attempts_job_started']
    (error_code, started_at) [name: 'idx_job_attempts_error_started']
  }

  note: 'Append-only execution history for every attempt of a generation job.'
}

Table qr_audit_logs {
  id uuid [pk, not null]
  ticket_id uuid [note: 'Nullable only for unmatched system/DLQ events']
  qr_version_id uuid
  job_id uuid
  action audit_action [not null]
  outcome audit_outcome [not null]
  actor_type audit_actor_type [not null]
  actor_id varchar(128) [not null]
  previous_status varchar(32)
  new_status varchar(32)
  reason_code varchar(64)
  correlation_id varchar(128) [not null]
  metadata_json jsonb [note: 'Structured redacted metadata; never contains raw tokens or PII']
  occurred_at timestamptz [not null]

  indexes {
    (ticket_id, occurred_at) [name: 'idx_audit_ticket_occurred']
    (action, occurred_at) [name: 'idx_audit_action_occurred']
    (correlation_id) [name: 'idx_audit_correlation_id']
    (actor_id, occurred_at) [name: 'idx_audit_actor_occurred']
  }

  note: 'Immutable append-only audit trail for generation, regeneration, invalidation, asset deletion, and DLQ replay (SEC-012).'
}

Table outbox_events {
  id uuid [pk, not null]
  ticket_id uuid
  job_id uuid [not null]
  event_type varchar(64) [not null, note: 'e.g. TicketQRGenerated, TicketQRGenerationFailed']
  correlation_id varchar(128) [not null]
  payload_json jsonb [not null, note: 'Outbound envelope; no raw tokens or PII']
  status outbox_status [not null, default: 'PENDING']
  publish_attempts integer [not null, default: 0]
  next_attempt_at timestamptz
  published_at timestamptz
  last_error_message text
  created_at timestamptz [not null]

  indexes {
    (status, next_attempt_at) [name: 'idx_outbox_status_next_attempt']
    (job_id) [name: 'idx_outbox_job_id']
    (correlation_id) [name: 'idx_outbox_correlation_id']
  }

  note: '[ASSUMED / CONDITIONAL OQ-011] Transactional outbox for reliable downstream event publishing after DB commit (EC-10).'
}

// Foreign Key Relationships
Ref: qr_generation_jobs.ticket_id > tickets.id
Ref: ticket_qr_versions.ticket_id > tickets.id
Ref: ticket_qr_versions.generated_by_job_id - qr_generation_jobs.id
Ref: ticket_qr_versions.signing_key_id > signing_keys.id
Ref: qr_assets.qr_version_id > ticket_qr_versions.id
Ref: job_attempt_logs.job_id > qr_generation_jobs.id
Ref: qr_audit_logs.ticket_id > tickets.id
Ref: qr_audit_logs.qr_version_id > ticket_qr_versions.id
Ref: qr_audit_logs.job_id > qr_generation_jobs.id
Ref: outbox_events.ticket_id > tickets.id
Ref: outbox_events.job_id > qr_generation_jobs.id
```

---

## 8. Summary of Tables and Relationships

| Table | Role | Primary Key | Foreign Keys | Cardinality Summary |
| :--- | :--- | :--- | :--- | :--- |
| `tickets` | Canonical local ticket lifecycle pointer | `id` | — | `1:N` → `ticket_qr_versions`, `qr_generation_jobs`, `qr_audit_logs`, `outbox_events` |
| `signing_keys` *(conditional)* | KMS/signing key metadata registry | `id` | — | `1:N` → `ticket_qr_versions` |
| `ticket_qr_versions` | Versioned QR metadata & active/superseded/invalidated state | `id` | `ticket_id`, `generated_by_job_id` *(unique)*, `signing_key_id` | `N:1` → `tickets`, `signing_keys`; `1:0..1` ↔ `qr_generation_jobs`; `1:N` → `qr_assets`, `qr_audit_logs` |
| `qr_assets` | Rendered `PNG`/`SVG` object storage metadata & checksums | `id` | `qr_version_id` | `N:1` → `ticket_qr_versions` |
| `qr_generation_jobs` | Idempotency lock, concurrency lease, status & retry tracking | `id` | `ticket_id` *(nullable)* | `N:1` → `tickets`; `1:0..1` ↔ `ticket_qr_versions`; `1:N` → `job_attempt_logs`, `qr_audit_logs`, `outbox_events` |
| `job_attempt_logs` | Append-only per-attempt execution/failure history | `id` | `job_id` | `N:1` → `qr_generation_jobs` |
| `qr_audit_logs` | Immutable lifecycle & DLQ replay audit trail | `id` | `ticket_id`, `qr_version_id`, `job_id` | `N:1` → `tickets`, `ticket_qr_versions`, `qr_generation_jobs` |
| `outbox_events` *(conditional)* | Transactional outbox for guaranteed event delivery | `id` | `ticket_id`, `job_id` | `N:1` → `tickets`, `qr_generation_jobs` |
