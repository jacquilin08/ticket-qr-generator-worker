# Final Architecture Consistency Review
## Ticket QR Code Generator Worker (`ENG-139055`)

> [!IMPORTANT]
> **Review Scope & Integrity Note:** This review evaluates all four project documents — `SRS-ENG-139055.md` (`v0.1`), `DATABASE_DESIGN.md` (`v0.1`), `API_CONTRACTS.md` (`v0.2`), and `PROMPTS.md` — without modifying any existing document, writing application code, or creating database migrations. **No unresolved client decision (`OQ-001`–`OQ-018`) is treated as confirmed.** The binary image `ER_DIAGRAM.png` (`343,561` bytes) is acknowledged as an external export from the DBML in `DATABASE_DESIGN.md` and was not pixel-audited during this text-based review.

| Field | Value |
| :--- | :--- |
| **Document ID** | `ARCH-REVIEW-ENG-139055` |
| **Reviewed Artifacts** | `SRS-ENG-139055.md` (`v0.1`), `DATABASE_DESIGN.md` (`v0.1`), `API_CONTRACTS.md` (`v0.2`), `PROMPTS.md` |
| **Review Role** | Senior Software Architect |
| **Date** | 2026-12-22 |
| **Final Readiness Status** | **READY FOR CLIENT REVIEW / CONDITIONAL SIGN-OFF** *(Not yet ready for production implementation — blocked by open `High` priority client questions)* |

---

## 1. Executive Summary

The four project documents form a **cohesive, disciplined, well-scoped architecture baseline** for a headless, asynchronous **Ticket QR Code Generator Worker (`ENG-139055`)**. Requirements trace cleanly from business goals through a normalized 3NF relational schema (8 tables, zero unnecessary upstream bloat) to versioned event/operational contracts (`v0.2`) and an accurate verbatim prompt log (`PROMPTS.md`).

### Strengths
- **Strong Scope Discipline:** Upstream checkout, order, payment, PII, and notification delivery remain cleanly outside the worker boundary (`ASM-003`, `SEC-001`).
- **Sound Reliability Model:** Combines 2-layer deduplication (`eventId` + `UNIQUE idempotency_key`), lease-based concurrency locking (`lease_owner`/`lease_expires_at`), optimistic locking (`row_version`), partial unique active-QR enforcement, append-only attempt/audit logs, and transactional outbox (`outbox_events`).
- **Mature Failure & Edge-Case Separation:** `API_CONTRACTS.md` `v0.2` cleanly separates non-error business skips (`SKIPPED`: `DUPLICATE_SKIPPED`, `STALE_EVENT_IGNORED`, `TICKET_INELIGIBLE`, `TICKET_EXPIRED`) from technical/validation failures (`DLQ` / `FAILED_RETRYABLE`) and enforces strict outbound error redaction.
- **Security & Accessibility Built In:** Zero plaintext PII in QR payloads or DB, SHA-256 payload hashing instead of storing raw tokens, private storage keys, high-contrast/quiet-zone/vector rendering, human-readable fallback codes, and accessible label metadata.
- **Transparent Assumptions:** Unconfirmed infrastructure choices are consistently tagged `[ASSUMED]` and mapped to `OQ-001`–`OQ-018`.

### Overall Risk Profile
- **Critical Contradictions:** **0**
- **High-Priority Implementation Blockers:** **10 open client questions** (`OQ-001`–`OQ-007`, `OQ-009`, `OQ-013`, `OQ-014`)
- **Medium Documentation Gaps / Minor Refinements:** **5** (detailed in Sections 4–5)
- **Low Documentation Polish Items:** **4** (detailed in Sections 4–5)

---

## 2. Requirement Coverage Matrix

### 2.1 Functional Requirements (`SRS-ENG-139055.md` §3)

| SRS Range | Area | DB Coverage (`DATABASE_DESIGN.md`) | API Coverage (`API_CONTRACTS.md` v0.2) | Status |
| :--- | :--- | :--- | :--- | :---: |
| `FR-001`–`FR-006` | Job ingestion, batching, envelope, ACK, concurrency, graceful shutdown | `qr_generation_jobs` (lease & state) | §1, §3.1, §3.2 (per-ticket batch note), §5.1 (`503` on `SIGTERM`) | Covered *(broker `[ASSUMED]`)* |
| `FR-007`–`FR-010` | Schema validation, idempotency, eligibility, poison-pill DLQ | `tickets.lifecycle_status`, `UNIQUE idempotency_key`, `nullable ticket_id` | §3.2–§3.6, §6.1–§6.2 (`INVALID_MESSAGE_FORMAT`, `SCHEMA_VALIDATION_FAILED`) | Covered |
| `FR-011`–`FR-014` | Payload construction, no PII, `kid` signing, fallback code | `signing_keys`, `ticket_qr_versions.payload_hash_sha256`, `human_readable_code` | §3.2 `payloadClaims` (non-PII), `humanReadableCode`, §4.1 `signingKeyId` | Partial *(no verifier/`JWKS` contract yet; `OQ-007`)* |
| `FR-015`–`FR-019` | ISO 18004 rendering, formats, byte limit, decode check, UTF-8 | `qr_assets`, `payload_byte_length`, `error_correction_level`, `quiet_zone_modules`, `verified_at` | §2 UTF-8, §3.2 `renderOptions`, §4.1 `assets[]`, §6.2 `PAYLOAD_TOO_LARGE`/`QR_VERIFICATION_FAILED` | Partial *(custom brand colors deferred; `OQ-008`)* |
| `FR-020`–`FR-023` | Storage key, metadata, `REGENERATE`, `INVALIDATE` | `qr_assets` (`storage_key`, `checksum_sha256`, `storage_status`), `ticket_qr_versions` (partial unique `ACTIVE`) | §3.3, §3.3.1, §3.4, §4.1, §4.2 | Covered *(`INVALIDATE` DB tx steps worth documenting)* |
| `FR-024`–`FR-027` | Completion events, retry/DLQ, structured logs, health & replay | `outbox_events`, `job_attempt_logs`, `qr_audit_logs` (`DLQ_REPLAY`) | §4.1–§4.3, §5.1–§5.5, §6, §7.1 | Covered *(`GET /internal/v1/jobs` & replay `[ASSUMED]`)* |

### 2.2 Non-Functional, Security & Accessibility Requirements

| SRS Group | Coverage Highlights | Gaps / Dependencies | Status |
| :--- | :--- | :--- | :---: |
| **`NFR-001`–`NFR-015`** | Latency (`duration_ms`), throughput/stateless scaling (`lease_owner`), durability (`checksum_sha256`), observability (`/metrics`), retention (`storage_status`, `expires_at`), UTC (`timestamptz`). | Exact peak volume & SLA numbers pending `OQ-013`. DB index performance under burst load must be load-tested post-tech-stack selection (`OQ-017`). | Covered *(pending `OQ-013`, `OQ-017`)* |
| **`SEC-001`–`SEC-012`** | No PII/raw tokens in QR/DB/events, KMS-referenced `signing_keys`, TLS 1.2+, private `storageBucket`/`storageKey`, least-privilege, path-safe IDs, §7.1 error redaction, immutable `qr_audit_logs`. | No companion contract yet for public-key distribution / scanner verification (`OQ-007`, `OQ-014`). | Covered *(with companion note)* |
| **`A11Y-001`–`A11Y-009`** | High-contrast default, `quiet_zone_modules >= 4`, `PNG` (`>= 300px`/`300 DPI`) & `SVG`, `humanReadableCode`, `accessibleLabel`, text-only statuses, EC level `M`/`Q`, plain-language error codes. | `A11Y-008` (UI WCAG 2.2 AA) applies only if an ops replay UI is built (`ASM-010`, `OQ-016`). Fallback-code character set (no `0`/`O`/`1`/`I`/`l`) should be formalized. | Covered |

---

## 3. Database and API Consistency Check

| Check Area | Alignment Verdict | Notes |
| :--- | :---: | :--- |
| **Table ↔ Contract Mapping** | **Aligned** | Every table in `DATABASE_DESIGN.md` (`tickets`, `signing_keys`, `ticket_qr_versions`, `qr_assets`, `qr_generation_jobs`, `job_attempt_logs`, `qr_audit_logs`, `outbox_events`) is actively referenced and accounted for in `API_CONTRACTS.md` §9. |
| **Enum Values** | **Aligned** | `ticket_lifecycle_status`, `qr_version_status`, `qr_error_correction_level`, `qr_asset_format`, `qr_storage_status`, `qr_request_type`, `job_status`, `attempt_outcome`, `audit_action`, `audit_outcome`, and `outbox_status` match verbatim across DB and API. |
| **Naming Conventions** | **Aligned** | Consistent `camelCase` JSON ↔ `snake_case` SQL mapping (e.g., `externalTicketId` ↔ `external_ticket_id`, `checksumSha256` ↔ `checksum_sha256`, `errorCorrectionLevel` ↔ `error_correction_level`). |
| **Nullable Fields** | **Aligned** | `ticket_id` nullable for unresolvable poison-pill events; `signing_key_id`/`signingKeyId` nullable for opaque-token mode; `widthPx`/`heightPx`/`dpi` nullable for `SVG`; `invalidatedQrVersion` nullable if no active QR existed; `previousVersion` nullable on initial `GENERATE`. |
| **Ticket Generation (`GENERATE`)** | **Aligned** | Inbound §3.2 → DB inserts `tickets`, `qr_generation_jobs`, `ticket_qr_versions` (`v1`, `ACTIVE`), `qr_assets`, `qr_audit_logs`, `outbox_events` → outbound `TicketQRGenerated` §4.1. |
| **Ticket Regeneration (`REGENERATE`)** | **Aligned** | Atomic transaction swaps prior `ACTIVE` version to `SUPERSEDED` and inserts new `ACTIVE` version, protected by `tickets.row_version` and partial unique index `UNIQUE (ticket_id) WHERE status = 'ACTIVE'`. Concurrent same-version contention clearly defined in `API_CONTRACTS.md` §3.3.1. |
| **Ticket Invalidation (`INVALIDATE`)** | **Mostly Aligned** | API §3.4 & §4.2 clearly distinguish command `ticketVersion` (`3`) from `invalidatedQrVersion` (`2`). Minor gap: `DATABASE_DESIGN.md` §6.4 does not show the explicit `INVALIDATE` transaction sequence. |
| **Deduplication & Concurrency** | **Aligned (1 minor caveat)** | Both docs enforce `UNIQUE (idempotency_key)` and lease locks. Caveat: `qr_generation_jobs.event_id` is indexed (non-unique), so Layer 1 detection of reused `eventId` with a *different* `idempotency_key` relies on application-level lookup rather than a DB constraint. |
| **Retry & DLQ Handling** | **Aligned** | Exponential backoff via `next_retry_at`, capped by `max_attempts`, crash recovery via `lease_expires_at`, permanent errors bypass retries straight to `DLQ`, audited replay via `DLQ_REPLAY`. |
| **`PROMPTS.md` Traceability** | **Aligned** | Accurately preserves verbatim prompts chronologically, marks the SRS UI approval event, and does not fabricate a prompt for `ER_DIAGRAM.png`. |

---

## 4. Missing Requirements and Contradictions

| ID | Severity | Finding | Affected Documents |
| :--- | :---: | :--- | :--- |
| `GAP-01` | **Medium** | **`TICKET_EXPIRED` phrasing ambiguity:** `API_CONTRACTS.md` `v0.2` (§6.1) firmly classifies `TICKET_EXPIRED` as a non-error `SKIPPED` outcome (no DLQ, no `TicketQRGenerationFailed`), whereas `SRS-ENG-139055.md` `EC-16` still says *"Reject or flag tickets... (`TICKET_EXPIRED`)"*. | `SRS-ENG-139055.md` ↔ `API_CONTRACTS.md` |
| `GAP-02` | **Medium** | **Missing explicit `INVALIDATE` transaction walkthrough & out-of-order `INVALIDATE`-before-`GENERATE` rule:** `DATABASE_DESIGN.md` §6.4 documents the atomic `REGENERATE` swap but omits the `INVALIDATE` transaction (including inserting a `tickets` row with `current_version = N, lifecycle_status = 'CANCELLED'/'REFUNDED'` when `INVALIDATE` arrives before `GENERATE`). | `DATABASE_DESIGN.md` ↔ `API_CONTRACTS.md` |
| `GAP-03` | **Medium** | **Non-unique `event_id` index under concurrent race:** `API_CONTRACTS.md` §3.5 defines quarantining a reused `eventId` attached to a *different* `idempotency_key`. Because `DATABASE_DESIGN.md` §4.6 uses a non-unique `idx_jobs_event_id`, two racing workers could both pass the SELECT check simultaneously unless guarded by a DB constraint or transaction strategy. | `DATABASE_DESIGN.md` ↔ `API_CONTRACTS.md` |
| `GAP-04` | **Medium** | **Missing `actorType` mapping rule on inbound events:** `qr_audit_logs.actor_type` (`SERVICE \| OPERATOR \| SYSTEM`) is `NOT NULL` in `DATABASE_DESIGN.md` §4.8, but `API_CONTRACTS.md` §3.3–§3.4 supplies `actorId` without `actorType` (requiring an explicit derivation rule). | `DATABASE_DESIGN.md` ↔ `API_CONTRACTS.md` |
| `GAP-05` | **Medium** | **No public-key / scanner verification contract (`JWKS` / verifier API):** `SRS-ENG-139055.md` `FR-013`, `SEC-002`, and `EC-11` describe `kid`-based verification and rotation overlap windows, which depend on a downstream verification key-distribution contract (if offline/signed mode is selected in `OQ-007`). | `SRS-ENG-139055.md`, `API_CONTRACTS.md` |
| `GAP-06` | **Low** | **`humanReadableCode` uniqueness & alphabet policy:** `DATABASE_DESIGN.md` §4.4 uses a non-unique index on `human_readable_code`, and neither doc specifies collision-retry rules or the exact unambiguous character alphabet (e.g., Crockford Base32) when the worker generates codes (`A11Y-004`, `OQ-010`). | `DATABASE_DESIGN.md`, `API_CONTRACTS.md` |
| `GAP-07` | **Low** | **Custom brand color fields omitted from `renderOptions`:** `FR-016` mentions configurable foreground/background colors; `API_CONTRACTS.md` omits them (consistent with `ASM-005` black-on-white v1 and `A11Y-001`), which should be stated explicitly as deferred pending `OQ-008`. | `SRS-ENG-139055.md`, `API_CONTRACTS.md` |
| `GAP-08` | **Low** | **Orphaned object-storage reconciliation policy:** `DATABASE_DESIGN.md` §6.2 mentions deterministic keys prevent duplicates (`EC-09`), and `SRS` `EC-09` references a periodic cleanup job, but no retention/TTL spec or owner is defined for orphaned unreferenced files (depends on `OQ-012`). | `SRS-ENG-139055.md`, `DATABASE_DESIGN.md` |
| `GAP-09` | **Low** | **Visual verification of `ER_DIAGRAM.png`:** The exported image file exists in the workspace, but because this review is text-based, stakeholders should visually verify it matches the final DBML in `DATABASE_DESIGN.md` §7 (especially `outbox_events` index naming `idx_outbox_status_next_attempt`). | `ER_DIAGRAM.png` ↔ `DATABASE_DESIGN.md` |

---

## 5. Recommended Corrections (For `v1.0` Promotion After Client Answers)

| Priority | Action | Target Document | Addresses |
| :---: | :--- | :--- | :--- |
| **P1** | Update `EC-16` wording to explicitly specify `TICKET_EXPIRED` as a non-error `SKIPPED` business outcome (no DLQ, no `TicketQRGenerationFailed`). | `SRS-ENG-139055.md` | `GAP-01` |
| **P1** | Add an explicit `INVALIDATE` transaction sequence in §6.4 covering both active-QR invalidation and `INVALIDATE`-before-`GENERATE` tombstone creation. | `DATABASE_DESIGN.md` | `GAP-02` |
| **P2** | Decide whether `qr_generation_jobs.event_id` should remain non-unique (with documented app-level check/trade-off) or adopt a partial unique index once broker guarantees are confirmed (`OQ-003`). | `DATABASE_DESIGN.md` | `GAP-03` |
| **P2** | Document the explicit `actorType` derivation rule (e.g., default `SERVICE`; `OPERATOR` when human `actorId` provided; `SYSTEM` for automated expiry/reconciliation) or add optional `actorType` to inbound events in `schemaVersion: "1.1"`. | `API_CONTRACTS.md` | `GAP-04` |
| **P2** | If signed QR tokens are confirmed (`OQ-007`), add a companion **Verification & Key Rotation Contract** (e.g., `JWKS`/public-key feed and overlap grace period). | New doc / `API_CONTRACTS.md` | `GAP-05` |
| **P3** | Specify unambiguous fallback code alphabet and `(tenant_id, human_readable_code)` uniqueness decision if worker-generated (`OQ-010`). | `DATABASE_DESIGN.md`, `API_CONTRACTS.md` | `GAP-06` |
| **P3** | Add a one-line note in `API_CONTRACTS.md` §3.2 confirming custom colors/logos are deferred to a future version (`ASM-005`, `OQ-008`). | `API_CONTRACTS.md` | `GAP-07` |
| **P3** | Define orphaned-asset reconciliation cadence and retention/deletion ownership once `OQ-012` is answered. | `SRS-ENG-139055.md` / Operations Runbook | `GAP-08` |
| **P3** | Visually confirm `ER_DIAGRAM.png` matches `DATABASE_DESIGN.md` §7 DBML and re-export if any schema edits are made for `v1.0`. | `ER_DIAGRAM.png` | `GAP-09` |

---

## 6. Assumptions & Unresolved Client Questions Gate

**None of the 18 open questions in `SRS-ENG-139055.md` §11.2 are resolved yet.** The **10 High-priority blockers** below must be answered by the client before promoting the documents to `v1.0` and starting implementation:

| Blocking OQ IDs | Decision Area | What It Locks Down |
| :--- | :--- | :--- |
| `OQ-001`, `OQ-002` | Domain & Scope | Ticket type, PDF/Wallet/email boundaries |
| `OQ-003`, `OQ-004`, `OQ-005` | Broker & Contracts | SQS/RabbitMQ/Kafka/Pub/Sub, per-ticket vs. batch, exact JSON schemas |
| `OQ-006` | Lifecycle Rules | Multi-active QRs vs. single-active partial unique index, transfer/cancel rules |
| `OQ-007`, `OQ-014` | Payload & Key Security | Opaque token vs. signed offline token, `signing_keys` necessity, KMS/rotation |
| `OQ-009` | Storage & Retrieval | Bucket/CDN/pre-signed URL strategy |
| `OQ-013` | Scale & SLA | Peak burst throughput, auto-scaling, latency SLA, DB sizing |

Medium/Low open questions (`OQ-008`, `OQ-010`, `OQ-011`, `OQ-012`, `OQ-015`, `OQ-016`, `OQ-017`, `OQ-018`) finalize formats, fallback code ownership, outbox vs. webhook, retention, compliance, replay tooling, tech stack, and legacy backfill.

---

## 7. Assignment Definition of Done (Checklist)

| Criterion | Status | Evidence |
| :--- | :---: | :--- |
| Complete SRS covering all 11 required sections | **Done** | `SRS-ENG-139055.md` (`v0.1`, approved as baseline) |
| Normalized relational schema with versioning, idempotency, retries, audit | **Done** | `DATABASE_DESIGN.md` (`v0.1`, 8 tables, 3NF) |
| Complete `dbdiagram.io`-compatible DBML & ER diagram | **Done** | `DATABASE_DESIGN.md` §7 + `ER_DIAGRAM.png` |
| Event & internal HTTP contracts with failure, skip, concurrency & redaction rules | **Done** | `API_CONTRACTS.md` (`v0.2`) |
| Exact chronological prompt log with no fabricated prompts | **Done** | `PROMPTS.md` |
| Final cross-document architecture consistency review | **Done** | `FINAL_ARCHITECTURE_REVIEW.md` (this file) |
| No application code or DB migrations written | **Done** | Verified — documentation-only workspace |
| Client decisions left unconfirmed until explicitly answered | **Done** | All `[ASSUMED]` tags and `OQ-001`–`OQ-018` preserved |

---

## 8. Final Readiness Status

> **Verdict: `CONDITIONALLY READY` — Approved as Documentation Baseline for Client Review; Blocked for Production Coding.**
>
> All design deliverables are internally consistent, complete, and ready for stakeholder walkthrough. Do **not** begin application coding, database migrations, or infrastructure provisioning until the client confirms the **10 High-priority open questions** in Section 6 and the **P1/P2 corrections** in Section 5 are incorporated into signed-off **`v1.0`** specifications.
