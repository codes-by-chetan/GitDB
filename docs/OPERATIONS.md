# GitDB Operations, Deployment & Recovery Guide

This guide documents building, deploying, scaling memory profiles, monitoring, and recovering GitDB v1 using standard Node.js LTS or Docker.

---

## 1. Local & Bare-Metal Node.js Execution

Requirements:
- Node.js `>= 22.0.0` (uses native `process.constrainedMemory()` and `AbortSignal.any`)
- `pnpm >= 9.0.0`

```bash
pnpm install --frozen-lockfile
pnpm run build
node apps/server/dist/launcher.js
```

> Use `apps/server/dist/launcher.js` rather than invoking `main.js` directly in production so the supervisor automatically configures V8 `--max-old-space-size` for your memory profile and supports controlled drain-and-respawn if memory caps are expanded.

---

## 2. Container Deployment (Docker & Compose)

Build and run via [Dockerfile](../Dockerfile) and [compose.yml](../docker/compose.yml):

```bash
export GITDB_ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
docker compose -f docker/compose.yml up -d --build
```

Key container behaviors:
- Runs as non-root user `gitdb` with `tini` / `init: true` for clean signal propagation.
- `stop_grace_period: 60s` aligns with GitDB's `45_000 ms` `shutdownGraceMs` deadline so `RepoCommitCoordinator` drains accepted writes on `SIGTERM` before process exit.
- Liveness & readiness probes:
  - `GET /health/live` — returns `200` whenever the HTTP process is alive.
  - `GET /health/ready` — returns `200` only in `ready` state; returns `503` during `awaiting-github-setup`, `degraded`, or `draining`.

---

## 3. Adaptive & Capped Memory Profiles

GitDB defaults to **`constrained` (512 MB)** and self-inspects host and cgroup memory headroom directly inside Node (`process.constrainedMemory()`, cgroup v1/v2 `memory.max` / `memory.current`, Linux `/proc/meminfo` `MemAvailable`, `os.freemem()`, and `os.totalmem()`) without reading external Docker config files.

| Mode | Configuration | Behavior |
|---|---|---|
| `constrained` (Default) | `GITDB_MEMORY_MODE=constrained` | Clamped at `512 MB` (Buffer LRU ~128 MB at 512 MB scale) |
| `auto` | `GITDB_MEMORY_MODE=auto` | Scales dynamically from live OS/cgroup headroom minus reserve |
| `capped` | `GITDB_MEMORY_MODE=capped`, `GITDB_MEMORY_CAP_MB=800` | Locks ceiling at `<= userCapMb` while shrinking immediately if shared-service headroom falls below `userCapMb` |

- **Immediate shrinkage:** Neighbor memory pressure drops `effectiveCeilingMb` on the next watchdog sample (~1.5s) and immediately resizes `DocumentLRU` and `BoundedMetadataIndex`.
- **Cooldown hysteresis:** Upward expansion waits for sustained headroom (~45s cooldown) and flags `restartRequired: true` if `userCapMb` exceeds the worker's boot-time V8 `--max-old-space-size`.
- **Pressure shedding:** At `>=85%` RSS, non-essential cache entries are trimmed; at `>=92%` RSS, non-essential `GET /api/v1/*` reads fail fast with `503 MEMORY_PRESSURE` + `Retry-After` while `/health/live` and `/admin/system/memory` stay responsive.

---

## 4. Durability & Disaster Recovery (Ephemeral Hosts)

### What lives inside your private GitHub repository (`.gitdb/`)
- `.gitdb/config.json` — format version, `sha256-prefix-1x2` / `2x2` layout, `collectionsRoot`
- `.gitdb/settings.json` — memory profile, cache TTL/freshness policy, rate limits, timeouts, query scan/batch caps
- `.gitdb/databases.json` — logical database registry and per-DB `schemaMode` (`flex` | `strict`)
- `.gitdb/security-network.json` — IPv4/IPv6 CIDR IP allowlist, scopes, trusted proxy CIDRs
- `.gitdb/schemas/*.json` & `.gitdb/databases/<db>/schemas/*.json` — server-enforced Schema v2 definitions (constraints, unique/secondary indexes, `ref` relations)
- `.gitdb/auth.json` — salted `scrypt` admin password hash, hashed API keys, database users & custom RBAC roles
- `.gitdb/secrets.enc.json` — AES-256-GCM encrypted server session secrets

### Backup & Recovery Rules
1. **Back up `GITDB_ENCRYPTION_KEY` securely** in your secret manager / deployment env vars. Without `GITDB_ENCRYPTION_KEY`, restarted instances cannot decrypt `.gitdb/secrets.enc.json` (and GitDB intentionally fails rather than overwriting encrypted secrets).
2. **Ephemeral cold-start recovery:** When deployed onto a fresh container without disk (`GITDB_GITHUB_PAT` unset), open the Admin UI, authenticate with the bootstrap token (`GITDB_BOOTSTRAP_TOKEN` or printed once in server startup logs) or admin password, provide a valid PAT, and select your existing private GitHub repository. GitDB automatically re-hydrates schemas, API keys, settings, and admin credentials.
3. **Public repository guard:** Never point GitDB at a public repository — GitDB refuses to initialize or write `.gitdb/auth.json` or `.gitdb/secrets.enc.json` to public repositories (`403 Forbidden`).

---

## 5. Observability

- **Authenticated Admin Metrics:** `GET /admin/metrics` (JSON) or `GET /admin/metrics?format=prometheus` (`text/plain; version=0.0.4`).
- **Optional Metrics Endpoint:** Set `GITDB_ENABLE_METRICS_ENDPOINT=true` to expose Prometheus metrics on `GET /metrics` inside an isolated VPC/monitoring network.
- **Redacted Logs:** Structured logs strip authorization headers, cookies, `X-GitDB-API-Key`, PATs (`github_pat_*`, `ghp_*`), and document payloads automatically.
