# GitDB Express Backend Integration Example

Wraps `@gitdb/client` behind Express backend routes so `GITDB_API_KEY` stays strictly server-side and browser clients never contact GitDB directly with admin/write keys.

## Features

- `POST /users`, `GET /users`, `GET /users/:id`, `PATCH /users/:id`, `DELETE /users/:id`
- Optimistic `If-Match` / `ETag` revision header pass-through
- Error translation for `GitDBValidationError` (`422`), `GitDBNotFoundError` (`404`), `GitDBPreconditionError` (`412`), `GitDBConflictError` (`409`), and `GitDBRateLimitError` (`429`)

## Run

```bash
export GITDB_URL="http://127.0.0.1:3000"
export GITDB_API_KEY="gdb_live_..."
pnpm --filter @gitdb/example-express build
pnpm --filter @gitdb/example-express start
```
