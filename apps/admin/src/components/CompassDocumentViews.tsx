import { useState } from 'react';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconEdit,
  IconPlus,
  IconTrash,
} from './Icons.js';

export interface CompassDocEnvelope {
  document: Record<string, unknown>;
  revision: string;
  path: string;
}

export type CompassViewMode = 'list' | 'json' | 'table';

interface CompassViewActionsProps {
  records: CompassDocEnvelope[];
  activeDocId: string | undefined;
  copiedKey: string | null;
  deletingDocId: string | null;
  onEdit: (rec: CompassDocEnvelope) => void;
  onClone: (rec: CompassDocEnvelope) => void;
  onCopy: (text: string, key: string) => void;
  onDelete: (rec: CompassDocEnvelope) => void;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

export function formatPrimitiveValue(val: unknown): string {
  if (val === undefined) return '';
  if (val === null) return 'null';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
    return String(val);
  }
  if (typeof val === 'symbol') return val.description ? `Symbol(${val.description})` : 'Symbol()';
  return JSON.stringify(val);
}

export function extractDocId(doc: Record<string, unknown>): string {
  const id = doc['_id'];
  if (id === undefined || id === null) return '';
  return formatPrimitiveValue(id);
}

function getScalarMeta(val: unknown): { className: string; typeTag: string; display: string } {
  if (val === null) {
    return { className: 'bson-null', typeTag: 'Null', display: 'null' };
  }
  if (val === undefined) {
    return { className: 'bson-null', typeTag: 'Undefined', display: 'undefined' };
  }
  if (typeof val === 'string') {
    if (OBJECT_ID_RE.test(val)) {
      return { className: 'bson-oid', typeTag: 'ObjectId', display: `ObjectId('${val}')` };
    }
    if (ISO_DATE_RE.test(val)) {
      return { className: 'bson-date', typeTag: 'Date', display: val };
    }
    return { className: 'bson-str', typeTag: 'String', display: `"${val}"` };
  }
  if (typeof val === 'number') {
    return {
      className: 'bson-num',
      typeTag: Number.isInteger(val) ? 'Int32' : 'Double',
      display: String(val),
    };
  }
  if (typeof val === 'boolean') {
    return { className: 'bson-bool', typeTag: 'Boolean', display: val ? 'true' : 'false' };
  }
  return {
    className: 'bson-str',
    typeTag: typeof val,
    display: formatPrimitiveValue(val),
  };
}

function CompassFieldRow({
  fieldKey,
  value,
  depth = 0,
  defaultExpanded = false,
}: {
  fieldKey: string;
  value: unknown;
  depth?: number;
  defaultExpanded?: boolean;
}) {
  const isArray = Array.isArray(value);
  const isObject = typeof value === 'object' && value !== null && !isArray;
  const isExpandable = isArray || isObject;
  const [expanded, setExpanded] = useState(defaultExpanded && depth < 1);

  const childEntries: Array<[string, unknown]> = isArray
    ? value.map((item, idx) => [String(idx), item])
    : isObject
      ? Object.entries(value as Record<string, unknown>)
      : [];

  const meta = !isExpandable ? getScalarMeta(value) : null;

  return (
    <div className="compass-field-node">
      <div
        className="compass-field-line"
        style={{ paddingLeft: `${depth * 18}px` }}
        onClick={isExpandable ? () => setExpanded((v) => !v) : undefined}
        role={isExpandable ? 'button' : undefined}
        tabIndex={isExpandable ? 0 : undefined}
        onKeyDown={
          isExpandable
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setExpanded((v) => !v);
                }
              }
            : undefined
        }
      >
        <span className="compass-caret">
          {isExpandable ? (
            expanded ? (
              <IconChevronDown size={12} />
            ) : (
              <IconChevronRight size={12} />
            )
          ) : null}
        </span>
        <span className={`compass-key ${fieldKey === '_id' ? 'compass-key-id' : ''}`}>
          {fieldKey}
        </span>
        <span className="compass-colon">:</span>
        {isExpandable ? (
          <span className="compass-composite-tag">
            {isArray ? `Array (${childEntries.length})` : `Object (${childEntries.length})`}
          </span>
        ) : (
          <>
            <span className={`compass-val ${meta!.className}`}>{meta!.display}</span>
            <span className="compass-type-pill">{meta!.typeTag}</span>
          </>
        )}
      </div>

      {isExpandable && expanded && (
        <div>
          {childEntries.length === 0 ? (
            <div
              className="compass-field-line compass-empty-sub"
              style={{ paddingLeft: `${(depth + 1) * 18}px` }}
            >
              {isArray ? '(empty array)' : '(empty object)'}
            </div>
          ) : (
            childEntries.map(([k, v]) => (
              <CompassFieldRow key={k} fieldKey={k} value={v} depth={depth + 1} />
            ))
          )}
        </div>
      )}
    </div>
  );
}

function CardActions({
  rec,
  copiedKey,
  deletingDocId,
  onEdit,
  onClone,
  onCopy,
  onDelete,
}: {
  rec: CompassDocEnvelope;
  copiedKey: string | null;
  deletingDocId: string | null;
  onEdit: (rec: CompassDocEnvelope) => void;
  onClone: (rec: CompassDocEnvelope) => void;
  onCopy: (text: string, key: string) => void;
  onDelete: (rec: CompassDocEnvelope) => void;
}) {
  const docId = extractDocId(rec.document);
  const copyId = `doc:${docId}`;
  const isDeleting = deletingDocId === docId;

  return (
    <div className="compass-card-actions">
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        title="Edit document"
        onClick={() => onEdit(rec)}
      >
        <IconEdit size={12} />
        <span>Edit</span>
      </button>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        title="Copy document JSON"
        onClick={() => onCopy(JSON.stringify(rec.document, null, 2), copyId)}
      >
        {copiedKey === copyId ? <IconCheck size={12} /> : <IconCopy size={12} />}
        <span>{copiedKey === copyId ? 'Copied' : 'Copy'}</span>
      </button>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        title="Clone as new document"
        onClick={() => onClone(rec)}
      >
        <IconPlus size={12} />
        <span>Clone</span>
      </button>
      <button
        type="button"
        className="btn btn-sm btn-ghost compass-btn-del"
        title="Delete document"
        disabled={isDeleting}
        onClick={() => onDelete(rec)}
      >
        <IconTrash size={12} />
        <span>{isDeleting ? 'Deleting…' : 'Delete'}</span>
      </button>
    </div>
  );
}

export function CompassListView({
  records,
  activeDocId,
  copiedKey,
  deletingDocId,
  onEdit,
  onClone,
  onCopy,
  onDelete,
}: CompassViewActionsProps) {
  return (
    <div className="compass-card-stack">
      {records.map((rec) => {
        const docId = extractDocId(rec.document);
        const entries = Object.entries(rec.document);
        const isSelected = activeDocId === docId;

        return (
          <article
            key={docId}
            className={`compass-doc-card ${isSelected ? 'active' : ''}`}
            data-testid={`doc-card-${docId}`}
          >
            <div className="compass-doc-head">
              <div className="row" style={{ gap: 8 }}>
                <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                  _id: {docId}
                </span>
                <span className="badge badge-neutral" title={rec.revision}>
                  rev {rec.revision.slice(0, 8)}
                </span>
              </div>
              <CardActions
                rec={rec}
                copiedKey={copiedKey}
                deletingDocId={deletingDocId}
                onEdit={onEdit}
                onClone={onClone}
                onCopy={onCopy}
                onDelete={onDelete}
              />
            </div>
            <div className="compass-doc-body">
              {entries.map(([key, value]) => (
                <CompassFieldRow key={key} fieldKey={key} value={value} defaultExpanded={false} />
              ))}
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function CompassJsonView({
  records,
  activeDocId,
  copiedKey,
  deletingDocId,
  onEdit,
  onClone,
  onCopy,
  onDelete,
}: CompassViewActionsProps) {
  return (
    <div className="compass-card-stack">
      {records.map((rec) => {
        const docId = extractDocId(rec.document);
        const isSelected = activeDocId === docId;

        return (
          <article key={docId} className={`compass-doc-card ${isSelected ? 'active' : ''}`}>
            <div className="compass-doc-head">
              <div className="row" style={{ gap: 8 }}>
                <span className="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                  {docId}
                </span>
                <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                  {rec.path}
                </span>
              </div>
              <CardActions
                rec={rec}
                copiedKey={copiedKey}
                deletingDocId={deletingDocId}
                onEdit={onEdit}
                onClone={onClone}
                onCopy={onCopy}
                onDelete={onDelete}
              />
            </div>
            <pre className="compass-json-pre">{JSON.stringify(rec.document, null, 2)}</pre>
          </article>
        );
      })}
    </div>
  );
}

export function buildCompassTableColumns(records: CompassDocEnvelope[]): string[] {
  const keys = new Set<string>();
  const tailKeys = new Set<string>();
  for (const rec of records) {
    for (const k of Object.keys(rec.document)) {
      if (k === '_id' || k === 'createdAt' || k === 'updatedAt') {
        if (k !== '_id') tailKeys.add(k);
        continue;
      }
      keys.add(k);
    }
  }
  const ordered = ['_id', ...Array.from(keys).slice(0, 12), ...Array.from(tailKeys)];
  return ordered;
}

function formatTableCell(val: unknown): { text: string; className: string } {
  if (val === undefined) return { text: '—', className: 'bson-null' };
  if (val === null) return { text: 'null', className: 'bson-null' };
  if (typeof val === 'string') {
    const truncated = val.length > 42 ? `${val.slice(0, 39)}...` : val;
    return {
      text: truncated,
      className: OBJECT_ID_RE.test(val) ? 'bson-oid' : 'bson-str',
    };
  }
  if (typeof val === 'number') return { text: String(val), className: 'bson-num' };
  if (typeof val === 'boolean') return { text: String(val), className: 'bson-bool' };
  if (Array.isArray(val)) return { text: `[Array(${val.length})]`, className: 'compass-type-pill' };
  if (typeof val === 'object') {
    return {
      text: `{Object(${Object.keys(val).length})}`,
      className: 'compass-type-pill',
    };
  }
  return { text: formatPrimitiveValue(val), className: '' };
}

export function CompassTableView({
  records,
  activeDocId,
  deletingDocId,
  onEdit,
  onDelete,
}: Omit<CompassViewActionsProps, 'copiedKey' | 'onClone' | 'onCopy'>) {
  const columns = buildCompassTableColumns(records);

  return (
    <div className="compass-table-wrap">
      <table className="compass-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
            <th style={{ width: 120, textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {records.map((rec) => {
            const docId = extractDocId(rec.document);
            const isSelected = activeDocId === docId;
            const isDeleting = deletingDocId === docId;
            return (
              <tr key={docId} className={isSelected ? 'selected-row' : undefined}>
                {columns.map((col) => {
                  const cell = formatTableCell(rec.document[col]);
                  return (
                    <td
                      key={col}
                      className={`mono ${cell.className}`}
                      title={
                        rec.document[col] === undefined
                          ? ''
                          : formatPrimitiveValue(rec.document[col])
                      }
                    >
                      {cell.text}
                    </td>
                  );
                })}
                <td style={{ textAlign: 'right' }}>
                  <div
                    className="row"
                    style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'nowrap' }}
                  >
                    <button type="button" className="btn btn-sm" onClick={() => onEdit(rec)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={isDeleting}
                      onClick={() => onDelete(rec)}
                    >
                      {isDeleting ? '…' : 'Del'}
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
