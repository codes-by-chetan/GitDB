# `@gitdb/client`

The GitDB client is a typed TypeScript/JavaScript SDK for applications that use a
running GitDB server. It sends HTTP requests to GitDB; it does not connect to
GitHub directly or start a database server.

This guide covers the SDK's public API, schema features, query and mutation
methods, document instances, authentication, and error handling. For operating
the GitDB server and its Admin Studio, see the
[GitDB application guide](../../docs/USAGE_GUIDE.md).

## Requirements and installation

- Node.js `>=22`
- A reachable GitDB server
- A scoped API key or a database user account provisioned by an administrator

```sh
npm install @gitdb/client
```

The client depends on `@gitdb/schema`; npm installs it transitively. The client
re-exports `Schema` and the schema hook types used in its examples.

## Connect to a server

Use an API key for most backend applications:

```ts
import { GitDB } from '@gitdb/client';

export const db = new GitDB({
  endpoint: process.env.GITDB_URL!,
  apiKey: process.env.GITDB_API_KEY!,
  requireHttps: true,
});
```

`endpoint` is the server origin, such as `https://gitdb.example.com`. Do not
include `/api/v1` in it. `requireHttps` rejects non-HTTPS endpoints except
`localhost` and `127.0.0.1`; it defaults to `false`.

Alternatively, authenticate with a database user's username and password. The
SDK exchanges these credentials for a short-lived bearer token and refreshes it
when necessary:

```ts
const db = new GitDB({
  endpoint: process.env.GITDB_URL!,
  auth: {
    username: process.env.GITDB_USERNAME!,
    password: process.env.GITDB_PASSWORD!,
    authDatabase: 'default',
  },
});
```

`apiKey` is preferred when present. `authDatabase` names the database against
which the account authenticates; omit it if the account uses the default
authentication database.

Other `GitDB` configuration options:

| Option | Default | Purpose |
|---|---:|---|
| `database` | `default` | Logical database used by `model`, `listCollections`, and schema methods on the root handle. |
| `timeoutMs` | `15000` | Per-request timeout in milliseconds (minimum effective value: 100 ms). |
| `maxReadRetries` | `2` | Retries after retryable failures for `GET` requests only. |
| `baseRetryDelayMs` | `150` | Starting delay for exponential read retries (minimum effective value: 10 ms). |
| `requireHttps` | `false` | Require HTTPS except for localhost endpoints. |
| `fetchFn` | global `fetch` | Optional fetch implementation, useful for tests or custom runtimes. |
| `randomFn` | `Math.random` | Optional jitter source, useful for deterministic tests. |

Mutations are never automatically retried. Provide `AbortSignal`s to cancel
requests, and keep credentials in trusted server-side code—not browser bundles,
URLs, or local storage.

## Databases, collections, and models

The root `GitDB` handle uses the configured database. `useDb()` and `db()` both
return a handle for another logical database while reusing the same transport and
credentials:

```ts
const ordersDb = db.useDb('orders'); // db('orders') is an alias
const users = await db.listDatabases();
const collections = await ordersDb.listCollections();
```

To work with a collection, define a `Schema` and register a model:

```ts
import { GitDB, Schema } from '@gitdb/client';

const userSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
    format: 'email',
    unique: true,
    caseInsensitive: true,
  },
  role: { type: String, enum: ['member', 'admin'], default: 'member' },
});

const User = db.model('users', userSchema);
const Order = db.useDb('orders').model('orders', new Schema({
  customerId: { type: String, required: true },
  total: { type: Number, required: true, min: 0 },
}));
```

The SDK infers model document types from the schema definition. Documents also
have server-managed `_id`, `createdAt`, and `updatedAt` fields. IDs are generated
by the server when a document is created.

### Schema fields and options

Supported field types are `String`, `Number`, `Boolean`, `Date`, `Array`, and
`Object`, or their lowercase string names (`'string'`, `'number'`, and so on).
Use nested objects for nested fields and array shorthand such as `tags: [String]`.
An object field can define `properties`; an array can define `items`.

Field options include:

- `required`, `default`, and `enum`
- `min`, `max`, `integer`, `minLength`, `maxLength`, `minItems`, and `maxItems`
- `trim`, `lowercase`, and `uppercase`
- `format`: `email`, `url`, `uuid`, `objectid`, or `iso-date`
- `nullable`, `immutable`, and `additionalProperties`
- `match` for a regular-expression constraint
- `unique`, `index`, `sparse`, and `caseInsensitive`
- `ref` and `onDelete` for references between collections

Schema options are `strict` (`'throw'`, `'strip'`, or `'allow'`; default
`'throw'`), `timestamps` (default `true`), `rules`, and serialized `indexes`.
The server also has a database-level schema mode; manage that separately in the
Admin Studio.

Use schema version 2 features for cross-field rules, indexes, and references:

```ts
const orderSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    status: { type: String, enum: ['open', 'paid', 'cancelled'], required: true },
    email: { type: String, format: 'email' },
    phone: String,
    ownerId: {
      type: String,
      ref: { database: 'identity', collection: 'users' },
      onDelete: 'restrict',
    },
  },
  {
    strict: 'throw',
    rules: [{ kind: 'atLeastOneOf', fields: ['email', 'phone'] }],
  }
).index({ tenantId: 1, status: 1 }, { name: 'tenant_status' });
```

Cross-field rule kinds are `atLeastOneOf`, `mutuallyExclusive`,
`compareFields` (`lt`, `lte`, `eq`, `gte`, `gt`, `neq`), and `requiredIf`.
`Schema.index(fields, options)` creates a single-field or compound index.
Options include `unique`, `sparse`, `caseInsensitive`, and `name`; field-level
`unique` and `index` declarations are also supported. Server-side unique
constraints and secondary indexes must be declared in the schema and are
maintained by the GitDB server.

Reference fields use `ref: 'users'` or
`ref: { database: 'identity', collection: 'users' }`. The `onDelete` policies
are `restrict` (default), `cascade`, and `setNull`. `setNull` requires a
nullable-compatible field. Populate is bounded to one reference hop.

### Sync schemas to the server

The SDK validates schema definitions locally and can register them with the
server. Give the key the `schemas:write` scope before syncing:

```ts
const result = await db.syncSchemas({ strategy: 'create-if-missing' });
console.log(result.created, result.updated, result.unchanged, result.drift);
```

`syncSchemas()` syncs the models already registered on that database handle.
You can also call `User.syncSchema()` for one model. Strategies are
`create-if-missing` and `update` (the default). `expectedRevision` can be
supplied to guard the schema update with an `If-Match` precondition. Schemas are
stored as JSON; JavaScript hooks are not serialized and run only in SDK calls
that execute those hooks.

Other database-level methods:

- `listDatabases(signal?)`
- `listCollections(signal?)`
- `getCollectionSchema(collectionName, signal?)`
- `healthReady(signal?)` — returns readiness lifecycle state and the connected
  repository/branch, or throws if the readiness endpoint is unavailable.

## Create, read, update, and delete documents

Every CRUD result is a `DocumentRecord` envelope:

```ts
{
  document: { _id: '...', createdAt: '...', updatedAt: '...', /* your fields */ },
  revision: '...',
  path: 'collections/...',
  commitSha?: '...'
}
```

Keep the top-level `revision` separate from your document fields. It is the
server's optimistic-concurrency token.

```ts
const created = await User.create({ name: 'Ada', email: 'ada@example.com', role: 'member' });
const found = await User.findById(created.document._id);

if (found) {
  const updated = await User.updateById(
    found.document._id,
    { role: 'admin' },
    { revision: found.revision }
  );
  await User.deleteById(updated.document._id, { revision: updated.revision });
}
```

Core methods:

| Method | Behavior |
|---|---|
| `create(document, options?)` | Validates and inserts one document. Supports `validateBeforeSend`, `idempotencyKey`, and `signal`. |
| `findById(id, options?)` | Returns a chainable query for a record or `null`. |
| `updateById(id, patch, { revision, ... })` | Validates and patches one document with a required revision. |
| `replaceById(id, document, { revision, ... })` | Replaces one document with a required revision. |
| `deleteById(id, { revision, signal? })` | Deletes one document with a required revision. |
| `list(options?)` | Returns a cursor page of document references; set `includeValues: true` to fetch document bodies for that page. |
| `insertMany(documents, options?)` | Validates and inserts a non-empty bounded batch atomically. |

`updateById`, `replaceById`, and `deleteById` require the revision returned by
the server. A stale revision fails with a precondition error; reload the record
and resolve the conflict instead of blindly resending the write. The
`validateBeforeSend` option defaults to `true` on supported create/replace paths;
server-side validation and authorization still apply.

## Querying and pagination

`find`, `findPage`, `findOne`, `findById`, `exists`, `countDocuments`, and
`countDocumentsWithMeta` return a chainable `QueryBuilder`. Await it directly or
call `.exec()`:

```ts
const activeUsers = await User.find({ role: 'member' })
  .select(['name', 'email'])
  .sort('-createdAt')
  .limit(25)
  .exec();

const page = await User.findPage({ role: 'member' })
  .sort({ createdAt: 'desc' })
  .limit(25);
console.log(page.items, page.nextCursor, page.strategy, page.scanned);

const count = await User.countDocuments({ role: 'member' });
const countDetails = await User.countDocumentsWithMeta({ role: 'member' });
```

Query builder methods:

- `select()` / `projection()` — include or exclude fields using a field string,
  string array, or projection map.
- `sort()` — accepts a string such as `'-createdAt name'` or a map using `1`,
  `-1`, `'asc'`, or `'desc'`.
- `limit()` and `skip()` — bound and offset a result page.
- `cursor()` — continue from a server-provided cursor.
- `populate()` — populate declared reference fields; optionally specify a
  projection for the referenced record.
- `bypassCache()` — bypass the server's document cache for this query.
- `signal()` — attach an `AbortSignal`.

The server supports a bounded Mongo-style filter subset: `$and`, `$or`, `$nor`;
field comparisons `$eq`, `$ne`, `$in`, `$nin`, `$gt`, `$gte`, `$lt`, `$lte`,
`$exists`; and safe `$regex` with `$options`. Query scans and result sizes are
bounded by server settings; this is not the MongoDB wire protocol and does not
implement aggregation pipelines or multi-hop joins.

For indexed lookups:

```ts
const byEmail = await User.findByUnique({ email: 'ada@example.com' });
const byTenantAndStatus = await Order.lookupByIndex({
  tenantId: 'tenant-1',
  status: 'open',
}, { limit: 50 });
```

`findByUnique()` requires a matching unique index. `lookupByIndex()` requires a
matching index and returns the selected index name/type, count, items, and
cursor. For index diagnostics and rebuilds, use the Admin Studio.

`findByRef(field, parentId, options?)` pages through records in the current
collection that reference a given parent. The field must be declared with
`ref`, unless `targetCollection` is provided explicitly. `includeValues` defaults
to `true`; set it to `false` to return references without fetching document
bodies. `populate` can populate declared outgoing references.

## Updates and deletes by filter

```ts
const changed = await User.updateOne(
  { email: 'ada@example.com' },
  { $set: { role: 'admin' }, $inc: { loginCount: 1 } },
);

const previous = await User.findOneAndUpdate(
  { email: 'ada@example.com' },
  { $set: { role: 'member' } },
  { returnDocument: 'before' },
);
```

Supported update operators are `$set`, `$setOnInsert`, `$unset`, `$inc`,
`$min`, `$max`, `$push`, `$addToSet`, `$pull`, and `$currentDate`.

- `updateOne(filter, update, options?)` updates the first match; supports
  `upsert`, `revision`, `populate`, and `bypassCache`.
- `updateMany(filter, update, options?)` atomically updates the bounded set of
  matches.
- `findOneAndUpdate()` and `findByIdAndUpdate()` return the selected
  before/after record or `null`. `returnDocument` can be `'before'` or `'after'`;
  `new` is accepted as an alias.
- `replaceOne(filter, document, options?)` replaces the first match using a
  revision precondition.
- `deleteOne()`, `findOneAndDelete()`, and `findByIdAndDelete()` remove one
  match; `deleteMany()` removes the bounded match set.

Referential-integrity rules declared by `ref`/`onDelete` apply to server-side
deletes. Bulk mutation and cascade limits are controlled by server settings.

## Stateful document instances

Models are constructable as well as usable through static methods:

```ts
const user = new User({ name: 'Ada', email: 'ada@example.com' });
user.role = 'admin';                 // Proxy tracks direct property changes
user.set('profile.city', 'London');  // Nested path
await user.save();

const record = await User.findById(user._id);
if (record) {
  const loaded = User.hydrate(record);
  loaded.name = 'Ada Lovelace';
  console.log(loaded.isModified(), loaded.modifiedPaths());
  await loaded.save(); // uses loaded.revision and If-Match
}
```

Instances expose `get`, `set`, `unset`, `markModified`, `isModified`,
`modifiedPaths`, `validate`, `save`, `deleteOne`, `toObject`, `toJSON`, and
`toRecord`. New documents are inserted on `save()`. Existing instances use
their stored revision; pass `revision` in save/delete options to override it.
Saving an unchanged instance is a no-op.

## Lifecycle hooks

Hooks run in the SDK process in sequence. They may be synchronous, async, or use
the `next` callback:

```ts
userSchema.pre('validate', async ({ document }) => {
  if (typeof document?.email === 'string') {
    document.email = document.email.trim().toLowerCase();
  }
});

userSchema.post('save', ({ result }) => {
  console.info('Saved through this SDK client');
});
```

Hook operation names are `validate`, `save`, `create`, `updateOne`,
`findOneAndUpdate`, `deleteOne`, `find`, and `findOne`. Hook functions are
in-memory only: they are not stored in GitHub or run for writes made through
another client or raw REST. Use server schemas, scopes, and RBAC for enforcement
that must apply to every caller.

## Advanced exports

The package also exports `GitDBHttpClient` and its `GitDBHttpOptions`,
`HttpRequestOptions`, and `HttpJsonResponse` types. Use the low-level transport
only when an endpoint is not covered by the model API:

```ts
import { GitDBHttpClient } from '@gitdb/client';

const http = new GitDBHttpClient({
  endpoint: process.env.GITDB_URL!,
  apiKey: process.env.GITDB_API_KEY!,
  requireHttps: true,
});
const response = await http.request<{ status: string }>('/health/live');
console.log(response.data.status);
```

`QueryBuilder`, `Model`, `DocumentInstance`, `createConstructableModel()`,
`normalizeQuerySort()`, and the SDK option/result interfaces are also exported
for advanced integrations. For ObjectId, path, guard, and standalone validation
utilities, import directly from `@gitdb/schema` (declare it as a direct
dependency if your application imports it).

## Errors, retries, and cancellation

The SDK exports typed errors including:

- `GitDBAuthError` — authentication or permission failure (401/403)
- `GitDBNotFoundError` — missing document/schema (404)
- `GitDBConflictError`, `GitDBUniqueConstraintError`, and
  `GitDBReferentialIntegrityError` — write or integrity conflicts
- `GitDBPreconditionError` — stale/missing revision (412)
- `GitDBValidationError` — validation failure; inspect `issues`
- `GitDBInvalidReferenceError` and `GitDBCascadeLimitError` — reference/delete
  constraint errors
- `GitDBQueryScanLimitError` — bounded query scan limit exceeded
- `GitDBRateLimitError` and `GitDBUnavailableError` — retry-after may be present
- `GitDBTimeoutError` — request timed out

All derive from `GitDBClientError`, which includes `status`, `code`,
`retryable`, optional `retryAfterSeconds`, and optional `details`.

```ts
import { GitDBClientError, GitDBPreconditionError } from '@gitdb/client';

try {
  await User.updateById(id, { role: 'admin' }, { revision });
} catch (error) {
  if (error instanceof GitDBPreconditionError) {
    // Reload and resolve concurrent changes.
  } else if (error instanceof GitDBClientError) {
    console.error(error.status, error.code, error.retryAfterSeconds);
  } else {
    throw error;
  }
}
```

Only safe `GET` requests are automatically retried, including retryable 429/502/
503/504 responses. Mutations are not retried automatically to avoid duplicate
writes. Supply `signal` on methods/options or use the query builder's `.signal()`
to cancel work.

## Related documentation

- [GitDB application and Admin Studio guide](../../docs/USAGE_GUIDE.md)
- [Operations, deployment, and recovery](../../docs/OPERATIONS.md)
- [Project specification](../../docs/GITDB_PROJECT_SPECIFICATION.md)
