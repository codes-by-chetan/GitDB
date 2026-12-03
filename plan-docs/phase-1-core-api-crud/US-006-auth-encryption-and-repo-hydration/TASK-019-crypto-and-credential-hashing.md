# TASK-019: Implement AES-256-GCM Crypto & Credential Hashing

- **Status:** Pending
- **User Story:** [US-006](./US-006-auth-encryption-and-repo-hydration.md)
- **Phase:** Phase 1 — Functional API-Backed CRUD
- **Blocked By:** `US-002`, `US-003`
- **Target Files:** `apps/server/src/auth/crypto.ts`, `apps/server/tests/crypto.test.ts`

---

## Objective
Provide native Node.js `node:crypto` primitives (zero native C++ addon risk on lightweight Alpine containers) for encrypting `.gitdb/secrets.enc.json` / optional host PAT cache and hashing admin passwords & API keys.

## Detailed Implementation Steps
1. **Key parsing (`GITDB_ENCRYPTION_KEY`):**
   - Accept 32-byte hex (64 chars) or base64 encoded key; validate exact 256-bit key length and reject weak/empty keys clearly.
2. **Authenticated Encryption (`encryptJson` / `decryptJson`):**
   - Use `aes-256-gcm` with fresh 12-byte random `crypto.randomBytes(12)` IV per encryption and AAD binding context (e.g. `'gitdb:secrets:v1'` or `'gitdb:host-pat:v1'`).
   - Return/verify `{ version: 1, algorithm: 'aes-256-gcm', iv, tag, ciphertext }`; surface clear `ConfigurationError` on missing/mismatched `GITDB_ENCRYPTION_KEY`.
3. **Password Hashing:**
   - Use `crypto.scrypt` with per-password random 16-byte salt and hardened parameters (`N=16384` or `32768`, `r=8`, `p=1`, checked against 512 MB memory budget!) and `crypto.timingSafeEqual` verification.
4. **Application API Keys:**
   - Generate high-entropy keys (e.g. `gdb_live_<id>_<random>`) and store only `id`, `prefix`, and salted SHA-256 / scrypt hash in `.gitdb/auth.json` so raw keys are shown once at creation and never persisted.

## Test Plan
- Test AES-256-GCM round-trip, wrong-key failure, tampered ciphertext/tag failure, and AAD mismatch failure.
- Test scrypt password hashing + `timingSafeEqual` and API key prefix/hash verification.
