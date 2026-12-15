import { useState } from 'react';
import { AdminApiError, adminFetch, type ApiKeySummaryDto } from '../api/client.js';
import { IconCheck, IconCopy, IconKey, IconPlus, IconRefresh } from '../components/Icons.js';
import { LoadingSpinner, SkeletonRows } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

const AVAILABLE_SCOPES = [
  'collections:read',
  'documents:read',
  'documents:write',
  'documents:delete',
  'schemas:write',
] as const;

export function ApiKeysPage() {
  const {
    data,
    loading,
    refreshing,
    error: loadError,
    reload,
  } = useAsyncResource<{ keys: ApiKeySummaryDto[] }>(
    (signal) => adminFetch<{ keys: ApiKeySummaryDto[] }>('/admin/api-keys', { signal }),
    'api-keys',
    { fallbackError: 'Failed to load API keys.', clearOnScopeChange: false }
  );
  const keys = data?.keys ?? [];

  const [name, setName] = useState('');
  const [collectionsText, setCollectionsText] = useState('');
  const [scopes, setScopes] = useState<string[]>([
    'collections:read',
    'documents:read',
    'documents:write',
  ]);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [creating, setCreating] = useState(false);
  const [actionKeyId, setActionKeyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const toggleScope = (scope: string): void => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const handleCopySecret = (secret: string): void => {
    void navigator.clipboard?.writeText(secret);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 1800);
  };

  const handleCreate = async (): Promise<void> => {
    setActionError(null);
    setRevealedSecret(null);
    setCopiedKey(false);
    setCreating(true);
    try {
      const cols = collectionsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await adminFetch<{ key: ApiKeySummaryDto; plaintextKey: string }>(
        '/admin/api-keys',
        {
          method: 'POST',
          body: {
            name: name.trim(),
            scopes,
            ...(cols.length > 0 ? { collections: cols } : {}),
          },
        }
      );
      setRevealedSecret(res.plaintextKey);
      setName('');
      setCollectionsText('');
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to create API key.');
    } finally {
      setCreating(false);
    }
  };

  const handleRotate = async (id: string): Promise<void> => {
    setActionError(null);
    setRevealedSecret(null);
    setCopiedKey(false);
    setActionKeyId(id);
    try {
      const res = await adminFetch<{ plaintextKey: string }>(`/admin/api-keys/${id}/rotate`, {
        method: 'POST',
      });
      setRevealedSecret(res.plaintextKey);
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Rotate failed.');
    } finally {
      setActionKeyId(null);
    }
  };

  const handleRevoke = async (id: string): Promise<void> => {
    setActionError(null);
    setActionKeyId(id);
    try {
      await adminFetch(`/admin/api-keys/${id}/revoke`, { method: 'POST' });
      await reload({ clearStale: false });
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Revoke failed.');
    } finally {
      setActionKeyId(null);
    }
  };

  const displayError = actionError ?? loadError;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Scoped API Access Keys</h2>
          <p className="page-desc">
            Issue hashed application tokens stored in <span className="mono">.gitdb/auth.json</span>{' '}
            with least-privilege collection and operation scopes.
          </p>
        </div>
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
              <span>Refresh Keys</span>
            </>
          )}
        </button>
      </div>

      {displayError && <div className="banner banner-err">{displayError}</div>}

      {revealedSecret && (
        <div className="banner banner-warn">
          <div style={{ marginBottom: 8 }}>
            <strong>Copy this secret key now</strong> — GitDB hashes keys at rest and will not
            display this plaintext secret again:
          </div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <code
              className="mono"
              style={{
                background: 'rgba(0,0,0,0.35)',
                padding: '6px 10px',
                borderRadius: 6,
                userSelect: 'all',
              }}
            >
              {revealedSecret}
            </code>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => handleCopySecret(revealedSecret)}
            >
              {copiedKey ? <IconCheck size={13} /> : <IconCopy size={13} />}
              <span>{copiedKey ? 'Copied!' : 'Copy Key'}</span>
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0 }}>Issue New API Key</h3>
          <IconKey size={15} style={{ color: 'var(--text-muted)' }} />
        </div>
        <div className="grid-2">
          <div>
            <label htmlFor="keyName">Key Name</label>
            <input
              id="keyName"
              placeholder="e.g. express-backend"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="keyCols">Restrict Collections (comma-separated, optional)</label>
            <input
              id="keyCols"
              placeholder="users, orders (leave blank for all collections)"
              value={collectionsText}
              onChange={(e) => setCollectionsText(e.target.value)}
            />
          </div>
        </div>

        <label>Allowed Scopes</label>
        <div className="row" style={{ gap: 8 }}>
          {AVAILABLE_SCOPES.map((scope) => {
            const active = scopes.includes(scope);
            return (
              <button
                key={scope}
                type="button"
                className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                onClick={() => toggleScope(scope)}
              >
                {active && <IconCheck size={12} />}
                <span className="mono">{scope}</span>
              </button>
            );
          })}
        </div>

        <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!name.trim() || scopes.length === 0 || creating}
            onClick={() => void handleCreate()}
          >
            {creating ? (
              <>
                <LoadingSpinner size="sm" />
                <span>Creating Key…</span>
              </>
            ) : (
              <>
                <IconPlus size={14} />
                <span>Create API Key</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0 }}>Issued Keys ({loading ? '…' : keys.length})</h3>
        </div>
        {loading ? (
          <SkeletonRows rows={4} cols={3} label="Loading API keys..." />
        ) : keys.length === 0 ? (
          <div className="empty-state">No application API keys issued yet.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Prefix</th>
                <th>Scopes</th>
                <th>Collections</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{k.name}</td>
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                    {k.prefix}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      {k.scopes.map((s) => (
                        <span key={s} className="badge badge-neutral">
                          {s}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                    {k.collections?.join(', ') ?? '*'}
                  </td>
                  <td>
                    <span className={`badge ${k.revokedAt ? 'badge-err' : 'badge-ok'}`}>
                      {k.revokedAt ? 'Revoked' : 'Active'}
                    </span>
                  </td>
                  <td>
                    {!k.revokedAt && (
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={actionKeyId === k.id}
                          onClick={() => void handleRotate(k.id)}
                        >
                          {actionKeyId === k.id ? <LoadingSpinner size="sm" /> : 'Rotate'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={actionKeyId === k.id}
                          onClick={() => void handleRevoke(k.id)}
                        >
                          Revoke
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
