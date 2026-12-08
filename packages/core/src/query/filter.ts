import { ValidationError } from '../errors/domain-error.js';

export const ALLOWED_LOGICAL_OPERATORS = new Set(['$and', '$or', '$nor']);
export const ALLOWED_FIELD_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$in',
  '$nin',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$exists',
  '$size',
  '$regex',
  '$options',
]);
export const MAX_FILTER_AST_DEPTH = 8;
export const MAX_REGEX_PATTERN_LENGTH = 256;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type FieldOperatorMap = {
  $eq?: unknown;
  $ne?: unknown;
  $in?: readonly unknown[] | undefined;
  $nin?: readonly unknown[] | undefined;
  $gt?: unknown;
  $gte?: unknown;
  $lt?: unknown;
  $lte?: unknown;
  $exists?: boolean | undefined;
  $size?: number | undefined;
  $regex?: RegExp | undefined;
};

export interface ParsedFieldPredicate {
  kind: 'field';
  path: string;
  operators: FieldOperatorMap;
  rawEqValue?: unknown;
  hasRawEq: boolean;
}

export interface ParsedLogicalPredicate {
  kind: 'and' | 'or' | 'nor';
  clauses: ParsedFilter[];
}

export type FilterClause = ParsedFieldPredicate | ParsedLogicalPredicate;

export interface ParsedFilter {
  clauses: FilterClause[];
}

export interface SortFieldSpec {
  field: string;
  direction: 1 | -1;
}

export function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val) && !(val instanceof RegExp);
}

export function assertSafeFieldPath(path: string, context = 'field path'): string {
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.endsWith('.') || trimmed.includes('..')) {
    throw new ValidationError(`Invalid ${context} "${path}".`);
  }
  if (trimmed.startsWith('$')) {
    throw new ValidationError(`Operator "${trimmed}" is not allowed as a ${context}.`);
  }
  for (const seg of trimmed.split('.')) {
    if (!seg || FORBIDDEN_KEYS.has(seg) || seg.startsWith('$')) {
      throw new ValidationError(`Unsafe segment "${seg}" in ${context} "${path}".`);
    }
  }
  return trimmed;
}

export function assertNoPrototypeKeysDeep(val: unknown, depth = 0): void {
  if (depth > 16 || val === null || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (const item of val) assertNoPrototypeKeysDeep(item, depth + 1);
    return;
  }
  const obj = val as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ValidationError(`Forbidden prototype key "${key}" is not allowed.`);
    }
    assertNoPrototypeKeysDeep(obj[key], depth + 1);
  }
}

/**
 * Validates and compiles `$regex` safely, blocking nested quantifiers, backreferences,
 * lookarounds, ambiguous quantified alternations, and chained unbounded wildcards (ReDoS).
 */
export function compileSafeRegex(pattern: string, optionsRaw?: unknown): RegExp {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new ValidationError('"$regex" pattern must be a non-empty string.');
  }
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new ValidationError(
      `"$regex" pattern length (${pattern.length}) exceeds maximum (${MAX_REGEX_PATTERN_LENGTH}).`
    );
  }

  let flags = '';
  if (optionsRaw !== undefined) {
    if (typeof optionsRaw !== 'string') {
      throw new ValidationError('"$options" must be a string.');
    }
    const seenFlags = new Set<string>();
    for (const ch of optionsRaw) {
      if (ch !== 'i' && ch !== 'm' && ch !== 's' && ch !== 'u') {
        throw new ValidationError(`Unsupported "$regex" option "${ch}". Allowed: i, m, s, u.`);
      }
      if (!seenFlags.has(ch)) {
        seenFlags.add(ch);
        flags += ch;
      }
    }
  }

  interface GroupFrame {
    hasQuantifier: boolean;
    hasAlternation: boolean;
    lastTokenQuantifiable: boolean;
  }
  const stack: GroupFrame[] = [
    { hasQuantifier: false, hasAlternation: false, lastTokenQuantifiable: false },
  ];
  let escaped = false;
  let inClass = false;
  let unboundedWildcardRuns = 0;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    const top = stack[stack.length - 1]!;

    if (escaped) {
      escaped = false;
      if (!inClass && ch >= '1' && ch <= '9') {
        throw new ValidationError('Backreferences in "$regex" are blocked for ReDoS safety.');
      }
      top.lastTokenQuantifiable = true;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (ch === ']') {
        inClass = false;
        top.lastTokenQuantifiable = true;
      }
      continue;
    }
    if (ch === '[') {
      inClass = true;
      top.lastTokenQuantifiable = false;
      continue;
    }
    if (ch === '(') {
      const next = pattern.slice(i + 1, i + 4);
      if (
        next.startsWith('?=') ||
        next.startsWith('?!') ||
        next.startsWith('?<=') ||
        next.startsWith('?<!')
      ) {
        throw new ValidationError(
          'Lookaround assertions in "$regex" are blocked for ReDoS safety.'
        );
      }
      stack.push({ hasQuantifier: false, hasAlternation: false, lastTokenQuantifiable: false });
      continue;
    }
    if (ch === ')') {
      if (stack.length <= 1) {
        throw new ValidationError('Unbalanced closing parenthesis in "$regex".');
      }
      const closed = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      parent.lastTokenQuantifiable = true;
      if (closed.hasQuantifier) {
        parent.hasQuantifier = true;
      }
      // Look ahead cleanly for quantifier on this group
      const nextCh = pattern[i + 1];
      const isQuantifiedGroup =
        nextCh === '*' || nextCh === '+' || nextCh === '?' || nextCh === '{';
      if (isQuantifiedGroup && (closed.hasQuantifier || closed.hasAlternation)) {
        throw new ValidationError(
          'Unsafe nested quantifier or alternation inside quantified group rejected to prevent ReDoS.'
        );
      }
      continue;
    }
    if (ch === '|') {
      top.hasAlternation = true;
      top.lastTokenQuantifiable = false;
      continue;
    }
    if (ch === '.' && (pattern[i + 1] === '*' || pattern[i + 1] === '+')) {
      unboundedWildcardRuns += 1;
      if (unboundedWildcardRuns >= 2) {
        throw new ValidationError(
          'Multiple unbounded wildcard loops (".*" / ".+") in "$regex" are blocked to prevent ReDoS.'
        );
      }
    }
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      // Skip non-greedy modifier '?' after *, +, ?, }
      if (
        ch === '?' &&
        !top.lastTokenQuantifiable &&
        i > 0 &&
        (pattern[i - 1] === '*' ||
          pattern[i - 1] === '+' ||
          pattern[i - 1] === '}' ||
          pattern[i - 1] === '?')
      ) {
        continue;
      }
      if (ch === '{') {
        const braceClose = pattern.indexOf('}', i + 1);
        if (braceClose > i && /^\d+(,\d*)?$/.test(pattern.slice(i + 1, braceClose))) {
          top.hasQuantifier = true;
          top.lastTokenQuantifiable = false;
          i = braceClose;
          continue;
        }
      } else {
        top.hasQuantifier = true;
        top.lastTokenQuantifiable = false;
      }
      continue;
    }
    top.lastTokenQuantifiable = ch !== '^' && ch !== '$';
  }

  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    throw new ValidationError(
      `Invalid "$regex" pattern: ${err instanceof Error ? err.message : 'syntax error'}.`
    );
  }
}

/**
 * Parses and validates a Mongo-style query filter AST cleanly against allowlisted operators & depth limits.
 */
export function parseMongoFilter(rawFilter: unknown, depth = 0): ParsedFilter {
  if (rawFilter === undefined) {
    return { clauses: [] };
  }
  if (!isPlainRecord(rawFilter)) {
    throw new ValidationError('Query filter must be a plain JSON object.');
  }
  if (depth > MAX_FILTER_AST_DEPTH) {
    throw new ValidationError(
      `Query filter nesting depth exceeds maximum (${MAX_FILTER_AST_DEPTH}).`
    );
  }

  const clauses: FilterClause[] = [];

  for (const key of Object.keys(rawFilter)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ValidationError(`Forbidden key "${key}" is not allowed in filter.`);
    }

    if (key.startsWith('$')) {
      if (!ALLOWED_LOGICAL_OPERATORS.has(key)) {
        throw new ValidationError(`Unsupported or disallowed query operator "${key}".`);
      }
      const rawClauses = rawFilter[key];
      if (!Array.isArray(rawClauses) || rawClauses.length === 0) {
        throw new ValidationError(`Logical operator "${key}" requires a non-empty array.`);
      }
      const kind = key.slice(1) as 'and' | 'or' | 'nor';
      clauses.push({
        kind,
        clauses: rawClauses.map((c) => parseMongoFilter(c, depth + 1)),
      });
      continue;
    }

    const fieldPath = assertSafeFieldPath(key, 'filter field');
    const rawVal = rawFilter[key];

    if (rawVal instanceof RegExp) {
      const compiled = compileSafeRegex(rawVal.source, rawVal.flags);
      clauses.push({
        kind: 'field',
        path: fieldPath,
        operators: { $regex: compiled },
        hasRawEq: false,
      });
      continue;
    }

    if (isPlainRecord(rawVal)) {
      const subKeys = Object.keys(rawVal);
      const hasDollar = subKeys.some((k) => k.startsWith('$'));
      const hasPlain = subKeys.some((k) => !k.startsWith('$'));

      if (hasDollar && hasPlain) {
        throw new ValidationError(
          `Field "${fieldPath}" cannot mix literal object fields and "$" operators.`
        );
      }

      if (hasDollar) {
        const opMap: FieldOperatorMap = {};
        let regexRaw: string | undefined;
        let hasRegex = false;
        let regexOpts: unknown;

        for (const opKey of subKeys) {
          if (FORBIDDEN_KEYS.has(opKey)) {
            throw new ValidationError(`Forbidden key "${opKey}" in field "${fieldPath}".`);
          }
          if (!ALLOWED_FIELD_OPERATORS.has(opKey)) {
            throw new ValidationError(
              `Unsupported or disallowed operator "${opKey}" on field "${fieldPath}".`
            );
          }
          const opVal = rawVal[opKey];
          assertNoPrototypeKeysDeep(opVal);

          switch (opKey) {
            case '$eq':
              opMap.$eq = opVal;
              break;
            case '$ne':
              opMap.$ne = opVal;
              break;
            case '$in':
              if (!Array.isArray(opVal)) {
                throw new ValidationError(`"$in" on field "${fieldPath}" requires an array.`);
              }
              opMap.$in = opVal;
              break;
            case '$nin':
              if (!Array.isArray(opVal)) {
                throw new ValidationError(`"$nin" on field "${fieldPath}" requires an array.`);
              }
              opMap.$nin = opVal;
              break;
            case '$gt':
              opMap.$gt = opVal;
              break;
            case '$gte':
              opMap.$gte = opVal;
              break;
            case '$lt':
              opMap.$lt = opVal;
              break;
            case '$lte':
              opMap.$lte = opVal;
              break;
            case '$exists':
              if (typeof opVal !== 'boolean') {
                throw new ValidationError(`"$exists" on field "${fieldPath}" requires a boolean.`);
              }
              opMap.$exists = opVal;
              break;
            case '$size':
              if (typeof opVal !== 'number' || !Number.isInteger(opVal) || opVal < 0) {
                throw new ValidationError(
                  `"$size" on field "${fieldPath}" requires a non-negative integer.`
                );
              }
              opMap.$size = opVal;
              break;
            case '$regex':
              hasRegex = true;
              if (opVal instanceof RegExp) {
                regexRaw = opVal.source;
                if (opVal.flags && regexOpts === undefined) regexOpts = opVal.flags;
              } else if (typeof opVal === 'string') {
                regexRaw = opVal;
              } else {
                throw new ValidationError(
                  `"$regex" on field "${fieldPath}" must be a string or RegExp.`
                );
              }
              break;
            case '$options':
              regexOpts = opVal;
              break;
          }
        }

        if (regexOpts !== undefined && !hasRegex) {
          throw new ValidationError(`"$options" on field "${fieldPath}" requires "$regex".`);
        }
        if (hasRegex) {
          opMap.$regex = compileSafeRegex(regexRaw ?? '', regexOpts);
        }

        clauses.push({
          kind: 'field',
          path: fieldPath,
          operators: opMap,
          hasRawEq: Object.prototype.hasOwnProperty.call(opMap, '$eq'),
          ...(Object.prototype.hasOwnProperty.call(opMap, '$eq') ? { rawEqValue: opMap.$eq } : {}),
        });
        continue;
      }
    }

    assertNoPrototypeKeysDeep(rawVal);
    clauses.push({
      kind: 'field',
      path: fieldPath,
      operators: { $eq: rawVal },
      hasRawEq: true,
      rawEqValue: rawVal,
    });
  }

  return { clauses };
}

export function isDeepEqualValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return a === b;
  }
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, idx) => isDeepEqualValue(v, b[idx]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA);
    const keysB = Object.keys(recB);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(
      (k) => Object.prototype.hasOwnProperty.call(recB, k) && isDeepEqualValue(recA[k], recB[k])
    );
  }
  return false;
}

function compareComparableValues(a: unknown, b: unknown): number | null {
  if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return a === b ? 0 : a ? 1 : -1;
  }
  return null;
}

/**
 * Extracts all candidate values along a Mongo dot-notation path (descending through arrays of objects),
 * plus whether at least one matching path segment existed (`exists`).
 */
export function resolveDotPathCandidates(
  root: Record<string, unknown>,
  dotPath: string
): { exists: boolean; values: unknown[] } {
  const segments = dotPath.split('.');
  let currentNodes: unknown[] = [root];
  let exists = false;

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx]!;
    const nextNodes: unknown[] = [];
    const isLast = sIdx === segments.length - 1;

    for (const node of currentNodes) {
      if (Array.isArray(node)) {
        for (const item of node) {
          if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
            const rec = item as Record<string, unknown>;
            if (Object.prototype.hasOwnProperty.call(rec, seg)) {
              if (isLast) exists = true;
              nextNodes.push(rec[seg]);
            }
          }
        }
      } else if (typeof node === 'object' && node !== null) {
        const rec = node as Record<string, unknown>;
        if (Object.prototype.hasOwnProperty.call(rec, seg)) {
          if (isLast) exists = true;
          nextNodes.push(rec[seg]);
        }
      }
    }
    currentNodes = nextNodes;
    if (currentNodes.length === 0) {
      break;
    }
  }

  return { exists, values: currentNodes };
}

function matchesScalarOrArrayElements(
  candidates: readonly unknown[],
  exists: boolean,
  predicate: (item: unknown) => boolean,
  matchNullWhenMissing = false
): boolean {
  if (!exists) {
    return matchNullWhenMissing ? predicate(undefined) : false;
  }
  for (const val of candidates) {
    if (predicate(val)) return true;
    if (Array.isArray(val)) {
      for (const elem of val) {
        if (predicate(elem)) return true;
      }
    }
  }
  return false;
}

function evaluateFieldPredicate(doc: Record<string, unknown>, pred: ParsedFieldPredicate): boolean {
  const { exists, values } = resolveDotPathCandidates(doc, pred.path);
  const ops = pred.operators;

  if (ops.$exists !== undefined && exists !== ops.$exists) {
    return false;
  }

  if (ops.$size !== undefined) {
    const okSize = values.some((v) => Array.isArray(v) && v.length === ops.$size);
    if (!okSize) return false;
  }

  if (Object.prototype.hasOwnProperty.call(ops, '$eq')) {
    const target = ops.$eq;
    const eqNull = target === null || target === undefined;
    const matched = matchesScalarOrArrayElements(
      values,
      exists,
      (v) => (eqNull ? v === null || v === undefined : isDeepEqualValue(v, target)),
      eqNull
    );
    if (!matched) return false;
  }

  if (Object.prototype.hasOwnProperty.call(ops, '$ne')) {
    const target = ops.$ne;
    const neNull = target === null || target === undefined;
    if (!exists) {
      if (neNull) return false;
    } else {
      for (const val of values) {
        if (neNull && (val === null || val === undefined)) return false;
        if (isDeepEqualValue(val, target)) return false;
        if (Array.isArray(val)) {
          for (const elem of val) {
            if (isDeepEqualValue(elem, target)) return false;
          }
        }
      }
    }
  }

  if (ops.$in !== undefined) {
    const list = ops.$in;
    const hasNull = list.some((x) => x === null || x === undefined);
    const matched = matchesScalarOrArrayElements(
      values,
      exists,
      (v) =>
        list.some((item) =>
          v === undefined || v === null ? item === null : isDeepEqualValue(v, item)
        ),
      hasNull
    );
    if (!matched) return false;
  }

  if (ops.$nin !== undefined) {
    const list = ops.$nin;
    const hasNull = list.some((x) => x === null || x === undefined);
    if (!exists) {
      if (hasNull) return false;
    } else {
      for (const val of values) {
        if (list.some((item) => (val === null ? item === null : isDeepEqualValue(val, item)))) {
          return false;
        }
        if (Array.isArray(val)) {
          for (const elem of val) {
            if (list.some((item) => isDeepEqualValue(elem, item))) return false;
          }
        }
      }
    }
  }

  const checkComparison = (bound: unknown, cmpFn: (c: number) => boolean): boolean =>
    matchesScalarOrArrayElements(values, exists, (v) => {
      const cmp = compareComparableValues(v, bound);
      return cmp !== null && cmpFn(cmp);
    });

  if (Object.prototype.hasOwnProperty.call(ops, '$gt') && !checkComparison(ops.$gt, (c) => c > 0)) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(ops, '$gte') &&
    !checkComparison(ops.$gte, (c) => c >= 0)
  ) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(ops, '$lt') && !checkComparison(ops.$lt, (c) => c < 0)) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(ops, '$lte') &&
    !checkComparison(ops.$lte, (c) => c <= 0)
  ) {
    return false;
  }

  if (ops.$regex !== undefined) {
    const rx = ops.$regex;
    const matched = matchesScalarOrArrayElements(
      values,
      exists,
      (v) => typeof v === 'string' && rx.test(v)
    );
    if (!matched) return false;
  }

  return true;
}

/**
 * Evaluates a pre-parsed Mongo filter AST against a document.
 */
export function matchesParsedFilter(doc: Record<string, unknown>, parsed: ParsedFilter): boolean {
  for (const clause of parsed.clauses) {
    if (clause.kind === 'field') {
      if (!evaluateFieldPredicate(doc, clause)) return false;
    } else if (clause.kind === 'and') {
      if (!clause.clauses.every((sub) => matchesParsedFilter(doc, sub))) return false;
    } else if (clause.kind === 'or') {
      if (!clause.clauses.some((sub) => matchesParsedFilter(doc, sub))) return false;
    } else if (clause.kind === 'nor') {
      if (clause.clauses.some((sub) => matchesParsedFilter(doc, sub))) return false;
    }
  }
  return true;
}

/**
 * Parses `{ field: 1 | -1 | 'asc' | 'desc' }` or `' -createdAt title '` into normalized sort specs.
 */
export function parseSortSpec(rawSort: unknown): SortFieldSpec[] {
  if (rawSort === undefined) return [];
  const specs: SortFieldSpec[] = [];

  if (typeof rawSort === 'string') {
    for (const token of rawSort
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean)) {
      const desc = token.startsWith('-');
      const rawField = token.startsWith('-') || token.startsWith('+') ? token.slice(1) : token;
      const field = assertSafeFieldPath(rawField, 'sort field');
      specs.push({ field, direction: desc ? -1 : 1 });
    }
    return specs;
  }

  if (isPlainRecord(rawSort)) {
    for (const key of Object.keys(rawSort)) {
      const field = assertSafeFieldPath(key, 'sort field');
      const val = rawSort[key];
      if (val === 1 || val === 'asc' || val === 'ascending') {
        specs.push({ field, direction: 1 });
      } else if (val === -1 || val === 'desc' || val === 'descending') {
        specs.push({ field, direction: -1 });
      } else {
        throw new ValidationError(`Sort direction for "${field}" must be 1, -1, 'asc', or 'desc'.`);
      }
    }
    return specs;
  }

  throw new ValidationError('Sort specification must be a string or plain object.');
}

function bsonSortRank(val: unknown): number {
  if (val === undefined || val === null) return 0;
  if (typeof val === 'number') return 1;
  if (typeof val === 'string') return 2;
  if (typeof val === 'boolean') return 4;
  if (Array.isArray(val)) return 3;
  return 5;
}

export function compareSortValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  const rankA = bsonSortRank(a);
  const rankB = bsonSortRank(b);
  if (rankA !== rankB) return rankA - rankB;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a ? 1 : -1;
  return 0;
}

export function sortDocumentArray<T extends { document: Record<string, unknown> }>(
  records: readonly T[],
  sortSpecs: readonly SortFieldSpec[]
): T[] {
  if (sortSpecs.length === 0) return [...records];
  return [...records].sort((a, b) => {
    for (const spec of sortSpecs) {
      const resA = resolveDotPathCandidates(a.document, spec.field);
      const resB = resolveDotPathCandidates(b.document, spec.field);
      const valA = resA.values[0];
      const valB = resB.values[0];
      const cmp = compareSortValues(valA, valB);
      if (cmp !== 0) return cmp * spec.direction;
    }
    const idA = typeof a.document['_id'] === 'string' ? a.document['_id'] : '';
    const idB = typeof b.document['_id'] === 'string' ? b.document['_id'] : '';
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
}
