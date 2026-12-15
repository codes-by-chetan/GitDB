import { useState } from 'react';
import {
  AdminApiError,
  adminFetch,
  type CustomRoleDto,
  type DatabaseSummaryDto,
  type DbRoleAssignmentDto,
  type DbRolesResponseDto,
  type DbUserSummaryDto,
} from '../api/client.js';
import { IconPlus, IconRefresh, IconShield, IconTrash, IconUsers } from '../components/Icons.js';
import { LoadingSpinner, SkeletonRows } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

const MIN_DB_USER_PASSWORD_LENGTH = 8;

const CANONICAL_DB_ACTIONS = [
  'find',
  'insert',
  'update',
  'remove',
  'listCollections',
  'createCollection',
  'dropCollection',
  'createIndex',
  'modifySchema',
  'createUser',
  'grantRole',
] as const;

const BUILTIN_FALLBACK_ROLES = [
  'read',
  'readWrite',
  'dbAdmin',
  'userAdmin',
  'dbOwner',
  'readAnyDatabase',
  'readWriteAnyDatabase',
  'dbAdminAnyDatabase',
  'userAdminAnyDatabase',
  'clusterAdmin',
] as const;

interface SecurityOverviewData {
  databases: DatabaseSummaryDto[];
  users: DbUserSummaryDto[];
  roles: DbRolesResponseDto;
}

export function SecurityUsersPage() {
  const [authDbFilter, setAuthDbFilter] = useState<string>('');

  const {
    data,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<SecurityOverviewData>(
    async (signal) => {
      const qs = authDbFilter ? `?authDatabase=${encodeURIComponent(authDbFilter)}` : '';
      const [dbRes, usersRes, rolesRes] = await Promise.all([
        adminFetch<{ databases: DatabaseSummaryDto[] }>('/admin/databases', { signal }),
        adminFetch<{ users: DbUserSummaryDto[] }>(`/admin/security/users${qs}`, { signal }),
        adminFetch<DbRolesResponseDto>('/admin/security/roles', { signal }),
      ]);
      return {
        databases: dbRes.databases,
        users: usersRes.users,
        roles: rolesRes,
      };
    },
    `security-users:${authDbFilter || 'all'}`,
    { fallbackError: 'Failed to load database users and roles.', clearOnScopeChange: true }
  );

  const databases = data?.databases ?? [];
  const users = data?.users ?? [];
  const builtInRoles = data?.roles.builtInRoles ?? [];
  const customRoles = data?.roles.customRoles ?? [];
  const availableDbActions = data?.roles.availableActions ?? [...CANONICAL_DB_ACTIONS];

  // Create user form state
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newAuthDb, setNewAuthDb] = useState('default');
  const [newRoleName, setNewRoleName] = useState('readWrite');
  const [newRoleTargetDb, setNewRoleTargetDb] = useState('default');
  const [pendingRoles, setPendingRoles] = useState<DbRoleAssignmentDto[]>([
    { role: 'readWrite', db: 'default' },
  ]);
  const [creatingUser, setCreatingUser] = useState(false);

  // Per-user mutation state
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [editingRolesUser, setEditingRolesUser] = useState<DbUserSummaryDto | null>(null);
  const [editRoleName, setEditRoleName] = useState('read');
  const [editRoleDb, setEditRoleDb] = useState('default');
  const [rotatePasswordUser, setRotatePasswordUser] = useState<DbUserSummaryDto | null>(null);
  const [rotatedPasswordText, setRotatedPasswordText] = useState('');

  // Custom role form state
  const [customRoleName, setCustomRoleName] = useState('');
  const [customRoleDb, setCustomRoleDb] = useState('default');
  const [customPrivCollection, setCustomPrivCollection] = useState('*');
  const [customPrivActions, setCustomPrivActions] = useState<string[]>(['find', 'insert']);
  const [creatingRole, setCreatingRole] = useState(false);
  const [deletingRoleKey, setDeletingRoleKey] = useState<string | null>(null);

  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const availableRoleOptions = Array.from(
    new Set([
      ...builtInRoles.map((r) => r.role),
      ...customRoles.map((r) => r.role),
      ...BUILTIN_FALLBACK_ROLES,
    ])
  );

  const handleAddPendingRole = (): void => {
    const cleanRole = newRoleName.trim();
    const cleanDb = newRoleTargetDb.trim() || 'default';
    if (!cleanRole) return;
    if (pendingRoles.some((r) => r.role === cleanRole && r.db === cleanDb)) return;
    setPendingRoles((prev) => [...prev, { role: cleanRole, db: cleanDb }]);
  };

  const handleCreateUser = async (): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    const username = newUsername.trim();
    if (!username) {
      setActionError('Username is required to create a database user.');
      return;
    }
    if (newPassword.length < MIN_DB_USER_PASSWORD_LENGTH) {
      setActionError(
        `Database user password must be at least ${MIN_DB_USER_PASSWORD_LENGTH} characters (currently ${newPassword.length}).`
      );
      return;
    }
    setCreatingUser(true);
    try {
      const roles =
        pendingRoles.length > 0
          ? pendingRoles
          : [{ role: newRoleName, db: newRoleTargetDb.trim() || 'default' }];
      const res = await adminFetch<{ user: DbUserSummaryDto }>('/admin/security/users', {
        method: 'POST',
        body: {
          username,
          password: newPassword,
          authDatabase: newAuthDb.trim() || 'default',
          roles,
        },
      });
      setNewUsername('');
      setNewPassword('');
      setActionMessage(`Created database user "${res.user.username}" (${res.user.authDatabase}).`);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to create user.');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUserDisabled = async (user: DbUserSummaryDto): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    setBusyUserId(user.id);
    try {
      await adminFetch(`/admin/security/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        body: { disabled: !user.disabled },
      });
      setActionMessage(
        `${user.disabled ? 'Enabled' : 'Disabled'} database user "${user.username}".`
      );
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to update user status.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRotatePassword = async (): Promise<void> => {
    if (!rotatePasswordUser) return;
    setActionError(null);
    setActionMessage(null);
    if (rotatedPasswordText.length < MIN_DB_USER_PASSWORD_LENGTH) {
      setActionError(
        `Rotated password must be at least ${MIN_DB_USER_PASSWORD_LENGTH} characters.`
      );
      return;
    }
    setBusyUserId(rotatePasswordUser.id);
    try {
      await adminFetch(`/admin/security/users/${encodeURIComponent(rotatePasswordUser.id)}`, {
        method: 'PATCH',
        body: { password: rotatedPasswordText },
      });
      setActionMessage(`Rotated password for "${rotatePasswordUser.username}".`);
      setRotatePasswordUser(null);
      setRotatedPasswordText('');
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Password rotation failed.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSaveEditedRoles = async (): Promise<void> => {
    if (!editingRolesUser) return;
    setActionError(null);
    setActionMessage(null);
    setBusyUserId(editingRolesUser.id);
    try {
      await adminFetch(`/admin/security/users/${encodeURIComponent(editingRolesUser.id)}`, {
        method: 'PATCH',
        body: { roles: editingRolesUser.roles },
      });
      setActionMessage(`Updated roles for "${editingRolesUser.username}".`);
      setEditingRolesUser(null);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to update user roles.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (user: DbUserSummaryDto): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    setBusyUserId(user.id);
    try {
      await adminFetch(`/admin/security/users/${encodeURIComponent(user.id)}`, {
        method: 'DELETE',
      });
      setActionMessage(`Deleted database user "${user.username}".`);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to delete user.');
    } finally {
      setBusyUserId(null);
    }
  };

  const toggleCustomAction = (action: string): void => {
    setCustomPrivActions((prev) =>
      prev.includes(action) ? prev.filter((a) => a !== action) : [...prev, action]
    );
  };

  const handleCreateCustomRole = async (): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    const cleanRoleName = customRoleName.trim();
    if (!cleanRoleName) {
      setActionError('Role name is required to create a custom role.');
      return;
    }
    if (customPrivActions.length === 0) {
      setActionError('Select at least one permitted DbAction.');
      return;
    }
    setCreatingRole(true);
    try {
      const colTrimmed = customPrivCollection.trim();
      const dbTarget = customRoleDb.trim() || 'default';
      const validActions = customPrivActions.filter((a) => availableDbActions.includes(a));
      const res = await adminFetch<{ role: CustomRoleDto }>('/admin/security/roles', {
        method: 'POST',
        body: {
          role: cleanRoleName,
          db: dbTarget,
          privileges: [
            {
              resource: {
                db: dbTarget,
                ...(colTrimmed && colTrimmed !== '*'
                  ? { collection: colTrimmed }
                  : { collection: '*' }),
              },
              actions: validActions,
            },
          ],
        },
      });
      setCustomRoleName('');
      setActionMessage(`Created custom role "${res.role.db}.${res.role.role}".`);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to create custom role.');
    } finally {
      setCreatingRole(false);
    }
  };

  const handleDeleteCustomRole = async (db: string, role: string): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    const key = `${db}:${role}`;
    setDeletingRoleKey(key);
    try {
      await adminFetch(
        `/admin/security/roles/${encodeURIComponent(db)}/${encodeURIComponent(role)}`,
        { method: 'DELETE' }
      );
      setActionMessage(`Deleted custom role "${db}.${role}".`);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to delete custom role.');
    } finally {
      setDeletingRoleKey(null);
    }
  };

  const displayError = actionError ?? loadError;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Database Users &amp; RBAC Roles</h2>
          <p className="page-desc">
            Manage MongoDB-style database accounts, built-in and custom collection-scoped roles in{' '}
            <span className="mono">.gitdb/auth.json</span>.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <select
            aria-label="Filter by Auth Database"
            value={authDbFilter}
            onChange={(e) => setAuthDbFilter(e.target.value)}
            style={{ width: 'auto', minWidth: 160 }}
          >
            <option value="">All auth databases</option>
            {databases.map((db) => (
              <option key={db.name} value={db.name}>
                {db.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            disabled={loading || refreshing}
            onClick={() => void reload({ clearStale: false })}
          >
            {loading || refreshing ? (
              <>
                <LoadingSpinner size="sm" />
                <span>Refreshing…</span>
              </>
            ) : (
              <>
                <IconRefresh size={14} />
                <span>Refresh</span>
              </>
            )}
          </button>
        </div>
      </div>

      {displayError && <div className="banner banner-err">{displayError}</div>}
      {actionMessage && <div className="banner banner-ok">{actionMessage}</div>}

      {/* Create DB User Card */}
      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0 }}>Create Database User</h3>
          <IconUsers size={15} style={{ color: 'var(--text-muted)' }} />
        </div>

        <div className="grid-3">
          <div>
            <label htmlFor="dbUsername">Username</label>
            <input
              id="dbUsername"
              placeholder="e.g. svc_orders"
              value={newUsername}
              disabled={creatingUser}
              onChange={(e) => setNewUsername(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="dbPassword">Password (min {MIN_DB_USER_PASSWORD_LENGTH} chars)</label>
            <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input
                id="dbPassword"
                type={showNewPassword ? 'text' : 'password'}
                placeholder={`Strong password (min ${MIN_DB_USER_PASSWORD_LENGTH} chars)...`}
                value={newPassword}
                disabled={creatingUser}
                onChange={(e) => setNewPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateUser();
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowNewPassword((v) => !v)}
              >
                {showNewPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <div
              className="mono"
              style={{
                marginTop: 4,
                fontSize: 11,
                color:
                  newPassword.length >= MIN_DB_USER_PASSWORD_LENGTH
                    ? 'var(--success)'
                    : 'var(--text-muted)',
              }}
            >
              {newPassword.length >= MIN_DB_USER_PASSWORD_LENGTH
                ? `${newPassword.length} chars (ready)`
                : `${newPassword.length}/${MIN_DB_USER_PASSWORD_LENGTH} chars minimum`}
            </div>
          </div>
          <div>
            <label htmlFor="dbAuthDb">Auth Database</label>
            <select
              id="dbAuthDb"
              value={newAuthDb}
              disabled={creatingUser}
              onChange={(e) => setNewAuthDb(e.target.value)}
            >
              {databases.length > 0 ? (
                databases.map((db) => (
                  <option key={db.name} value={db.name}>
                    {db.name}
                  </option>
                ))
              ) : (
                <option value="default">default</option>
              )}
              <option value="admin">admin</option>
            </select>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <label>Role Assignments</label>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <select
              aria-label="Role to add"
              value={newRoleName}
              onChange={(e) => setNewRoleName(e.target.value)}
              style={{ width: 'auto', minWidth: 160 }}
            >
              {availableRoleOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <input
              aria-label="Target database for role"
              placeholder="Target DB (or * for cluster)"
              value={newRoleTargetDb}
              onChange={(e) => setNewRoleTargetDb(e.target.value)}
              style={{ width: 180 }}
            />
            <button type="button" className="btn btn-sm" onClick={handleAddPendingRole}>
              <IconPlus size={12} />
              <span>Add Role</span>
            </button>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {pendingRoles.map((r, idx) => (
              <span key={`${r.db}:${r.role}`} className="badge badge-accent mono">
                {r.db}.{r.role}
                <button
                  type="button"
                  aria-label={`Remove ${r.db}.${r.role}`}
                  className="btn-ghost"
                  style={{
                    border: 'none',
                    color: 'inherit',
                    cursor: 'pointer',
                    marginLeft: 6,
                    padding: 0,
                  }}
                  onClick={() => setPendingRoles((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>

        <div className="row" style={{ marginTop: 14, justifyContent: 'space-between' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={creatingUser}
            onClick={() => void handleCreateUser()}
          >
            {creatingUser ? (
              <>
                <LoadingSpinner size="sm" />
                <span>Creating User…</span>
              </>
            ) : (
              <>
                <IconPlus size={14} />
                <span>Create Database User</span>
              </>
            )}
          </button>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {!newUsername.trim()
              ? 'Enter a username to assign roles.'
              : newPassword.length < MIN_DB_USER_PASSWORD_LENGTH
                ? `Password needs at least ${MIN_DB_USER_PASSWORD_LENGTH} characters.`
                : `Ready to create "${newUsername.trim()}" with ${
                    pendingRoles.length > 0 ? pendingRoles.length : 1
                  } role(s).`}
          </span>
        </div>
      </div>

      {/* Modals / Inline Editors for Rotate Password & Edit Roles */}
      {rotatePasswordUser && (
        <div className="card" style={{ borderColor: 'var(--border-accent)' }}>
          <div className="card-header">
            <h3 style={{ margin: 0 }}>
              Rotate Password · <span className="mono">{rotatePasswordUser.username}</span>
            </h3>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setRotatePasswordUser(null);
                setRotatedPasswordText('');
              }}
            >
              Cancel
            </button>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <input
              type="password"
              placeholder={`New strong password (min ${MIN_DB_USER_PASSWORD_LENGTH} chars)...`}
              value={rotatedPasswordText}
              disabled={busyUserId === rotatePasswordUser.id}
              onChange={(e) => setRotatedPasswordText(e.target.value)}
              style={{ maxWidth: 320 }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                rotatedPasswordText.length < MIN_DB_USER_PASSWORD_LENGTH ||
                busyUserId === rotatePasswordUser.id
              }
              onClick={() => void handleRotatePassword()}
            >
              {busyUserId === rotatePasswordUser.id ? (
                <LoadingSpinner size="sm" label="Saving…" />
              ) : (
                'Update Password'
              )}
            </button>
          </div>
        </div>
      )}

      {editingRolesUser && (
        <div className="card" style={{ borderColor: 'var(--border-accent)' }}>
          <div className="card-header">
            <h3 style={{ margin: 0 }}>
              Edit Roles · <span className="mono">{editingRolesUser.username}</span>
            </h3>
            <button type="button" className="btn btn-sm" onClick={() => setEditingRolesUser(null)}>
              Cancel
            </button>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {editingRolesUser.roles.map((r, idx) => (
              <span key={`${r.db}:${r.role}:${idx}`} className="badge badge-accent mono">
                {r.db}.{r.role}
                <button
                  type="button"
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'inherit',
                    cursor: 'pointer',
                    marginLeft: 6,
                    padding: 0,
                  }}
                  onClick={() =>
                    setEditingRolesUser((prev) =>
                      prev ? { ...prev, roles: prev.roles.filter((_, i) => i !== idx) } : null
                    )
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <select
              value={editRoleName}
              onChange={(e) => setEditRoleName(e.target.value)}
              style={{ width: 'auto', minWidth: 150 }}
            >
              {availableRoleOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <input
              value={editRoleDb}
              onChange={(e) => setEditRoleDb(e.target.value)}
              placeholder="db"
              style={{ width: 140 }}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setEditingRolesUser((prev) => {
                  if (!prev) return null;
                  const cleanDb = editRoleDb.trim() || 'default';
                  if (prev.roles.some((r) => r.role === editRoleName && r.db === cleanDb)) {
                    return prev;
                  }
                  return { ...prev, roles: [...prev.roles, { role: editRoleName, db: cleanDb }] };
                })
              }
            >
              Add Role
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busyUserId === editingRolesUser.id || editingRolesUser.roles.length === 0}
              onClick={() => void handleSaveEditedRoles()}
            >
              {busyUserId === editingRolesUser.id ? (
                <LoadingSpinner size="sm" label="Saving…" />
              ) : (
                'Save Roles'
              )}
            </button>
          </div>
        </div>
      )}

      {/* Database Users Table */}
      <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 18 }}>
        <div className="studio-pane-head">
          <span className="stat-label">Database Users ({loading ? '…' : users.length})</span>
        </div>
        {loading ? (
          <SkeletonRows rows={4} cols={3} label="Loading database users..." />
        ) : users.length === 0 ? (
          <div className="empty-state">
            No database users defined yet. Create one above to authenticate Data API callers with
            MongoDB-style RBAC credentials.
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Username</th>
                <th>Auth DB</th>
                <th>Roles</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isBusy = busyUserId === u.id;
                return (
                  <tr key={u.id}>
                    <td style={{ fontWeight: 600 }}>{u.username}</td>
                    <td className="mono">{u.authDatabase}</td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        {u.roles.map((r) => (
                          <span key={`${r.db}:${r.role}`} className="badge badge-neutral mono">
                            {r.db}.{r.role}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      {u.disabled ? (
                        <span className="badge badge-err">Disabled</span>
                      ) : (
                        <span className="badge badge-ok">Active</span>
                      )}
                    </td>
                    <td>
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusy}
                          onClick={() =>
                            setEditingRolesUser({ ...u, roles: u.roles.map((r) => ({ ...r })) })
                          }
                        >
                          Roles
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusy}
                          onClick={() => {
                            setRotatePasswordUser(u);
                            setRotatedPasswordText('');
                          }}
                        >
                          Password
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleToggleUserDisabled(u)}
                        >
                          {u.disabled ? 'Enable' : 'Disable'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`Delete user ${u.username}`}
                          title={`Delete user ${u.username}`}
                          disabled={isBusy}
                          onClick={() => void handleDeleteUser(u)}
                        >
                          {isBusy ? <LoadingSpinner size="sm" /> : <IconTrash size={12} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Custom Role Builder & Reference */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 style={{ margin: 0 }}>Create Custom Collection Role</h3>
            <IconShield size={15} style={{ color: 'var(--text-muted)' }} />
          </div>
          <div className="grid-3">
            <div>
              <label htmlFor="customRoleName">Role Name</label>
              <input
                id="customRoleName"
                placeholder="e.g. ordersReader"
                value={customRoleName}
                disabled={creatingRole}
                onChange={(e) => setCustomRoleName(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="customRoleDb">Database</label>
              <input
                id="customRoleDb"
                value={customRoleDb}
                disabled={creatingRole}
                onChange={(e) => setCustomRoleDb(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="customRoleCol">Collection (* for all)</label>
              <input
                id="customRoleCol"
                value={customPrivCollection}
                disabled={creatingRole}
                onChange={(e) => setCustomPrivCollection(e.target.value)}
              />
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <label style={{ margin: 0 }}>Permitted Actions ({customPrivActions.length})</label>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={creatingRole}
                  onClick={() => setCustomPrivActions([...availableDbActions])}
                >
                  Select All
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={creatingRole}
                  onClick={() => setCustomPrivActions([])}
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {availableDbActions.map((action) => (
                <label key={action} className="check-pill">
                  <input
                    type="checkbox"
                    checked={customPrivActions.includes(action)}
                    onChange={() => toggleCustomAction(action)}
                  />
                  <span className="mono">{action}</span>
                </label>
              ))}
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={creatingRole}
              onClick={() => void handleCreateCustomRole()}
            >
              {creatingRole ? (
                <LoadingSpinner size="sm" label="Creating Role…" />
              ) : (
                'Save Custom Role'
              )}
            </button>
          </div>
        </div>

        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="studio-pane-head">
            <span className="stat-label">
              Custom Roles ({loading ? '…' : customRoles.length}) · Built-in ({builtInRoles.length})
            </span>
          </div>
          {loading ? (
            <SkeletonRows rows={4} cols={2} label="Loading roles..." />
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Scope / Privileges</th>
                  <th style={{ width: 80 }} />
                </tr>
              </thead>
              <tbody>
                {customRoles.map((cr) => {
                  const k = `${cr.db}:${cr.role}`;
                  const busy = deletingRoleKey === k;
                  return (
                    <tr key={k}>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        {cr.db}.{cr.role}
                      </td>
                      <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                        {cr.privileges
                          .map(
                            (p) =>
                              `${p.resource.db}.${p.resource.collection ?? '*'}: [${p.actions.join(', ')}]`
                          )
                          .join(' | ')}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={busy}
                          onClick={() => void handleDeleteCustomRole(cr.db, cr.role)}
                        >
                          {busy ? <LoadingSpinner size="sm" /> : 'Delete'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {builtInRoles.map((br) => (
                  <tr key={`builtin:${br.role}`}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {br.role} <span className="badge badge-neutral">built-in</span>
                    </td>
                    <td colSpan={2} style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>
                      {br.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
