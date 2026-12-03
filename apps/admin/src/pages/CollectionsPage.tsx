import { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminFetch } from '../api/client.js';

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

export function CollectionsPage() {
  const [collections, setCollections] = useState<AdminCollectionItem[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [newColName, setNewColName] = useState('');
  const [schemaText, setSchemaText] = useState('');
  const [docs, setDocs] = useState<DocListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [activeDoc, setActiveDoc] = useState<DocEnvelope | null>(null);
  const [docEditorText, setDocEditorText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadCollections = useCallback(async () => {
    const res = await adminFetch<{ collections: AdminCollectionItem[] }>('/admin/collections');
    setCollections(res.collections);
    if (!selected && res.collections[0]) {
      setSelected(res.collections[0].name);
      setSchemaText(JSON.stringify(res.collections[0].schema ?? {}, null, 2));
    }
  }, [selected]);

  const loadDocs = useCallback(async (col: string, cursor?: string) => {
    if (!col) return;
    const qs = cursor ? `?limit=20&cursor=${encodeURIComponent(cursor)}` : '?limit=20';
    const res = await adminFetch<{ items: DocListItem[]; nextCursor?: string }>(
      `/admin/collections/${encodeURIComponent(col)}/documents${qs}`
    );
    setDocs(res.items);
    setNextCursor(res.nextCursor);
  }, []);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections]);

  useEffect(() => {
    if (selected) {
      const colObj = collections.find((c) => c.name === selected);
      setSchemaText(
        JSON.stringify(
          colObj?.schema ?? { version: 1, strict: 'throw', timestamps: true, fields: {} },
          null,
          2
        )
      );
      setActiveDoc(null);
      void loadDocs(selected);
    }
  }, [selected, collections, loadDocs]);

  const handleCreateCollection = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    try {
      await adminFetch('/admin/collections', {
        method: 'POST',
        body: { collection: newColName.trim() },
      });
      setSelected(newColName.trim());
      setNewColName('');
      setMessage('Collection created cleanly.');
      await loadCollections();
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to create collection.');
    }
  };

  const handleSaveSchema = async (): Promise<void> => {
    if (!selected) return;
    setError(null);
    setMessage(null);
    try {
      const parsed = JSON.parse(schemaText) as unknown;
      await adminFetch(`/admin/collections/${encodeURIComponent(selected)}/schema`, {
        method: 'PUT',
        body: parsed,
      });
      setMessage(`Saved .gitdb/schemas/${selected}.json`);
      await loadCollections();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON or schema error.');
    }
  };

  const handleInspectDoc = async (id: string): Promise<void> => {
    if (!selected) return;
    setError(null);
    try {
      const env = await adminFetch<DocEnvelope>(
        `/admin/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(id)}`
      );
      setActiveDoc(env);
      setDocEditorText(JSON.stringify(env.document, null, 2));
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Failed to load document.');
    }
  };

  const handleSaveDoc = async (): Promise<void> => {
    if (!selected) return;
    setError(null);
    setMessage(null);
    try {
      const parsed = JSON.parse(docEditorText) as Record<string, unknown>;
      if (activeDoc) {
        const cleanBody = { ...parsed };
        delete cleanBody['_id'];
        delete cleanBody['createdAt'];
        delete cleanBody['updatedAt'];
        const updated = await adminFetch<DocEnvelope>(
          `/admin/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(String(activeDoc.document['_id']))}`,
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
          `/admin/collections/${encodeURIComponent(selected)}/documents`,
          { method: 'POST', body: parsed }
        );
        setActiveDoc(created);
        setDocEditorText(JSON.stringify(created.document, null, 2));
        setMessage(`Created document ${String(created.document['_id'])}.`);
        await loadDocs(selected);
      }
    } catch (err) {
      if (err instanceof AdminApiError && (err.status === 409 || err.status === 412)) {
        setError('Revision conflict (409/412): reload document before saving.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save document.');
      }
    }
  };

  const handleDeleteDoc = async (): Promise<void> => {
    if (!selected || !activeDoc) return;
    setError(null);
    setMessage(null);
    try {
      const id = String(activeDoc.document['_id']);
      await adminFetch(
        `/admin/collections/${encodeURIComponent(selected)}/documents/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
          headers: { 'If-Match': activeDoc.revision },
        }
      );
      setActiveDoc(null);
      setDocEditorText('');
      setMessage(`Deleted document ${id}.`);
      await loadDocs(selected);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : 'Delete failed.');
    }
  };

  return (
    <div>
      <h2>Collections &amp; Schema Browser</h2>
      {error && <div className="banner banner-err">{error}</div>}
      {message && <div className="banner banner-ok">{message}</div>}

      <div className="card">
        <div className="row">
          <input
            style={{ maxWidth: 260 }}
            placeholder="New collection name (e.g. users)"
            value={newColName}
            onChange={(e) => setNewColName(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleCreateCollection()}
          >
            Create Collection
          </button>
          <select
            style={{ maxWidth: 260 }}
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">-- Choose Collection --</option>
            {collections.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} {c.hasSchema ? '(Schema)' : '(Unconstrained)'}
              </option>
            ))}
          </select>
        </div>
      </div>

      {selected && (
        <div className="grid-2">
          <div className="card">
            <h3>Schema (.gitdb/schemas/{selected}.json)</h3>
            <textarea
              rows={12}
              value={schemaText}
              onChange={(e) => setSchemaText(e.target.value)}
            />
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleSaveSchema()}
              >
                Save Schema
              </button>
            </div>
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0 }}>Documents in {selected}</h3>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setActiveDoc(null);
                  setDocEditorText('{\n  \n}');
                }}
              >
                + New Document
              </button>
            </div>
            <table>
              <thead>
                <tr>
                  <th>_id</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d._id}>
                    <td className="mono">{d._id}</td>
                    <td>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleInspectDoc(d._id)}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {nextCursor && (
              <button
                type="button"
                className="btn"
                style={{ marginTop: 10 }}
                onClick={() => void loadDocs(selected, nextCursor)}
              >
                Next Page
              </button>
            )}
          </div>
        </div>
      )}

      {docEditorText && (
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>
              {activeDoc ? `Editing ${String(activeDoc.document['_id'])}` : `Create in ${selected}`}
            </h3>
            {activeDoc && <span className="mono badge badge-ok">ETag: {activeDoc.revision}</span>}
          </div>
          <textarea
            rows={12}
            value={docEditorText}
            onChange={(e) => setDocEditorText(e.target.value)}
          />
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-primary" onClick={() => void handleSaveDoc()}>
              {activeDoc ? 'Replace Document (If-Match)' : 'Create Document'}
            </button>
            {activeDoc && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleInspectDoc(String(activeDoc.document['_id']))}
                >
                  Reload Latest
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleDeleteDoc()}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
