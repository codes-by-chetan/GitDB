import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch, type ApiKeySummaryDto } from '../api/client.js';

const AVAILABLE_SCOPES = [
  'collections:read',
  'documents:read',
  'documents:write',
  'documents:delete',
] as const;

export function ApiKeysPage() {
  const [keys, setKeys] = useState<ApiKeySummaryDto[]>([]);
  const [name, setName] = useState('');
  const [collectionsText, setCollectionsText] = useState('');
  const [scopes, setScopes] = useState<string[]>([
    'collections:read',
    'documents:read',
    'documents:write',
  ]);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadKeys = useCallback(async () => {
    const res = await adminFetch<{ keys: ApiKeySummaryDto[] }>('/admin/api-keys');
    setKeys(res.keys);
  }, []);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const toggleScope = (scope: string): void => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const handleCreate = async (): Promise<void> => {
    setError(null);
    setRevealedSecret(null);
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
      await loadKeys();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create API key.');
    }
  };

  const handleRotate = async (id: string): Promise<void> => {
    setError(null);
    setRevealedSecret(null);
    try {
      const res = await adminFetch<{ plaintextKey: string }>(`/admin/api-keys/${id}/rotate`, {
        method: 'POST',
      });
      setRevealedSecret(res.plaintextKey);
      await loadKeys();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Rotate failed.');
    }
  };

  const handleRevoke = async (id: string): Promise<void> => {
    setError(null);
    try {
      await adminFetch(`/admin/api-keys/${id}/revoke`, { method: 'POST' });
      await loadKeys();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Revoke failed.');
    }
  };

  return (
    <div>
      <h2>API Access Keys</h2>
      {error && <div className="banner banner-err">{error}</div>}

      {revealedSecret && (
        <div className="banner banner-warn">
          <strong>Copy this secret key now — it is shown once and never stored retrievably:</strong>
          <div className="row" style={{ marginTop: 8 }}>
            <code className="mono">{revealedSecret}</code>
            <button
              type="button"
              className="btn"
              onClick={() => void navigator.clipboard?.writeText(revealedSecret)}
            >
              Copy
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <h3>Issue New Scoped API Key</h3>
        <div className="grid-2">
          <div>
            <label htmlFor="keyName">Key Name</label>
            <input
              id="keyName"
              placeholder="backend-service"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="keyCols">Restrict Collections (comma-separated, optional)</label>
            <input
              id="keyCols"
              placeholder="users, orders (leave blank for all)"
              value={collectionsText}
              onChange={(e) => setCollectionsText(e.target.value)}
            />
          </div>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          {AVAILABLE_SCOPES.map((scope) => (
            <button
              key={scope}
              type="button"
              className={`btn ${scopes.includes(scope) ? 'btn-primary' : ''}`}
              onClick={() => toggleScope(scope)}
            >
              {scope}
            </button>
          ))}
        </div>
        <div style={{ marginTop: 14 }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!name.trim() || scopes.length === 0}
            onClick={() => void handleCreate()}
          >
            Create API Key
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Issued Keys</h3>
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
                <td>{k.name}</td>
                <td className="mono">{k.prefix}</td>
                <td className="mono">{k.scopes.join(', ')}</td>
                <td className="mono">{k.collections?.join(', ') ?? '*'}</td>
                <td>
                  <span className={`badge ${k.revokedAt ? 'badge-err' : 'badge-ok'}`}>
                    {k.revokedAt ? 'Revoked' : 'Active'}
                  </span>
                </td>
                <td className="row">
                  {!k.revokedAt && (
                    <>
                      <button type="button" className="btn" onClick={() => void handleRotate(k.id)}>
                        Rotate
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => void handleRevoke(k.id)}
                      >
                        Revoke
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
