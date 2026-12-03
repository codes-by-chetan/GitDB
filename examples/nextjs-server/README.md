# GitDB Next.js Server-Only Integration Example

Demonstrates safe integration of `@gitdb/client` inside Next.js App Router Server Components and Route Handlers.

> [!CAUTION]
> **Security Rule:** Keep `GITDB_API_KEY` strictly on the server environment. Never prefix GitDB credentials with `NEXT_PUBLIC_` and never import `src/lib/gitdb.ts` into `'use client'` modules.

## Files

- `src/lib/gitdb.ts` — Server-only singleton helper & shared `noteSchema`
- `src/app/api/notes/route.ts` — App Router `GET` / `POST` / `PATCH` handlers with `ETag` / `If-Match`
- `src/app/page.ts` — Bounded Server Component loader

## Verify TypeScript Compilation

```bash
pnpm --filter @gitdb/example-nextjs-server typecheck
```
