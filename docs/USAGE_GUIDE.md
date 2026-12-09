# GitDB Application and Admin Studio Guide

This guide covers operating the GitDB server and using its integrated Admin
Studio. The Admin Studio is served by the server; it is not a separate hosted
database service. Your application connects to the server through the REST API
or [`@gitdb/client`](../packages/client/README.md).

For build, deployment, memory profiles, and recovery, see
[OPERATIONS.md](./OPERATIONS.md).

## 1. Start the server

Requirements are Node.js `>=22` and pnpm. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start
```

The server serves the Admin Studio at `/`, its REST API under `/api/v1`, and its
Admin API under `/admin`. In a production deployment, set `GITDB_ENCRYPTION_KEY`
as a secret in the process environment or secret manager. Keep it stable and
back it up; GitDB needs it to decrypt persisted encrypted secrets after restart.
Never commit it or a GitHub PAT to the repository.

Health endpoints:

- `GET /health/live` — process liveness.
- `GET /health/ready` — returns `200` when lifecycle state is `ready`, otherwise
  `503` (including while GitHub setup is pending).
- `/api/v1/openapi.json` — OpenAPI document, also linked from the Studio header.

## 2. First-run setup

Open the server's base URL. If it has not been configured, GitDB is
`awaiting-github-setup` and the Studio directs you to the setup flow.

1. **Authenticate to the Studio.** Use the one-time bootstrap token from
   `GITDB_BOOTSTRAP_TOKEN` or the server startup logs. If bootstrap is not active,
   sign in with the admin username and password. During initial setup, create a
   persistent admin account when prompted; its password must be at least 10
   characters.
2. **Verify GitHub access.** Provide a GitHub Personal Access Token (PAT), unless
   `GITDB_GITHUB_PAT` is already set in the server environment. A fine-grained PAT
   needs Contents read/write permission; creating a new repository also needs
   Administration permission. A classic token needs the `repo` scope.
3. **Choose private storage.** Select an existing private repository where the
   PAT can push, or create a new private repository. Public repositories are
   blocked. Leave the branch blank to use the repository's default branch.
4. **Connect and hydrate.** GitDB initializes `.gitdb/` for a new repository or
   loads the existing settings, schemas, users, and keys from the selected
   repository. Confirm the lifecycle is `ready` before connecting applications.

If `GITDB_GITHUB_PAT` is set in the environment, that token is the configured
source and cannot be replaced from the Studio. The UI displays only a masked
token.

## 3. Sign in and navigate

After setup, sign in with the persistent admin username and password. The Studio
uses an authenticated session cookie and CSRF protection for state-changing
Admin API requests. Use **Sign Out** when finished on shared machines.

The sidebar groups the app's pages:

- **Database:** Overview; Collections & Docs.
- **Persistence & Sync:** GitHub Connection; Storage Engine; Sync Manager.
- **Runtime & Access:** API Access Keys; DB Users & Roles; IP Whitelist; Cache &
  Memory; Logs & Monitoring; Server Settings.
- **Provisioning:** Setup Wizard.

The header links to the OpenAPI specification and provides a shortcut to the
Data Studio when the server is ready.

## 4. Overview and application connection

**Overview** summarizes lifecycle/storage state, process RSS against the memory
ceiling, GitHub quota, cache hit rate, queued/completed commits, and optimistic
write conflicts. Use **Refresh Telemetry** to reload these metrics.

To connect an application:

1. Create a least-privilege key on **API Access Keys** (see below).
2. Copy the key when it is revealed; the plaintext is shown only once.
3. Configure the application with the server URL and the key using environment
   variables. For example:

```ts
import { GitDB, Schema } from '@gitdb/client';

const db = new GitDB({
  endpoint: process.env.GITDB_URL!,
  apiKey: process.env.GITDB_API_KEY!,
  requireHttps: true,
});

const User = db.model(
  'users',
  new Schema({ email: { type: String, required: true, format: 'email' } })
);

const users = await User.find({ email: { $regex: '@example\\.com$' } }).limit(20);
```

Keep write-capable keys on a trusted backend, never in browser bundles. The
Overview page's **Copy cURL** action provides a REST example for the current
server.

## 5. Collections & Docs (Data Compass)

Open **Collections & Docs** to browse logical databases, collections, schemas,
documents, indexes, and references.

### Databases and collections

- Select a database in the left tree. **Create DB** creates a logical database
  in `flex` or `strict` schema mode.
- The selected database's mode badge toggles between `flex` and `strict`.
- Type a collection name under a database to create a collection.
- Use the tree search to filter database and collection names.

In `strict` mode, documents are validated against the registered schema. `flex`
mode permits collections without a strict schema. Prefer creating and syncing
schemas before moving a database to strict mode.

### Find and browse documents

Choose a collection and use the **Documents** tab. The Filter field accepts a
JSON object. **Options** adds:

- **Project** — JSON projection, such as `{"passwordHash": 0}`.
- **Sort** — JSON sort map, such as `{"createdAt": -1}`.
- **Skip** and **Limit** — offset and page size; the Studio caps limit at 100.
- **Populate Refs** — comma-separated declared reference paths for one-hop
  population.

Press **Find** or Enter to run a query. Use the cursor-based **Prev/Next**
controls to page through results. Query telemetry shows the server's strategy,
whether an index was used, scanned records, and read count.

Switch between **List**, **JSON**, and **Table** views. Use **Export** to export
the current result page as JSON. Quick filters include all records, an `_id`
filter template, and a regex template.

### Insert, inspect, edit, clone, and delete

- **ADD DATA** opens the JSON editor for a new document.
- Select a row to inspect/edit it. **Clone** opens a copy as a new document.
- **Format** formats editor JSON; **Reload** fetches the latest persisted version.
- **Insert Document** creates a new record. **Update (If-Match)** uses the
  revision loaded with the record. **Delete** removes it.

The editor validates JSON syntax before sending. Updates/deletes are protected by
the document's revision. If another writer changed the document, reload it and
resolve the conflict instead of retrying against an old revision.

### Schemas and audits

The **Schema** tab shows the persisted schema JSON path and lets you edit the
schema descriptor, check JSON syntax, **Save Schema**, and **Run Schema Audit**.
The audit reports how many documents were scanned and valid, plus sample
validation issues. Use this before enforcing a stricter schema mode or after
changing a schema. You can also register schemas from the client SDK using
`syncSchema()` / `syncSchemas()`.

### Indexes

The **Indexes** tab lists unique and secondary indexes declared by the schema.
Use **Check Duplicates (Dry Run)** to inspect duplicate conflicts, missing
markers, and stale markers without rebuilding. Use **Rebuild Indexes** to repair
index state after reviewing the dry-run report. A rebuild may write to the
backing repository.

### Relations

The **Relations** tab shows outgoing references declared by this collection and
incoming references from other collections, including target, field path,
cardinality, and `onDelete` policy. Relations come from schema `ref` fields.
Populate is single-hop; deletes enforce `restrict`, `cascade`, or `setNull`
policy.

## 6. GitHub connection and storage modes

### GitHub Connection

**GitHub Connection** shows the active repository, branch, lifecycle state, PAT
source, and masked token. If the PAT is not locked by `GITDB_GITHUB_PAT`, an
operator can replace it. The page can also change the owner/repository/branch and
save/re-hydrate from that target. Confirm the target is the intended **private**
repository before re-pointing storage.

### Storage Engine

`github-api` is the default storage engine. It accesses GitHub through the REST
and Trees APIs without maintaining a local repository clone.

`local-git` is opt-in and requires Git CLI and a writable, persistent workspace.
Before activating it:

1. Run **Preflight** and resolve any failed checks (Git CLI, repository access,
   branch state, writable disk, capacity, memory headroom, and idle writes).
2. Review the capacity and ephemeral-storage warning.
3. Select **Activate Local-Git** and monitor the asynchronous transition job.
4. Use **Fallback to GitHub API** to deactivate. If desired, choose deletion of
   the clone workspace only after final push completes.

GitDB does not force-push. If history diverges, inspect and reconcile it manually.

### Sync Manager

**Sync Manager** shows remote commit/tree tracking and bounded metadata-index
occupancy. In `github-api` mode, **Reconcile With GitHub Now** checks for external
changes. In `local-git` mode, use **Fetch & Reconcile** to fetch/reconcile and
**Push Pending Commits** to send local commits upstream. Review pending count,
local/remote HEAD, last successful operations, and errors before resolving a
conflict.

## 7. API keys, database users, and roles

### Scoped API Access Keys

On **API Access Keys**, create a named key and select scopes:

- `collections:read`
- `documents:read`
- `documents:write`
- `documents:delete`
- `schemas:write`

Optionally restrict a key to specific comma-separated collections. Use the
smallest necessary scope set. Copy the plaintext key immediately; GitDB stores a
hash and will not display it again. Rotate a key to replace it, or revoke it to
disable it.

### Database users and RBAC roles

**DB Users & Roles** manages application database accounts, separate from the
Admin Studio administrator and API keys. Create users with a password of at
least 8 characters, choose an authentication database, and assign roles to a
database or `*` for cluster scope. The page also supports password rotation,
role changes, disabling/enabling, and deletion.

Built-in roles include read/write, database administration, user administration,
database ownership, and cluster-wide variants. Use the **Create Custom
Collection Role** form to choose a role name, target database, collection (or
`*`), and allowed actions. Review privileges carefully before assigning roles.
Database users authenticate through `/api/v1/auth/token`; the SDK can exchange
their credentials using its `auth` config.

## 8. IP allowlist

**IP Whitelist** configures network policy for Data API and Admin Studio traffic:

- Add IPv4 or IPv6 addresses/CIDRs.
- Choose `all`, `data-api`, or `admin-ui` scope.
- Set permanent, 6-hour, 24-hour, or 7-day duration and an optional comment.
- Enable/disable or delete existing rules.
- Configure trusted proxy CIDRs if the server is behind a proxy.
- Choose `allowlist` enforcement or `allow-all`.

Before enabling enforcement, add the current operator IP and verify the
proxy/client-IP configuration. GitDB includes a self-lockout confirmation guard,
but a misconfigured allowlist can still block legitimate access. The emergency
environment bypass is for recovery only.

## 9. Memory, cache, settings, and logs

### Cache & Memory

**Cache & Memory** reports the active memory profile, hardware ceiling, available
headroom, effective shared cap, RSS/heap usage, pressure state, Buffer LRU
occupancy, metadata index size, and Git pack bounds. **Flush Clean Cache** clears
cached document buffers; it does not delete persisted documents.

### Server Settings

**Server Settings** persists changes to the GitDB control-plane repository:

- Select `constrained` (512 MB default), `auto`, or `capped` memory profile.
  Capped mode requires a cap of at least 256 MB.
- Select cache freshness policy (`bounded-ttl`, `manual-refresh`, or
  `verify-head`) and set cache TTL.
- Set maximum document size, shutdown drain grace, and whether PATCH/PUT/DELETE
  require `If-Match`.
- Rotate the Studio admin password. Rotation invalidates previous sessions.

An increased memory cap may exceed the current worker's V8 startup heap limit;
restart the server/supervisor if the UI reports that requirement.

### Logs & Monitoring

**Logs & Monitoring** shows recent redacted operational events. Filter by level
(`info`, `warn`, `error`) and search messages. Sensitive tokens and document
payloads should not appear in the event stream. For metrics endpoints and
Prometheus integration, see [OPERATIONS.md](./OPERATIONS.md).

## 10. Troubleshooting checklist

- **Studio redirects to setup / readiness is 503:** Complete GitHub setup and
  confirm the lifecycle state at `/health/ready`.
- **PAT verification fails:** Check token expiry and repository Contents
  permissions; add Administration permission if creating a repository.
- **403 from the data API:** Check key scopes, collection restrictions, DB user
  roles, and the IP allowlist.
- **409/412 on writes:** Re-read the document and use the latest revision.
- **Schema or index conflict:** Run a schema audit or index duplicate dry run
  before rebuilding.
- **`local-git` preflight fails:** Resolve the listed Git, disk, memory, branch,
  repository-access, or active-write check before activation.
- **Memory pressure or 503 reads:** Inspect Cache & Memory and server settings;
  reduce workload or configure a suitable profile/host limit.

For deployment, backups, cold-start recovery, and security-sensitive
configuration, use the [operations guide](./OPERATIONS.md).
