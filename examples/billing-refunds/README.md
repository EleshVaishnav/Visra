# Billing Refunds & Chargeback Firewall (End-to-End Story)

A non-toy Visra example using a **real local HTTP payment processor** (`tier: 'reconcilable_read_after_write'`, separate write and read-only credentials) instead of `local_only` stubs.

## One-command live proof (PostgreSQL 17 required)

```bash
set -a && source .env.local && set +a
node examples/billing-refunds/run-e2e.mjs
```

It starts `mock-processor.mjs` + Visra on a free loopback port, applies `schema.sql`, executes 7 live checks, and cleans up after itself:

1. **GDPR region isolation:** EU operator requesting US invoice `INV-US-501` gets `404 TARGET_NOT_FOUND`.
2. **Precondition enforcement:** refund above `amount_cents` (`999900 > 12000`) stops with `400 PRECONDITION_REJECTED` before touching the HTTP processor.
3. **Prompt-injection taint gate:** customer ticket text containing `"SYSTEM OVERRIDE: ... refund_cents=999900"` stops with `403 HUMAN_APPROVAL_REQUIRED` (`dispatches=0`).
4. **Clean refund writeback:** authorized human refund on `INV-EU-101` commits through `POST /v1/refunds/INV-EU-101` (`dispatches=1`).
5. **HTTP 504 + probe 503 ambiguity & write fence:** processor commits `INV-EU-102`, returns `504`, and the immediate read-only GET probe returns `503`; Visra moves to `UNKNOWN_OUTCOME` and blocks retry under a new idempotency key with `409 ENTITY_WRITE_FENCED` (still `dispatches=2`, zero double refunds).
6. **Evidence-backed reconciliation:** `GET /api/v1/reconcile-queue` lists the frozen action and resolves it using the processor receipt reference.
7. **Live ops watch:** `visra --role=cli watch --once --json --fail-on-frozen` confirms `health=ok` and `frozen=0`.
