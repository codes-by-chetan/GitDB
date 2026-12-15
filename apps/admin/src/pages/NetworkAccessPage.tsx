import { useEffect, useState } from 'react';
import {
  AdminApiError,
  adminFetch,
  type IpAllowlistRuleDto,
  type IpRuleScopeDto,
  type NetworkAclModeDto,
  type NetworkPolicyResponseDto,
} from '../api/client.js';
import { IconGlobe, IconPlus, IconRefresh, IconShield, IconTrash } from '../components/Icons.js';
import { LoadingSpinner, SkeletonRows } from '../components/Loading.js';
import { useAsyncResource } from '../state/useAsyncResource.js';

type TtlPreset = 'permanent' | '6h' | '24h' | '7d';

function computeExpiresAt(preset: TtlPreset): string | undefined {
  if (preset === 'permanent') return undefined;
  const hours = preset === '6h' ? 6 : preset === '24h' ? 24 : 24 * 7;
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

export function NetworkAccessPage() {
  const {
    data: policy,
    loading,
    refreshing,
    error: loadError,
    reload,
    setData: setPolicyData,
  } = useAsyncResource<NetworkPolicyResponseDto>(
    (signal) => adminFetch<NetworkPolicyResponseDto>('/admin/security/network', { signal }),
    'security-network',
    { fallbackError: 'Failed to load network IP allowlist.', clearOnScopeChange: false }
  );

  const [cidrInput, setCidrInput] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const [scopeInput, setScopeInput] = useState<IpRuleScopeDto>('all');
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>('permanent');

  const [trustedProxiesText, setTrustedProxiesText] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);
  const [lockoutPromptAction, setLockoutPromptAction] = useState<{
    label: string;
    executeConfirmed: () => Promise<void>;
  } | null>(null);

  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!policy) return;
    setTrustedProxiesText(policy.trustedProxyCidrs.join(', '));
  }, [policy]);

  const detectedIp = policy?.detectedClientIp ?? '';
  const suggestedMyIpCidr = detectedIp
    ? detectedIp.includes(':')
      ? `${detectedIp}/128`
      : `${detectedIp}/32`
    : '';

  const handleAddRule = async (overrideCidr?: string, overrideComment?: string): Promise<void> => {
    const cidr = (overrideCidr ?? cidrInput).trim();
    if (!cidr) return;
    setActionError(null);
    setActionMessage(null);
    setLockoutPromptAction(null);
    setSavingRule(true);
    try {
      const expiresAt = computeExpiresAt(ttlPreset);
      const updated = await adminFetch<NetworkPolicyResponseDto>('/admin/security/network/rules', {
        method: 'POST',
        body: {
          cidr,
          scope: scopeInput,
          comment: (overrideComment ?? commentInput).trim() || undefined,
          ...(expiresAt ? { expiresAt } : {}),
        },
      });
      setPolicyData(updated);
      if (!overrideCidr) {
        setCidrInput('');
        setCommentInput('');
        setTtlPreset('permanent');
      }
      setActionMessage(`Added allowlist rule ${cidr}.`);
    } catch (err) {
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to add CIDR rule.');
    } finally {
      setSavingRule(false);
    }
  };

  const applySettingsUpdate = async (
    nextMode: NetworkAclModeDto,
    confirmSelfLockout = false
  ): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    setSavingSettings(true);
    try {
      const proxies = trustedProxiesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await adminFetch<NetworkPolicyResponseDto>(
        '/admin/security/network/settings',
        {
          method: 'PUT',
          body: {
            mode: nextMode,
            trustedProxyCidrs: proxies,
            ...(confirmSelfLockout ? { confirmSelfLockout: true } : {}),
          },
        }
      );
      setPolicyData(updated);
      setLockoutPromptAction(null);
      setActionMessage(`Saved network policy (mode=${updated.mode}).`);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409 && !confirmSelfLockout) {
        setLockoutPromptAction({
          label: `Enforce mode="${nextMode}" even though your current IP (${detectedIp}) is not matched yet`,
          executeConfirmed: () => applySettingsUpdate(nextMode, true),
        });
      }
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to update ACL mode.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleRule = async (
    rule: IpAllowlistRuleDto,
    confirmSelfLockout = false
  ): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    setBusyRuleId(rule.id);
    try {
      const updated = await adminFetch<NetworkPolicyResponseDto>(
        `/admin/security/network/rules/${encodeURIComponent(rule.id)}`,
        {
          method: 'PATCH',
          body: {
            enabled: !rule.enabled,
            ...(confirmSelfLockout ? { confirmSelfLockout: true } : {}),
          },
        }
      );
      setPolicyData(updated);
      setLockoutPromptAction(null);
      setActionMessage(`${rule.enabled ? 'Disabled' : 'Enabled'} allowlist rule ${rule.cidr}.`);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409 && !confirmSelfLockout) {
        setLockoutPromptAction({
          label: `Disable rule ${rule.cidr} even though it blocks your current IP (${detectedIp})`,
          executeConfirmed: () => handleToggleRule(rule, true),
        });
      }
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to update rule.');
    } finally {
      setBusyRuleId(null);
    }
  };

  const handleDeleteRule = async (
    rule: IpAllowlistRuleDto,
    confirmSelfLockout = false
  ): Promise<void> => {
    setActionError(null);
    setActionMessage(null);
    setBusyRuleId(rule.id);
    try {
      const qs = confirmSelfLockout ? '?confirmSelfLockout=true' : '';
      const updated = await adminFetch<NetworkPolicyResponseDto>(
        `/admin/security/network/rules/${encodeURIComponent(rule.id)}${qs}`,
        { method: 'DELETE' }
      );
      setPolicyData(updated);
      setLockoutPromptAction(null);
      setActionMessage(`Removed allowlist rule ${rule.cidr}.`);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409 && !confirmSelfLockout) {
        setLockoutPromptAction({
          label: `Delete rule ${rule.cidr} even though it removes your current IP (${detectedIp})`,
          executeConfirmed: () => handleDeleteRule(rule, true),
        });
      }
      setActionError(err instanceof AdminApiError ? err.message : 'Failed to delete rule.');
    } finally {
      setBusyRuleId(null);
    }
  };

  const displayError = actionError ?? loadError;
  const rules = policy?.rules ?? [];
  const mode = policy?.mode ?? 'allow-all';

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Network IP Access &amp; CIDR Whitelist</h2>
          <p className="page-desc">
            Restrict Data API and Admin Studio traffic with IPv4/IPv6 CIDR allowlists stored in{' '}
            <span className="mono">.gitdb/security-network.json</span>.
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
              <span>Refresh Policy</span>
            </>
          )}
        </button>
      </div>

      {policy?.bypassEnvActive && (
        <div className="banner banner-warn">
          Emergency recovery bypass (<span className="mono">GITDB_DISABLE_IP_ALLOWLIST=1</span>) is
          currently active in server environment.
        </div>
      )}

      {displayError && <div className="banner banner-err">{displayError}</div>}
      {actionMessage && <div className="banner banner-ok">{actionMessage}</div>}

      {lockoutPromptAction && (
        <div className="banner banner-warn">
          <div style={{ marginBottom: 8 }}>
            <strong>Self-Lockout Safeguard Triggered:</strong> Add{' '}
            <span className="mono">{suggestedMyIpCidr}</span> first, or confirm intentionally:
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {suggestedMyIpCidr && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={savingRule}
                onClick={() =>
                  void handleAddRule(suggestedMyIpCidr, 'Admin workstation current IP')
                }
              >
                Add My Current IP ({suggestedMyIpCidr})
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={savingSettings || busyRuleId !== null}
              onClick={() => void lockoutPromptAction.executeConfirmed()}
            >
              Confirm: {lockoutPromptAction.label}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setLockoutPromptAction(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Mode & Caller IP Card */}
      <div className="card">
        <div className="card-header">
          <div className="row" style={{ gap: 8 }}>
            <h3 style={{ margin: 0 }}>Enforcement Mode &amp; Trusted Proxies</h3>
            <span className={`badge ${mode === 'allowlist' ? 'badge-ok' : 'badge-warn'}`}>
              {mode === 'allowlist' ? 'Enforcing Allowlist' : 'Allow All Traffic'}
            </span>
          </div>
          <IconGlobe size={15} style={{ color: 'var(--text-muted)' }} />
        </div>

        <div
          className="row"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}
        >
          <div className="row" style={{ gap: 8 }}>
            <span className="stat-label">Detected Caller IP:</span>
            <code className="mono" style={{ color: 'var(--accent)' }}>
              {detectedIp || '…'}
            </code>
          </div>
          {suggestedMyIpCidr && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={savingRule}
              onClick={() => void handleAddRule(suggestedMyIpCidr, 'Current operator IP')}
            >
              {savingRule ? (
                <LoadingSpinner size="sm" />
              ) : (
                <>
                  <IconPlus size={12} />
                  <span>Add My Current IP ({suggestedMyIpCidr})</span>
                </>
              )}
            </button>
          )}
        </div>

        <div className="grid-2">
          <div>
            <label htmlFor="trustedProxies">Trusted Proxy CIDRs (comma-separated)</label>
            <input
              id="trustedProxies"
              placeholder="e.g. 127.0.0.1/32, 10.0.0.0/8"
              value={trustedProxiesText}
              disabled={savingSettings || loading}
              onChange={(e) => setTrustedProxiesText(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn ${mode === 'allowlist' ? 'btn-primary' : ''}`}
              disabled={savingSettings || loading}
              onClick={() => void applySettingsUpdate('allowlist')}
            >
              {savingSettings ? (
                <LoadingSpinner size="sm" />
              ) : (
                <>
                  <IconShield size={13} />
                  <span>Enforce Allowlist</span>
                </>
              )}
            </button>
            <button
              type="button"
              className={`btn ${mode === 'allow-all' ? 'btn-primary' : ''}`}
              disabled={savingSettings || loading}
              onClick={() => void applySettingsUpdate('allow-all')}
            >
              Set Allow-All
            </button>
          </div>
        </div>
      </div>

      {/* Add CIDR Rule */}
      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0 }}>Add CIDR Allowlist Entry</h3>
        </div>
        <div className="grid-4">
          <div>
            <label htmlFor="cidrRule">IP / CIDR Block</label>
            <input
              id="cidrRule"
              placeholder="e.g. 203.0.113.0/24 or 127.0.0.1/32"
              value={cidrInput}
              disabled={savingRule}
              onChange={(e) => setCidrInput(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="cidrScope">Traffic Scope</label>
            <select
              id="cidrScope"
              value={scopeInput}
              disabled={savingRule}
              onChange={(e) => setScopeInput(e.target.value as IpRuleScopeDto)}
            >
              <option value="all">All (Data API + Admin)</option>
              <option value="data-api">Data API Only (/api/v1)</option>
              <option value="admin-ui">Admin Studio Only</option>
            </select>
          </div>
          <div>
            <label htmlFor="cidrTtl">Access Duration</label>
            <select
              id="cidrTtl"
              value={ttlPreset}
              disabled={savingRule}
              onChange={(e) => setTtlPreset(e.target.value as TtlPreset)}
            >
              <option value="permanent">Permanent</option>
              <option value="6h">Temporary (6 Hours)</option>
              <option value="24h">Temporary (24 Hours)</option>
              <option value="7d">Temporary (7 Days)</option>
            </select>
          </div>
          <div>
            <label htmlFor="cidrComment">Comment (optional)</label>
            <input
              id="cidrComment"
              placeholder="e.g. Prod VPC NAT"
              value={commentInput}
              disabled={savingRule}
              onChange={(e) => setCommentInput(e.target.value)}
            />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!cidrInput.trim() || savingRule}
            onClick={() => void handleAddRule()}
          >
            {savingRule ? (
              <LoadingSpinner size="sm" label="Adding CIDR Rule…" />
            ) : (
              <>
                <IconPlus size={14} />
                <span>Add IP Rule</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Rules Table */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="studio-pane-head">
          <span className="stat-label">Allowlist Entries ({loading ? '…' : rules.length})</span>
        </div>
        {loading ? (
          <SkeletonRows rows={4} cols={3} label="Loading IP allowlist..." />
        ) : rules.length === 0 ? (
          <div className="empty-state">
            No CIDR rules configured yet. Add your current IP before enabling allowlist enforcement.
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>CIDR</th>
                <th>Scope</th>
                <th>Comment</th>
                <th>Expires</th>
                <th>State</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const isBusy = busyRuleId === r.id;
                return (
                  <tr key={r.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {r.cidr}
                    </td>
                    <td>
                      <span className="badge badge-neutral mono">{r.scope}</span>
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>{r.comment || '—'}</td>
                    <td className="mono" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                      {r.expiresAt ? new Date(r.expiresAt).toLocaleString() : 'Permanent'}
                    </td>
                    <td>
                      {r.enabled ? (
                        <span className="badge badge-ok">Enabled</span>
                      ) : (
                        <span className="badge badge-neutral">Disabled</span>
                      )}
                    </td>
                    <td>
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleToggleRule(r)}
                        >
                          {r.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`Delete rule ${r.cidr}`}
                          title={`Delete rule ${r.cidr}`}
                          disabled={isBusy}
                          onClick={() => void handleDeleteRule(r)}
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
    </div>
  );
}
