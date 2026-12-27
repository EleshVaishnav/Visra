# Experimental Infrastructure (`CODE ONLY`)

The manifests in this directory are **quarantined outside the supported Visra runtime**:

- `experimental/helm/visra/` — Kubernetes Helm chart (`helm lint --strict` and `kubeconform` in CI). **Never deployed to a live EKS, GKE, or AKS cluster.**
- `experimental/terraform/` — AWS, GCP, and Azure Terraform modules (`terraform fmt -check` and `terraform validate` in CI). **Never applied to real cloud accounts.**

They remain here strictly as static-validated starting scaffolds for teams willing to run and adapt them on their own cloud infrastructure. Supported self-hosted quickstarts live in:

- [`infra/sandbox/`](../infra/sandbox/) — 1-command local PostgreSQL 17 + GHCR container sandbox
- [`infra/compose/`](../infra/compose/) — local source-built Docker Compose stack
- `npx create-visra ./my-visra-app` — standalone workspace scaffolder
