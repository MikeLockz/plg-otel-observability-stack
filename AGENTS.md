# LockDev Observability Stack (`LXC 900`) Agent Guide

This repository owns the PLG + OpenTelemetry + Umami Compose stack deployed on Proxmox **LXC 900 (`observability`, `192.168.1.40` / `10.10.0.40`)**. For cross-service topology, DNS, Edge Traefik routing, and host firewalls, read the [shared LockDev agent context](https://github.com/MikeLockz/lockdev-docs/blob/trunk/docs/tech/agent-context.md) (local: `~/Development/lockdev-docs/docs/tech/agent-context.md`) and the [Container & Host Security Standard](https://github.com/MikeLockz/lockdev-docs/blob/trunk/docs/tech/container-security-standard.md) (local: `~/Development/lockdev-docs/docs/tech/container-security-standard.md`).

## Required container & host security baseline

Every container, Compose change, or custom `Dockerfile` in this repository must satisfy the LockDev Container & Host Security Standard:

- **Images:** Digest-pin (`@sha256:`), avoid floating `:latest` tags on new services, prefer `-slim`/minimal variants, and verify `0` active CISA KEVs with `trivy image` before deploying.
- **No privileged or unconfined containers:** Never add `privileged: true`, `pid: host`, `seccomp=unconfined`, `apparmor=unconfined`, or `label=disable`. Set `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]` (adding back only minimal required capabilities like `DAC_READ_SEARCH`), memory limits, and bounded `json-file` logging.
- **No direct `docker.sock` mounts:** Never mount `/var/run/docker.sock` directly into `otel-collector` or any other workload. Route Docker API reads exclusively through the read-only `otel-docker-api` (`nginx:alpine`, `user: "101:101"`, `read_only: true`, `cap_drop: [ALL]`, internal `otel-docker-api` network, `GET|HEAD` allowlist in `config/docker-api-proxy/otel.conf`).
- **Host firewall & port exposure:** `LXC 900` enforces a Docker-safe pre-DNAT `nftables` policy (`lockdev-infra/guests/lxc-900-observability/nftables.conf`, `priority -110`) restricting all observability ports (`3005`, `3100`, `3200`, `4040`, `4317`, `4318`, `8889`, `9009`, `9090`) strictly to authorized peers (`VM 115` Edge, `VM 100`, `VM 114`, `VM 110`, Unraid, Home Assistant). The redundant LXC 900 Grafana container (`:3004`) was retired on 2026-12-23 in favor of `https://grafana.lockdev.com` on Edge. Any new published port must be added to `nftables.conf` and verified as blocked from an unprivileged LAN peer (`vm116-t3`).
- **Shared authentication:** User-facing interfaces must authenticate via **Pocket ID OIDC** (`https://id.lockdev.com`) backed by LLDAP or **Tinyauth ForwardAuth** (`tinyauth-admin-auth` on `VM 115` Edge Traefik, as used by `analytics.lockdev.com` → `umami-sso-proxy`). Never expose unauthenticated admin UIs on LAN or Tailscale.
- **Secrets:** Never commit `.env` files, tokens, or credentials to Git. Run `gitleaks detect --no-git --redact=100` before committing. Keep runtime secrets out of the repo (`OpenBao` or SOPS `tmpfs` preferred for new secrets).
- **Custom Dockerfiles:** Always define a non-root `USER` instruction (or an explicit `# security-exception: root-required (...)` comment).

## Git & deployment workflow

- Always work on a feature branch and merge via PR (`main` deploys via GitHub Actions on LXC 900's self-hosted runner).
- Validate with `docker compose config -q` before pushing or deploying.
