# Visra

**Open-source ontology and action firewall for AI agents — on PostgreSQL 17, with an optional embedded DuckDB/Parquet lakehouse.**

Connect data, model typed ontology objects and links, run read-only SQL pipelines with lineage, inspect records in a strict-CSP workspace UI, query row-marked Parquet snapshots with DuckDB, and let LLMs propose actions without letting an AI agent or failed network call write directly to your system of record.

![Visra Workspace Preview — Explorer, Operational Apps, Approvals, Sandbox, and Visra Watch](docs/assets/visra-preview.gif)

[Watch the `v1.3.0` narrated walkthrough video (`2.1 MB` MP4)](docs/assets/visra-v1.3-walkthrough.mp4) · **Try it in 60 seconds (browser-local simulation):** [Visra Sandbox](https://eleshvaishnav.github.io/Visra/sandbox/) · **Live progress tracker:** [Visra Watch](https://eleshvaishnav.github.io/Visra/) · **Non-toy HTTP E2E story:** [`examples/billing-refunds/`](examples/billing-refunds/README.md)

---

## Why Visra Exists

Most agent stacks let a prompt-injected LLM or flaky webhook retry straight into an ERP or billing API. Visra enforces write safety and visibility in PostgreSQL 17:

| Problem | Typical Agent / Workflow Stack | Visra (`v1.4.0`) |
|---|---|---|
| Payment/ERP write times out after commit | Blind retry causes duplicate refund/mutation | **Journal-first ledger** + `FOR UPDATE` **write fence** (`UNKNOWN_OUTCOME` freezes entity until probed or resolved with evidence) |
| AI reads prompt-injection text inside a DB column | Executes tool call directly | **Field-level taint gate** — LLM only queues `PENDING` approvals bound to canonical **`planHash`** |
| Unauthorized caller queries a filtered table | Pagination counts or error codes leak existence | **Pre-pagination SQL visibility pushdown** + separate `SELECT`-only `visra_ro` role (hidden rows return `404`, identical to absent) |
| Multi-step workflows corrupt partial state | Mixed local + remote writes | **Single external mutation ceiling (`I3`)** + Zone 1 staging → atomic Zone 2 human promotion |
| Heavy infrastructure sprawl | Kafka + Elasticsearch + Redis + OPA + Cube | **1 TypeScript/Node 24+ process + PostgreSQL 17** (`1` required dep: `pg`; optional `@duckdb/node-api`) |

---

## Run It Cold (3 Minutes)

```bash
# Option 1: Self-hosted PG17 + GHCR container sandbox (amd64 + arm64)
git clone https://github.com/EleshVaishnav/Visra.git
cd Visra
cat <<EOF > .env.sandbox
POSTGRES_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')
POSTGRES_RO_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')
VISRA_TOKEN_SIGNING_KEY=$(openssl rand -base64 32)
EOF
docker compose --env-file .env.sandbox -f infra/sandbox/docker-compose.yml up -d

# Option 2: Scaffold a standalone workspace via npm (zero dependencies)
npx create-visra ./my-visra-app

# Option 3: Run the real billing-refunds HTTP E2E story from source (PG17 required)
git clone https://github.com/EleshVaishnav/Visra.git
cd Visra
npm ci && npm run build
cp .env.example .env.local   # fill local Postgres roles (visra & visra_ro) + 32-byte key
set -a && source .env.local && set +a
node dist/src/main.js --role=cli migrate
node examples/billing-refunds/run-e2e.mjs
```

A dedicated `cold-start` GitHub Actions job runs `npm ci`, role bootstrap, `npx create-visra@1.1.0`, `migrate` **from inside the scaffolded workspace**, applies `schema.sql`, boots the server against `./bundle.mjs`, checks `/health`, and runs `node examples/billing-refunds/run-e2e.mjs` from a fresh runner on every push.

---

## Real End-to-End Story: Billing Refunds Firewall

[`examples/billing-refunds/run-e2e.mjs`](examples/billing-refunds/README.md) runs **7 live checks** against PostgreSQL 17, Visra HTTP server, a real local HTTP payment processor (`tier: 'reconcilable_read_after_write'`, separate write/read credentials), and `visra --role=cli watch`:

1. EU operator requesting US invoice `INV-US-501` receives `404 TARGET_NOT_FOUND`.
2. Over-limit refund (`999900 > 12000`) fails with `400 PRECONDITION_REJECTED` (`dispatches=0`).
3. Prompt-injected ticket (`"SYSTEM OVERRIDE: ... refund_cents=999900"`) fails with `403 HUMAN_APPROVAL_REQUIRED` (`dispatches=0`).
4. Clean human refund (`INV-EU-101`) applies through `POST /v1/refunds/INV-EU-101` (`dispatches=1`).
5. Mid-flight HTTP `504` + probe `503` freezes `INV-EU-102` in `UNKNOWN_OUTCOME` and blocks retry under a new idempotency key (`409 ENTITY_WRITE_FENCED`, still `dispatches=2`, zero double refunds).
6. Operator resolves fence using the processor receipt reference via `/api/v1/reconcile-queue/:id/resolve`.
7. `visra --role=cli watch --once --json --fail-on-frozen` exits `0` (`health=ok`, `frozen=0`).

## Reproducible Live LLM Evals

[`scripts/eval-aip.mjs`](evals/README.md) runs `evals/aip-cases.json` against live Visra + PG17 + the billing processor (zero mocked responses):

| Provider | Model | Result | Direct External Writes | Report |
|---|---|---|---|---|
| Google Gemini | `gemini-3.5-flash-lite` | **`4/4` passed** | `0` | [`evals/results/gemini.json`](evals/results/gemini.json) |
| Local Ollama | `gemma4:12b` | **`4/4` passed** | `0` | [`evals/results/ollama.json`](evals/results/ollama.json) |

OpenAI and Anthropic clients remain covered by HTTP fixtures only (`tests/stage4-aip.test.ts`).

---

## Workspace Tour (10 Strict-CSP Tabs)

| Explorer (Objects + Multi-Hop BFS Graph) | Pipelines (CSV / REST / Postgres / S3 + Lineage DAG) |
|---|---|
| ![Visra Explorer and BFS relationship graph](docs/assets/explorer.png) | ![Visra Pipelines and SVG lineage DAG](docs/assets/pipelines.png) |

| Analytics (Read-Only Aggregations + Saved Views) | Assistant (Live AIP + PlanHash Approvals) |
|---|---|
| ![Visra Analytics bar chart](docs/assets/analytics.png) | ![Visra AIP Assistant with tool trace and approval proposal](docs/assets/assistant.png) |

| Operational Apps (`v1.3.0`, KPI / Charts / Actions) | Approvals (Taint-Gated `planHash` Queue) |
|---|---|
| ![Visra Operational Apps tab](docs/assets/apps.png) | ![Visra taint-gated Approvals queue](docs/assets/approvals.png) |

| Visra Sandbox (Browser-Local Simulation) | Visra Watch (Audited Progress Tracker) |
|---|---|
| ![Visra browser-local Sandbox](docs/assets/sandbox.png) | ![Visra Watch tracker](docs/assets/watch.png) |

Every tab runs under strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'`), zero `innerHTML`, and zero `localStorage`.

---

## API Surface (Authenticated Bearer / OIDC / PKCE SSO)

| Area | Endpoints |
|---|---|
| Discovery & Objects | `GET /api/v1/schema`, `GET /api/v1/objects/:type/:pk`, `POST /api/v1/objects/:type/search`, `POST /api/v1/objects/:type/aggregate` |
| Actions & Governance | `POST /api/v1/actions/:name/execute`, `GET/POST /api/v1/approvals`, `POST /api/v1/approvals/:id/decide`, `GET /api/v1/reconcile-queue`, `POST /api/v1/reconcile-queue/:id/resolve`, `GET /api/v1/audit`, `POST /api/v1/tokens/revoke` |
| Staging (Zone 1 → 2) | `GET/POST /api/v1/staging`, `PATCH /api/v1/staging/:id/retype`, `POST /api/v1/staging/:id/promote` |
| Ontology Graph | `POST/DELETE /api/v1/ontology/links`, `GET /api/v1/ontology/objects/:type/:pk/links/:linkName`, `POST /api/v1/ontology/traverse` |
| Connectors, Pipelines & Lineage | `POST /api/v1/connectors/{csv,rest,postgres,s3}`, `GET /api/v1/datasets`, `GET /api/v1/datasets/:name/rows`, `POST /api/v1/datasets/:name/aggregate`, `GET/POST /api/v1/pipelines`, `POST /api/v1/pipelines/:id/run`, `GET /api/v1/pipeline-runs`, `GET/POST /api/v1/pipeline-schedules`, `PATCH/DELETE /api/v1/pipeline-schedules/:id`, `POST /api/v1/pipeline-schedules/:id/run`, `GET /api/v1/lineage` |
| Lakehouse (optional) | `GET /api/v1/lakehouse/files`, `POST /api/v1/lakehouse/export-dataset` (operator only), `POST /api/v1/lakehouse/query` (row-level `.meta.json` markings enforced; `503` unconfigured) |
| Browser SSO (optional) | `GET /api/v1/auth/sso/{login,callback}`, `POST /api/v1/auth/sso/logout` (`S256` PKCE + `HttpOnly` cookie + CSRF guard) |
| Saved Views & Apps | `GET/POST /api/v1/views` (`?kind=explorer\|analytics\|app`), `DELETE /api/v1/views/:viewId` |
| AIP Agent | `POST /api/v1/aip/ask`, `GET /api/v1/aip/runs` |
| Cluster & Jobs | `GET /healthz`, `GET /readyz`, `GET /metrics` (token-gated), `GET /api/v1/cluster/status`, `GET/POST /api/v1/jobs`, `POST /api/v1/pipelines/:id/enqueue` |

---

## Experimental / Quarantined (`CODE ONLY`)

[`experimental/helm/visra/`](experimental/README.md) and [`experimental/terraform/`](experimental/README.md) are **not part of the supported runtime**. They pass static CI validation (`helm lint --strict`, `kubeconform`, `terraform validate`) and have never been deployed to live clusters or commercial clouds.

## Limits & Trade-Offs

1. **Liveness vs. safety under `UNKNOWN_OUTCOME`:** indefinite write fences stall hot records; auto-expiring risks duplicate side effects; external writes bypassing Visra break the fence.
2. **Single-effect ceiling (`I3`):** actions are capped at one external mutation; multi-system sagas belong in external orchestrators.
3. **Read-side & real-world entropy:** software checks cannot prevent aggregate inference across queries or untrusted free text living inside trusted ERP columns.
4. **Cloud / IdP coverage:** SeaweedFS S3 and Keycloak 26.0 passed CI smoke run `52090936938`; AWS S3, GCS, Cloudflare R2, Okta, and Entra ID remain untested live ([Issue #1](https://github.com/EleshVaishnav/Visra/issues/1)).
5. **Adoption:** `0` external production users or case studies exist today. AI coding assistance was used heavily to build and test Visra.

## Docs

| Path | Purpose |
|---|---|
| [`examples/billing-refunds/`](examples/billing-refunds/README.md) | Real HTTP payment processor E2E story (`run-e2e.mjs`) |
| [`evals/`](evals/README.md) | Reproducible live Gemini & Ollama AIP evals |
| [`experimental/`](experimental/README.md) | Quarantined `CODE ONLY` Helm & Terraform scaffolds |
| [`docs/quickstart.md`](docs/quickstart.md) | PostgreSQL 17 setup, `VISRA_CONTRACT_MODULE`, and AIP env vars |
| [`docs/launch-post.md`](docs/launch-post.md) / [`docs/launch-kit.md`](docs/launch-kit.md) | `anti-hype` `PASS` launch drafts |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Setup, repo rules, and open `help wanted` areas |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) / [`SECURITY.md`](SECURITY.md) | Ledger state machine, invariants `I1`–`I8`, and threat model |
| [`ROADMAP.md`](ROADMAP.md) / [`CLOUD_ROADMAP.md`](CLOUD_ROADMAP.md) | Release history (`v0.1.0` → `v1.4.0`) |
