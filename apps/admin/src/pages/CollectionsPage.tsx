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
  CompassJsonView,
  CompassListView,
  CompassTableView,
  extractDocId,
  type CompassDocEnvelope,
  type CompassViewMode,
} from '../components/CompassDocumentViews.js';
import {
  IconBraces,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconDatabase,
  IconDownload,
  IconListView,
  IconPanelLeft,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSliders,
  IconTable,
  IconTrash,
  IconX,
} from '../components/Icons.js';
import { LoadingPanel, LoadingSpinner, SkeletonRows } from '../components/Loading.js';
import {
  extractSchemaIndexes,
  extractSchemaRelations,
  type AdminCollectionSummary,
} from '../components/schema-insights.js';
import { ScopeRequestGuard } from '../state/request-guard.js';
import { usePersistedBoolean } from '../state/ui-prefs.js';

interface AdminFindResponse {
  database: string;
  collection: string;
  items: CompassDocEnvelope[];
  indexed: boolean;
  strategy: string;
  indexName?: string;
  scanned: number;
  apiCalls: number;
  nextCursor?: string;
}

interface AdminCountResponse {
  count: number;
  indexed: boolean;
  strategy: string;
  indexName?: string;
  scanned: number;
}

interface QueryOptionsState {
  filterText: string;
  projectText: string;
  sortText: string;
  skipText: string;
  limitText: string;
  populateText: string;
}

const DEFAULT_QUERY_STATE: QueryOptionsState = {
  filterText: '{}',
  projectText: '{}',
  sortText: '{"createdAt":-1}',
  skipText: '0',
  limitText: '20',
  populateText: '',
};

const DEFAULT_SCHEMA_TEMPLATE = {
  version: 2,
  strict: 'throw',
  timestamps: true,
  fields: {},
};

function isValidJson(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

function isOptionalJsonObjectValid(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

export function CollectionsPage() {
  // Databases & Compass Tree Explorer state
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
  const [treeFilter, setTreeFilter] = useState('');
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

  // Compass Query Bar & Document View state
  const [queryState, setQueryState] = useState<QueryOptionsState>(DEFAULT_QUERY_STATE);
  const [showQueryOptions, setShowQueryOptions] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<CompassViewMode>('list');
  const [records, setRecords] = useState<CompassDocEnvelope[]>([]);
  const [loadingDocs, setLoadingDocs] = useState<boolean>(false);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [cursorHistory, setCursorHistory] = useState<Array<string | undefined>>([]);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);
  const [queryMeta, setQueryMeta] = useState<{
    strategy: string;
    indexed: boolean;
    indexName?: string;
    scanned: number;
    apiCalls: number;
  } | null>(null);

  // Document Editor Drawer state (opens on Insert / Edit / Clone)
  const [compassSidebarCollapsed, toggleCompassSidebar] = usePersistedBoolean(
    'gitdb.ui.compassSidebarCollapsed',
    false
  );
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [activeDoc, setActiveDoc] = useState<CompassDocEnvelope | null>(null);
  const [loadingDoc, setLoadingDoc] = useState<boolean>(false);
  const [savingDoc, setSavingDoc] = useState<boolean>(false);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [docEditorText, setDocEditorText] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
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

  const closeInspectorDrawer = useCallback(() => {
    inspectGuardRef.current?.cancelAll();
    setDrawerOpen(false);
    setActiveDoc(null);
    setLoadingDoc(false);
    setDocEditorText('');
  }, []);

  const clearCollectionScopeState = useCallback(() => {
    docsGuardRef.current?.cancelAll();
    setRecords([]);
    setTotalCount(null);
    setNextCursor(undefined);
    setCursorHistory([]);
    setCurrentCursor(undefined);
    setLoadingDocs(false);
    setQueryMeta(null);
    setAuditResult(null);
    setIndexResult(null);
    closeInspectorDrawer();
  }, [closeInspectorDrawer]);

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

  const runCompassQuery = useCallback(
    async (
      dbName: string,
      col: string,
      opts: QueryOptionsState,
      cursor?: string,
      historySnapshot?: Array<string | undefined>
    ): Promise<void> => {
      if (!dbName || !col) return;
      const guard = docsGuardRef.current!;
      const token = guard.begin(`${dbName}:${col}:find:${cursor ?? '0'}`);
      setError(null);
      setLoadingDocs(true);
      setRecords([]);
      setNextCursor(undefined);
      if (historySnapshot !== undefined) {
        setCursorHistory(historySnapshot);
      }
      setCurrentCursor(cursor);

      try {
        const parsedFilter = opts.filterText.trim()
          ? (JSON.parse(opts.filterText) as Record<string, unknown>)
          : {};
        const parsedProject = opts.projectText.trim()
          ? (JSON.parse(opts.projectText) as Record<string, unknown>)
          : undefined;
        const parsedSort = opts.sortText.trim()
          ? (JSON.parse(opts.sortText) as Record<string, unknown>)
          : undefined;

        const hasProjectKeys =
          parsedProject &&
          typeof parsedProject === 'object' &&
          Object.keys(parsedProject).length > 0;
        const hasSortKeys =
          parsedSort && typeof parsedSort === 'object' && Object.keys(parsedSort).length > 0;

        const parsedSkip = Number(opts.skipText);
        const skip = Number.isInteger(parsedSkip) && parsedSkip > 0 ? parsedSkip : undefined;
        const parsedLimit = Number(opts.limitText);
        const limit =
          Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100
            ? parsedLimit
            : 20;

        const populateList = opts.populateText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        const basePath = `/admin/databases/${encodeURIComponent(dbName)}/collections/${encodeURIComponent(col)}`;
        const [findRes, countRes] = await Promise.all([
          adminFetch<AdminFindResponse>(`${basePath}/find`, {
            method: 'POST',
            body: {
              filter: parsedFilter,
              ...(hasProjectKeys ? { projection: parsedProject } : {}),
              ...(hasSortKeys ? { sort: parsedSort } : {}),
              ...(skip !== undefined && !cursor ? { skip } : {}),
              limit,
              ...(populateList.length > 0 ? { populate: populateList } : {}),
              ...(cursor ? { cursor } : {}),
            },
            signal: token.signal,
          }),
          adminFetch<AdminCountResponse>(`${basePath}/count`, {
            method: 'POST',
            body: { filter: parsedFilter },
            signal: token.signal,
          }).catch(() => null),
        ]);

        if (!guard.isCurrent(token)) return;
        setRecords(findRes.items);
        setNextCursor(findRes.nextCursor);
        setTotalCount(countRes ? countRes.count : null);
        setQueryMeta({
          strategy: findRes.strategy,
          indexed: findRes.indexed,
          ...(findRes.indexName ? { indexName: findRes.indexName } : {}),
          scanned: findRes.scanned,
          apiCalls: findRes.apiCalls,
        });
      } catch (err) {
        if (isAbortError(err) || !guard.isCurrent(token)) return;
        setError(err instanceof Error ? err.message : 'Query execution failed.');
      } finally {
        if (guard.isCurrent(token)) {
          setLoadingDocs(false);
        }
      }
    },
    []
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
    setQueryState(DEFAULT_QUERY_STATE);
    void runCompassQuery(selectedDb, selected, DEFAULT_QUERY_STATE, undefined, []);
  }, [selectedDb, selected, clearCollectionScopeState, runCompassQuery]);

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

  const filteredDatabases = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    if (!q) return databases;
    return databases.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        (d.name === selectedDb && collections.some((c) => c.name.toLowerCase().includes(q)))
    );
  }, [databases, treeFilter, selectedDb, collections]);

  const filteredCollections = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    if (!q) return collections;
    const dbMatches = selectedDb.toLowerCase().includes(q);
    if (dbMatches && !collections.some((c) => c.name.toLowerCase().includes(q))) {
      return collections;
    }
    return collections.filter((c) => c.name.toLowerCase().includes(q));
  }, [collections, treeFilter, selectedDb]);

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

  const filterValid = useMemo(
    () => isOptionalJsonObjectValid(queryState.filterText),
    [queryState.filterText]
  );
  const projectValid = useMemo(
    () => isOptionalJsonObjectValid(queryState.projectText),
    [queryState.projectText]
  );
  const sortValid = useMemo(
    () => isOptionalJsonObjectValid(queryState.sortText),
    [queryState.sortText]
  );
  const queryInputsValid = filterValid && projectValid && sortValid;
  const docJsonValid = useMemo(() => isValidJson(docEditorText), [docEditorText]);
  const schemaJsonValid = useMemo(() => isValidJson(schemaText), [schemaText]);

  const copyText = (value: string, key: string): void => {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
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
      setMessage(`Collection "${clean}" created in "${selectedDb}".`);
      await loadCollections(selectedDb, clean);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create collection.');
    } finally {
      setCreatingCollection(false);
    }
  };

  const handleOpenInsertDrawer = (): void => {
    inspectGuardRef.current?.cancelAll();
    setError(null);
    setActiveDoc(null);
    setLoadingDoc(false);
    setDocEditorText('{\n  \n}');
    setDrawerOpen(true);
  };

  const handleInspectOrEditDoc = async (id: string, cloneMode = false): Promise<void> => {
    if (!selectedDb || !selected) return;
    const guard = inspectGuardRef.current!;
    const token = guard.begin(`${selectedDb}:${selected}:${id}`);
    setError(null);
    setActiveDoc(null);
    setDocEditorText('');
    setLoadingDoc(true);
    setDrawerOpen(true);

    try {
      const env = await adminFetch<CompassDocEnvelope>(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(id)}`,
        { signal: token.signal }
      );
      if (!guard.isCurrent(token)) return;
      if (cloneMode) {
        const cloned = { ...env.document };
        delete cloned['_id'];
        delete cloned['createdAt'];
        delete cloned['updatedAt'];
        setActiveDoc(null);
        setDocEditorText(JSON.stringify(cloned, null, 2));
      } else {
        setActiveDoc(env);
        setDocEditorText(JSON.stringify(env.document, null, 2));
      }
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
        const updated = await adminFetch<CompassDocEnvelope>(
          `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(extractDocId(activeDoc.document))}`,
          {
            method: 'PUT',
            body: cleanBody,
            headers: { 'If-Match': activeDoc.revision },
          }
        );
        setActiveDoc(updated);
        setDocEditorText(JSON.stringify(updated.document, null, 2));
        setMessage(`Updated document (${updated.revision.slice(0, 8)}).`);
        await runCompassQuery(selectedDb, selected, queryState, currentCursor);
      } else {
        const created = await adminFetch<CompassDocEnvelope>(
          `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents`,
          { method: 'POST', body: parsed }
        );
        setMessage(`Inserted document ${extractDocId(created.document)}.`);
        setActiveDoc(created);
        setDocEditorText(JSON.stringify(created.document, null, 2));
        await runCompassQuery(selectedDb, selected, queryState, undefined, []);
      }
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 409 || err.status === 412)) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save document.');
      }
    } finally {
      setSavingDoc(false);
    }
  };

  const handleDeleteRecord = async (rec: CompassDocEnvelope): Promise<void> => {
    if (!selectedDb || !selected) return;
    const id = extractDocId(rec.document);
    if (!id) return;
    setError(null);
    setMessage(null);
    setDeletingDocId(id);
    try {
      await adminFetch(
        `/admin/databases/${encodeURIComponent(selectedDb)}/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
          headers: { 'If-Match': rec.revision },
        }
      );
      if (activeDoc?.document['_id'] === id) {
        closeInspectorDrawer();
      }
      setMessage(`Deleted document ${id}.`);
      await runCompassQuery(selectedDb, selected, queryState, currentCursor);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Delete failed.');
    } finally {
      setDeletingDocId(null);
    }
  };

  const handleDeleteActiveDoc = async (): Promise<void> => {
    if (!activeDoc) return;
    await handleDeleteRecord(activeDoc);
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

  const handleResetQuery = (): void => {
    setQueryState(DEFAULT_QUERY_STATE);
    if (selectedDb && selected) {
      void runCompassQuery(selectedDb, selected, DEFAULT_QUERY_STATE, undefined, []);
    }
  };

  const handleExportCurrentJson = (): void => {
    const payload = JSON.stringify(
      records.map((r) => r.document),
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedDb}.${selected}.json`;
    a.click();
    URL.revokeObjectURL(url);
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
    <div className="compass-page">
      <div className="page-header">
        <div>
          <h2 className="page-title">Collections &amp; Data Compass</h2>
          <p className="page-desc">
            MongoDB Compass-style browser for logical databases, JSON filter queries,
            List/JSON/Table document views, Schema v2 audits, indexes, and relations.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={isRefreshingStudio}
          onClick={() => {
            void loadDatabases(selectedDb || undefined);
            if (selectedDb) void loadCollections(selectedDb, selected || undefined);
            if (selectedDb && selected) {
              void runCompassQuery(selectedDb, selected, queryState, currentCursor);
            }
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
              <span>Refresh Compass</span>
            </>
          )}
        </button>
      </div>

      {error && <div className="banner banner-err">{error}</div>}
      {message && <div className="banner banner-ok">{message}</div>}

      <div
        className={`compass-shell ${drawerOpen ? 'with-drawer' : ''} ${compassSidebarCollapsed ? 'compass-sidebar-collapsed' : ''}`}
      >
        {/* Left Navigation Tree: Databases -> Collections */}
        <aside className="compass-sidebar" aria-hidden={compassSidebarCollapsed}>
          <div
            className="studio-pane-head"
            style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="stat-label">Databases ({databases.length})</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowCreateDb((v) => !v)}
              >
                <IconPlus size={12} />
                <span>Create DB</span>
              </button>
            </div>

            {showCreateDb && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <input
                    style={{ flex: 1, minWidth: 0, padding: '6px 9px', fontSize: 12.5 }}
                    placeholder="Database name..."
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
                    style={{ width: 78, padding: '6px 5px', fontSize: 12 }}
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
                placeholder="Search databases & collections..."
                value={treeFilter}
                onChange={(e) => setTreeFilter(e.target.value)}
              />
            </div>
          </div>

          <div className="compass-tree">
            {loadingDatabases && databases.length === 0 ? (
              <div style={{ padding: 14 }}>
                <LoadingSpinner size="sm" label="Loading databases..." />
              </div>
            ) : filteredDatabases.length === 0 ? (
              <div className="empty-state">No matching databases.</div>
            ) : (
              filteredDatabases.map((db) => {
                const isExpanded = db.name === selectedDb;
                return (
                  <div key={db.name} className="compass-db-node">
                    <div className={`compass-db-row ${isExpanded ? 'active' : ''}`}>
                      <button
                        type="button"
                        className="compass-db-trigger"
                        onClick={() => handleSelectDatabase(db.name)}
                      >
                        {isExpanded ? (
                          <IconChevronDown size={13} />
                        ) : (
                          <IconChevronRight size={13} />
                        )}
                        <IconDatabase size={13} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {db.name}
                        </span>
                      </button>
                      {isExpanded && (
                        <button
                          type="button"
                          className={`badge ${db.schemaMode === 'strict' ? 'badge-accent' : 'badge-neutral'}`}
                          style={{ border: 'none', cursor: 'pointer', fontSize: 10 }}
                          disabled={updatingDbMode}
                          title="Click to toggle schemaMode (flex vs strict)"
                          onClick={() => void handleToggleDatabaseSchemaMode()}
                        >
                          {updatingDbMode ? '…' : db.schemaMode === 'strict' ? 'Strict' : 'Flex'}
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="compass-col-branch">
                        <div
                          className="row"
                          style={{ gap: 4, flexWrap: 'nowrap', marginBottom: 4 }}
                        >
                          <input
                            style={{ flex: 1, minWidth: 0, padding: '4px 7px', fontSize: 12 }}
                            placeholder="+ Collection name..."
                            value={newColName}
                            disabled={creatingCollection}
                            onChange={(e) => setNewColName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleCreateCollection();
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            style={{ padding: '4px 8px' }}
                            disabled={!newColName.trim() || creatingCollection}
                            title="Create collection in active database"
                            onClick={() => void handleCreateCollection()}
                          >
                            {creatingCollection ? (
                              <LoadingSpinner size="sm" />
                            ) : (
                              <IconPlus size={12} />
                            )}
                          </button>
                        </div>

                        {loadingCollections ? (
                          <SkeletonRows rows={4} cols={1} label={`Loading ${db.name}...`} />
                        ) : filteredCollections.length === 0 ? (
                          <div
                            style={{ padding: '8px 6px', fontSize: 12, color: 'var(--text-muted)' }}
                          >
                            No collections yet.
                          </div>
                        ) : (
                          filteredCollections.map((c) => (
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
                              <span
                                className={`badge ${c.hasSchema ? 'badge-accent' : 'badge-neutral'}`}
                                style={{ fontSize: 10 }}
                              >
                                {c.hasSchema ? 'Schema' : 'Flex'}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Main Compass Workspace */}
        <section className="compass-main">
          {/* Namespace Header */}
          <div className="compass-ns-bar">
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost sidebar-toggle-btn"
                onClick={toggleCompassSidebar}
                title={
                  compassSidebarCollapsed ? 'Show databases sidebar' : 'Hide databases sidebar'
                }
                aria-label={
                  compassSidebarCollapsed ? 'Show databases sidebar' : 'Hide databases sidebar'
                }
                aria-expanded={!compassSidebarCollapsed}
              >
                <IconPanelLeft size={14} />
                {compassSidebarCollapsed && (
                  <span style={{ fontSize: 12 }}>Databases ({databases.length})</span>
                )}
              </button>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                {selectedDb || 'database'}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>&rsaquo;</span>
              <strong className="mono" style={{ fontSize: 15, color: 'var(--accent)' }}>
                {selected || 'Select a collection'}
              </strong>
              {selectedColMeta && (
                <span
                  className={`badge ${selectedColMeta.hasSchema ? 'badge-accent' : 'badge-neutral'}`}
                >
                  {selectedColMeta.hasSchema ? 'Strict Schema' : 'Unconstrained'}
                </span>
              )}
            </div>
            {totalCount !== null && selected && (
              <span className="badge badge-neutral mono">Total Docs: {totalCount}</span>
            )}
          </div>

          {/* Compass Tab Navigation */}
          <div className="compass-tab-strip">
            <button
              type="button"
              className={`compass-tab-btn ${activeTab === 'documents' ? 'active' : ''}`}
              onClick={() => setActiveTab('documents')}
            >
              Documents ({loadingDocs ? '…' : records.length})
            </button>
            <button
              type="button"
              className={`compass-tab-btn ${activeTab === 'schema' ? 'active' : ''}`}
              onClick={() => setActiveTab('schema')}
            >
              Schema
            </button>
            <button
              type="button"
              className={`compass-tab-btn ${activeTab === 'indexes' ? 'active' : ''}`}
              onClick={() => setActiveTab('indexes')}
            >
              Indexes ({schemaIndexes.length})
            </button>
            <button
              type="button"
              className={`compass-tab-btn ${activeTab === 'relations' ? 'active' : ''}`}
              onClick={() => setActiveTab('relations')}
            >
              Relations ({schemaRelations.outgoing.length + schemaRelations.incoming.length})
            </button>
          </div>

          {!selected ? (
            loadingCollections ? (
              <LoadingPanel label="Loading collection workspace..." />
            ) : (
              <div className="empty-state" style={{ margin: 'auto' }}>
                Select or create a collection in the left explorer tree to run MongoDB queries.
              </div>
            )
          ) : activeTab === 'documents' ? (
            <>
              {/* Authentic MongoDB Compass Query Bar */}
              <div className="compass-query-bar">
                <div className="compass-filter-row">
                  <span className="compass-filter-tag">
                    <IconBraces size={13} />
                    <span>Filter</span>
                  </span>
                  <input
                    id="compassFilterInput"
                    aria-label="MongoDB Filter Query JSON"
                    className={`mono ${!filterValid ? 'compass-input-invalid' : ''}`}
                    value={queryState.filterText}
                    onChange={(e) =>
                      setQueryState((prev) => ({ ...prev, filterText: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && queryInputsValid && !loadingDocs) {
                        void runCompassQuery(selectedDb, selected, queryState, undefined, []);
                      }
                    }}
                    placeholder='{ "email": "user@example.com" }'
                  />
                  <button
                    type="button"
                    className={`btn btn-sm ${showQueryOptions ? 'badge-accent' : ''}`}
                    onClick={() => setShowQueryOptions((v) => !v)}
                  >
                    <IconSliders size={13} />
                    <span>Options {showQueryOptions ? '▴' : '▾'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={loadingDocs || !queryInputsValid}
                    onClick={() =>
                      void runCompassQuery(selectedDb, selected, queryState, undefined, [])
                    }
                  >
                    {loadingDocs ? <LoadingSpinner size="sm" label="Finding…" /> : 'Find'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={loadingDocs}
                    onClick={handleResetQuery}
                  >
                    Reset
                  </button>
                </div>

                {showQueryOptions && (
                  <div className="compass-options-grid">
                    <div>
                      <label htmlFor="compassProjectInput">Project</label>
                      <input
                        id="compassProjectInput"
                        className={`mono ${!projectValid ? 'compass-input-invalid' : ''}`}
                        value={queryState.projectText}
                        onChange={(e) =>
                          setQueryState((prev) => ({ ...prev, projectText: e.target.value }))
                        }
                        placeholder='{"passwordHash": 0}'
                      />
                    </div>
                    <div>
                      <label htmlFor="compassSortInput">Sort</label>
                      <input
                        id="compassSortInput"
                        className={`mono ${!sortValid ? 'compass-input-invalid' : ''}`}
                        value={queryState.sortText}
                        onChange={(e) =>
                          setQueryState((prev) => ({ ...prev, sortText: e.target.value }))
                        }
                        placeholder='{"createdAt": -1}'
                      />
                    </div>
                    <div>
                      <label htmlFor="compassSkipInput">Skip</label>
                      <input
                        id="compassSkipInput"
                        type="number"
                        min={0}
                        className="mono"
                        value={queryState.skipText}
                        onChange={(e) =>
                          setQueryState((prev) => ({ ...prev, skipText: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label htmlFor="compassLimitInput">Limit</label>
                      <input
                        id="compassLimitInput"
                        type="number"
                        min={1}
                        max={100}
                        className="mono"
                        value={queryState.limitText}
                        onChange={(e) =>
                          setQueryState((prev) => ({ ...prev, limitText: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label htmlFor="compassPopulateInput">Populate Refs</label>
                      <input
                        id="compassPopulateInput"
                        className="mono"
                        value={queryState.populateText}
                        onChange={(e) =>
                          setQueryState((prev) => ({ ...prev, populateText: e.target.value }))
                        }
                        placeholder="authorId, orgId"
                      />
                    </div>
                  </div>
                )}

                <div className="compass-preset-strip">
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Quick filters:</span>
                  <button
                    type="button"
                    className="compass-preset-btn"
                    onClick={() => {
                      const next = { ...queryState, filterText: '{}' };
                      setQueryState(next);
                      void runCompassQuery(selectedDb, selected, next, undefined, []);
                    }}
                  >
                    {'{} All'}
                  </button>
                  <button
                    type="button"
                    className="compass-preset-btn"
                    onClick={() =>
                      setQueryState((prev) => ({
                        ...prev,
                        filterText: '{"_id": ""}',
                      }))
                    }
                  >
                    {'By _id'}
                  </button>
                  <button
                    type="button"
                    className="compass-preset-btn"
                    onClick={() =>
                      setQueryState((prev) => ({
                        ...prev,
                        filterText: '{"email": {"$regex": "@", "$options": "i"}}',
                      }))
                    }
                  >
                    {'$regex template'}
                  </button>
                  {!queryInputsValid && (
                    <span className="badge badge-err">
                      Syntax error in {!filterValid ? 'Filter' : !projectValid ? 'Project' : 'Sort'}{' '}
                      JSON
                    </span>
                  )}
                </div>
              </div>

              {/* Action, Telemetry & Compass View Switcher Toolbar */}
              <div className="compass-toolbar">
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={loadingDocs || loadingDoc}
                    onClick={handleOpenInsertDrawer}
                  >
                    <IconPlus size={13} />
                    <span>ADD DATA</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={records.length === 0}
                    onClick={handleExportCurrentJson}
                  >
                    <IconDownload size={13} />
                    <span>Export</span>
                  </button>
                  {queryMeta && (
                    <span
                      className={`badge ${queryMeta.indexed ? 'badge-ok' : 'badge-neutral'}`}
                      title={`Query planner scanned ${queryMeta.scanned} item(s) across ${queryMeta.apiCalls} read(s)`}
                    >
                      {queryMeta.indexed
                        ? `IXSCAN (${queryMeta.indexName ?? queryMeta.strategy})`
                        : queryMeta.strategy.toUpperCase()}
                      {' · '}
                      scanned {queryMeta.scanned}
                    </span>
                  )}
                </div>

                <div className="row" style={{ gap: 10 }}>
                  <div className="row" style={{ gap: 4 }}>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      {loadingDocs
                        ? 'Querying…'
                        : totalCount !== null
                          ? `Showing ${records.length} of ${totalCount}`
                          : `Showing ${records.length}`}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={loadingDocs || cursorHistory.length === 0}
                      onClick={() => {
                        const prevCursor = cursorHistory[cursorHistory.length - 1];
                        const nextHistory = cursorHistory.slice(0, -1);
                        void runCompassQuery(
                          selectedDb,
                          selected,
                          queryState,
                          prevCursor,
                          nextHistory
                        );
                      }}
                    >
                      &lsaquo; Prev
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={loadingDocs || !nextCursor}
                      onClick={() => {
                        if (!nextCursor) return;
                        void runCompassQuery(selectedDb, selected, queryState, nextCursor, [
                          ...cursorHistory,
                          currentCursor,
                        ]);
                      }}
                    >
                      Next &rsaquo;
                    </button>
                  </div>

                  {/* Compass List / JSON / Table Switcher */}
                  <div className="segmented" aria-label="Document view mode">
                    <button
                      type="button"
                      className={`seg-btn ${viewMode === 'list' ? 'active' : ''}`}
                      title="List (Expandable Field Tree)"
                      onClick={() => setViewMode('list')}
                    >
                      <IconListView size={13} />
                      <span>List</span>
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${viewMode === 'json' ? 'active' : ''}`}
                      title="Formatted JSON Cards"
                      onClick={() => setViewMode('json')}
                    >
                      <IconBraces size={13} />
                      <span>JSON</span>
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${viewMode === 'table' ? 'active' : ''}`}
                      title="Columnar Table View"
                      onClick={() => setViewMode('table')}
                    >
                      <IconTable size={13} />
                      <span>Table</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Document Viewport */}
              <div className="compass-viewport">
                {loadingDocs ? (
                  <SkeletonRows
                    rows={6}
                    cols={3}
                    label={`Querying ${selectedDb}.${selected} documents...`}
                  />
                ) : records.length === 0 ? (
                  <div className="empty-state">
                    <div style={{ marginBottom: 10 }}>
                      No documents matched query in{' '}
                      <span className="mono">
                        {selectedDb}.{selected}
                      </span>
                      .
                    </div>
                    <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={handleOpenInsertDrawer}
                      >
                        <IconPlus size={13} />
                        <span>Insert Document</span>
                      </button>
                      {queryState.filterText.trim() !== '{}' && (
                        <button type="button" className="btn btn-sm" onClick={handleResetQuery}>
                          Reset Filter
                        </button>
                      )}
                    </div>
                  </div>
                ) : viewMode === 'list' ? (
                  <CompassListView
                    records={records}
                    activeDocId={activeDoc ? extractDocId(activeDoc.document) : undefined}
                    copiedKey={copiedKey}
                    deletingDocId={deletingDocId}
                    onEdit={(rec) => void handleInspectOrEditDoc(extractDocId(rec.document), false)}
                    onClone={(rec) => void handleInspectOrEditDoc(extractDocId(rec.document), true)}
                    onCopy={copyText}
                    onDelete={(rec) => void handleDeleteRecord(rec)}
                  />
                ) : viewMode === 'json' ? (
                  <CompassJsonView
                    records={records}
                    activeDocId={activeDoc ? extractDocId(activeDoc.document) : undefined}
                    copiedKey={copiedKey}
                    deletingDocId={deletingDocId}
                    onEdit={(rec) => void handleInspectOrEditDoc(extractDocId(rec.document), false)}
                    onClone={(rec) => void handleInspectOrEditDoc(extractDocId(rec.document), true)}
                    onCopy={copyText}
                    onDelete={(rec) => void handleDeleteRecord(rec)}
                  />
                ) : (
                  <CompassTableView
                    records={records}
                    activeDocId={activeDoc ? extractDocId(activeDoc.document) : undefined}
                    deletingDocId={deletingDocId}
                    onEdit={(rec) => void handleInspectOrEditDoc(extractDocId(rec.document), false)}
                    onDelete={(rec) => void handleDeleteRecord(rec)}
                  />
                )}
              </div>
            </>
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
                rows={16}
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
                                onClick={() => void handleInspectOrEditDoc(sample._id, false)}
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

        {/* Right Drawer: Document Editor / Insert / Clone (visible when active) */}
        {drawerOpen && (
          <section className="studio-pane studio-pane-inspector">
            <div className="studio-pane-head">
              <div className="row" style={{ gap: 8 }}>
                <span className="stat-label">
                  {loadingDoc
                    ? 'Loading Document…'
                    : activeDoc
                      ? 'Edit Document (If-Match)'
                      : `Insert · ${selectedDb}.${selected}`}
                </span>
                {docEditorText && !loadingDoc && (
                  <span className={`badge ${docJsonValid ? 'badge-ok' : 'badge-err'}`}>
                    {docJsonValid ? 'Valid JSON' : 'Invalid JSON'}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label="Close document editor"
                onClick={closeInspectorDrawer}
              >
                <IconX size={14} />
              </button>
            </div>

            <div className="studio-pane-body" style={{ display: 'flex', flexDirection: 'column' }}>
              {loadingDoc ? (
                <LoadingPanel label="Fetching document JSON & revision..." />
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
                          onClick={() => copyText(extractDocId(activeDoc.document), 'id')}
                          title="Copy _id"
                        >
                          <span>{extractDocId(activeDoc.document)}</span>
                          {copiedKey === 'id' ? <IconCheck size={12} /> : <IconCopy size={12} />}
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
                          {copiedKey === 'rev' ? <IconCheck size={12} /> : <IconCopy size={12} />}
                        </button>
                      </div>
                    </div>
                  )}

                  <textarea
                    aria-label="Document JSON editor"
                    rows={18}
                    style={{ flex: 1, minHeight: 340 }}
                    value={docEditorText}
                    disabled={savingDoc || deletingDocId !== null}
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
                        disabled={savingDoc || deletingDocId !== null}
                        onClick={formatEditorJson}
                      >
                        Format
                      </button>
                      {activeDoc && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={loadingDoc || savingDoc || deletingDocId !== null}
                          onClick={() =>
                            void handleInspectOrEditDoc(extractDocId(activeDoc.document), false)
                          }
                        >
                          <IconRefresh size={12} />
                          <span>Reload</span>
                        </button>
                      )}
                      {activeDoc && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={savingDoc || deletingDocId !== null}
                          onClick={() => void handleDeleteActiveDoc()}
                        >
                          {deletingDocId === extractDocId(activeDoc.document) ? (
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
                      disabled={!docJsonValid || savingDoc || deletingDocId !== null}
                      onClick={() => void handleSaveDoc()}
                    >
                      {savingDoc ? (
                        <>
                          <LoadingSpinner size="sm" />
                          <span>{activeDoc ? 'Updating…' : 'Inserting…'}</span>
                        </>
                      ) : activeDoc ? (
                        'Update (If-Match)'
                      ) : (
                        'Insert Document'
                      )}
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
