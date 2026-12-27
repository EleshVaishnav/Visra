# Visra Distributed Cluster & Multi-Cloud Stack Roadmap

Built **layer by layer** — zero vaporware stubs, every layer verified against live PostgreSQL 17 and/or automated CI checks before starting the next. Single-node mode (`1 Node process + PostgreSQL 17`) stays intact throughout.

| Layer | Release | Scope | Verification Status |
|---|---|---|---|
| **Layer 1 · Horizontal Scale Core** | **`v0.7.0`** | PostgreSQL-backed leader election with monotonic fencing tokens (`visra_leader_leases`), cluster node heartbeat registry (`visra_cluster_nodes`), distributed `FOR UPDATE SKIP LOCKED` job queue with retries/backoff/DLQ (`visra_job_queue`), optional read-replica round-robin routing (`DATABASE_READ_REPLICA_URLS`), `--role=worker` mode, Kubernetes `/healthz` + `/readyz` probes, auth-gated Prometheus `/metrics`, cluster/job HTTP APIs. | **DONE (`v0.7.0` — `TESTED` live PG17)** |
| **Layer 2 · Kubernetes & Observability** | **`v0.8.0`** | **Experimental Helm chart** (`experimental/helm/visra/`, quarantined as `CODE ONLY` — never deployed to a live cluster) + zero-dep W3C `traceparent` + secret-redacting structured JSON access logs (`src/observability/index.ts`). | **Observability `TESTED`; Helm quarantined (`CODE ONLY`)** |
| **Layer 3 · Object Storage & Distributed Data** | **`v1.0.0`** | Native **S3-compatible** object-storage connector (`src/storage/s3.ts`, pure Node `crypto` AWS SigV4) for S3-compatible buckets ingesting CSV, JSON, and NDJSON into `ds_*` Postgres tables (`migrations/007_visra_s3_sources.sql`, `POST /api/v1/connectors/s3`). | **SeaweedFS S3 `TESTED` in CI (`52090936938`); AWS/R2/GCS untested** |
| **Layer 4 · Multi-Cloud Terraform & Enterprise Auth** | **`v1.0.0`** | Zero-dep **OIDC/JWT + RS256 JWKS** verifier (`src/policy/oidc.ts`) + **experimental Terraform** modules (`experimental/terraform/`, quarantined as `CODE ONLY` — never applied to live clouds). | **Keycloak 26 `TESTED` in CI (`52090936938`); Terraform quarantined (`CODE ONLY`)** |

## Local Prerequisites Note
`docker`, `kubectl`, `helm`, `terraform`, `kind`, `aws`, `gcloud`, and `az` are **not** required for Layer 1 (`v0.7.0`), which runs natively on Node 24+ and PostgreSQL 17. Later layers validate manifests/charts/modules in GitHub Actions CI.
