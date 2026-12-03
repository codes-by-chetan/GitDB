# GitDB Node.js Standalone Example

Demonstrates connecting to a self-hosted GitDB server from a backend script using `@gitdb/client`.

## Prerequisites

1. Start a GitDB server and link a private GitHub repository via `/setup` or env vars.
2. Create an API key in Admin -> API Access Keys with `documents:read`, `documents:write`, and `documents:delete`.

## Run

```bash
export GITDB_URL="http://127.0.0.1:3000"
export GITDB_API_KEY="gdb_live_..."
pnpm --filter @gitdb/example-node build
pnpm --filter @gitdb/example-node start
```
