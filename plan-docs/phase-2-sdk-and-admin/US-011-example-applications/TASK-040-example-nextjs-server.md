# TASK-040: Build `examples/nextjs-server` Server-Side Integration Example

- **Status:** Pending
- **User Story:** [US-011](./US-011-example-applications.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `US-008`
- **Target Files:** `examples/nextjs-server/package.json`, `examples/nextjs-server/src/lib/gitdb.ts`, `examples/nextjs-server/README.md`

---

## Objective
Demonstrate safe Next.js Server Component / Route Handler integration keeping `GITDB_API_KEY` strictly on the server (never `NEXT_PUBLIC_*`).

## Detailed Implementation Steps
1. Create server-only `src/lib/gitdb.ts` helper (using `import 'server-only'` guard pattern or documented server route handler) reading `process.env.GITDB_API_KEY`.
2. Add sample App Router route handlers (`GET`, `POST`, `PATCH`) and a minimal Server Component page reading bounded items safely.
3. Add explicit README security callout against exposing API keys to client components.
