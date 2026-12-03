# TASK-035: Build First-Run Setup Wizard & GitHub Connection Pages

- **Status:** Pending
- **User Story:** [US-010](./US-010-react-admin-dashboard.md)
- **Phase:** Phase 2 — SDK and Dashboard
- **Blocked By:** `TASK-034`
- **Target Files:** `apps/admin/src/pages/SetupPage.tsx`, `apps/admin/src/pages/GitHubConnectionPage.tsx`

---

## Objective
Build the cold-start setup wizard and ongoing GitHub Connection management page honoring env-var pre-configuration and private-repo enforcement.

## Detailed Implementation Steps
1. **Setup Wizard (`SetupPage.tsx`):**
   - Step 1 (if `!setupState.hasEnvPat`): Prompt for fine-grained GitHub PAT with link/instructions for minimum Contents permissions; verify token before advancing. If `hasEnvPat === true`, display `"Using GITDB_GITHUB_PAT from environment"` and skip PAT entry.
   - Step 2 (if `!setupState.hasRepo`): Fetch `GET /admin/github/repositories`, clearly flagging `Private` vs `Public` (disabling public repo selection when credential storage is enabled or offering "Create Private GitDB Repository" flow) and branch selector.
   - Step 3: Trigger `POST /admin/setup` and show whether existing `.gitdb/` state (schemas, settings, API keys) was hydrated or freshly initialized.
2. **GitHub Connection (`GitHubConnectionPage.tsx`):**
   - Display masked token, active owner/repo/branch, permission check badge, and replace-PAT / re-verify actions.

## Verification
- Component/integration test Setup Wizard transitions for both empty-env cold start and env-PAT cold start.
