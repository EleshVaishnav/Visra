# Contributing to Visra

Thank you for checking out Visra. Every change follows the same small set of engineering and honesty rules so the codebase stays auditable.

## Quick setup

Prerequisites: **Node 24+** and **PostgreSQL 17**.

```bash
git clone https://github.com/EleshVaishnav/Visra.git
cd Visra
npm install
cp .env.example .env.local   # fill real local Postgres credentials + 32-byte signing key
set -a && source .env.local && set +a
npm run build
node dist/src/main.js --role=cli migrate
VISRA_LIVE_PG_URL="$DATABASE_URL" VISRA_LIVE_PG_RO_URL="$DATABASE_READONLY_URL" npm test
```

## Non-negotiable repo rules

1. **Zero 0-byte stubs, zero `eval`/`Function`/`exec`/`child_process` in `src/`, acyclic module DAG** — enforced by `scripts/check-boundaries.mjs` on every `npm test`.
2. **Fail-closed defaults** — no hardcoded passwords, signing keys, or bypasses.
3. **Separate Postgres roles** — `visra` (read/write) and `visra_ro` (`SELECT`-only; `visra_sso_flows` stays revoked from `visra_ro`).
4. **Strict UI CSP** — zero `innerHTML`, zero `localStorage`, zero inline scripts/styles under `ui/` and `site/`.
5. **Honest verification** — distinguish `TESTED`, `MOCKED`, `CODE ONLY`, and `PLANNED` in docs, PR descriptions, and release notes.

## Good places to contribute

- **Real cloud/IdP verification:** run `scripts/live-cloud-smoke.mjs` against AWS S3, GCS, Cloudflare R2, Okta, or Entra and open an issue with redacted output.
- **Multi-arch container images:** add `linux/arm64` support to `.github/workflows/release-image.yml`.
- **Connectors & examples:** contribute real domain bundles under `examples/` (every `examples/*/bundle.mjs` is validated in `tests/examples.test.ts`).
- **Workspace UX:** improve graph layouts, filter persistence, or operational app widgets in `ui/`.
- **Docs & tutorials:** keep copy plain and fact-checked (no superlatives or unproven claims).

## Pull request checklist

- `npm test` passes (boundary checks, strict `tsc`, unit + live PG17 tests).
- No `.env.local`, credentials, or private keys staged.
- Any new Postgres table referenced by a foreign key is included in test `TRUNCATE` cleanup lists.
- Any new public doc or launch text is plain, accurate, and states its limits.
