# Live PostgreSQL 17 Sandbox Kit (Self-Hosted)

A ready-to-run **PostgreSQL 17 + prebuilt GHCR (`ghcr.io/eleshvaishnav/visra:1.3.0`)** sandbox preloaded with the `examples/supply-chain` domain (`001..009` migrations + EU/US shipments + prompt-injection `customs_note` + `visra_ro` isolation).

> **Hosting note:** No always-on public server is hosted yet (cost/abuse prevention). Until community demand justifies running a hosted instance, use this compose kit locally or on any single VPS/VM, or try the zero-backend browser simulation at https://eleshvaishnav.github.io/Visra/sandbox/.

## Start the live PG17 sandbox

```bash
export POSTGRES_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')"
export POSTGRES_RO_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')"
export VISRA_TOKEN_SIGNING_KEY="$(openssl rand -base64 32)"

docker compose -f infra/sandbox/docker-compose.yml up -d
```

## Mint a scoped EU operator token & open `/ui`

```bash
docker compose -f infra/sandbox/docker-compose.yml exec visra \
  node dist/src/main.js --role=cli mint-token \
  --actor=human:eu-ops --roles=ops,visra_operator \
  --ttl-seconds=3600 --attr=region=EU --attr=classification=RESTRICTED
```

Open `http://127.0.0.1:8080/ui` and paste the printed token.

## Tear down (removes sandbox volume)

```bash
docker compose -f infra/sandbox/docker-compose.yml down -v
```
