# Visra Launch Kit (`v1.3.0`)

Ready-to-post drafts updated for `v1.3.0` (Apache-2.0). Review before posting anywhere. Attach `docs/assets/visra-preview.gif` (or `explorer.png`, `apps.png`, and `assistant.png`) where supported.

---

## 1. Show HN (Hacker News)

**Title:**
`Show HN: Visra – Open-source Foundry-style ontology and action firewall on PostgreSQL 17`

**Body:**
I built Visra (`v1.3.0`, Apache-2.0, TypeScript + PostgreSQL 17) as an open-source Foundry-style ontology and action firewall for AI agents. It starts from the write-safety and visibility layer:

- Journal-first action ledger with `FOR UPDATE` write fences. When an external write times out, Visra records `UNKNOWN_OUTCOME` and freezes the entity until resolved with evidence instead of retrying blindly. [proof: src/ledger/pg-store.ts]
- Separate `visra` and `SELECT`-only `visra_ro` PostgreSQL roles with pre-pagination visibility pushdown so hidden rows return `404` like missing rows. [proof: src/query/index.ts]
- Field-level taint gate for AI agents (BYOK Gemini, OpenAI, Anthropic, or Ollama). Models can query visible data and propose actions into `PENDING` Approvals bound to an exact canonical `planHash`, never write directly. [proof: src/taint/index.ts]
- Optional DuckDB/Parquet lakehouse with `.meta.json` row-level markings (`allowed_directories`, `enable_external_access = false`, `lock_configuration = true`), OIDC browser SSO (`S256` PKCE, `HttpOnly` cookies), scheduled incremental watermark syncs, and a declarative Operational Apps builder (10 strict-CSP UI tabs). [proof: src/lakehouse/index.ts] [proof: src/policy/sso.ts] [proof: src/views/index.ts]
- Runtime has 1 required npm dependency (`pg`) and optional `@duckdb/node-api`. [proof: package.json]

Repo: https://github.com/EleshVaishnav/Visra
Browser simulation (zero setup): https://eleshvaishnav.github.io/Visra/sandbox/
Live tracker: https://eleshvaishnav.github.io/Visra/
Quickstart: `npx create-visra ./my-visra-app` or `docker pull ghcr.io/eleshvaishnav/visra:1.3.0` (`linux/amd64`)

Limits: actions are capped at 1 external mutation (`I3`); Gotham-style surveillance maps and Apollo-style fleet deployment are out of scope; AWS/GCP/Azure, R2, Okta, Entra, OpenAI, Anthropic, and Ollama have not been run live in current CI (SeaweedFS S3 and Keycloak 26.0 passed CI smoke run `52090936938`); zero external production users or case studies exist yet. AI coding assistance was used heavily to write and test Visra.

---

## 2. Reddit (`r/selfhosted` / `r/postgres`)

**Title:**
`I built Visra v1.3.0: open-source Foundry-style ontology + action firewall on Node 24+ and PostgreSQL 17 (Apache-2.0)`

**Body:**
Visra runs in one TypeScript/Node 24+ process on PostgreSQL 17 (`pg` required, `@duckdb/node-api` optional):

- 10-tab strict-CSP workspace UI (`/ui`, zero `innerHTML`, zero `localStorage`): Explorer (BFS graph + Saved Views), Actions, Pipelines (CSV, REST, Postgres, S3 SigV4, scheduled watermark syncs, lineage DAG), Analytics, Apps (declarative KPI/chart/table/action widgets), Assistant, Approvals, Frozen queue, Staging, and Audit log. [proof: ui/index.html]
- Write safety: journal-first ledger, `FOR UPDATE` write fences (12-way parallel race test on live PG17), and separate `visra` / `visra_ro` roles. [proof: src/ledger/pg-store.ts]
- Auth: HMAC Bearer tokens plus RS256 OIDC/JWKS and browser SSO (`S256` PKCE + `HttpOnly; SameSite=Lax` cookie + CSRF guard). [proof: src/policy/sso.ts]
- Self-hosted quickstart: `npx create-visra ./my-visra-app`, `infra/sandbox/docker-compose.yml` (`ghcr.io/eleshvaishnav/visra:1.3.0`), or try the client-side browser sandbox at https://eleshvaishnav.github.io/Visra/sandbox/ [proof: infra/sandbox/docker-compose.yml]

Repo: https://github.com/EleshVaishnav/Visra

Limits: no live AWS/GCP/Azure, R2, Okta, or Entra runs yet (SeaweedFS S3 and Keycloak 26.0 ran in CI); `linux/amd64` container images only; single external mutation per action (`I3`); Gotham and Apollo are out of scope; zero external production users today. AI coding assistance was used heavily to build and test this project.

---

## 3. X / Twitter Thread

1/ I built Visra (`v1.3.0`, Apache-2.0): an open-source Foundry-style ontology and action firewall on Node 24+ and PostgreSQL 17.
https://github.com/EleshVaishnav/Visra
Browser sandbox: https://eleshvaishnav.github.io/Visra/sandbox/

2/ What breaks when AI agents touch real APIs or ERPs:
Flaky writes time out and retry blindly -> duplicate side effects. Untrusted DB text triggers writes. Filtered pagination leaks hidden row existence.

3/ What is implemented and tested locally on PG17 + DuckDB (`59/59` tests):
- Journal-first ledger + `FOR UPDATE` write fences (`UNKNOWN_OUTCOME`). [proof: src/ledger/pg-store.ts]
- Separate `SELECT`-only `visra_ro` role. [proof: src/query/index.ts]
- Field-level taint gate (`planHash` approvals). [proof: src/taint/index.ts]
- Optional DuckDB/Parquet lakehouse with row-level `.meta.json` markings. [proof: src/lakehouse/index.ts]
- OIDC browser SSO (`S256` PKCE), scheduled watermark syncs, and 10-tab strict-CSP `/ui` with Operational Apps. [proof: src/policy/sso.ts] [proof: src/views/index.ts]

4/ Try it:
`npx create-visra ./my-visra-app`
`docker pull ghcr.io/eleshvaishnav/visra:1.3.0`
Tracker: https://eleshvaishnav.github.io/Visra/

5/ Limits: `linux/amd64` images only, no live AWS/GCP/Azure/R2/Okta/Entra tests yet (SeaweedFS + Keycloak 26 ran in CI), single-mutation cap (`I3`), no external users yet. Built heavily with AI coding assistance.
