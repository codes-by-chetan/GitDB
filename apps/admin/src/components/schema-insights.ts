export interface AdminCollectionSummary {
  name: string;
  hasSchema: boolean;
  schema: Record<string, unknown> | null;
}

export interface SchemaIndexSummary {
  name: string;
  fields: string[];
  unique: boolean;
  sparse: boolean;
  caseInsensitive: boolean;
  source: 'field' | 'compound';
}

export interface SchemaRelationEdge {
  sourceCollection: string;
  fieldPath: string;
  targetDatabase?: string;
  targetCollection: string;
  onDelete: string;
  required: boolean;
  isArray: boolean;
}

export interface SchemaRelationsGraph {
  outgoing: SchemaRelationEdge[];
  incoming: SchemaRelationEdge[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectFieldDefinitions(
  fieldsObj: Record<string, unknown>,
  prefix: string,
  indexes: SchemaIndexSummary[],
  outgoing: SchemaRelationEdge[],
  collectionName: string
): void {
  for (const [key, rawDef] of Object.entries(fieldsObj)) {
    if (!isRecord(rawDef)) continue;
    const fieldPath = prefix ? `${prefix}.${key}` : key;

    if (rawDef['unique'] === true || rawDef['index'] === true) {
      indexes.push({
        name: `idx_${fieldPath.replace(/\./g, '_')}`,
        fields: [fieldPath],
        unique: rawDef['unique'] === true,
        sparse: rawDef['sparse'] === true,
        caseInsensitive: rawDef['caseInsensitive'] === true,
        source: 'field',
      });
    }

    const rawRef = rawDef['ref'];
    let targetCollection: string | undefined;
    let targetDatabase: string | undefined;
    if (typeof rawRef === 'string' && rawRef.trim()) {
      targetCollection = rawRef.trim();
    } else if (isRecord(rawRef) && typeof rawRef['collection'] === 'string') {
      targetCollection = rawRef['collection'].trim();
      if (typeof rawRef['database'] === 'string' && rawRef['database'].trim()) {
        targetDatabase = rawRef['database'].trim();
      }
    }

    if (targetCollection) {
      outgoing.push({
        sourceCollection: collectionName,
        fieldPath,
        ...(targetDatabase ? { targetDatabase } : {}),
        targetCollection,
        onDelete: typeof rawDef['onDelete'] === 'string' ? rawDef['onDelete'] : 'restrict',
        required: rawDef['required'] === true,
        isArray: rawDef['type'] === 'array',
      });
    }

    if (isRecord(rawDef['fields'])) {
      collectFieldDefinitions(rawDef['fields'], fieldPath, indexes, outgoing, collectionName);
    }
    if (isRecord(rawDef['items']) && isRecord(rawDef['items']['fields'])) {
      collectFieldDefinitions(
        rawDef['items']['fields'],
        fieldPath,
        indexes,
        outgoing,
        collectionName
      );
    }
  }
}

/**
 * Extracts declared single-field and compound unique/secondary indexes from serialized Schema v2 JSON.
 */
export function extractSchemaIndexes(schema: Record<string, unknown> | null): SchemaIndexSummary[] {
  if (!schema) return [];
  const indexes: SchemaIndexSummary[] = [];
  const dummyOutgoing: SchemaRelationEdge[] = [];

  if (isRecord(schema['fields'])) {
    collectFieldDefinitions(schema['fields'], '', indexes, dummyOutgoing, '');
  }

  if (Array.isArray(schema['indexes'])) {
    for (const rawIdx of schema['indexes']) {
      if (!isRecord(rawIdx) || !isRecord(rawIdx['fields'])) continue;
      const fields = Object.keys(rawIdx['fields']);
      if (fields.length === 0) continue;
      indexes.push({
        name:
          typeof rawIdx['name'] === 'string' && rawIdx['name'].trim()
            ? rawIdx['name'].trim()
            : `idx_${fields.join('_')}`,
        fields,
        unique: rawIdx['unique'] === true,
        sparse: rawIdx['sparse'] === true,
        caseInsensitive: rawIdx['caseInsensitive'] === true,
        source: 'compound',
      });
    }
  }

  return indexes;
}

/**
 * Computes bidirectional (`outgoing` & `incoming`) relation edges for `selectedCollection` across
 * all collections loaded in the active database.
 */
export function extractSchemaRelations(
  selectedCollection: string,
  collections: readonly AdminCollectionSummary[],
  activeDatabase?: string
): SchemaRelationsGraph {
  const outgoing: SchemaRelationEdge[] = [];
  const incoming: SchemaRelationEdge[] = [];

  for (const col of collections) {
    if (!col.schema || !isRecord(col.schema['fields'])) continue;
    const colIndexes: SchemaIndexSummary[] = [];
    const colOutgoing: SchemaRelationEdge[] = [];
    collectFieldDefinitions(col.schema['fields'], '', colIndexes, colOutgoing, col.name);

    if (col.name === selectedCollection) {
      outgoing.push(...colOutgoing);
    }
    for (const edge of colOutgoing) {
      if (
        edge.targetCollection === selectedCollection &&
        (!edge.targetDatabase || !activeDatabase || edge.targetDatabase === activeDatabase)
      ) {
        incoming.push(edge);
      }
    }
  }

  return { outgoing, incoming };
}
