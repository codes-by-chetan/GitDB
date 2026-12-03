<div align="center">

<img src="./assets/gitdb-logo.png" alt="GitDB Logo" width="150" />

# GitDB

**A self-hosted, GitHub-backed JSON document database server, TypeScript SDK, and Admin control plane.**

Store structured JSON documents directly inside your own GitHub repository—complete with BSON ObjectIds, schema validation, optimistic concurrency, adaptive memory management, and zero external database dependencies.

<p>
  <img src="https://img.shields.io/badge/TypeScript-Strict%20ESM-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-22%2B%20LTS-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Server-Fastify-000000?style=for-the-badge&logo=fastify&logoColor=white" alt="Fastify" />
  <img src="https://img.shields.io/badge/Admin%20UI-React-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React Admin UI" />
</p>
<p>
  <img src="https://img.shields.io/badge/Monorepo-pnpm-F69220?style=for-the-badge&logo=pnpm&logoColor=white" alt="pnpm" />
  <img src="https://img.shields.io/badge/Storage-GitHub%20Repository-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub Storage" />
  <img src="https://img.shields.io/badge/Memory-512%20MB%20Default%20%7C%20Adaptive-0EA5E9?style=for-the-badge" alt="Adaptive Memory" />
  <img src="https://img.shields.io/badge/Deploy-Docker%20%7C%20Native-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker" />
</p>

[Architecture](#architecture) •
[Features](#key-features) •
[Repository Format](#repository-storage-format) •
[Memory Engine](#adaptive-memory-management) •
[REST API & SDK](#rest-api--sdk) •
[Security](#security-model) •
[Deployment](#deployment)

</div>

---

## What Is GitDB?

**GitDB** turns a private GitHub repository into a portable, versioned JSON document store fronted by a central Fastify server, a Mongoose-inspired TypeScript/JavaScript client SDK, and an integrated React administration dashboard.

Instead of provisioning MongoDB, PostgreSQL, or a hosted SaaS backend for configurations, content records, prototypes, and lightweight application state, your application talks to GitDB over HTTP while GitDB handles ObjectId generation, deterministic path sharding, schema enforcement, locking, caching, rate pacing, and GitHub persistence.

### Ideal Workload vs. Non-Goals

| Well Suited For | Out of Scope (v1) |
|---|---|
| Application configurations & feature state | MongoDB wire-protocol compatibility |
| Content-like JSON documents & small apps | Arbitrary `find()` queries, joins, or aggregations |
| Prototypes & internal tools needing full Git history | High-throughput transactional OLTP workloads |
| Deployments requiring zero external DB services | Multi-writer distributed clusters or raw binary blob storage |

---

## Architecture

```text
  ┌─────────────────────┐      ┌───────────────────────────┐
  │  REST Applications  │      │  GitDB TypeScript SDK     │
  │     HTTP / JSON     │      │   Schemas • Models • CRUD │
  └──────────┬──────────┘      └─────────────┬─────────────┘
             └───────────────┬───────────────┘
                             ▼
             ┌───────────────────────────────┐
             │     GitDB Fastify Server      │◄── React Admin Dashboard (/)
             │  Auth • API Keys • /api/v1    │
             └───────────────┬───────────────┘
                             ▼
             ┌───────────────────────────────┐
             │       GitDB Core Engine       │
             │  Per-Doc Locks • Coordinator  │
             │  Buffer LRU • Metadata Index  │
             │  MemoryPlanner • Watchdog     │
             │  GitHub Quota Scheduler       │
             └───────────────┬───────────────┘
                             ▼
                      StorageProvider
                      /             \
           github-api (default)    local-git (opt-in)
          REST Contents / Trees      Git CLI Working Clone
                      \             /
                       GitHub Remote
```

### Architectural Separation

- **Transport (`apps/server`):** Fastify REST API, bootstrap & repository hydration, `launcher.ts` V8 heap supervisor, session/API-key auth, rate limiting, and static hosting for the Admin UI.
- **Control Plane (`apps/admin`):** React SPA covering first-run setup, GitHub connection management, collection & schema editing, API key rotation, memory tuning, sync status, and logs.
- **Core Engine (`packages/core`):** Storage-agnostic document orchestration, per-document async locks, single-repository commit serialization, `Buffer`-backed LRU cache, `BoundedMetadataIndex`, `MemoryPlanner`, and rate-aware `OperationScheduler`.
- **Storage Providers (`packages/provider-github`, `packages/provider-local-git`):** Pluggable persistence over the GitHub REST/Trees API (`github-api`, zero local clone needed) or an opt-in hardened Git CLI working clone (`local-git`).
- **Schema & Client (`packages/schema`, `packages/client`):** Shared BSON ObjectId utilities, SHA-256 sharded path derivation, prototype-pollution guards, ODM `Schema` validation, and thin server-only HTTP SDK.

---

## Key Features

### Zero-Database Cold-Start & Ephemeral Hydration
- Supply `GITDB_GITHUB_PAT` via environment variables or enter it in the authenticated Admin setup wizard at first boot (`awaiting-github-setup` holds `/health/ready` at `503` until ready).
- Select or create a **private** GitHub repository and GitDB automatically hydrates (or initializes) server settings, collection schemas, hashed credentials, and encrypted secrets directly from `.gitdb/` in that repository—allowing stateless containers to recover cleanly across restarts.

### Strict Concurrency & Remote-Confirmed Durability
- **Per-document async locks** serialize mutations to the same `(collection, id)` with bounded timeouts.
- **Single-repository commit coordinator** serializes all branch-mutating commits (both documents and `.gitdb/*` control-plane files) to prevent branch `HEAD` races.
- **Optimistic concurrency:** `ETag` and `If-Match` preconditions are enforced on updates and deletes (`409 Conflict` / `412 Precondition Failed`—never silent last-write-wins overwrites).
- **Remote-confirmed writes:** API responses acknowledge success only after GitHub confirms the commit.

### GitHub API Efficiency & Quota Protection
- **UTF-8 `Buffer` LRU cache:** Stores serialized `Buffer` payloads rather than parsed V8 object trees for exact byte accounting without 3×–5× JS object-graph overhead.
- **Concurrent read deduplication:** Coalesces simultaneous cache misses for the same document path into one upstream fetch.
- **Hierarchical change detection:** Compares commit → tree → blob SHAs via `BoundedMetadataIndex` so external commits invalidate only changed paths.
- **Central `OperationScheduler`:** Tracks `x-ratelimit-*` and `Retry-After` headers, respects secondary content-generation thresholds, prioritizes interactive reads/writes with anti-starvation aging, and returns actionable `429`/`503` errors when budgets or deadlines are exceeded.

---

## Repository Storage Format

Your data lives in your own GitHub repository in plain, inspectable JSON:

```text
my-gitdb-data/
├── .gitdb/
│   ├── config.json              # Format version & sharding layout
│   ├── settings.json            # Server limits, cache, sync & memory profile
│   ├── auth.json                # Hashed admin & scoped API keys (private repo only)
│   ├── secrets.enc.json         # AES-256-GCM encrypted secrets (private repo only)
│   └── schemas/
│       └── users.json           # Server-enforced collection schemas
└── collections/
    └── users/
        └── a4/
            └── 674d9b20a3f92c8b71000001.json
```

### Document Identity & Path Sharding

- **Server-generated IDs:** MongoDB-compatible 12-byte BSON ObjectIds serialized as 24 lowercase hex characters (`/^[0-9a-f]{24}$/`), immutable after creation.
- **Engine-managed fields:** `_id`, `createdAt`, and `updatedAt` (ISO-8601 UTC) are reserved and maintained by the engine.
- **Deterministic hashing:** Document paths are derived using `SHA-256(_id)` prefix buckets (`sha256-prefix-1x2` default for 256 buckets per collection; `sha256-prefix-2x2` optional for 65,536 buckets), preventing timestamp hot-spotting and enabling direct lookups without an ID-to-path index.

---

## Adaptive Memory Management

GitDB is built to run reliably in **512 MB** environments out of the box while scaling intelligently when more RAM is available—inspecting kernel and OS metrics directly inside Node without relying on external Docker configuration files.

| Profile | Behavior | Use Case |
|---|---|---|
| **`constrained`** *(default)* | Enforces a 512 MB ceiling (~128 MB `Buffer` LRU, bounded metadata index, tight concurrency & Git pack caps) | Free-tier containers, micro VMs, predictable footprint |
| **`auto`** | Inspects `process.constrainedMemory()`, Linux cgroup v1/v2 limits, `/proc/meminfo` (`MemAvailable`), and `os.freemem()`/`totalmem()` to plan budgets safely | Dedicated VMs or scaled containers |
| **`capped`** | Enforces an explicit user RAM limit (`GITDB_MEMORY_CAP_MB`, e.g. `800` or `2042` MB) while dynamically shrinking below the cap when sibling services consume host memory | Shared multi-service hosts & strict RAM SLAs |

### Shared-Service & V8 Safeguards
- **Anti-thrashing headroom formula:** Computes `hostShareMb = selfRssMb + max(0, availableHeadroomMb - osAndSiblingReserveMb)` and clamps `effectiveCeilingMb = min(profileCapMb, hardwareCeilingMb, hostShareMb)` with immediate downward shrinkage and 30–60s expansion hysteresis.
- **Aligned V8 Heap (`launcher.ts`):** Spawns the server worker with `--max-old-space-size` matched to the memory ceiling (scaling down live on pressure, and signaling restart/drained respawn when raising hard V8 caps).
- **RSS Pressure Watchdog:** Trims caches and pauses background sync around ~85% of the effective ceiling, and sheds non-essential reads (`503` + `Retry-After`) plus defers heavy Git jobs at ~92% to prevent OOM kills.

---

## Storage Modes

| Capability | `github-api` *(Default)* | `local-git` *(Opt-In Local Clone)* |
|---|---|---|
| Git CLI Required | No | Yes (verified via preflight) |
| Local Disk Footprint | Minimal / Ephemeral-friendly | Full working clone on persistent volume |
| Read Path | `Buffer` LRU → GitHub Contents / Blobs | `Buffer` LRU → Local filesystem / Git objects |
| Write Path | GitHub Contents API (remote-confirmed) | Local commit → safe `git push` (remote-confirmed; never `--force`) |
| Activation | Immediate | Asynchronous job with preflight checks & rollback to `github-api` on failure |

---

## REST API & SDK

### REST Endpoints (`/api/v1`)

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/v1/collections` | List configured/known collections |
| `GET` | `/api/v1/collections/:collection/schema` | Fetch active server schema |
| `POST` | `/api/v1/collections/:collection/documents` | Create document (server-generated ObjectId, returns `201` + `ETag`) |
| `GET` | `/api/v1/collections/:collection/documents/:id` | Fetch document by ObjectId (`200` + `ETag` or `404`) |
| `PATCH` | `/api/v1/collections/:collection/documents/:id` | Partial update with `If-Match` revision precondition |
| `PUT` | `/api/v1/collections/:collection/documents/:id` | Full document replacement with `If-Match` precondition |
| `DELETE` | `/api/v1/collections/:collection/documents/:id` | Delete document with `If-Match` precondition (`204`) |
| `GET` | `/api/v1/collections/:collection/documents?limit=&cursor=` | Bounded paginated collection listing |
| `GET` | `/health/live` · `/health/ready` | Process liveness and hydration/drain readiness probes |

### Client SDK (`@gitdb/client`, provisional workspace package)

The SDK communicates strictly with your central GitDB server using scoped GitDB API keys (never directly with GitHub):

```ts
import { GitDB, Schema } from '@gitdb/client';

const db = new GitDB({
  endpoint: process.env.GITDB_URL!,
  apiKey: process.env.GITDB_API_KEY!,
});

const userSchema = new Schema({
  name: { type: String, required: true },
  email: { type: String, required: true },
  age: Number,
});

const User = db.model('users', userSchema);

const created = await User.create({ name: 'Ada', email: 'ada@example.com' });
const found = await User.findById(created.document._id);

if (found) {
  await User.updateById(
    found.document._id,
    { age: 36 },
    { revision: found.revision }
  );
}
```

---

## Security Model

- **Private Repository Enforcement:** Credential and secret persistence (`.gitdb/auth.json`, `.gitdb/secrets.enc.json`) is blocked on public repositories.
- **Zero Plaintext Secrets in Git:** Raw GitHub PATs, plaintext passwords/API keys, and `GITDB_ENCRYPTION_KEY` are never written to any Git repository, browser `localStorage`, metrics, or logs.
- **Encryption & Hashing:** Admin credentials and scoped application API keys use strong one-way hashes; reversible secrets use **AES-256-GCM** keyed by `GITDB_ENCRYPTION_KEY` supplied outside the repository.
- **Admin Control-Plane Hardening:** Cold-start bootstrap token (`GITDB_BOOTSTRAP_TOKEN`) or hashed admin gate, `HttpOnly; SameSite=Strict` session cookies, `X-CSRF-Token` validation, brute-force rate limiting, and GitHub endpoint SSRF allowlisting.
- **Input & Subprocess Safety:** Strict collection/ObjectId allowlists, recursive `__proto__`/`constructor`/`prototype` prototype-pollution filtering, depth/size limits, and `spawn`/`execFile` (`shell: false`, `GIT_TERMINAL_PROMPT=0`, transient `GIT_ASKPASS`, disabled hooks/symlinks) for Git CLI operations.

---

## Deployment

### Key Environment Variables

| Variable | Required | Description |
|---|---|---|
| `GITDB_ENCRYPTION_KEY` | Yes (for encrypted secrets) | 256-bit key (hex/base64) kept strictly outside Git |
| `GITDB_GITHUB_PAT` | Optional | Fine-grained GitHub PAT; if omitted, prompted in Admin setup |
| `GITDB_GITHUB_REPO` | Optional | Target `owner/repo` for zero-touch boot hydration |
| `GITDB_BOOTSTRAP_TOKEN` | Cold-start | Gates first-run Admin setup if `GITDB_ADMIN_PASSWORD_HASH` is unset |
| `GITDB_MEMORY_MODE` | Optional | `constrained` *(default, 512 MB)* \| `auto` \| `capped` |
| `GITDB_MEMORY_CAP_MB` | When `capped` | Explicit RAM ceiling in MB (e.g., `800`, `2042`) |
| `GITDB_DATA_DIR` | Optional | Local directory (required for `local-git` working clone) |

### Example Docker Compose

```yaml
services:
  gitdb:
    build: .
    init: true
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      NODE_ENV: production
      GITDB_DATA_DIR: /app/data
      GITDB_ENCRYPTION_KEY: ${GITDB_ENCRYPTION_KEY}
      GITDB_MEMORY_MODE: constrained
      # Optional for unattended ephemeral restarts:
      # GITDB_GITHUB_PAT: ${GITDB_GITHUB_PAT}
      # GITDB_GITHUB_REPO: ${GITDB_GITHUB_REPO}
    volumes:
      - gitdb_data:/app/data
    stop_grace_period: 60s

volumes:
  gitdb_data:
```

---

## Monorepo Packages (`pnpm` Workspaces)

- `apps/server` — Fastify REST API, auth, repo hydration, metrics, shutdown drain, and `launcher.ts`
- `apps/admin` — React + Vite Admin SPA served by the server
- `packages/core` — Engine, locks, commit coordinator, `Buffer` LRU, `MemoryPlanner`, and `OperationScheduler`
- `packages/provider-github` — GitHub REST/Trees storage adapter
- `packages/provider-local-git` — Opt-in hardened Git CLI storage adapter
- `packages/schema` — BSON ObjectIds, SHA-256 path derivation, payload guards, and `Schema` validator
- `packages/client` — Thin TypeScript/JavaScript server SDK

> `@gitdb/*` package names are provisional; availability on the npm registry has not yet been claimed.

---

## Contributing & License

Contributions, architectural feedback, and security reviews are welcome. Please avoid committing real tokens, credentials, or personal test repositories.

Open-source licensing terms are pending final selection.
