# GitDB Express Workbench Example

A full layered **Express 5 + TypeScript** backend application and interactive browser UI built on top of `@gitdb/client`. `GITDB_API_KEY` stays strictly server-side while browser clients interact with structured Express routes backed by GitDB (`app_users` and `app_notes` collections).

## Architecture

```text
examples/express/
├── public/                     # Zero-build interactive dark Workbench UI served at /
│   ├── index.html
│   ├── styles.css
│   └── app.js
└── src/
    ├── config/
    │   ├── env.config.ts       # Selective .env loader (avoids port 3000 collision with GitDB server)
    │   └── gitdb.config.ts     # GitDB client + typed UserModel & NoteModel setup
    ├── models/                 # @gitdb/client Schema definitions (app_users, app_notes)
    ├── validations/            # Declarative request params/query/body validators
    ├── middlewares/            # Auth (Cookie/Bearer), RBAC authorize(), rate limiter, validate, logger, security headers, errorHandler
    ├── services/               # AuthService, UserService, NoteService, SystemService
    ├── controllers/            # Thin HTTP controllers setting HttpOnly cookies & ETag headers
    ├── routes/                 # Modular Express Routers mounted under /api/v1
    ├── utils/                  # ApiError, ApiResponse, asyncHandler, scrypt + HMAC-SHA256 helpers, sanitize
    ├── app.ts                  # Express app factory (createExpressApp)
    └── server.ts               # Server entrypoint + graceful shutdown
```

## API Endpoints (`/api/v1`)

### System
- `GET /api/v1/health` — Express health + live GitDB `/health/ready` and collections probe

### Auth (`/api/v1/auth`)
- `POST /api/v1/auth/register` — Rate-limited signup (`scrypt` password hashing, auto-promotes first user to `admin`, issues `HttpOnly` cookie + Bearer token)
- `POST /api/v1/auth/login` — Rate-limited login persisting session `jti` on the user record in GitDB
- `GET /api/v1/auth/me` — Verify active session and inspect user record + `ETag`
- `POST /api/v1/auth/logout` — Revoke current session `jti` and clear cookie
- `POST /api/v1/auth/logout-all` — Revoke all active sessions for the signed-in user
- `POST /api/v1/auth/change-password` — Verify current password, update scrypt hash, and rotate sessions

### Users & RBAC (`/api/v1/users`)
- `PATCH /api/v1/users/me` — Update current user profile (`name`, `bio`) with optimistic `If-Match`
- `GET /api/v1/users` — `[admin only]` List users via bounded cursor pagination
- `GET /api/v1/users/:id` — `[admin only]` Inspect user document + `ETag`
- `PATCH /api/v1/users/:id/role` — `[admin only]` Update user role (`member` / `admin`)
- `PATCH /api/v1/users/:id/status` — `[admin only]` Activate or suspend account
- `DELETE /api/v1/users/:id` — `[admin only]` Delete user with `If-Match`

### Notes Workspace CRUD (`/api/v1/notes`)
- `POST /api/v1/notes` — Create a note owned by the authenticated user
- `GET /api/v1/notes` — List notes (`?scope=mine|all`, `?status=active|archived`; `scope=all` requires `admin`)
- `GET /api/v1/notes/:id` — Fetch single note (owner or `admin`) with `ETag`
- `PATCH /api/v1/notes/:id` — Update note requiring `If-Match` revision header (`412` on stale ETag)
- `DELETE /api/v1/notes/:id` — Delete note requiring `If-Match` revision header

## Running the App

1. Start GitDB server first (`pnpm dev` from repo root -> GitDB runs on `http://127.0.0.1:3000`), and create an API key in GitDB Studio with `collections:read`, `documents:read`, `documents:write`, and `documents:delete` scopes.
2. Add `GITDB_API_KEY="gdb_live_..."` to root `.env` (or `examples/express/.env`).
3. Start the Express workbench from repo root:

```bash
pnpm run dev:express
```

Or build and start explicitly:

```bash
pnpm --filter @gitdb/example-express build
pnpm --filter @gitdb/example-express start
```

Open `http://127.0.0.1:4000` in your browser to use the interactive Workbench UI and Live API Inspector.
