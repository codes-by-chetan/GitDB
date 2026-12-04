# TASK-109: Eliminate Stale Renders & Add Loading Spinners Across Admin UI

- **Status:** Done
- **User Story:** [US-033](./US-033-admin-ui-loading-ux-and-v1-gate.md)
- **Phase:** Phase 10 — MongoDB-Style Access Control, IP Whitelisting & Admin Studio UX Gate
- **Blocked By:** `US-019` (`TASK-109` can begin immediately!)
- **Target Files:** `apps/admin/src/components/Loading.tsx`, `apps/admin/src/pages/*.tsx`, `apps/admin/src/styles.css`

---

## Objective
Fix the stale-data-while-loading bug and add clear, accessible spinners/skeletons across all GitDB Admin Studio pages and actions.

## Detailed Implementation Steps
1. Create reusable UI primitives & hook in `apps/admin/src/components/Loading.tsx` & `apps/admin/src/state/useAsyncResource.ts`:
   - `LoadingSpinner` (CSS border spinner + `aria-live="polite"` status label), `SkeletonRows`, `LoadingOverlay`.
   - Race-safe async loader using `AbortController` + monotonic `requestIdRef` so superseded fetches (e.g., rapidly clicking Collection A -> Collection B) can never overwrite newer UI state!
2. Fix scope-change stale state in **`CollectionsPage.tsx`**:
   - When switching `selectedDb` or `selectedCollection` (or changing cursor/filter), immediately clear `docs`, `activeDoc`, `docEditorText`, and `nextCursor`, set `loadingDocs = true`, and render `SkeletonRows` + `LoadingSpinner` in the Documents & Document Inspector panes.
   - Show inline spinner while saving Schema, committing Document (`Commit (If-Match)`), or deleting (`Delete`).
3. Audit & apply explicit loading / refreshing indicators across ALL remaining pages (`OverviewPage`, `ApiKeysPage`, `CacheMemoryPage`, `LogsPage`, `SettingsPage`, `StoragePage`, `SyncPage`, `GitHubConnectionPage`) so initial loads render skeletons instead of empty zeros (`0`), and manual refreshes show a spinning refresh state without stale-confusion.

## Test Plan
- Component & browser verification tests confirming switching from Collection A to Collection B during a delayed response clears Collection A rows immediately, renders loading spinner, and discards late Collection A responses cleanly.
