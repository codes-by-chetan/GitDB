import { GitDB, Schema } from '@gitdb/client';

/**
 * Server-only GitDB helper for Next.js Route Handlers and Server Components.
 * NEVER import this module inside `'use client'` components and NEVER store keys in `NEXT_PUBLIC_*`.
 */
function assertServerEnvironment(): void {
  if (typeof window !== 'undefined') {
    throw new Error('GitDB client helper must never be imported in browser/client components.');
  }
}

export const noteSchema = new Schema({
  title: { type: String, required: true, minLength: 2 },
  content: { type: String, required: true },
});

export function getNotesModel() {
  assertServerEnvironment();
  const endpoint = process.env['GITDB_URL'] ?? 'http://127.0.0.1:3000';
  const apiKey = process.env['GITDB_API_KEY'];
  if (!apiKey) {
    throw new Error('Missing GITDB_API_KEY in server environment.');
  }
  const db = new GitDB({ endpoint, apiKey });
  return db.model('notes', noteSchema);
}
