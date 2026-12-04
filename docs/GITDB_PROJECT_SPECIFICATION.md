# GitDB — Project Architecture & Implementation Specification

> **Status:** Core Phases 0–4 implemented locally; Pre-V1 Stabilization & MongoDB-Parity Roadmap (`Phases 5–10`, `US-020`–`US-033`) active before public v1 release.  
> **Audience:** AI coding agents, contributors, maintainers.  
> **Last updated:** 2026-12-04  
> **Document purpose:** Provide an actionable blueprint for scaffolding and building the first GitDB release, with explicit boundaries for later releases.

## 0. Instructions for an implementation agent

1. Treat **MUST / MUST NOT** as requirements; **SHOULD** as strong recommendations; **FUTURE** as out of scope until requested.
2. Do not claim features are implemented merely because they appear in this document.
3. Start by scaffolding the monorepo, defining contracts, writing tests, and implementing the smallest working end-to-end CRUD path. Work incrementally.
4. Preserve separation between the storage engine, GitHub provider, HTTP transport, SDK, and administration UI.
5. Never commit secrets, tokens, repository clones, or user data to the GitDB source repository. Never commit plaintext PATs, plaintext passwords, plaintext API keys, or encryption keys to any repository.
6. Do not silently invent OAuth apps, production URLs, published npm packages, credentials, or licensing terms. All `@gitdb/*` package names are **provisional**; check namespace availability before publication. The project name **GitDB** is chosen, but trademark and repository/package name availability are not verified.
7. Prefer Node.js/TypeScript and minimal non-native dependencies. Default to a resource-constrained 512 MB profile, while supporting opt-in adaptive (`auto`) and user-capped (`capped`) memory profiles that inspect live OS/cgroup headroom directly inside Node; measure actual memory use.
8. Implement secure, correct behavior before optimization. No silent overwrite of conflicts; no acknowledgment of a durable write before the configured durability condition is satisfied.
9. Do not introduce embedded/direct-to-GitHub SDK mode in v1.

---

## 1. Vision

**GitDB** is an open-source, self-hosted JSON document database server that uses a repository hosted on GitHub as its primary persistent storage. Developers can communicate with a central GitDB server using a REST API or a Mongoose-inspired TypeScript/JavaScript client SDK. An admin dashboard manages the GitHub connection, database configuration, collections, credentials, storage mode, synchronization, and operational health.

**Primary goals:**
- Users own their GitHub repository and data; no mandatory central GitDB SaaS.
- Simple installation and deployment (including Docker).
- MongoDB-like developer ergonomics with schema definitions and model CRUD.
- Transparent JSON storage, Git history, and portability.
- Low GitHub API consumption through shared caching, metadata tracking, and eventually batching.
- Optional **Local Git Clone mode** for local reads and Git CLI-based fetch/commit/push when the host has Git and adequate persistent disk.
- Correct, observable concurrency and durability behavior.

**Non-goals for initial v1:** MongoDB binary wire-protocol compatibility (`mongod`), distributed multi-writer clustering, embedded direct-to-GitHub browser/client SDK, arbitrary multi-million-row analytical aggregations, joins, full-text search, multi-document cross-repo ACID transactions, sharding/replication across servers, and unrestricted binary uploads. (Note: Bounded Mongo-style queries/updates, logical databases, atomic multi-file commits, unique constraints, relations, lifecycle hooks, RBAC, and IP allowlisting are promoted into Pre-V1 Stabilization Phases 5–10 per Section 26.)

**Target workload:** configurations, prototypes, small applications, content-like JSON documents, and relatively low write volume. GitHub is not a substitute for a high-write transactional database.

## 2. Confirmed architectural decisions

| Area | Decision |
|---|---|
| Language/runtime | TypeScript on Node.js (use a currently supported LTS version; verify during implementation) |
| HTTP server | Fastify |
| Administration UI | React, served by the GitDB server in production |
| Repository backend | GitHub repository owned by deploying user |
| Initial authentication to GitHub | Fine-grained Personal Access Token (PAT) via `GITDB_GITHUB_PAT` env var or first-run/cold-start Admin UI entry before repository selection; GitHub OAuth may be added later |
| Database access | REST API and thin Mongoose-inspired client SDK, both through central server |
| Embedded SDK | **Deferred**; no direct GitHub access from application SDK in v1 |
| Document identifier | MongoDB-compatible BSON ObjectId, stored as 24-character lowercase hex `_id` |
| Default persistence | GitHub REST API (`github-api`, with optional GraphQL reads when justified) |
| Optional persistence | Local Git working clone (`local-git`) managed with Git CLI; activated only after preflight |
| Document layout | One JSON file per document, partitioned into hash-derived directories (`sha256-prefix-1x2` default; `2x2` optional) |
| Concurrency | Single server process as sole intended writer; per-document serialization and repository-level commit coordination |
| v1 write acknowledgment | Remote-confirmed by GitHub (both `github-api` mode and `local-git` mode by default) |
| Caching & metadata | Memory-planner-governed serialized `Buffer` clean-document LRU + `BoundedMetadataIndex` |
| Memory management | 512 MB `constrained` default; opt-in `auto` (self-inspected live headroom) and `capped` (user RAM ceiling, dynamically respecting shared-service headroom) |
| Ephemeral survival | Non-secret configs, schemas, hashed credentials, and `GITDB_ENCRYPTION_KEY`-encrypted secrets stored under `.gitdb/` in the user's **private** GitHub data repo; PAT and master encryption key kept outside the repo |
| Local clone shutdown | Graceful SIGTERM/SIGINT drain and best-effort final push; **not** sole durability mechanism |
| Deployment | Docker image with Git CLI preinstalled; native deployment checks for Git CLI |

## 3. End-to-end topology

```text
             ┌──────────────────┐   ┌──────────────────────┐
             │ REST applications│   │ GitDB Client SDK     │
             │ HTTP / JSON      │   │ models + schemas     │
             └─────────┬────────┘   └──────────┬───────────┘
                       └────────────┬──────────┘
                                    ▼
                         ┌──────────────────────┐
                         │ GitDB Fastify Server │◄── React Admin UI
                         │ Auth / RBAC / Routes │
                         └──────────┬───────────┘
                                    ▼
                         ┌──────────────────────┐
                         │ GitDB Core Engine    │
                         │ documents / locks    │
                         │ cache / metadata     │
                         │ memory planner / rate│
                         │ repository coordinator│
                         └──────────┬───────────┘
                                    ▼
                           StorageProvider
                             /          \
                    github-api mode   local-git mode
                    Contents / Git     filesystem + git CLI
                             \          /
                              GitHub remote
```

**Single active mode per server/repository.** Switching modes is an administrative state transition, never a direct boolean flip. Keep `desiredMode` and `activeMode` separate.

### 3.1 Startup & Repository Hydration Flow

To support ephemeral deployments without an external bootstrap database:

1. **Launcher & Memory Bootstrap:** A lightweight launcher entrypoint reads startup memory configuration (`GITDB_MEMORY_MODE`, `GITDB_MEMORY_CAP_MB`) and spawns the Node server worker with a matched `--max-old-space-size`.
2. **GitHub PAT Resolution:**
   - If `GITDB_GITHUB_PAT` is set in environment variables, the server authenticates with GitHub at boot.
   - If `GITDB_GITHUB_PAT` is absent, the server enters `awaiting-github-setup` (`/health/live` returns `200`, `/health/ready` returns `503` for database routes) and prompts for the PAT on the authenticated Admin setup screen first.
3. **Repository Selection & Config Hydration:**
   - If `GITDB_GITHUB_REPO` (and optional `GITDB_GITHUB_BRANCH`) is also present in env, the server connects automatically on boot. Otherwise, after PAT verification, the Admin UI lets the operator select an existing **private** repository or create a new one.
   - Only **after** PAT verification and repository selection does GitDB load `.gitdb/` state (`config.json`, `settings.json`, `schemas/*.json`, `auth.json`, and `secrets.enc.json`) from that repository—or initialize `.gitdb/` if the repository is fresh—and transition to `ready`.

## 4. Source monorepo structure

```text
gitdb/
├── apps/
│   ├── server/
│   │   ├── src/
│   │   │   ├── launcher.ts           # V8 heap sizing + graceful worker respawn
│   │   │   ├── app.ts                # Fastify instance factory
│   │   │   ├── main.ts               # startup, bootstrap hydration + signal handlers
│   │   │   ├── routes/
│   │   │   │   ├── documents.ts
│   │   │   │   ├── collections.ts
│   │   │   │   ├── admin.ts
│   │   │   │   └── health.ts
│   │   │   ├── auth/                 # admin sessions, API keys, permissions
│   │   │   ├── middleware/
│   │   │   ├── config/               # env bootstrap + repo .gitdb/ state sync
│   │   │   └── lifecycle/
│   │   └── package.json
│   └── admin/
│       ├── src/
│       │   ├── pages/                # setup, overview, connection, storage, collections, sync, logs
│       │   ├── components/
│       │   ├── api/
│       │   └── state/
│       └── package.json
├── packages/
│   ├── core/
│   │   ├── src/
│   │   │   ├── engine.ts
│   │   │   ├── documents/
│   │   │   ├── collections/
│   │   │   ├── concurrency/
│   │   │   ├── cache/
│   │   │   ├── memory/               # headroom probe, MemoryPlanner, RSS watchdog
│   │   │   ├── repository-state/
│   │   │   ├── scheduler/
│   │   │   ├── sync/
│   │   │   ├── storage/
│   │   │   └── errors/
│   │   └── package.json
│   ├── provider-github/             # GitHub REST, Trees, Blobs, Commits; optional GraphQL
│   ├── provider-local-git/          # Git CLI working clone, opt-in
│   ├── schema/                      # shared ODM schema/validation logic
│   └── client/                      # HTTP SDK, models, typed errors
├── examples/
│   ├── node/
│   ├── express/
│   └── nextjs-server/
├── tests/
│   ├── unit/
│   ├── integration/
│   └── fixtures/
├── docs/
├── docker/
├── .github/workflows/
├── .env.example
├── package.json
├── tsconfig.base.json
├── README.md
└── LICENSE                        # only after license is selected
```

Use pnpm workspaces (`pnpm-workspace.yaml`) and consistent TS project references/build scripts. Build the admin app and serve static assets from Fastify in production. Keep source app dependencies explicit.

## 5. GitHub data repository format

The **user's data repository** is separate from the GitDB source repository.

```text
my-gitdb-data/
├── .gitdb/
│   ├── config.json              # repository layout & format version
│   ├── settings.json            # non-secret server/memory/sync settings
│   ├── auth.json                # hashed admin & scoped API key records (private repo only)
│   ├── secrets.enc.json         # AES-256-GCM encrypted secrets via GITDB_ENCRYPTION_KEY (private repo only)
│   └── schemas/
│       └── users.json           # collection schema definitions
└── collections/
    ├── users/
    │   ├── a4/
    │   │   └── 674d9b20a3f92c8b71000001.json
    │   └── ...
    ├── products/
    └── orders/
```

Path prefix `a4` above is illustrative, **not** a computed hash for that sample ID.

### 5.1 Document IDs

- Generate `new ObjectId().toHexString()` using the open-source `bson` package, on the **server**.
- No MongoDB instance is needed to generate an ObjectId.
- An ObjectId is 12 bytes: 4-byte seconds timestamp, 5-byte process-random value, 3-byte counter; serialized as 24 lowercase hex characters.
- Validate IDs as `/^[0-9a-f]{24}$/` for v1; never trust arbitrary path components.
- `_id` is immutable after creation. Reject attempts to modify it.
- Server generates `_id` for ordinary creates. Future imports may support supplied IDs under explicit policy.
- ObjectIds are not authorization secrets; protect every operation independently.

### 5.2 Document representation

```json
{
  "_id": "674d9b20a3f92c8b71000001",
  "name": "Example",
  "email": "example@example.com",
  "createdAt": "2026-12-02T12:00:00.000Z",
  "updatedAt": "2026-12-02T12:00:00.000Z"
}
```

Dates are ISO-8601 UTC strings. Preserve user fields without prototype pollution or unsafe keys. Reserve `_id`, `createdAt`, and `updatedAt` as engine-managed fields in v1. Set configurable document size limits.

### 5.3 Path derivation

```ts
import { createHash } from 'node:crypto';

function documentPath(
  collection: string,
  id: string,
  layout: 'sha256-prefix-1x2' | 'sha256-prefix-2x2' = 'sha256-prefix-1x2'
): string {
  // Validate collection against a strict allowlist such as /^[a-z][a-z0-9_-]{0,63}$/
  // Validate id against /^[0-9a-f]{24}$/
  const hash = createHash('sha256').update(id).digest('hex');
  if (layout === 'sha256-prefix-2x2') {
    return `collections/${collection}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${id}.json`;
  }
  return `collections/${collection}/${hash.slice(0, 2)}/${id}.json`;
}
```

Document IDs uniquely identify documents **within a collection**. Stable hashing allows direct lookup without a separate ID-to-path index. Never partition ObjectIds by their timestamp-leading characters alone; this creates hot directories. `sha256-prefix-1x2` (256 buckets per collection) is the v1 default to avoid excessive directory fan-out during listing while safely handling up to ~200k documents per collection under GitHub's 1,000-file directory limit; `sha256-prefix-2x2` (65,536 buckets) remains supported via `.gitdb/config.json` for much larger collections.

### 5.4 Repository config and state persistence

Example `.gitdb/config.json`:

```json
{
  "formatVersion": 1,
  "idType": "objectid",
  "documentLayout": "sha256-prefix-1x2",
  "collectionsRoot": "collections"
}
```

To let deployments survive ephemeral container restarts without an external database, the **user's private data repository** stores durable server state under `.gitdb/`:

- **`.gitdb/config.json`**: format version, ID type, `documentLayout`, `collectionsRoot`.
- **`.gitdb/settings.json`**: non-secret server settings (memory profile/cap, cache TTL/freshness policy, rate pacing, desired storage mode preference, sync cadence).
- **`.gitdb/schemas/<collection>.json`**: server-enforced collection schemas.
- **`.gitdb/auth.json`**: admin user password hashes (Argon2id/scrypt) and application API key records (key ID, prefix, one-way hash, scopes, revocation/expiry metadata—never plaintext API keys or passwords).
- **`.gitdb/secrets.enc.json`**: reversible server secrets or encrypted credential blobs encrypted at rest using **AES-256-GCM** with `GITDB_ENCRYPTION_KEY`.

**Strict boundary rules:**
1. GitDB MUST verify the selected repository is **private** before writing `.gitdb/auth.json` or `.gitdb/secrets.enc.json`. Refuse credential/secret persistence into public repositories.
2. **Never** commit `GITDB_ENCRYPTION_KEY`, plaintext passwords, plaintext API keys, or raw/plaintext GitHub PATs into the repository (storing `GITDB_ENCRYPTION_KEY` alongside ciphertext nullifies encryption, and raw PATs trigger GitHub secret scanning / auto-revocation plus bootstrap chicken-and-egg failure).
3. High-frequency runtime audit logs and request telemetry MUST NOT create per-request Git commits; stream them to stdout/structured logs (and optionally `GITDB_DATA_DIR` when persistent disk is attached).
4. Version `.gitdb/config.json` and implement migration validation before changing layout.

### 5.5 Collection listing

One-file-per-document is intentionally optimized for ID lookups, not arbitrary full-collection scans. The GitHub Contents API directory listing is limited to 1,000 entries per directory, and recursive Git Trees requests (`GET /git/trees/:sha?recursive=1`) truncate large trees. In `github-api` mode, `list` MUST try the collection subtree via the Trees API first, fall back to bounded cursor-limited subtree traversal only if `truncated === true`, and enforce a per-request API-budget cap. `list` must be bounded, paginated, and explicit about performance; do not pretend to support scalable `find()` without an index/query engine.

## 6. Core contracts

Define a framework-independent provider interface. The following is a **design sketch**, not drop-in final code:

```ts
type Revision = string; // Git blob SHA / provider revision

type StoredDocument = {
  id: string;
  path: string;
  revision: Revision;
  observedCommitSha?: string;
  value: Record<string, unknown>;
};

type WritePrecondition =
  | { kind: 'absent' }                    // create-only
  | { kind: 'revision'; revision: string }; // compare-and-set

type CommitResult = {
  revision: string;
  commitSha?: string;
  treeSha?: string;
};

interface StorageProvider {
  getDocument(path: string): Promise<StoredDocument | null>;
  putDocument(
    path: string,
    value: Record<string, unknown>,
    precondition: WritePrecondition
  ): Promise<CommitResult>;
  deleteDocument(
    path: string,
    expectedRevision: string
  ): Promise<{ commitSha?: string; treeSha?: string }>;
  listPaths(prefix: string, cursor?: string, limit?: number): Promise<{
    paths: string[];
    nextCursor?: string;
  }>;
  getRepositoryHead(): Promise<{ commitSha: string; treeSha: string }>;
  health(): Promise<{ ok: boolean; details?: Record<string, unknown> }>;
}
```

Provider adapters MUST uphold create-only and revision-precondition semantics; never emulate a conditional write with a blind overwrite. Returning `commitSha` and `treeSha` from both `putDocument` and `deleteDocument` (and `observedCommitSha` when known on `getDocument`) keeps `RepositoryState` synchronized without extra `getRepositoryHead()` API calls. If GitHub API limitations make an atomic guarantee unavailable for a given path, serialize within the single server and verify repository state; surface residual external-writer risks in documentation.

The engine owns document validation, ID generation, caching, locks, memory planning, repository coordination (including `.gitdb/*` control-plane writes), and API quota policy. Providers own transport, remote/local Git operations, and revision extraction.

## 7. REST API — initial contract

Base path: `/api/v1`. JSON responses; OpenAPI specification should be generated or maintained alongside code. Exact status conventions should be consistent and tested.

| Method | Route | Behavior |
|---|---|---|
| `GET` | `/collections` | List configured/known collections |
| `GET` | `/collections/:collection/schema` | Return active server schema for collection |
| `POST` | `/collections/:collection/documents` | Create, server-generated ObjectId, return 201 |
| `GET` | `/collections/:collection/documents/:id` | Get by ID, return 200 or 404 |
| `PATCH` | `/collections/:collection/documents/:id` | Partial update with revision precondition |
| `PUT` | `/collections/:collection/documents/:id` | Full replacement except engine-managed fields |
| `DELETE` | `/collections/:collection/documents/:id` | Delete with revision precondition, return 204 |
| `GET` | `/collections/:collection/documents?limit=...&cursor=...` | Bounded list, limited semantics |
| `GET` | `/health/live` | Process liveness |
| `GET` | `/health/ready` | Ready to accept operations (503 during `awaiting-github-setup` or draining) |

Use `ETag` or a documented revision field and `If-Match` for client-level optimistic concurrency. `409 Conflict` can represent repository-write conflicts; `412 Precondition Failed` is appropriate for an `If-Match` mismatch. Distinguish `401`, `403`, `404`, `422`, `429`, and `503` as applicable. Never return internal tokens or GitHub error payloads unfiltered.

For writes, only return success after the selected durability boundary is met. Add an optional idempotency key for safe retry of create requests (persistent idempotency semantics require careful design; can be a later v1.x enhancement).

## 8. Client SDK / ODM

The SDK communicates **only with GitDB's central server**, never directly with GitHub. No GitHub PAT in client applications.

Proposed usage:

```ts
import { GitDB, Schema } from '@gitdb/client';

const db = new GitDB({
  endpoint: process.env.GITDB_URL!,
  apiKey: process.env.GITDB_API_KEY!
});

const userSchema = new Schema({
  name: { type: String, required: true },
  email: { type: String, required: true },
  age: Number
});

const User = db.model('users', userSchema);
const created = await User.create({ name: 'Example', email: 'example@example.com' });
const found = await User.findById(created._id);
await User.updateById(created._id, { age: 25 }, { revision: found?.revision });
await User.deleteById(created._id, { revision: 'latest-known-revision' });
```

This is an illustrative API, not an implemented package. Decide whether revision metadata lives on the returned document or in a wrapper; **avoid collisions with user fields**. Shared schema definitions validate on the server even if the SDK also validates locally. SDK should provide typed errors, timeout support, abort signals, retries for safe reads, and a documented authentication mechanism. Do not promise `find()`, `findOne()`, `updateMany()`, aggregation, or MongoDB/Mongoose compatibility in v1.

SDK credentials belong in trusted backend environments; browser clients should generally call an application backend rather than receive privileged GitDB API keys.

## 9. Repository state tracking, cache, and memory management

### 9.1 Git identity layers & bounded metadata index

- **Commit SHA:** repository snapshot/commit identity.
- **Tree SHA:** directory/tree identity; unchanged trees can be skipped when comparing snapshots.
- **Blob SHA:** exact file-content identity; if unchanged, cached content remains valid relative to the observed snapshot.

Track using a **`BoundedMetadataIndex`** governed by the Memory Planner (Section 9.5) rather than unbounded JS `Map` instances:

```ts
interface RepositoryState {
  branch: string;
  observedCommitSha: string;
  observedTreeSha: string;
  observedAt: number;
  // Byte/entry-bounded LRU caches (compact binary digest encoding preferred over 40-char hex strings)
  treeShas: BoundedMetadataIndex;
  blobShas: BoundedMetadataIndex;
}
```

Never allow `treeShas` or `blobShas` to grow unboundedly across large collections. Keep clean document data in a separate memory-budgeted LRU cache (starting **configuration target** ~128 MB in the default 512 MB `constrained` profile, dynamically scaled by the Memory Planner when configured). Cache key must include repository/branch/collection/path identity. Cache entry stores serialized UTF-8 `Buffer` payload (or compact JSON string), revision, exact byte size, and last-observed timestamp.

### 9.2 Read behavior & heap-accurate caching

1. Validate request and authorization.
2. Check cache and its freshness policy.
3. On miss, deduplicate concurrent in-flight requests for the same path.
4. Read from selected provider, serialize/store under the cache byte budget, return.
5. On known successful write or delete, update or invalidate affected document cache and relevant directory metadata.

**Heap-accurate byte accounting:** Storing parsed JS objects (`Record<string, unknown>`) in V8 while metering by `JSON.stringify().length` undercounts real heap consumption by ~3×–5×. Store serialized UTF-8 `Buffer`s in the primary clean-document LRU cache and parse on hit (optionally maintaining a tiny parsed hot-cache strictly capped at ≤5–10% of the cache budget, or multiplying parsed estimates by a calibrated V8 overhead factor). Using `Buffer` storage gives exact `byteLength` accounting and keeps large document payloads out of V8's old-space JS object graph.

A cached document is **not guaranteed current relative to external GitHub edits**. Define freshness policy: bounded TTL, manual refresh, or explicit remote HEAD verification. A single-server exclusive-writer policy reduces but does not eliminate external changes.

### 9.3 Efficient multi-file reads

- Git Trees REST API returns file metadata/SHAs, **not JSON contents**.
- Git Blobs REST API reads one blob per request.
- GitHub GraphQL aliases can fetch multiple **known** paths in one GraphQL request, subject to cost and response constraints; optional optimization, not required for v1.
- Local Git Clone mode (`local-git`) reads files locally and can inspect trees without per-file GitHub API requests.
- Recursive tree listings can be truncated; use subtree traversal and robust pagination/limits.

### 9.4 Change detection

Check remote branch HEAD periodically or on demand; if commit SHA is unchanged, skip diff work. If changed, compare tree SHAs hierarchically and blob SHAs for affected paths, invalidating only changed cached files. Avoid downloading all document bodies on every check. A changed HEAD alone does not imply all files changed.

### 9.5 Adaptive memory management & budget planner

GitDB defaults to a **512 MB resource-constrained profile** so small VMs and containers run safely with zero configuration, while allowing operators to opt into self-inspected scaling or an explicit RAM cap. The Node process MUST determine system headroom directly from OS/kernel primitives without depending on external Docker configuration files.

#### Profiles
1. **`constrained` (default):** Enforces a 512 MB effective ceiling regardless of host size (~128 MB document LRU cache, tight `BoundedMetadataIndex` cap, conservative concurrency/payload limits, bounded Git pack settings).
2. **`auto`:** Inspects live runtime memory headroom inside Node and automatically plans partitions up to safe available RAM, scaling gracefully on dedicated or shared machines.
3. **`capped`:** Enforces an explicit user-defined RAM ceiling `userCapMb` (e.g., `800` or `2042` MB, above a safe minimum floor such as `256`–`384` MB). GitDB MUST NOT exceed `userCapMb`, **and** when deployed as a shared service alongside other workloads, MUST still dynamically scale its effective working ceiling *below* `userCapMb` whenever actual available system headroom is tighter.

#### Self-contained headroom detection (no Docker config dependency)
- **Container/OS hard ceiling (`hardwareCeilingMb`):** Compute `min(process.constrainedMemory() ?? Infinity, cgroupLimitMb ?? Infinity, os.totalmem())`, checking Linux cgroup v2 (`/sys/fs/cgroup/memory.max`, `memory.current`) and cgroup v1 (`/sys/fs/cgroup/memory/memory.limit_in_bytes`, `memory.usage_in_bytes`) when present.
- **Live available headroom (`availableHeadroomMb`):** Use cgroup remaining allowance (`limit - current`) if cgroup-constrained, otherwise read `MemAvailable` from `/proc/meminfo` on Linux (falling back to `os.freemem()` on non-Linux OSes).
- **Anti-thrashing shared-service formula:** Avoid a self-shrinking feedback loop by adding GitDB's own resident footprint before reserving safety margin for the OS and neighboring processes:

```text
hostShareMb        = selfRssMb + max(0, availableHeadroomMb - osAndSiblingReserveMb)
effectiveCeilingMb = min(profileCapMb, hardwareCeilingMb, hostShareMb)
```

Shrink budgets immediately when headroom drops or RSS pressure rises; expand gradually only after headroom remains comfortably above target for a cooldown window (e.g., 30–60s hysteresis).

#### Partitioned budget allocation
The `MemoryPlanner` divides `effectiveCeilingMb` (targeting ~80–85% working allocation to preserve GC headroom since V8 returns RSS lazily) across:
- **Node / V8 / Fastify baseline reserve** (e.g., ~120–160 MB floor).
- **Child `git` CLI subprocess reserve** when `local-git` mode is active, passing conservative Git limits (`-c pack.windowMemory=...`, `-c pack.packSizeLimit=...`, `-c core.deltaBaseCacheLimit=...`) under constrained ceilings.
- **In-flight request & commit-coordinator buffers** (`maxPayloadBytes`, `maxConcurrentReads`, queue bounds).
- **Clean-document LRU cache** (scales up from ~128 MB in 512 MB mode to e.g. 40–55% of remaining headroom at larger caps).
- **`BoundedMetadataIndex`** (explicit byte/entry cap proportional to effective ceiling).

#### V8 heap enforcement & RSS watchdog
- **Launcher `--max-old-space-size` alignment:** Because V8 fixes its hard heap limit at process boot and will allocate beyond soft JS caches under burst load, `launcher.ts` reads startup/persisted memory settings before spawning the server worker with `--max-old-space-size` sized safely inside `min(userCapMb, hardwareCeilingMb)`.
  - Shrinking internal budgets below `userCapMb` (under shared-service contention) happens **live without restart**.
  - Raising `userCapMb` in the Admin UI beyond the worker's current `--max-old-space-size` either triggers a graceful drained self-restart (Section 14) or clearly surfaces `restartRequired: true` until restarted.
- **RSS Pressure Watchdog:** Periodically inspects `process.memoryUsage()` (`rss`, `heapUsed`, `external`, `arrayBuffers`), `v8.getHeapStatistics()`, and live headroom. Above soft pressure (~85% of `effectiveCeilingMb`), it aggressively trims LRU/metadata caches and pauses non-essential background sync; above critical pressure (~92%), it sheds non-essential reads with `503` + `Retry-After` and defers heavy `git` jobs to avoid OOM kills.

## 10. GitHub API provider

Use Octokit or typed HTTP calls for GitHub REST APIs. Contents API is sufficient for v1 individual-file CRUD; updates/deletes require the correct file SHA. Git Trees/Commits/Refs APIs support future batch commits. Verify actual GitHub API response semantics and endpoint constraints in tests against a dedicated disposable test repository.

### 10.1 API budget and scheduler

GitHub authenticated primary limits are commonly **5,000 requests/hour** for a user identity, but vary by token/installation/account; do not hardcode as universal. Secondary rate limits also exist, including limits on content-generating requests, concurrency, and request points. The commonly documented **500 content-generating requests/hour** is a general secondary threshold, **not** a guaranteed safe allowance or an independent pool. Always consult current GitHub documentation and response headers.

Central `OperationScheduler` MUST:
- Track `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-reset`, `Retry-After`.
- Enforce conservative bounded concurrency and configurable read/write pacing.
- Prioritize interactive reads and durable writes over background maintenance without starving any queue.
- Deduplicate concurrent reads; avoid redundant metadata fetches.
- Respect secondary-limit responses; exponential backoff with jitter when appropriate.
- Return actionable `429`/`503` errors when request deadlines or budgets are exceeded; never hang indefinitely.
- Expose request counts, remaining quota, retries, failures, and estimated queue depth.
- Avoid token rotation or multiple accounts for the purpose of bypassing GitHub rate limits.

### 10.2 Batch writes (future v2)

Use Git Trees + Commits + Refs to group changes into a commit, checking remote HEAD before updating the ref. Batching reduces requests/round trips but does **not** bypass secondary content-generation restrictions. Implement explicit conflict/rebase policy. Do not assume a multi-file Git commit provides full database transaction isolation.

## 11. Concurrency and consistency

**v1 deployment constraint:** one active GitDB server process and one intended writer per repository/branch. Do not run multiple replicas pointing at the same repository without distributed coordination.

- Per-document async locks serialize updates to the same document within the process.
- A repository-level commit coordinator serializes branch-mutating operations, including writes to different documents where branch HEAD coordination matters.
- The engine checks client revision preconditions and provider revision preconditions.
- A stale revision MUST produce a conflict/precondition error, never an implicit last-write-wins overwrite.
- Externally authored GitHub commits can still race with GitDB; detect changed HEAD/SHAs and fail/reconcile conservatively.
- Writes are sequentially coordinated **within this server**, not globally linearizable across arbitrary GitHub writers.
- `local-git` mode must never push with `--force` to resolve conflicts.
- Use bounded lock wait timeouts and release locks on errors.

### 11.1 Crash/retry behavior

A client timeout does not prove a write failed: GitHub may have committed it. Provide reconciliation and (eventually) idempotency keys. Do not blindly retry a non-idempotent create after an unknown outcome. Log commit IDs and operation IDs without leaking secrets.

## 12. Storage mode A: GitHub API (default)

- No Git CLI required.
- No full local repository copy.
- All durable writes are GitHub-confirmed before API success.
- Reads use shared LRU, state tracker, and GitHub API on cache miss.
- Suitable for ephemeral hosting, subject to GitHub limits (with durable config/schemas/hashed credentials hydrated from `.gitdb/` in the selected private repository).
- Admin may switch to `local-git` mode only after successful preflight and controlled activation.

## 13. Storage mode B: Local Git Clone (`local-git`, opt-in)

**Terminology:** This is a working clone, **not** a bare `git clone --mirror` repository. Git CLI is invoked from the server process; the feature is disabled by default.

### 13.1 Prerequisites

- `git --version` executable and functional (via `spawn`/`execFile`, no shell interpolation).
- Valid GitHub PAT with repository permissions.
- Configured branch accessible and fetchable.
- Writable data directory and sufficient free disk space, with headroom for Git objects/history, packing, temporary fetch/clone, and new commits.
- Sufficient memory headroom verified by the Memory Planner (Section 9.5) to accommodate child `git` processes.
- A **persistent volume strongly recommended**. On ephemeral disks, default to remote-confirmed writes and warn that unpushed local commits can be lost.
- One active writer and no unresolved sync conflicts.

### 13.2 Activation state machine

```text
api-ready → checking → cloning → validating → draining-writes
          → reconciling-HEAD → activating → local-git-ready
                                  ↘ failure → api-ready (rollback)
```

Preflight and activation are separate admin actions. Clone to a safe temporary directory; validate origin/branch/format; only then atomically switch active provider after draining writes. Persist `desiredMode` and `activeMode` separately. On failure, leave `github-api` mode operational and safely clean temporary resources. Activation should be a job with progress/status, not a single long synchronous HTTP response.

### 13.3 Local Git Clone read/write flow

**Read:** local filesystem/Git objects → document cache → return, with clearly documented remote freshness based on last fetch.

**Default write (remote-confirmed):** validate → acquire locks → write local JSON → local commit → safe push to GitHub → confirm remote state → respond success. Failed/uncertain push must not return success. The local clone may retain an unpushed commit for recovery; prevent subsequent operations from diverging uncontrollably.

**Future opt-in local-confirmed mode:** respond after local durable commit; push in background. This explicitly permits acknowledged data loss on ephemeral disks. Require an operator warning and preferably durable persistent storage/journaling; not required for v1.

### 13.4 Synchronization

- Fetch remote changes on a configurable interval or on-demand.
- Use `git fetch` and explicit reconciliation rather than blind `git pull` with auto-merge.
- Push via one repository sync coordinator; never overlap periodic and shutdown pushes.
- On non-fast-forward, stop and surface conflict; do not force push or silently overwrite.
- Track `lastSuccessfulFetchAt`, `lastSuccessfulPushAt`, `remoteHeadSha`, `localHeadSha`, `pendingCommits`, `syncState`, and `lastError`.
- The local clone can use more disk than the checkout size; recheck free space periodically.
- If no persistent storage is available, `local-git` mode may still be enabled after warnings and preflight, but remote-confirmed mode is mandatory in that deployment profile.

### 13.5 Safe Git CLI execution

Use `spawn`/`execFile` with argument arrays, `shell: false`, timeouts, bounded output buffers, validated working directories, and sanitized logs. Never include PATs in command-line arguments or remote URLs that might appear in process listings/logs. Prefer credential helpers/askpass mechanisms or short-lived secure credential injection, with careful cleanup. Disable interactive prompts (`GIT_TERMINAL_PROMPT=0`). Restrict path traversal, symlinks, untrusted Git config/hooks, and arbitrary admin-supplied paths.

## 14. Graceful shutdown and durability

**Signals:** handle SIGTERM and SIGINT once. SIGKILL, process crashes, abrupt power loss, and host-level storage deletion may not invoke handlers.

Sequence:
1. Set `draining=true`; readiness endpoint becomes unavailable.
2. Stop accepting new database writes; stop periodic fetch/push tasks.
3. Finish or fail already accepted operations within a bounded deadline.
4. Finish local commits; in `local-git` mode attempt final push/reconciliation.
5. Close Fastify, flush safe logs, close handles, exit with appropriate status.

A shutdown handler is **best effort only**. Hosting platforms impose termination deadlines; `process.exit()` must not prematurely terminate pending operations. Record incomplete sync state where durable storage exists. For ephemeral storage, **remote-confirmed writes** are the only acceptable default durability guarantee. Periodic sync and shutdown sync are supplemental protections, not substitutes for remote acknowledgment.

Test SIGTERM while requests are active, during Git push, during GitHub throttling, and after failed push. Ensure the server doesn't claim a successful shutdown if required sync is incomplete.

## 15. Admin panel

The React admin panel is the operator's control plane. **All admin operations must be authenticated and authorized.** No public setup wizard after initialization without an explicit secure recovery flow.

### 15.1 Screens

1. **First-run / Cold-start setup:** authenticate admin/bootstrap session (`GITDB_BOOTSTRAP_TOKEN`, `GITDB_ADMIN_PASSWORD_HASH`, or hydrated `.gitdb/auth.json`); enter GitHub PAT (automatically skipped if `GITDB_GITHUB_PAT` is provided via env); select or create a **private** repository and branch (automatically skipped if `GITDB_GITHUB_REPO` is provided via env); **hydrate** `.gitdb/` configs, settings, schemas, and encrypted/hashed credentials if the repo is already initialized, or initialize `.gitdb/` if fresh.
2. **Overview:** server status, active mode (`github-api` vs `local-git`), repository, API quota, cache hit rate, memory profile/ceiling, pending writes, sync health.
3. **GitHub Connection:** enter/replace PAT, list/select target private repository & branch, verify account/repository/branch permissions, mask stored token.
4. **Storage Engine:** `github-api` vs `local-git` (Local Git Clone), capability checks, activation/deactivation progress, disk & memory requirements.
5. **Collections:** browse/create collections; edit and persist collection schemas in `.gitdb/schemas/<collection>.json`; inspect/edit/delete documents with revision conflict handling.
6. **API Access:** create, scope, rotate, revoke GitDB application API keys (persisted as one-way hashes in `.gitdb/auth.json`); show secret once.
7. **Cache & Performance:** memory profile (`constrained` 512 MB default / `auto` / `capped`), configured `userCapMb`, detected OS/cgroup ceiling, live available headroom, effective shared-service ceiling, partition breakdown, cache hit rate, evictions, request latency.
8. **Sync Manager:** last fetch/push, pending commits, remote/local SHA, conflicts, manual safe sync.
9. **Logs & Monitoring:** errors, auth events, failed Git operations, throttling, memory pressure events, audit stream.
10. **Server Settings:** memory profile/RAM cap controls (with `restartRequired` status or graceful worker respawn notice), limits, timeouts, sync cadence, shutdown behavior, health checks.

### 15.2 Admin endpoints (proposed)

```http
POST /admin/setup
GET  /admin/github/repositories
POST /admin/github/verify
PUT  /admin/github/connection
GET  /admin/storage/status
POST /admin/storage/local-git/preflight
POST /admin/storage/local-git/activate
POST /admin/storage/local-git/deactivate
GET  /admin/storage/jobs/:jobId
POST /admin/collections
PUT  /admin/collections/:collection/schema
GET  /admin/system/memory
PUT  /admin/settings/memory
GET  /admin/sync/status
POST /admin/sync/push
POST /admin/sync/fetch
GET  /admin/metrics
GET  /admin/logs
```

Protect against CSRF for cookie-authenticated routes, brute force, and SSRF; validate repo identity and restrict clone URLs to allowed GitHub endpoints. Never expose raw PATs or execute arbitrary Git commands from the UI.

### 15.3 Preflight contract

Preflight should return machine-readable checks such as:

```json
{
  "eligible": false,
  "checks": {
    "gitCli": { "ok": true, "version": "git version x.y.z" },
    "repositoryAccess": { "ok": true },
    "diskWritable": { "ok": true },
    "diskCapacity": { "ok": false, "reason": "insufficient headroom" },
    "memoryHeadroom": { "ok": true },
    "branchState": { "ok": true },
    "activeWrites": { "ok": true }
  }
}
```

This is an **example response**, not a live result. Backend must recheck critical prerequisites during activation to avoid time-of-check/time-of-use issues.

## 16. Security requirements

- Prefer fine-grained PAT restricted to a specific repo with Contents read/write permissions; validate actual needed permissions.
- Accept PAT from `GITDB_GITHUB_PAT` env var or authenticated Admin UI entry. If local persistent storage (`GITDB_DATA_DIR`) exists, store PAT encrypted at rest with `GITDB_ENCRYPTION_KEY`; on ephemeral disks without `GITDB_GITHUB_PAT`, hold PAT in process memory only. **Never** commit raw/plaintext PATs or `GITDB_ENCRYPTION_KEY` to any Git repository, browser localStorage, logs, or API responses.
- Enforce **private repository** verification before writing `.gitdb/auth.json` or `.gitdb/secrets.enc.json` into the user's data repository; never write credentials or encrypted secrets to a public repository.
- Gate first-run/cold-start Admin setup with `GITDB_ADMIN_PASSWORD_HASH` or a single-use `GITDB_BOOTSTRAP_TOKEN` (printed to stdout only when unconfigured) so an unconfigured instance cannot be hijacked before the owner logs in. Once an existing repo's `.gitdb/auth.json` is hydrated, authenticate subsequent admin logins against those hashed credentials (or env override).
- Encrypt reversible server secrets in `.gitdb/secrets.enc.json` using AES-256-GCM keyed by `GITDB_ENCRYPTION_KEY` (provided via server env/secret manager and kept strictly outside the repo).
- Application API keys are **GitDB credentials**, not GitHub PATs; store only strong one-way hashes + metadata in `.gitdb/auth.json`, support rotation/revocation/scopes.
- TLS required for remote access; configure proxy headers carefully.
- Enforce authorization per collection/document/operation; private repo ownership alone is not authorization for app clients.
- Validate collection names, IDs, paths, JSON payload size, nested depth, and disallow dangerous object keys (`__proto__`, etc.).
- Use rate limiting on GitDB's public endpoints in addition to GitHub quota management.
- Stream audit events for PAT changes, mode transitions, API keys, admin sessions, memory changes, and manual sync actions to structured logs (avoid per-event Git commits).
- Avoid exposing private repo metadata or file contents in error responses.
- Prevent Git CLI command injection, directory traversal, and credential leakage.
- Restrict admin UI exposure; encourage network controls and HTTPS reverse proxy.
- Define a documented backup/recovery story for `GITDB_ENCRYPTION_KEY` (and `GITDB_GITHUB_PAT` if automated cold-start is desired), separate from Git-backed `.gitdb/` state and document data.

## 17. Deployment

### 17.1 Docker

Provide a production multi-stage Dockerfile that builds TypeScript/server/admin and runs as a non-root user. **Install Git CLI and CA certificates in the runtime image**, even though `local-git` mode remains disabled until activated. Use a minimal supported Node.js LTS base image. Provide a health check, proper signal forwarding (exec form CMD / init), and an optional persistent data volume (required only for `local-git` mode or persistent host PAT caching; `github-api` mode can hydrate configs, schemas, and `.gitdb/` auth state from the selected GitHub repo).

Illustrative Compose configuration:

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
      # Optional for zero-touch ephemeral cold starts (otherwise prompted in Admin UI):
      GITDB_GITHUB_PAT: ${GITDB_GITHUB_PAT:-}
      GITDB_GITHUB_REPO: ${GITDB_GITHUB_REPO:-}
      # Memory management (defaults to constrained 512 MB):
      GITDB_MEMORY_MODE: constrained   # constrained | auto | capped
      # GITDB_MEMORY_CAP_MB: 800       # used when GITDB_MEMORY_MODE=capped
    volumes:
      - gitdb_data:/app/data
    stop_grace_period: 60s
volumes:
  gitdb_data:
```

Do not ship default credentials or commit `.env` values. Provide `.env.example` without secrets. Docker image containing Git is not proof of sufficient disk space; activation still runs preflight. Note that GitDB does **not** rely on reading Docker Compose config to determine memory limits—the Node process inspects kernel cgroup and OS headroom directly (Section 9.5).

### 17.2 Native Node.js

Document clone/install/build/start commands after actual scripts are implemented. Git CLI is **optional** in `github-api` mode; `local-git` preflight verifies it is installed and executable. Use `launcher.ts` (or equivalent entrypoint) so V8 `--max-old-space-size` aligns with the configured memory profile.

### 17.3 Resource target

Default to the **`constrained` 512 MB** profile (~128 MB clean-document cache, bounded metadata index, bounded concurrency) on ~2-vCPU instances for small workloads. When deployed on larger VMs or shared hosts, operators can switch via env or Admin UI to **`auto`** (self-inspecting live OS/cgroup headroom) or **`capped`** (locking an explicit RAM ceiling such as `800` or `2042` MB while still yielding dynamically to shared-service memory pressure), as specified in Section 9.5. Benchmark actual Node RSS, V8 heap, `Buffer` cache usage, child Git processes, and request peaks rather than assuming theoretical throughput. A 512 MB host is not guaranteed to handle arbitrary clone sizes.

## 18. Binary file storage

Do **not** treat arbitrary images/PDFs/videos as regular JSON documents. For v1, only JSON document CRUD is required. Future `db.storage` abstraction may support local persistent disk, S3-compatible object stores, Cloudflare R2, or small immutable GitHub-hosted assets. JSON documents store file references, not base64 binaries. Avoid repository bloat and GitHub file-size/API constraints.

## 19. Observability

Minimum metrics:
- `gitdb_requests_total` by route/status; latency percentiles.
- `github_requests_total`, `github_rate_remaining`, `github_secondary_throttles_total`, retries.
- `cache_hits_total`, misses, evictions, memory bytes (`Buffer` cache + `BoundedMetadataIndex` bytes).
- `process_rss_bytes`, `v8_heap_used_bytes`, `v8_heap_limit_bytes`, `memory_effective_cap_bytes`, `system_available_headroom_bytes`, `memory_pressure_evictions_total`.
- `repository_observed_commit_sha`, last refresh time.
- `writes_in_flight`, `write_conflicts_total`, coordinator queue length.
- `local-git` only: local/remote HEAD, pending commits, last successful fetch/push, sync errors, disk free space.
- `server_draining`, shutdown duration, final-sync success/failure.

Never put tokens, full private document payloads, or user secrets into metrics/logs.

## 20. Error and failure handling

| Failure | Required response |
|---|---|
| GitHub token missing on ephemeral boot | Enter `awaiting-github-setup`; return 503 on DB routes until PAT entered and repo hydrated |
| GitHub token invalid/revoked | Mark connection degraded; 503 for dependent operations; admin remediation |
| Public repo selected for credentials/secrets | Block writing `.gitdb/auth.json` or `.gitdb/secrets.enc.json`; require private repository |
| Missing/mismatched `GITDB_ENCRYPTION_KEY` | Fail decryption of `.gitdb/secrets.enc.json` clearly without corrupting repo state; prompt remediation |
| Memory pressure above critical threshold | Evict LRU/metadata caches, pause background sync, shed non-essential reads with 503 + `Retry-After` |
| GitHub rate limit | Honor headers/backoff; bounded queue; actionable 429/503 |
| SHA/revision mismatch | 409 or 412; no silent overwrite |
| Unknown write result after timeout | Reconcile state; no blind duplicate create |
| `local-git` Git CLI missing | Preflight failure; do not activate |
| Insufficient disk or memory headroom | Preflight failure or `local-git` degraded/read-only; protect data |
| Non-fast-forward push | Stop; surface conflict; never force push |
| Clone failure | Keep `github-api` mode active; clean temp state safely |
| SIGTERM during push | Drain with deadline; report incomplete if not confirmed |
| Process crash on ephemeral disk | Only previously remote-confirmed writes are guaranteed |
| Unexpected external commit | Refresh/reconcile; invalidate affected cache; fail conflicting writes |

## 21. Testing strategy

**Unit tests:** ObjectId generation/validation, path hashing (`1x2` and `2x2`), collection validation, schema enforcement, `Buffer`-backed cache eviction and byte accounting, `BoundedMetadataIndex` limits, `MemoryPlanner` (`constrained`/`auto`/`capped` + anti-thrashing hysteresis + shared-service headroom clamping), in-flight read deduplication, lock behavior, rate budget logic, state tracker comparisons, error mapping.

**Integration tests:** Mocked GitHub provider CRUD and SHA conflicts; `deleteDocument`/`putDocument` `commitSha` propagation; Fastify API + SDK; cold-start PAT env vs Admin UI prompt -> repo selection -> `.gitdb/` hydration; private-repo enforcement for `auth.json`/`secrets.enc.json`; `GITDB_ENCRYPTION_KEY` AES-256-GCM round-trip; `launcher.ts` `--max-old-space-size` worker respawn; admin authentication and PAT redaction; provider switching state machine; Git CLI subprocess wrapper with local test repos; sync conflict and rollback.

**E2E tests:** Disposable private GitHub test repository (explicit opt-in with credentials); `github-api` CRUD, ephemeral restart recovery from `.gitdb/`, remote HEAD changes, `local-git` clone/commit/push, switch back to `github-api`, graceful SIGTERM while write active, throttling simulation. Avoid expensive tests on real user repositories.

**Security tests:** auth bypass, bootstrap takeover prevention, CSRF, public-repo secret rejection, malicious collection/path, token/encryption-key leakage in logs or `.gitdb/`, prototype pollution, oversized JSON, command injection, SSRF via clone configuration.

**Performance tests:** 512 MB default envelope + `800`/`2042` MB `capped` and `auto` profiles under simulated shared-service memory pressure, RSS watchdog shedding, cache hit/miss workloads, 1k–10k document metadata traversal, many simultaneous reads, write contention, GitHub quota budget. Document measured results rather than promising throughput.

## 22. Milestones / build order

### Phase 0 — Scaffold
- [ ] Initialize TypeScript workspaces, formatting/linting, test runner, CI.
- [ ] Create `apps/server` (including `launcher.ts`), `apps/admin`, `packages/core`, `provider-github`, `provider-local-git`, `schema`, `client`.
- [ ] Add `.env.example`, README, contribution guide, explicit license decision.
- [ ] Add provider contracts (`CommitResult`, `deleteDocument` commit metadata) and typed domain errors.

### Phase 1 — Functional API-backed CRUD (v1 core)
- [ ] Admin bootstrap gate (`GITDB_BOOTSTRAP_TOKEN` / env admin hash), PAT resolution (env or Admin UI), private repo selection, and `.gitdb/` state/config/auth/secrets hydration.
- [ ] ObjectId generator and deterministic document paths (`sha256-prefix-1x2` default, `2x2` optional).
- [ ] GitHub provider create/get/update/delete/list (Trees API first, bounded fallback).
- [ ] Fastify CRUD + collection/schema endpoints, auth, validation, OpenAPI.
- [ ] SHA-based optimistic concurrency, single-repo write coordinator (documents + `.gitdb/*`).
- [ ] Tests for all CRUD, cold-start hydration, and conflicts.

### Phase 2 — SDK and dashboard
- [ ] HTTP client SDK with schema/model CRUD.
- [ ] Admin pages: setup (PAT + repo picker), overview, GitHub connection, collections & schemas, API access.
- [ ] Basic metrics, audit logs, token masking.
- [ ] Example Node/Express integration.

### Phase 3 — Efficiency, memory management, and operational safety (v1 completion)
- [ ] `Buffer`-backed LRU cache with heap-accurate byte accounting and in-flight deduplication.
- [ ] `BoundedMetadataIndex` and repository state tracker (commit/tree/blob SHAs).
- [ ] `MemoryPlanner` (`constrained` 512 MB default, `auto` self-inspected headroom, `capped` user limit + shared-service scaling) and RSS watchdog.
- [ ] GitHub quota scheduler, retries, backpressure.
- [ ] Health/readiness (`awaiting-github-setup` vs `ready` vs `draining`), graceful shutdown, Docker build.
- [ ] Document performance/durability limits.

### Phase 4 — Optional local Git clone (v1.x feature)
- [ ] Install Git CLI in Docker runtime image.
- [ ] Native Git CLI capability detection.
- [ ] Disk/memory/access/branch preflight endpoint.
- [ ] Clone/validate/activate/deactivate state machine (`local-git`) with rollback.
- [ ] Local reads, local commit (with Git pack memory bounds), remote-confirmed push.
- [ ] Fetch/reconcile, sync metrics, manual sync.
- [ ] SIGTERM final push and recovery tests.

### Pre-V1 Stabilization Phases (Promoted before public v1 release)
- **Phase 5 (`US-020`–`US-022`):** Logical `databases/<db>/collections/<col>` storage hierarchy, atomic multi-file Git Data API / `local-git` commits (`applyBatch`), ordered multi-key locks, durable idempotency, and cache coherence.
- **Phase 6 (`US-023`–`US-024`):** DB-level Schema v2 validations (`trim`, `lowercase`, `uppercase`, `immutable`, `integer`, `minItems`, `maxItems`, `format`, cross-field rules), `schemaMode: 'flex' | 'strict'`, scoped `schemas:write` key permission (`db.syncSchemas()`), and Mongoose-style `pre`/`post` model hooks.
- **Phase 7 (`US-025`–`US-026`):** Single-field/compound/sparse `unique` constraints committed atomically with documents, bounded secondary indexes, and `O(1)` lookup endpoints.
- **Phase 8 (`US-027`–`US-028`):** Schema `ref` relations, write-time existence checks, deterministic reverse-reference indexes, bounded atomic `onDelete` (`restrict` | `cascade` | `setNull`), `findByRef`, and single-hop `.populate()`.
- **Phase 9 (`US-029`–`US-030`):** Index-aware bounded Mongo-style query/filter/sort/projection & update operators (`$set`, `$unset`, `$inc`, `$push`, `$pull`, `$addToSet`, etc.) and full Mongoose-style `@gitdb/client` `QueryBuilder` / Model parity.
- **Phase 10 (`US-031`–`US-033`):** MongoDB-style Database Users & Fine-Grained Roles RBAC, CIDR IP Whitelisting / Network Access Control, Admin Studio loading/stale-state overhaul + Database/Security UIs, and final V1 local-soak release gate.

### Future releases (post-v1)
- **Later (`v2+`):** binary MongoDB wire protocol, opt-in async pending-write journal, multi-instance leader election / distributed coordination, cross-collection joins/aggregations, full-text search, additional Git providers, and embedded direct-to-GitHub SDK.

## 23. Acceptance criteria for initial release

GitDB v1 is ready only when:

1. Criteria 1–12 of the core Phase 0–4 baseline pass cleanly (`US-001`–`US-019` done).
2. Databases (`databases/<db>/collections/<col>`), atomic multi-file commits (`applyBatch` in both `github-api` and `local-git`), Schema v2 validation (`flex`/`strict`, `immutable`, normalization), unique constraints, `ref` integrity (`restrict`/`cascade`/`setNull`), bounded Mongo query/update operators, and `pre`/`post` SDK hooks pass unit, integration, security, and memory-envelope tests.
3. Database Users & Roles RBAC and IPv4/IPv6 CIDR IP Whitelisting enforce least-privilege access without credential leaks or lockout traps.
4. Admin Control-Plane UI clears stale data cleanly during transitions, renders explicit loading spinners/skeletons across all pages, and exposes controls for Databases, Indexes, Relations, DB Users/Roles, and IP Access Lists.

---

## 26. Pre-V1 Stabilization & MongoDB-Parity Extension Summary

1. **Storage Hierarchy:** Default workspace supports multiple logical databases (`databases/<db>/collections/<collection>/<shard>/<id>.json`, `.gitdb/databases.json`, `.gitdb/databases/<db>/schemas/*.json`, `.gitdb/databases/<db>/indexes/...`, `.gitdb/databases/<db>/relations/...`), with transparent mapping of legacy root `collections/` -> `'default'` database.
2. **Atomic Index & Relation Guarantees:** Unique constraint markers and reverse-reference indexes MUST commit inside the exact same Git commit SHA as document mutations via `StorageProvider.applyBatch` (`Git Data API` on `github-api`, single staged commit + remote push on `local-git`), ensuring zero split-brain partial writes.
3. **Bounded Operations Under 512 MB & GitHub Quota:** Query filtering, `cascade` deletes, and `.populate()` MUST enforce configurable server bounds (`maxScanDocs`, `maxCascadeDocs`, `maxPopulateIds`, `maxApiCallsPerQuery`) and stream through the `MemoryPlanner` and `OperationScheduler`.
4. **Access Control Defense in Depth:** Every Data API and Admin request passes (1) IP Allowlist guard (respecting configured trusted proxies only), (2) Admin Session + CSRF or Scoped API Key / DB User RBAC check against `(database, collection, action)`, and (3) Collection Schema / Constraint / Relation validation.

## 24. Open decisions requiring explicit resolution

- Final public package names, GitHub organization/repository name, and open-source license.
- Long-term audit log retention/export target on ephemeral hosts (since per-event audit logs stream to stdout rather than Git commits).
- SDK revision metadata shape and whether client writes require `If-Match` by default.
- Freshness policy for external GitHub edits (TTL, manual refresh, or per-read remote verification).
- Whether v1 `local-git` mode is included in initial release or shipped as v1.x; the architecture supports both.
- Whether one repository per server remains a product restriction or simply an initial deployment constraint.
- How the server safely persists idempotency state across restarts.
- How `local-git` mode reconciles externally authored commits and safely recovers from uncertain push results.
- Whether PAT-only setup is sufficient or GitHub OAuth is introduced in a later version.

**Agent instruction:** If a decision blocks implementation, choose the smallest secure, documented option for a prototype and mark it as a provisional design choice. Do not invent a stronger guarantee than the underlying GitHub or local storage semantics provide.

---

## 25. Suggested first agent task

> Scaffold the GitDB TypeScript monorepo according to this specification. Implement the provider contracts, ObjectId generation, path derivation, and a Fastify health endpoint with unit tests. Then implement GitHub API-backed single-document CRUD with strict revision preconditions and a repository-level write coordinator. Do not implement the query engine, async write queue, or embedded SDK. Provide the created file tree, commands to run, passing test results, and the next milestone. Do not use a real GitHub PAT unless explicitly supplied through secure environment configuration.
