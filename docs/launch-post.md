# Visra `v1.4.0` Launch Post (Anti-Hype Checked)

> Draft only. Review before posting anywhere.

## Claim Table

| Claim | Label | Proof |
|---|---|---|
| Journal-first action ledger with `FOR UPDATE` write fences and `UNKNOWN_OUTCOME` handling | `TESTED` | `src/ledger/pg-store.ts`, `examples/billing-refunds/run-e2e.mjs` (7/7 live PG17 + HTTP processor checks) |
| Separate `visra` and `SELECT`-only `visra_ro` PostgreSQL roles with pre-pagination visibility checks | `TESTED` | `src/query/index.ts`, `tests/live-postgres.test.ts` |
| Field-level taint gate blocks high-impact tainted agent writes unless approved with canonical `planHash` | `TESTED` | `src/taint/index.ts`, `examples/billing-refunds/run-e2e.mjs` |
| Live AIP evals pass 4/4 on Google Gemini (`gemini-3.5-flash-lite`) and 4/4 on local Ollama (`gemma4:12b`) with 0 direct external writes and 0 cross-region leaks | `TESTED` | `scripts/eval-aip.mjs`, `evals/results/gemini.json`, `evals/results/ollama.json` |
| OpenAI and Anthropic AIP clients | `MOCKED` | `tests/stage4-aip.test.ts` (HTTP fixtures only) |
| Zero-dependency `create-visra@1.1.0` on npm and cold-start CI job | `TESTED` | `packages/create-visra/bin/create-visra.mjs`, `.github/workflows/ci.yml` (`cold-start` job) |
| Multi-arch GHCR container image `ghcr.io/eleshvaishnav/visra:1.4.0` (`linux/amd64`, `linux/arm64`) | `TESTED` | `.github/workflows/release-image.yml` (`buildx imagetools inspect` verifies both arches) |
| S3 SigV4 connector and RS256 OIDC/JWKS verifier | `TESTED` (SeaweedFS & Keycloak 26 CI) / AWS/R2/Okta/Entra untested | `.github/workflows/live-smoke.yml` (run `52090936938`), `tests/layer3-s3.test.ts`, `tests/layer4-oidc-terraform.test.ts` |
| Experimental Helm chart (`experimental/helm/visra/`) and Terraform modules (`experimental/terraform/`) | `CODE ONLY` (quarantined) | `experimental/README.md`, `tests/layer2-observability.test.ts`, `tests/layer4-oidc-terraform.test.ts` |
| Single required runtime dependency (`pg`), optional `@duckdb/node-api` | `TESTED` | `package.json` |
| Built with AI assistance | Disclosed | Written and iterated with an AI coding agent under repository review and automated tests |

## Draft

I built Visra (`v1.4.0`, Apache-2.0): an open-source ontology and action firewall for AI agents on Node 24+ and PostgreSQL 17, with an optional embedded DuckDB/Parquet lakehouse.

Repo: https://github.com/EleshVaishnav/Visra

### Why I built it

When an AI agent or webhook retries blindly into a billing API or ERP, timeouts produce duplicate side effects and prompt-injected database text triggers writes. Visra enforces write safety and visibility directly inside PostgreSQL 17.

### Closest existing tools

- Open-source ontology platforms include `HelixDB/helix-foundry`, `u485349-coder/OpenFoundry`, and `pkupt/Ontic`. [proof: SECURITY.md]
- Open-source agent firewalls and approval layers include `angshur/agent-ledger`, `pipelab-org/pipelock`, and `agent-wall/agent-wall`. [proof: SECURITY.md]

Visra combines typed ontology objects, SQL pipelines, row-marked DuckDB/Parquet analytics, and a journal-first action ledger in one Node 24+ TypeScript codebase on PostgreSQL 17.

### What is tested live (`TESTED`)

- Real HTTP end-to-end story (`examples/billing-refunds/run-e2e.mjs`): 7/7 checks pass against live PG17 and a local HTTP payment processor — `404` GDPR region isolation, `400` over-limit precondition rejection, `403` prompt-injection taint gate, clean refund apply, mid-flight HTTP `504` + probe `503` moving to `UNKNOWN_OUTCOME` (`409 ENTITY_WRITE_FENCED` blocks retry, zero double refunds), receipt-backed resolve, and `visra watch --once --json --fail-on-frozen`. [proof: examples/billing-refunds/run-e2e.mjs]
- Live LLM evals (`scripts/eval-aip.mjs`): 4/4 passed on Google Gemini (`gemini-3.5-flash-lite`) and 4/4 passed on local Ollama (`gemma4:12b`) with 0 direct external writes, 0 cross-region leaks, and 1 queued `planHash` approval on valid refund requests. [proof: evals/results/gemini.json] [proof: evals/results/ollama.json]
- Separate `visra` (read/write) and `visra_ro` (`SELECT`-only) PostgreSQL roles back pre-pagination visibility pushdown so hidden rows return `404`. [proof: src/query/index.ts]
- Optional DuckDB + Parquet lakehouse (`@duckdb/node-api`) enforces `.meta.json` row-level markings inside `allowed_directories`, `enable_external_access = false`, and `lock_configuration = true`. [proof: src/lakehouse/index.ts]
- OIDC browser SSO (`S256` PKCE, `HttpOnly; SameSite=Lax` cookie, CSRF guard), scheduled incremental watermark syncs, and declarative Operational Apps (`Apps` tab, 10 strict-CSP UI tabs). [proof: src/policy/sso.ts] [proof: src/views/index.ts]
- Zero-dependency `create-visra@1.1.0` on npm (`npx create-visra`) and a `cold-start` CI job verifying fresh install, role bootstrap, `create-visra`, and `billing-refunds/run-e2e.mjs`. [proof: .github/workflows/ci.yml]
- Multi-arch GHCR container image `ghcr.io/eleshvaishnav/visra:1.4.0` (`linux/amd64`, `linux/arm64`). [proof: .github/workflows/release-image.yml]
- Core runtime requires 1 npm dependency (`pg`); `@duckdb/node-api` is optional. [proof: package.json]

### What is mocked or quarantined

- OpenAI and Anthropic AIP clients remain tested with HTTP fixtures only. [proof: tests/stage4-aip.test.ts]
- S3 SigV4 and RS256 OIDC/JWKS passed against SeaweedFS S3 and Keycloak 26.0 in CI run `52090936938`, not yet against live AWS S3, GCS, R2, Okta, or Entra. [proof: .github/workflows/live-smoke.yml]
- Helm and Terraform scaffolds are quarantined under `experimental/` (`CODE ONLY`, static CI lint/validate only, never deployed live). [proof: experimental/README.md]

### AI disclosure

AI coding assistance was used heavily to design, write, refactor, evaluate, and document Visra under automated tests and live PostgreSQL 17 runs. [proof: package.json]

## Limits

- External writes bypassing Visra break the write fence; Visra cannot stop duplicate effects if another service writes directly to the same remote record.
- Actions are capped at 1 external mutation (`I3`); multi-system sagas are out of scope.
- AWS S3, GCS, R2, Okta, Entra, OpenAI, and Anthropic have not been run live (SeaweedFS S3, Keycloak 26.0, Gemini, and Ollama `gemma4:12b` ran live).
- `experimental/helm/` and `experimental/terraform/` are unsupported `CODE ONLY` scaffolds.
- Software guardrails cannot eliminate read-side aggregate inference or untrusted text living inside trusted ERP columns.
- Zero external production users or case studies exist today. The GitHub Pages Sandbox is a client-side simulation; live PG17 runs self-hosted via `infra/sandbox/`.

## What was cut and why

- Quarantined `infra/helm` and `infra/terraform` under `experimental/` so unapplied `CODE ONLY` manifests do not inflate the supported runtime surface. [proof: experimental/README.md]
- Replaced fixture-only LLM claims with reproducible live eval reports for Gemini and Ollama `gemma4:12b`, keeping OpenAI/Anthropic explicitly marked `MOCKED`. [proof: evals/results/ollama.json]
- Removed vendor-clone branding from repo positioning, package metadata, and docs. [proof: package.json]
