import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminApiError, adminFetch, type DatabaseSummaryDto, isAbortError } from '../api/client.js';
import {
  IconCheck,
  IconCopy,
  IconDatabase,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
} from '../components/Icons.js';
import { LoadingPanel, LoadingSpinner, SkeletonRows } from '../components/Loading.js';
import { ScopeRequestGuard } from '../state/request-guard.js';

interface AdminCollectionItem {
  name: string;
  hasSchema: boolean;
  schema: Record<string, unknown> | null;
}

interface DocListItem {
  _id: string;
  path: string;
}

interface DocEnvelope {
  document: Record<string, unknown>;
  revision: string;
  path: string;
}

function isValidJson(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_SCHEMA_TEMPLATE = {
  version: 1,
  strict: 'throw',
  timestamps: true,
  fields: {},
};

export function CollectionsPage() {
  const [databases, setDatabases] = useState<DatabaseSummaryDto[]>([]);
  const [selectedDb, setSelectedDb] = useState<string>('');
  const [loadingDatabases, setLoadingDatabases] = useState<boolean>(true);
  const [showCreateDb, setShowCreateDb] = useState<boolean>(false);
  const [newDbName, setNewDbName] = useState<string>('');
  const [creatingDb, setCreatingDb] = useState<boolean>(false);

  const [collections, setCollections] = useState<AdminCollectionItem[]>([]);
  const [loadingCollections, setLoadingCollections] = useState<boolean>(false);
  const [creatingCollection, setCreatingCollection] = useState<boolean>(false);
  const [selected, setSelected] = useState<string>('');
  const [colFilter, setColFilter] = useState('');
  const [newColName, setNewColName] = useState('');
  const [activeTab, setActiveTab] = useState<'documents' | 'schema'>('documents');

  const [schemaText, setSchemaText] = useState('');
  const [savingSchema, setSavingSchema] = useState<boolean>(false);

  const [docs, setDocs] = useState<DocListItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState<boolean>(false);
  const [docIdFilter, setDocIdFilter] = useState('');
  const [nextCursor, setNextCursor] = useState<string | undefined>();

  const [activeDoc, setActiveDoc] = useState<DocEnvelope | null>(null);
  const [loadingDoc, setLoadingDoc] = useState<boolean>(false);
  const [savingDoc, setSavingDoc] = useState<boolean>(false);
  const [deletingDoc, setDeletingDoc] = useState<boolean>(false);
  const [docEditorText, setDocEditorText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dbGuardRef = useRef<ScopeRequestGuard | null>(null);
  const collectionsGuardRef = useRef<ScopeRequestGuard | null>(null);
  const docsGuardRef = useRef<ScopeRequestGuard | null>(null);
  const inspectGuardRef = useRef<ScopeRequestGuard | null>(null);

  if (!dbGuardRef.current) dbGuardRef.current = new ScopeRequestGuard();
  if (!collectionsGuardRef.current) collectionsGuardRef.current = new ScopeRequestGuard();
  if (!docsGuardRef.current) docsGuardRef.current = new ScopeRequestGuard();
  if (!inspectGuardRef.current) inspectGuardRef.current = new ScopeRequestGuard();

  const clearInspectorState = useCallback(() => {
    inspectGuardRef.current?.cancelAll();
    setActiveDoc(null);
    setLoadingDoc(false);
    setDocEditorText('');
  }, []);

  const clearCollectionScopeState = useCallback(() => {
    docsGuardRef.current?.cancelAll();
    setDocs([]);
    setNextCursor(undefined);
    setLoadingDocs(false);
    setDocIdFilter('');
    clearInspectorState();
  }, [clearInspectorState]);

  const loadDatabases = useCallback(async (preferredDb?: string): Promise<string | null> => {
    const guard = dbGuardRef.current!;
    const token = guard.begin('databases');
    setLoadingDatabases(true);
    try {
      const res = await adminFetch<{ databases: DatabaseSummaryDto[] }>('/admin/databases', {
        signal: token.signal,
      });
      if (!guard.isCurrent(token)) return null;
      setDatabases(res.databases);
      const target =
        preferredDb && res.databases.some((d) => d.name === preferredDb)
          ? preferredDb
          : (res.databases.find((d) => d.name === 'default')?.name ??
            res.databases[0]?.name ??
            'default');
      setSelectedDb((prev) => {
        if (preferredDb) return target;
        if (prev && res.databases.some((d) => d.name === prev)) return prev;
        return target;
      });
      return target;
    } catch (err) {
      if (isAbortError(err) || !guard.isCurrent(token)) return null;
      setError(err instanceof AdminApiError ? err.message : 'Failed to load databases.');
      return null;
    } finally {
      if (guard.isCurrent(token)) {
        setLoadingDatabases(false);
      }
    }
  }, []);

  const loadCollections = useCallback(
    async (dbName: string, preferredCol?: string): Promise<void> => {
      if (!dbName) return;
      const guard = collectionsGuardRef.current!;
      const token = guard.begin(dbName);
      setLoadingCollections(true);
      setCollections([]);
      setError(null);

      try {
        const res = await adminFetch<{ database: string; collections: AdminCollectionItem[] }>(
          `/admin/databases/${encodeURIComponent(dbName)}/collections`,
          { signal: token.signal }
        );
        if (!guard.isCurrent(token)) return;
        setCollections(res.collections);
        setSelected((prev) => {
          const next =
            preferredCol && res.collections.some((c) => c.name === preferredCol)
              ? preferredCol
              : prev && res.collections.some((c) => c.name === prev)
                ? prev
                : (res.collections[0]?.name ?? '');
          const colMeta = res.collections.find((c) => c.name === next);
          if (colMeta) {
            setSchemaText(JSON.stringify(colMeta.schema ?? DEFAULT_SCHEMA_TEMPLATE, null, 2));
          } else {
            setSchemaText('');
          }
          return next;
        });
      } catch (err) {
        if (isAbortError(err) || !guard.isCurrent(token)) return;
        setError(err instanceof AdminApiError ? err.message : 'Failed to load collections.');
      } finally {
        if (guard.isCurrent(token)) {
          setLoadingCollections(false);
        }
      }
    },
    []
  );

  const loadDocs = useCallback(
    async (dbName: string, col: string, cursor?: string): Promise<void> => {
      if (!dbName || !col) return;
      const guard = docsGuardRef.current!;
      const scope = `${dbName}:${col}:${cursor ?? 'first'}`;
      const token = guard.begin(scope);

      // Clear stale rows & inspector immediately so old collection/page data never lingers.
      setDocs([]);
      setNextCursor(undefined);
      clearInspectorState();
      setLoadingDocs(true);
      setError(null);

      try {
        const qs = cursor ? `?limit=20&cursor=${encodeURIComponent(cursor)}` : '?limit=20';
        const res = await adminFetch<{ items: DocListItem[]; nextCursor?: string }>(
          `/admin/databases/${encodeURIComponent(dbName)}/collections/${encodeURIComponent(col)}/documents${qs}`,
          { signal: token.signal }
        );
        if (!guard.isCurrent(token)) return;
        setDocs(res.items);
        setNextCursor(res.nextCursor);
      } catch (err) {
        if (isAbortError(err) || !guard.isCurrent(token)) return;
        setError(err instanceof AdminApiError ? err.message : 'Failed to load documents.');
      } finally {
        if (guard.isCurrent(token)) {
          setLoadingDocs(false);
        }
      }
    },
    [clearInspectorState]
  );

  useEffect(() => {
    void loadDatabases();
    return () => {
      dbGuardRef.current?.cancelAll();
      collectionsGuardRef.current?.cancelAll();
      docsGuardRef.current?.cancelAll();
      inspectGuardRef.current?.cancelAll();
    };
  }, [loadDatabases]);

  useEffect(() => {
    if (!selectedDb) return;
    clearCollectionScopeState();
    setSelected('');
    setSchemaText('');
    void loadCollections(selectedDb);
  }, [selectedDb, clearCollectionScopeState, loadCollections]);

  useEffect(() => {
    if (!selectedDb || !selected) {
      clearCollectionScopeState();
      return;
    }
    clearCollectionScopeState();
    void loadDocs(selectedDb, selected);
  }, [selectedDb, selected, clearCollectionScopeState, loadDocs]);

  useEffect(() => {
    if (!selected) {
      setSchemaText('');
      return;
    }
    const colObj = collections.find((c) => c.name === selected);
    setSchemaText(JSON.stringify(colObj?.schema ?? DEFAULT_SCHEMA_TEMPLATE, null, 2));
  }, [collections, selected]);

  const handleSelectDatabase = (nextDb: string): void => {
    if (nextDb === selectedDb) return;
    setMessage(null);
    setError(null);
    collectionsGuardRef.current?.cancelAll();
    clearCollectionScopeState();
    setCollections([]);
    setSelected('');
    setSchemaText('');
    setSelectedDb(nextDb);
  };

  const handleSelectCollection = (nextCol: string): void => {
    if (nextCol === selected) return;
    setMessage(null);
    setError(null);
    clearCollectionScopeState();
    setSelected(nextCol);
  };

  const filteredCollections = useMemo(() => {
    const q = colFilter.trim().toLowerCase();
    return q ? collections.filter((c) => c.name.toLowerCase().includes(q)) : collections;
  }, [collections, colFilter]);

  const filteredDocs = useMemo(() => {
    const q = docIdFilter.trim().toLowerCase();
    return q ? docs.filter((d) => d._id.toLowerCase().includes(q)) : docs;
  }, [docs, docIdFilter]);

  const docJsonValid = useMemo(() => isValidJson(docEditorText), [docEditorText]);
  const schemaJsonValid = useMemo(() => isValidJson(schemaText), [schemaText]);

  const copyText = (value: string, key: string): void => {
    void navigator.clipboard?.writeText(value);
    setCopiedId(key);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleCreateDatabase = async (): Promise<void> => {
    const clean = newDbName.trim();
    if (!clean) return;
    setError(null);
    setMessage(null);
    setCreatingDb(true);
    try {
      await adminFetch('/admin/databases', {
        method: 'POST',
        body: { name: clean },
      });
      setNewDbName('');
      setShowCreateDb(false);
      setMessage(`Database "${clean}" created.`);
      await loadDatabases(clean);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create database.');
    } finally {
      setCreatingDb(false);
    }
  };

  const handleCreateCollection = async (): Promise<void> => {
    const clean = newColName.trim();
    if (!clean || !selectedDb) return;
    setError(null);
    setMessage(null);
    setCreatingCollection(true);
    try {
      await adminFetch(`/admin/databases/${encodeURIComponent(selectedDb)}/collections`, {
        method: 'POST',
        body: { collection: clean },
      });
      setNewColName('');
      setMessage(`Collection "${clean}" created in database "${selectedDb}".`);
      await loadCollections(selectedDb, clean);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create collection.');
    } finally {
      setCreatingCollection(false);
    }
  };

  const handleSaveSchema = async (): Promise<void> => {
    if (!selectedDb || !selected) return;
    setError(null);
    setMessage(null);
    setSavingSchema(true);
    try {
      const parsed = JSON.parse(schemaText) as unknown;
      await adminFetch(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/schema`,
        {
          method: 'PUT',
          body: parsed,
        }
      );
      setMessage(`Saved schema for ${selectedDb}.${selected}.`);
      await loadCollections(selectedDb, selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON or schema error.');
    } finally {
      setSavingSchema(false);
    }
  };

  const handleInspectDoc = async (id: string): Promise<void> => {
    if (!selectedDb || !selected) return;
    const guard = inspectGuardRef.current!;
    const token = guard.begin(`${selectedDb}:${selected}:${id}`);
    setError(null);
    setActiveDoc(null);
    setDocEditorText('');
    setLoadingDoc(true);
    try {
      const env = await adminFetch<DocEnvelope>(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(id)}`,
        { signal: token.signal }
      );
      if (!guard.isCurrent(token)) return;
      setActiveDoc(env);
      setDocEditorText(JSON.stringify(env.document, null, 2));
    } catch (err) {
      if (isAbortError(err) || !guard.isCurrent(token)) return;
      setError(err instanceof AdminApiError ? err.message : 'Failed to load document.');
    } finally {
      if (guard.isCurrent(token)) {
        setLoadingDoc(false);
      }
    }
  };

  const handleSaveDoc = async (): Promise<void> => {
    if (!selectedDb || !selected) return;
    setError(null);
    setMessage(null);
    setSavingDoc(true);
    try {
      const parsed = JSON.parse(docEditorText) as Record<string, unknown>;
      if (activeDoc) {
        const cleanBody = { ...parsed };
        delete cleanBody['_id'];
        delete cleanBody['createdAt'];
        delete cleanBody['updatedAt'];
        const updated = await adminFetch<DocEnvelope>(
          `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(String(activeDoc.document['_id']))}`,
          {
            method: 'PUT',
            body: cleanBody,
            headers: { 'If-Match': activeDoc.revision },
          }
        );
        setActiveDoc(updated);
        setDocEditorText(JSON.stringify(updated.document, null, 2));
        setMessage(`Updated document (${updated.revision.slice(0, 8)}).`);
      } else {
        const created = await adminFetch<DocEnvelope>(
          `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents`,
          { method: 'POST', body: parsed }
        );
        setMessage(`Created document ${String(created.document['_id'])}.`);
        await loadDocs(selectedDb, selected);
        setActiveDoc(created);
        setDocEditorText(JSON.stringify(created.document, null, 2));
      }
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 409 || err.status === 412)) {
        setError('Revision conflict (409/412): reload document before saving.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save document.');
      }
    } finally {
      setSavingDoc(false);
    }
  };

  const handleDeleteDoc = async (): Promise<void> => {
    if (!selectedDb || !selected || !activeDoc) return;
    setError(null);
    setMessage(null);
    setDeletingDoc(true);
    try {
      const id = String(activeDoc.document['_id']);
      await adminFetch(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
          headers: { 'If-Match': activeDoc.revision },
        }
      );
      clearInspectorState();
      setMessage(`Deleted document ${id}.`);
      await loadDocs(selectedDb, selected);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Delete failed.');
    } finally {
      setDeletingDoc(false);
    }
  };

  const formatEditorJson = (): void => {
    try {
      const parsed = JSON.parse(docEditorText) as unknown;
      setDocEditorText(JSON.stringify(parsed, null, 2));
    } catch {
      setError('Cannot format invalid JSON.');
    }
  };

  const selectedColMeta = collections.find((c) => c.name === selected);
  const selectedDbMeta = databases.find((d) => d.name === selectedDb);
  const schemaPathPreview =
    selectedDbMeta?.legacyRootLayout && selectedDb === 'default'
      ? `.gitdb/schemas/${selected}.json`
      : `.gitdb/databases/${selectedDb}/schemas/${selected}.json`;

  const isRefreshingStudio = loadingDatabases || loadingCollections || loadingDocs;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Collections &amp; Data Studio</h2>
          <p className="page-desc">
            Inspect logical databases, SHA-256 sharded JSON documents, optimistic revisions, and
            collection schemas.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={isRefreshingStudio}
          onClick={() => {
            void loadDatabases(selectedDb || undefined);
            if (selectedDb) void loadCollections(selectedDb, selected || undefined);
            if (selectedDb && selected) void loadDocs(selectedDb, selected);
          }}
        >
          {isRefreshingStudio ? (
            <>
              <LoadingSpinner size="sm" />
              <span>Refreshing…</span>
            </>
          ) : (
            <>
              <IconRefresh size={14} />
              <span>Refresh Studio</span>
            </>
          )}
        </button>
      </div>

      {error && <div className="banner banner-err">{error}</div>}
      {message && <div className="banner banner-ok">{message}</div>}

      <div className="studio-shell">
        {/* Pane 1: Database & Collection Explorer */}
        <section className="studio-pane">
          <div
            className="studio-pane-head"
            style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="stat-label">Database</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowCreateDb((v) => !v)}
              >
                <IconPlus size={12} />
                <span>New DB</span>
              </button>
            </div>
            {loadingDatabases && databases.length === 0 ? (
              <LoadingSpinner size="sm" label="Loading databases..." />
            ) : (
              <select
                aria-label="Active Database"
                value={selectedDb}
                onChange={(e) => handleSelectDatabase(e.target.value)}
                disabled={loadingDatabases}
                style={{ padding: '6px 9px', fontSize: 12.5 }}
              >
                {databases.map((db) => (
                  <option key={db.name} value={db.name}>
                    {db.name}
                    {db.legacyRootLayout ? ' (root layout)' : ''}
                  </option>
                ))}
              </select>
            )}
            {showCreateDb && (
              <div className="row" style={{ gap: 6 }}>
                <input
                  style={{ flex: 1, minWidth: 0, padding: '6px 9px', fontSize: 12.5 }}
                  placeholder="Database name (e.g. billing)..."
                  value={newDbName}
                  disabled={creatingDb}
                  onChange={(e) => setNewDbName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateDatabase();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!newDbName.trim() || creatingDb}
                  onClick={() => void handleCreateDatabase()}
                >
                  {creatingDb ? <LoadingSpinner size="sm" /> : 'Create'}
                </button>
              </div>
            )}
          </div>

          <div className="studio-pane-head" style={{ borderTop: '1px solid var(--border)' }}>
            <span className="stat-label">
              Collections ({loadingCollections ? '…' : collections.length})
            </span>
          </div>

          <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}>
            <div className="row" style={{ gap: 6, marginBottom: 8 }}>
              <input
                style={{ flex: 1, minWidth: 0, padding: '6px 9px', fontSize: 12.5 }}
                placeholder="New collection..."
                value={newColName}
                disabled={!selectedDb || creatingCollection}
                onChange={(e) => setNewColName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateCollection();
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!selectedDb || !newColName.trim() || creatingCollection}
                onClick={() => void handleCreateCollection()}
                title="Create Collection"
              >
                {creatingCollection ? (
                  <LoadingSpinner size="sm" />
                ) : (
                  <>
                    <IconPlus size={13} />
                    <span>Add</span>
                  </>
                )}
              </button>
            </div>
            <div style={{ position: 'relative' }}>
              <IconSearch
                size={13}
                style={{
                  position: 'absolute',
                  left: 9,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                  pointerEvents: 'none',
                }}
              />
              <input
                style={{ padding: '6px 9px 6px 28px', fontSize: 12.5 }}
                placeholder="Filter collections..."
                value={colFilter}
                onChange={(e) => setColFilter(e.target.value)}
              />
            </div>
          </div>

          <div className="studio-pane-body" style={{ padding: loadingCollections ? 0 : undefined }}>
            {loadingCollections ? (
              <SkeletonRows rows={5} cols={1} label={`Loading ${selectedDb || 'db'}...`} />
            ) : filteredCollections.length === 0 ? (
              <div className="empty-state">
                <IconDatabase size={24} style={{ marginBottom: 8, opacity: 0.5 }} />
                <div>No collections in {selectedDb || 'database'}. Create one above.</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {filteredCollections.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    className={`col-item ${selected === c.name ? 'active' : ''}`}
                    onClick={() => handleSelectCollection(c.name)}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {c.name}
                    </span>
                    <span className={`badge ${c.hasSchema ? 'badge-accent' : 'badge-neutral'}`}>
                      {c.hasSchema ? 'Schema' : 'Flex'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Pane 2: Records & Schema Workbench */}
        <section className="studio-pane">
          <div className="studio-pane-head" style={{ flexWrap: 'wrap' }}>
            <div className="row" style={{ gap: 10 }}>
              <strong className="mono" style={{ fontSize: 13 }}>
                {selected ? `${selectedDb}.${selected}` : 'No selection'}
              </strong>
              {selectedColMeta && (
                <span
                  className={`badge ${selectedColMeta.hasSchema ? 'badge-accent' : 'badge-neutral'}`}
                >
                  {selectedColMeta.hasSchema ? 'Strict Schema' : 'Unconstrained'}
                </span>
              )}
            </div>
            <div className="segmented">
              <button
                type="button"
                className={`seg-btn ${activeTab === 'documents' ? 'active' : ''}`}
                onClick={() => setActiveTab('documents')}
              >
                Documents ({loadingDocs ? '…' : docs.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${activeTab === 'schema' ? 'active' : ''}`}
                onClick={() => setActiveTab('schema')}
              >
                Schema JSON
              </button>
            </div>
          </div>

          {!selected ? (
            loadingCollections ? (
              <LoadingPanel label="Loading collection workspace..." />
            ) : (
              <div className="empty-state">Select a collection on the left to browse records.</div>
            )
          ) : activeTab === 'documents' ? (
            <div className="studio-pane-body" style={{ padding: 0 }}>
              <div
                className="row"
                style={{
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderBottom: '1px solid var(--border)',
                }}
              >
                <div style={{ position: 'relative', flex: 1, maxWidth: 260 }}>
                  <IconSearch
                    size={13}
                    style={{
                      position: 'absolute',
                      left: 9,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--text-muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    style={{ padding: '6px 9px 6px 28px', fontSize: 12.5 }}
                    placeholder="Filter ObjectId..."
                    value={docIdFilter}
                    disabled={loadingDocs}
                    onChange={(e) => setDocIdFilter(e.target.value)}
                  />
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={loadingDocs}
                    onClick={() => void loadDocs(selectedDb, selected)}
                  >
                    {loadingDocs ? (
                      <>
                        <LoadingSpinner size="sm" />
                        <span>Loading…</span>
                      </>
                    ) : (
                      <>
                        <IconRefresh size={13} />
                        <span>Reload</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={loadingDocs || loadingDoc}
                    onClick={() => {
                      clearInspectorState();
                      setDocEditorText('{\n  \n}');
                    }}
                  >
                    <IconPlus size={13} />
                    <span>Insert Document</span>
                  </button>
                </div>
              </div>

              {loadingDocs ? (
                <SkeletonRows
                  rows={6}
                  cols={3}
                  label={`Loading ${selectedDb}.${selected} documents...`}
                />
              ) : filteredDocs.length === 0 ? (
                <div className="empty-state">
                  <div style={{ marginBottom: 10 }}>
                    No documents found in {selectedDb}.{selected}.
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      clearInspectorState();
                      setDocEditorText('{\n  \n}');
                    }}
                  >
                    <IconPlus size={13} />
                    <span>Create First Document</span>
                  </button>
                </div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Document _id</th>
                      <th>Sharded Path</th>
                      <th style={{ width: 90 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDocs.map((d) => {
                      const isRowActive = activeDoc?.document['_id'] === d._id;
                      return (
                        <tr key={d._id} className={isRowActive ? 'selected-row' : undefined}>
                          <td className="mono">{d._id}</td>
                          <td className="mono" style={{ color: 'var(--text-muted)' }}>
                            {d.path}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={loadingDoc}
                              onClick={() => void handleInspectDoc(d._id)}
                            >
                              {isRowActive ? 'Viewing' : 'Inspect'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {nextCursor && !loadingDocs && (
                <div style={{ padding: 12, borderTop: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void loadDocs(selectedDb, selected, nextCursor)}
                  >
                    Load Next Page
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="studio-pane-body">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <span className="mono" style={{ color: 'var(--text-muted)' }}>
                  {schemaPathPreview}
                </span>
                <span className={`badge ${schemaJsonValid ? 'badge-ok' : 'badge-err'}`}>
                  {schemaJsonValid ? 'Valid JSON' : 'Syntax Error'}
                </span>
              </div>
              <textarea
                rows={18}
                value={schemaText}
                disabled={savingSchema}
                onChange={(e) => setSchemaText(e.target.value)}
              />
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!schemaJsonValid || savingSchema}
                  onClick={() => void handleSaveSchema()}
                >
                  {savingSchema ? (
                    <>
                      <LoadingSpinner size="sm" />
                      <span>Saving Schema…</span>
                    </>
                  ) : (
                    'Save Schema'
                  )}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Pane 3: Document Inspector */}
        <section className="studio-pane studio-pane-inspector">
          <div className="studio-pane-head">
            <span className="stat-label">
              {loadingDoc
                ? 'Loading Document…'
                : activeDoc
                  ? 'Document Inspector'
                  : docEditorText
                    ? `New Document · ${selectedDb}.${selected}`
                    : 'Inspector'}
            </span>
            {docEditorText && !loadingDoc && (
              <span className={`badge ${docJsonValid ? 'badge-ok' : 'badge-err'}`}>
                {docJsonValid ? 'Valid JSON' : 'Invalid JSON'}
              </span>
            )}
          </div>

          <div className="studio-pane-body" style={{ display: 'flex', flexDirection: 'column' }}>
            {loadingDoc ? (
              <LoadingPanel label="Fetching document JSON & revision..." />
            ) : !docEditorText ? (
              <div className="empty-state" style={{ margin: 'auto' }}>
                <div style={{ fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  No Document Selected
                </div>
                <div>
                  Choose a record from the table to inspect and edit its JSON payload with{' '}
                  <span className="mono">If-Match</span> revision safety.
                </div>
              </div>
            ) : (
              <>
                {activeDoc && (
                  <div
                    style={{
                      background: 'var(--bg-subtle)',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      padding: '8px 10px',
                      marginBottom: 10,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="stat-label">_id</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost mono"
                        onClick={() => copyText(String(activeDoc.document['_id']), 'id')}
                      >
                        <span>{String(activeDoc.document['_id'])}</span>
                        {copiedId === 'id' ? <IconCheck size={12} /> : <IconCopy size={12} />}
                      </button>
                    </div>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="stat-label">ETag Rev</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost mono"
                        onClick={() => copyText(activeDoc.revision, 'rev')}
                        title={activeDoc.revision}
                      >
                        <span>{activeDoc.revision.slice(0, 14)}…</span>
                        {copiedId === 'rev' ? <IconCheck size={12} /> : <IconCopy size={12} />}
                      </button>
                    </div>
                  </div>
                )}

                <textarea
                  rows={17}
                  style={{ flex: 1, minHeight: 320 }}
                  value={docEditorText}
                  disabled={savingDoc || deletingDoc}
                  onChange={(e) => setDocEditorText(e.target.value)}
                />

                <div
                  className="row"
                  style={{ justifyContent: 'space-between', marginTop: 12, flexWrap: 'wrap' }}
                >
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={savingDoc || deletingDoc}
                      onClick={formatEditorJson}
                    >
                      Format
                    </button>
                    {activeDoc && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={loadingDoc || savingDoc || deletingDoc}
                        onClick={() => void handleInspectDoc(String(activeDoc.document['_id']))}
                      >
                        <IconRefresh size={12} />
                        <span>Reload</span>
                      </button>
                    )}
                    {activeDoc && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={savingDoc || deletingDoc}
                        onClick={() => void handleDeleteDoc()}
                      >
                        {deletingDoc ? (
                          <>
                            <LoadingSpinner size="sm" />
                            <span>Deleting…</span>
                          </>
                        ) : (
                          <>
                            <IconTrash size={12} />
                            <span>Delete</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!docJsonValid || savingDoc || deletingDoc}
                    onClick={() => void handleSaveDoc()}
                  >
                    {savingDoc ? (
                      <>
                        <LoadingSpinner size="sm" />
                        <span>{activeDoc ? 'Committing…' : 'Creating…'}</span>
                      </>
                    ) : activeDoc ? (
                      'Commit (If-Match)'
                    ) : (
                      'Create Document'
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
