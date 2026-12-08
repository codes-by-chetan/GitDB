import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdminApiError,
  adminFetch,
  isAbortError,
  type CollectionAuditResultDto,
  type DatabaseSummaryDto,
  type IndexRebuildResultDto,
} from '../api/client.js';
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
import {
  extractSchemaIndexes,
  extractSchemaRelations,
  type AdminCollectionSummary,
} from '../components/schema-insights.js';
import { ScopeRequestGuard } from '../state/request-guard.js';

interface DocListItem {
  _id: string;
  path: string;
}

interface DocEnvelope {
  document: Record<string, unknown>;
  revision: string;
  path: string;
}

interface AdminFindResponse {
  database: string;
  collection: string;
  items: DocEnvelope[];
  indexed: boolean;
  strategy: string;
  indexName?: string;
  scanned: number;
  apiCalls: number;
  nextCursor?: string;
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
  version: 2,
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
  const [newDbSchemaMode, setNewDbSchemaMode] = useState<'flex' | 'strict'>('flex');
  const [creatingDb, setCreatingDb] = useState<boolean>(false);
  const [updatingDbMode, setUpdatingDbMode] = useState<boolean>(false);

  const [collections, setCollections] = useState<AdminCollectionSummary[]>([]);
  const [loadingCollections, setLoadingCollections] = useState<boolean>(false);
  const [creatingCollection, setCreatingCollection] = useState<boolean>(false);
  const [selected, setSelected] = useState<string>('');
  const [colFilter, setColFilter] = useState('');
  const [newColName, setNewColName] = useState('');
  const [activeTab, setActiveTab] = useState<'documents' | 'schema' | 'indexes' | 'relations'>(
    'documents'
  );

  // Schema & Audit state
  const [schemaText, setSchemaText] = useState('');
  const [savingSchema, setSavingSchema] = useState<boolean>(false);
  const [auditingSchema, setAuditingSchema] = useState<boolean>(false);
  const [auditResult, setAuditResult] = useState<CollectionAuditResultDto | null>(null);

  // Index check & rebuild state
  const [runningIndexAction, setRunningIndexAction] = useState<'dryRun' | 'rebuild' | null>(null);
  const [indexResult, setIndexResult] = useState<IndexRebuildResultDto | null>(null);

  // Documents & Mongo Query Filter state
  const [docs, setDocs] = useState<DocListItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState<boolean>(false);
  const [docIdFilter, setDocIdFilter] = useState('');
  const [nextCursor, setNextCursor] = useState<string | undefined>();

  const [showQueryBar, setShowQueryBar] = useState<boolean>(false);
  const [filterJsonText, setFilterJsonText] = useState<string>('{}');
  const [sortJsonText, setSortJsonText] = useState<string>('{"createdAt":-1}');
  const [populateFieldText, setPopulateFieldText] = useState<string>('');
  const [queryMeta, setQueryMeta] = useState<{
    strategy: string;
    indexed: boolean;
    indexName?: string;
    scanned: number;
  } | null>(null);
  const [filteredRecords, setFilteredRecords] = useState<DocEnvelope[] | null>(null);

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
    setFilteredRecords(null);
    setQueryMeta(null);
    setAuditResult(null);
    setIndexResult(null);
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
        const res = await adminFetch<{ database: string; collections: AdminCollectionSummary[] }>(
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
      setFilteredRecords(null);
      setQueryMeta(null);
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

  const selectedColMeta = collections.find((c) => c.name === selected);
  const selectedDbMeta = databases.find((d) => d.name === selectedDb);

  const schemaIndexes = useMemo(
    () => extractSchemaIndexes(selectedColMeta?.schema ?? null),
    [selectedColMeta?.schema]
  );

  const schemaRelations = useMemo(
    () =>
      selected
        ? extractSchemaRelations(selected, collections, selectedDb)
        : { outgoing: [], incoming: [] },
    [selected, collections, selectedDb]
  );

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
        body: { name: clean, schemaMode: newDbSchemaMode },
      });
      setNewDbName('');
      setShowCreateDb(false);
      setMessage(`Database "${clean}" (${newDbSchemaMode}) created.`);
      await loadDatabases(clean);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create database.');
    } finally {
      setCreatingDb(false);
    }
  };

  const handleToggleDatabaseSchemaMode = async (): Promise<void> => {
    if (!selectedDbMeta) return;
    const nextMode = selectedDbMeta.schemaMode === 'strict' ? 'flex' : 'strict';
    setError(null);
    setMessage(null);
    setUpdatingDbMode(true);
    try {
      const res = await adminFetch<{ database: DatabaseSummaryDto }>(
        `/admin/databases/${encodeURIComponent(selectedDbMeta.name)}`,
        {
          method: 'PATCH',
          body: { schemaMode: nextMode },
        }
      );
      setDatabases((prev) => prev.map((d) => (d.name === res.database.name ? res.database : d)));
      setMessage(`Updated "${selectedDbMeta.name}" schemaMode to "${nextMode}".`);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to update schemaMode.');
    } finally {
      setUpdatingDbMode(false);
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

  const handleRunMongoFilter = async (cursor?: string): Promise<void> => {
    if (!selectedDb || !selected) return;
    const guard = docsGuardRef.current!;
    const token = guard.begin(`${selectedDb}:${selected}:find:${cursor ?? '0'}`);
    setError(null);
    setMessage(null);
    clearInspectorState();
    setFilteredRecords(null);
    setLoadingDocs(true);

    try {
      const parsedFilter = filterJsonText.trim() ? (JSON.parse(filterJsonText) as unknown) : {};
      const parsedSort = sortJsonText.trim() ? (JSON.parse(sortJsonText) as unknown) : undefined;
      const populateList = populateFieldText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await adminFetch<AdminFindResponse>(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/find`,
        {
          method: 'POST',
          body: {
            filter: parsedFilter,
            ...(parsedSort !== undefined ? { sort: parsedSort } : {}),
            ...(populateList.length > 0 ? { populate: populateList } : {}),
            limit: 20,
            ...(cursor ? { cursor } : {}),
          },
          signal: token.signal,
        }
      );
      if (!guard.isCurrent(token)) return;
      setFilteredRecords(res.items);
      setNextCursor(res.nextCursor);
      setQueryMeta({
        strategy: res.strategy,
        indexed: res.indexed,
        ...(res.indexName ? { indexName: res.indexName } : {}),
        scanned: res.scanned,
      });
    } catch (err) {
      if (isAbortError(err) || !guard.isCurrent(token)) return;
      setError(err instanceof Error ? err.message : 'Query failed.');
    } finally {
      if (guard.isCurrent(token)) {
        setLoadingDocs(false);
      }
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

  const handleRunSchemaAudit = async (): Promise<void> => {
    if (!selectedDb || !selected) return;
    setError(null);
    setMessage(null);
    setAuditingSchema(true);
    setAuditResult(null);
    try {
      const res = await adminFetch<CollectionAuditResultDto>(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/validate`,
        { method: 'POST', body: {} }
      );
      setAuditResult(res);
      setMessage(
        `Schema audit complete: scanned ${res.scanned}, valid ${res.validCount}, invalid ${res.invalidCount}.`
      );
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Schema audit failed.');
    } finally {
      setAuditingSchema(false);
    }
  };

  const handleRunIndexAction = async (dryRun: boolean): Promise<void> => {
    if (!selectedDb || !selected) return;
    setError(null);
    setMessage(null);
    setRunningIndexAction(dryRun ? 'dryRun' : 'rebuild');
    setIndexResult(null);
    try {
      const qs = dryRun ? '?dryRun=true' : '';
      const res = await adminFetch<IndexRebuildResultDto>(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/indexes/rebuild${qs}`,
        { method: 'POST', body: { dryRun } }
      );
      setIndexResult(res);
      setMessage(
        dryRun
          ? `Dry run finished: ${res.duplicates.length} duplicate conflict(s), ${res.missingMarkers.length} missing, ${res.staleMarkers.length} stale.`
          : `Index rebuild complete (${res.scannedDocuments} docs scanned, ${res.validMarkers} valid markers).`
      );
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Index action failed.');
    } finally {
      setRunningIndexAction(null);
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
            Inspect logical databases, Mongo queries &amp; populated refs, Schema v2 audits, unique
            indexes, and referential edges.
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
              <div className="row" style={{ gap: 6 }}>
                <span className="stat-label">Database</span>
                {selectedDbMeta && (
                  <button
                    type="button"
                    className={`badge ${selectedDbMeta.schemaMode === 'strict' ? 'badge-accent' : 'badge-neutral'}`}
                    style={{ border: 'none', cursor: 'pointer' }}
                    disabled={updatingDbMode}
                    title="Click to toggle database schemaMode (flex vs strict)"
                    onClick={() => void handleToggleDatabaseSchemaMode()}
                  >
                    {updatingDbMode
                      ? '…'
                      : selectedDbMeta.schemaMode === 'strict'
                        ? 'Strict'
                        : 'Flex'}
                  </button>
                )}
              </div>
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                  <select
                    aria-label="New DB Schema Mode"
                    value={newDbSchemaMode}
                    disabled={creatingDb}
                    onChange={(e) => setNewDbSchemaMode(e.target.value as 'flex' | 'strict')}
                    style={{ width: 82, padding: '6px 6px', fontSize: 12 }}
                  >
                    <option value="flex">Flex</option>
                    <option value="strict">Strict</option>
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!newDbName.trim() || creatingDb}
                  onClick={() => void handleCreateDatabase()}
                >
                  {creatingDb ? <LoadingSpinner size="sm" /> : 'Create Database'}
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

        {/* Pane 2: Records, Schema v2, Indexes & Relations Workbench */}
        <section className="studio-pane">
          <div className="studio-pane-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="row" style={{ gap: 8 }}>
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
                Docs ({loadingDocs ? '…' : filteredRecords ? filteredRecords.length : docs.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${activeTab === 'schema' ? 'active' : ''}`}
                onClick={() => setActiveTab('schema')}
              >
                Schema
              </button>
              <button
                type="button"
                className={`seg-btn ${activeTab === 'indexes' ? 'active' : ''}`}
                onClick={() => setActiveTab('indexes')}
              >
                Indexes ({schemaIndexes.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${activeTab === 'relations' ? 'active' : ''}`}
                onClick={() => setActiveTab('relations')}
              >
                Relations ({schemaRelations.outgoing.length + schemaRelations.incoming.length})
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
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div style={{ position: 'relative', flex: 1, minWidth: 180, maxWidth: 240 }}>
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
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${showQueryBar ? 'btn-primary' : ''}`}
                    onClick={() => setShowQueryBar((v) => !v)}
                  >
                    Mongo Filter
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={loadingDocs}
                    onClick={() =>
                      filteredRecords
                        ? void handleRunMongoFilter()
                        : void loadDocs(selectedDb, selected)
                    }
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

              {showQueryBar && (
                <div
                  style={{
                    padding: '12px 14px',
                    borderBottom: '1px solid var(--border)',
                    background: 'var(--bg-subtle)',
                  }}
                >
                  <div className="grid-3" style={{ gap: 8 }}>
                    <div>
                      <label htmlFor="mongoFilterInput">Filter JSON</label>
                      <input
                        id="mongoFilterInput"
                        className="mono"
                        value={filterJsonText}
                        onChange={(e) => setFilterJsonText(e.target.value)}
                        placeholder='{"status":"active"}'
                      />
                    </div>
                    <div>
                      <label htmlFor="mongoSortInput">Sort JSON</label>
                      <input
                        id="mongoSortInput"
                        className="mono"
                        value={sortJsonText}
                        onChange={(e) => setSortJsonText(e.target.value)}
                        placeholder='{"createdAt":-1}'
                      />
                    </div>
                    <div>
                      <label htmlFor="mongoPopulateInput">Populate refs (comma-separated)</label>
                      <input
                        id="mongoPopulateInput"
                        className="mono"
                        value={populateFieldText}
                        onChange={(e) => setPopulateFieldText(e.target.value)}
                        placeholder="e.g. ownerId"
                      />
                    </div>
                  </div>
                  <div className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
                    <div className="row" style={{ gap: 8 }}>
                      {queryMeta && (
                        <span className="badge badge-neutral mono">
                          strategy={queryMeta.strategy}
                          {queryMeta.indexName ? ` (${queryMeta.indexName})` : ''} · scanned{' '}
                          {queryMeta.scanned}
                        </span>
                      )}
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {filteredRecords && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void loadDocs(selectedDb, selected)}
                        >
                          Clear Filter
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={loadingDocs || !isValidJson(filterJsonText)}
                        onClick={() => void handleRunMongoFilter()}
                      >
                        Run Filter Query
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {loadingDocs ? (
                <SkeletonRows
                  rows={6}
                  cols={3}
                  label={`Loading ${selectedDb}.${selected} documents...`}
                />
              ) : filteredRecords ? (
                filteredRecords.length === 0 ? (
                  <div className="empty-state">
                    No documents matched filter in {selectedDb}.{selected}.
                  </div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Document _id</th>
                        <th>Preview / Populated Refs</th>
                        <th style={{ width: 90 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRecords.map((rec) => {
                        const docId = String(rec.document['_id']);
                        const isRowActive = activeDoc?.document['_id'] === docId;
                        const popKeys = Object.entries(rec.document).filter(
                          ([k, v]) =>
                            k !== '_id' &&
                            typeof v === 'object' &&
                            v !== null &&
                            !Array.isArray(v) &&
                            '_id' in v
                        );
                        return (
                          <tr key={docId} className={isRowActive ? 'selected-row' : undefined}>
                            <td className="mono">{docId}</td>
                            <td>
                              {popKeys.length > 0 ? (
                                <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                                  {popKeys.map(([field, popObj]) => (
                                    <span key={field} className="badge badge-accent mono">
                                      {field} -&gt;{' '}
                                      {String(
                                        (popObj as Record<string, unknown>)['name'] ??
                                          (popObj as Record<string, unknown>)['email'] ??
                                          (popObj as Record<string, unknown>)['_id']
                                      )}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span className="mono" style={{ color: 'var(--text-muted)' }}>
                                  {rec.path}
                                </span>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={loadingDoc}
                                onClick={() => void handleInspectDoc(docId)}
                              >
                                {isRowActive ? 'Viewing' : 'Inspect'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )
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
                    onClick={() =>
                      filteredRecords
                        ? void handleRunMongoFilter(nextCursor)
                        : void loadDocs(selectedDb, selected, nextCursor)
                    }
                  >
                    Load Next Page
                  </button>
                </div>
              )}
            </div>
          ) : activeTab === 'schema' ? (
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
                rows={15}
                value={schemaText}
                disabled={savingSchema}
                onChange={(e) => setSchemaText(e.target.value)}
              />
              <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="btn"
                  disabled={auditingSchema || savingSchema}
                  onClick={() => void handleRunSchemaAudit()}
                >
                  {auditingSchema ? (
                    <LoadingSpinner size="sm" label="Auditing Documents…" />
                  ) : (
                    'Run Schema Audit'
                  )}
                </button>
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

              {auditResult && (
                <div className="card" style={{ marginTop: 14, marginBottom: 0 }}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <strong>Audit Summary ({auditResult.schemaMode} mode)</strong>
                    <span
                      className={`badge ${auditResult.invalidCount === 0 ? 'badge-ok' : 'badge-warn'}`}
                    >
                      {auditResult.validCount} / {auditResult.scanned} valid
                    </span>
                  </div>
                  {auditResult.invalidSamples.length > 0 && (
                    <table>
                      <thead>
                        <tr>
                          <th>Document _id</th>
                          <th>Validation Issues</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditResult.invalidSamples.map((sample) => (
                          <tr key={sample._id}>
                            <td className="mono">
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost mono"
                                onClick={() => void handleInspectDoc(sample._id)}
                              >
                                {sample._id}
                              </button>
                            </td>
                            <td style={{ color: 'var(--danger)', fontSize: 12.5 }}>
                              {sample.issues.map((iss) => `${iss.path}: ${iss.message}`).join('; ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          ) : activeTab === 'indexes' ? (
            <div className="studio-pane-body">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                  Declared single-field &amp; compound indexes in Schema JSON
                </span>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={runningIndexAction !== null}
                    onClick={() => void handleRunIndexAction(true)}
                  >
                    {runningIndexAction === 'dryRun' ? (
                      <LoadingSpinner size="sm" label="Checking…" />
                    ) : (
                      'Check Duplicates (Dry Run)'
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={runningIndexAction !== null}
                    onClick={() => void handleRunIndexAction(false)}
                  >
                    {runningIndexAction === 'rebuild' ? (
                      <LoadingSpinner size="sm" label="Rebuilding…" />
                    ) : (
                      'Rebuild Indexes'
                    )}
                  </button>
                </div>
              </div>

              {schemaIndexes.length === 0 ? (
                <div className="empty-state">
                  No unique or secondary indexes declared on this collection schema.
                </div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Index Name</th>
                      <th>Fields</th>
                      <th>Type</th>
                      <th>Options</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schemaIndexes.map((idx) => (
                      <tr key={idx.name}>
                        <td className="mono" style={{ fontWeight: 600 }}>
                          {idx.name}
                        </td>
                        <td className="mono">{idx.fields.join(', ')}</td>
                        <td>
                          <span
                            className={`badge ${idx.unique ? 'badge-accent' : 'badge-neutral'}`}
                          >
                            {idx.unique ? 'Unique' : 'Secondary'}
                          </span>
                        </td>
                        <td className="mono" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                          {[
                            idx.source,
                            idx.caseInsensitive ? 'caseInsensitive' : null,
                            idx.sparse ? 'sparse' : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {indexResult && (
                <div className="card" style={{ marginTop: 14, marginBottom: 0 }}>
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <strong>
                      {indexResult.dryRun ? 'Dry-Run Integrity Report' : 'Index Rebuild Result'}
                    </strong>
                    <span
                      className={`badge ${
                        indexResult.duplicates.length === 0 ? 'badge-ok' : 'badge-err'
                      }`}
                    >
                      {indexResult.duplicates.length} duplicate conflict(s)
                    </span>
                  </div>
                  <div className="row" style={{ gap: 16, flexWrap: 'wrap', fontSize: 12.5 }}>
                    <span>Scanned Docs: {indexResult.scannedDocuments}</span>
                    <span>Valid Markers: {indexResult.validMarkers}</span>
                    <span>Missing Markers: {indexResult.missingMarkers.length}</span>
                    <span>Stale Markers: {indexResult.staleMarkers.length}</span>
                  </div>
                  {indexResult.duplicates.length > 0 && (
                    <div style={{ marginTop: 10, color: 'var(--danger)', fontSize: 12.5 }}>
                      {indexResult.duplicates.map((d, i) => (
                        <div key={i} className="mono">
                          {d.indexName}: {JSON.stringify(d.fields)} -&gt; [{d.docIds.join(', ')}]
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="studio-pane-body">
              <div style={{ marginBottom: 16 }}>
                <h4 style={{ margin: '0 0 8px' }}>
                  Outgoing References ({schemaRelations.outgoing.length})
                </h4>
                {schemaRelations.outgoing.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                    No outgoing <span className="mono">ref</span> fields declared on{' '}
                    <span className="mono">{selected}</span>.
                  </div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Field Path</th>
                        <th>Target Collection</th>
                        <th>onDelete</th>
                        <th>Cardinality</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schemaRelations.outgoing.map((edge) => (
                        <tr key={edge.fieldPath}>
                          <td className="mono" style={{ fontWeight: 600 }}>
                            {edge.fieldPath}
                          </td>
                          <td className="mono">
                            {edge.targetDatabase
                              ? `${edge.targetDatabase}.${edge.targetCollection}`
                              : edge.targetCollection}
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                edge.onDelete === 'cascade'
                                  ? 'badge-warn'
                                  : edge.onDelete === 'setNull'
                                    ? 'badge-neutral'
                                    : 'badge-accent'
                              } mono`}
                            >
                              {edge.onDelete}
                            </span>
                          </td>
                          <td className="mono" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                            {edge.isArray ? 'many-to-one[]' : 'single-ref'}
                            {edge.required ? ' · required' : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div>
                <h4 style={{ margin: '0 0 8px' }}>
                  Incoming References ({schemaRelations.incoming.length})
                </h4>
                {schemaRelations.incoming.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                    No collections in <span className="mono">{selectedDb}</span> declare a{' '}
                    <span className="mono">ref</span> targeting{' '}
                    <span className="mono">{selected}</span>.
                  </div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Source Collection</th>
                        <th>Field Path</th>
                        <th>onDelete Behavior</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schemaRelations.incoming.map((edge) => (
                        <tr key={`${edge.sourceCollection}.${edge.fieldPath}`}>
                          <td className="mono" style={{ fontWeight: 600 }}>
                            {edge.sourceCollection}
                          </td>
                          <td className="mono">{edge.fieldPath}</td>
                          <td>
                            <span className="badge badge-neutral mono">{edge.onDelete}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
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
                      display: 'grid',
                      gap: 6,
                      padding: '8px 10px',
                      marginBottom: 10,
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-subtle)',
                    }}
                  >
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="stat-label">_id</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost mono"
                        onClick={() => copyText(String(activeDoc.document['_id']), 'id')}
                        title="Copy _id"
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
