# create-visra

Zero-dependency CLI scaffolder for a standalone Visra domain workspace.

> **Registry status:** Published to npm as **`create-visra@1.1.0`** (`npx create-visra ./my-visra-app`).

## Quickstart

```bash
npx create-visra ./my-visra-app
```

## Run locally from the Visra repo

```bash
node packages/create-visra/bin/create-visra.mjs ./my-visra-app
```

Or test the packed tarball with `npx`:

```bash
cd packages/create-visra
npm pack
npx --yes ./create-visra-1.1.0.tgz ./my-visra-app
```

## Publish to npm (maintainer)

```bash
cd packages/create-visra
npm login
npm publish --access public
```

Before publishing, verify the tarball with `npm publish --dry-run` (must show zero `bin` warnings).

## What it creates

- `.env.local` (`chmod 600`) with fresh random `VISRA_TOKEN_SIGNING_KEY` and PostgreSQL passwords.
- `bundle.mjs` — Valid fail-closed `VisraDomainBundle`.
- `schema.sql` — Backing table DDL with `SELECT`-only grant to `visra_ro`.
- `docker-compose.yml` — Local PostgreSQL 17 service.
- `lakehouse/` — Directory for optional DuckDB/Parquet analytics (`VISRA_LAKEHOUSE_DIR`).
- `README.md` — Exact next steps.

Refuses to overwrite existing files.
