# Visra Launch Kit (`v1.4.0`)

Ready-to-post drafts updated for `v1.4.0` (Apache-2.0). Review before posting anywhere. Attach `docs/assets/visra-preview.gif` or `docs/assets/visra-v1.3-walkthrough.mp4` where supported.

---

## 1. Show HN (Hacker News)

**Title:**
`Show HN: Visra – Open-source ontology and action firewall for AI agents on PostgreSQL 17`

**Body:**
I built Visra (`v1.4.0`, Apache-2.0, Node 24+ + PostgreSQL 17) to solve write safety and visibility when AI agents or webhooks touch real operational APIs:

- Real HTTP end-to-end story (`examples/billing-refunds/run-e2e.mjs`): 7/7 checks pass against live PG17 and a local HTTP payment processor, including HTTP `504` + probe `503` moving an invoice to `UNKNOWN_OUTCOME` and blocking retry under a new idempotency key (`409 ENTITY_WRITE_FENCED`, zero double refunds). [proof: examples/billing-refunds/run-e2e.mjs]
- Live LLM evals (`scripts/eval-aip.mjs`): 4/4 passed on Google Gemini (`gemini-3.5-flash-lite`) and 4/4 passed on local Ollama (`gemma4:12b`) with 0 direct external writes and 0 cross-region leaks. [proof: evals/results/gemini.json] [proof: evals/results/ollama.json]
- Separate `visra` and `SELECT`-only `visra_ro` PostgreSQL roles enforce pre-pagination visibility so hidden rows return `404` like missing rows. [proof: src/query/index.ts]
- Optional DuckDB/Parquet lakehouse with `.meta.json` row-level markings, OIDC browser SSO (`S256` PKCE), scheduled watermark syncs, and 10 strict-CSP UI tabs including Operational Apps. [proof: src/lakehouse/index.ts] [proof: src/policy/sso.ts] [proof: src/views/index.ts]
- Runtime requires 1 npm dependency (`pg`); `@duckdb/node-api` is optional. Multi-arch GHCR images (`linux/amd64`, `linux/arm64`) and a `cold-start` CI job are configured. [proof: package.json] [proof: .github/workflows/ci.yml]

Repo: https://github.com/EleshVaishnav/Visra
Browser simulation: https://eleshvaishnav.github.io/Visra/sandbox/
Live tracker: https://eleshvaishnav.github.io/Visra/

Limits: actions are capped at 1 external mutation (`I3`); Helm and Terraform are quarantined in `experimental/` (`CODE ONLY`); OpenAI/Anthropic remain fixture-mocked; AWS/R2/Okta/Entra have not been tested live (SeaweedFS S3 & Keycloak 26.0 ran in CI); zero external production users yet. Built heavily with AI coding assistance.

---

## 2. Reddit (`r/selfhosted` / `r/postgres`)

**Title:**
`I built Visra v1.4.0: open-source ontology + action firewall for AI agents on Node 24+ and PostgreSQL 17 (Apache-2.0)`

**Body:**
Visra runs in one TypeScript/Node 24+ process on PostgreSQL 17 (`pg` required, `@duckdb/node-api` optional):

- Billing-refunds HTTP E2E (`node examples/billing-refunds/run-e2e.mjs`): proves `404` GDPR region isolation, `400` precondition refusal, `403` prompt-injection taint gate, HTTP `504`+`503` `UNKNOWN_OUTCOME` write fence, zero double refunds, receipt-backed resolve, and live `visra watch`. [proof: examples/billing-refunds/run-e2e.mjs]
- Live LLM evals: 4/4 passed on Gemini (`gemini-3.5-flash-lite`) and 4/4 passed on local Ollama (`gemma4:12b`). [proof: evals/results/gemini.json] [proof: evals/results/ollama.json]
- 10-tab strict-CSP workspace UI (`/ui`, zero `innerHTML`, zero `localStorage`), including Operational Apps. [proof: ui/index.html]
- Cold start: `docker compose -f infra/sandbox/docker-compose.yml up` (`ghcr.io/eleshvaishnav/visra:1.4.0`, `amd64` + `arm64`) or `npx create-visra ./my-visra-app`. [proof: infra/sandbox/docker-compose.yml]

Repo: https://github.com/EleshVaishnav/Visra

Limits: Helm and Terraform live in `experimental/` (`CODE ONLY`); OpenAI/Anthropic are mocked only; no live AWS/R2/Okta/Entra tests yet (SeaweedFS + Keycloak 26.0 ran in CI); single mutation cap (`I3`); zero external users today. Built heavily with AI coding assistance.

---

## 3. X / Twitter Thread

1/ I built Visra (`v1.4.0`, Apache-2.0): an open-source ontology and action firewall for AI agents on Node 24+ and PostgreSQL 17.
https://github.com/EleshVaishnav/Visra

2/ Why: when an AI agent or webhook retries blindly into a billing API, HTTP timeouts duplicate refunds and prompt-injected DB text triggers writes.

3/ Verified live (not mocked):
- `examples/billing-refunds/run-e2e.mjs`: 7/7 live PG17 + HTTP processor checks (`504`+`503` -> `UNKNOWN_OUTCOME`, `409 ENTITY_WRITE_FENCED`, zero double refunds). [proof: examples/billing-refunds/run-e2e.mjs]
- Live LLM evals: 4/4 on Gemini (`gemini-3.5-flash-lite`) and 4/4 on local Ollama (`gemma4:12b`), 0 direct external writes. [proof: evals/results/gemini.json] [proof: evals/results/ollama.json]
- Multi-arch GHCR images (`amd64` + `arm64`) and `cold-start` CI job. [proof: .github/workflows/ci.yml]

4/ Limits: Helm and Terraform are quarantined under `experimental/` (`CODE ONLY`), OpenAI/Anthropic are fixture-mocked, AWS/R2/Okta/Entra are untested live (SeaweedFS + Keycloak 26.0 ran in CI), single mutation cap (`I3`), zero external users yet. Built heavily with AI coding assistance.
