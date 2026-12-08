import { ValidationError } from '../errors/domain-error.js';
import {
  assertNoPrototypeKeysDeep,
  assertSafeFieldPath,
  isDeepEqualValue,
  isPlainRecord,
  matchesParsedFilter,
  parseMongoFilter,
  type ParsedFilter,
} from './filter.js';

export const ALLOWED_UPDATE_OPERATORS = new Set([
  '$set',
  '$unset',
  '$inc',
  '$push',
  '$pull',
  '$addToSet',
  '$min',
  '$max',
  '$currentDate',
  '$setOnInsert',
]);

const PROTECTED_SYSTEM_FIELDS = new Set(['_id', 'createdAt', 'updatedAt']);

export interface ParsedMongoUpdate {
  $set?: Record<string, unknown> | undefined;
  $setOnInsert?: Record<string, unknown> | undefined;
  $unset?: string[] | undefined;
  $inc?: Record<string, number> | undefined;
  $push?: Record<string, unknown[]> | undefined;
  $addToSet?: Record<string, unknown[]> | undefined;
  $pull?: Record<string, unknown> | undefined;
  $min?: Record<string, number | string> | undefined;
  $max?: Record<string, number | string> | undefined;
  $currentDate?: string[] | undefined;
}

function assertMutablePath(rawPath: string, opName: string): string {
  const path = assertSafeFieldPath(rawPath, `${opName} target field`);
  const topSegment = path.split('.')[0]!;
  if (PROTECTED_SYSTEM_FIELDS.has(topSegment)) {
    throw new ValidationError(
      `Cannot mutate protected system field "${topSegment}" via "${opName}".`
    );
  }
  return path;
}

function registerPathConflictGuard(claimed: Set<string>, path: string): void {
  for (const existing of claimed) {
    if (existing === path || existing.startsWith(`${path}.`) || path.startsWith(`${existing}.`)) {
      throw new ValidationError(
        `Updating path "${path}" creates an operator conflict with "${existing}".`
      );
    }
  }
  claimed.add(path);
}

/**
 * Parses and strictly validates Mongo update operators (`$set`, `$unset`, `$inc`, `$push`,
 * `$pull`, `$addToSet`, `$min`, `$max`, `$currentDate`, `$setOnInsert`).
 */
export function parseMongoUpdate(rawUpdate: unknown): ParsedMongoUpdate {
  if (!isPlainRecord(rawUpdate)) {
    throw new ValidationError('Update specification must be a plain JSON object.');
  }
  const keys = Object.keys(rawUpdate);
  if (keys.length === 0) {
    throw new ValidationError('Update specification must include at least one "$" operator.');
  }

  const nonDollar = keys.filter((k) => !k.startsWith('$'));
  if (nonDollar.length > 0) {
    throw new ValidationError(
      `Update operators must start with "$" (unexpected plain field(s): ${nonDollar.join(', ')}).`
    );
  }

  const out: ParsedMongoUpdate = {};
  const claimedPaths = new Set<string>();

  for (const op of keys) {
    if (!ALLOWED_UPDATE_OPERATORS.has(op)) {
      throw new ValidationError(`Unsupported or disallowed update operator "${op}".`);
    }
    const operand = rawUpdate[op];
    if (!isPlainRecord(operand)) {
      throw new ValidationError(`Update operator "${op}" expects a plain field-mapping object.`);
    }

    const fieldKeys = Object.keys(operand);
    if (fieldKeys.length === 0) {
      continue;
    }

    for (const rawPath of fieldKeys) {
      const path = assertMutablePath(rawPath, op);
      registerPathConflictGuard(claimedPaths, path);
      const val = operand[rawPath];
      assertNoPrototypeKeysDeep(val);

      switch (op) {
        case '$set':
          out.$set ??= {};
          out.$set[path] = val;
          break;
        case '$setOnInsert':
          out.$setOnInsert ??= {};
          out.$setOnInsert[path] = val;
          break;
        case '$unset':
          out.$unset ??= [];
          out.$unset.push(path);
          break;
        case '$inc':
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new ValidationError(`"$inc" value for "${path}" must be a finite number.`);
          }
          out.$inc ??= {};
          out.$inc[path] = val;
          break;
        case '$min':
        case '$max': {
          if ((typeof val !== 'number' || !Number.isFinite(val)) && typeof val !== 'string') {
            throw new ValidationError(
              `"${op}" value for "${path}" must be a finite number or string.`
            );
          }
          if (op === '$min') {
            out.$min ??= {};
            out.$min[path] = val;
          } else {
            out.$max ??= {};
            out.$max[path] = val;
          }
          break;
        }
        case '$currentDate': {
          const validType =
            val === true ||
            (isPlainRecord(val) && val['$type'] === 'date' && Object.keys(val).length === 1);
          if (!validType) {
            throw new ValidationError(
              `"$currentDate" for "${path}" must be true or { "$type": "date" }.`
            );
          }
          out.$currentDate ??= [];
          out.$currentDate.push(path);
          break;
        }
        case '$push':
        case '$addToSet': {
          let items: unknown[];
          if (isPlainRecord(val) && Object.prototype.hasOwnProperty.call(val, '$each')) {
            if (!Array.isArray(val['$each'])) {
              throw new ValidationError(`"$each" inside "${op}" for "${path}" must be an array.`);
            }
            items = val['$each'] as unknown[];
          } else {
            items = [val];
          }
          if (op === '$push') {
            out.$push ??= {};
            out.$push[path] = items;
          } else {
            out.$addToSet ??= {};
            out.$addToSet[path] = items;
          }
          break;
        }
        case '$pull':
          out.$pull ??= {};
          out.$pull[path] = val;
          break;
      }
    }
  }

  if (
    !out.$set &&
    !out.$setOnInsert &&
    !out.$unset &&
    !out.$inc &&
    !out.$push &&
    !out.$addToSet &&
    !out.$pull &&
    !out.$min &&
    !out.$max &&
    !out.$currentDate
  ) {
    throw new ValidationError('Update specification contained no effective field operations.');
  }

  return out;
}

function getDotPath(obj: Record<string, unknown>, dotPath: string): unknown {
  let cur: unknown = obj;
  for (const seg of dotPath.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function setDotPath(obj: Record<string, unknown>, dotPath: string, value: unknown): void {
  const segs = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!;
    const existing = cur[seg];
    if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
      cur[seg] = {};
    }
    cur = cur[seg] as Record<string, unknown>;
  }
  cur[segs[segs.length - 1]!] = structuredClone(value);
}

function unsetDotPath(obj: Record<string, unknown>, dotPath: string): void {
  const segs = dotPath.split('.');
  let cur: unknown = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return;
    cur = (cur as Record<string, unknown>)[segs[i]!];
  }
  if (typeof cur === 'object' && cur !== null && !Array.isArray(cur)) {
    delete (cur as Record<string, unknown>)[segs[segs.length - 1]!];
  }
}

/**
 * Applies a validated `ParsedMongoUpdate` immutably onto user fields (`existingDoc` without system metadata)
 * and returns a candidate payload ready for `validateReplace`.
 */
export function applyMongoUpdate(
  existingDoc: Record<string, unknown>,
  update: ParsedMongoUpdate,
  options: { isInsert?: boolean | undefined; nowIso?: string | undefined } = {}
): Record<string, unknown> {
  const candidate: Record<string, unknown> = structuredClone(existingDoc);
  delete candidate['_id'];
  delete candidate['createdAt'];
  delete candidate['updatedAt'];

  if (options.isInsert && update.$setOnInsert) {
    for (const [path, val] of Object.entries(update.$setOnInsert)) {
      setDotPath(candidate, path, val);
    }
  }

  if (update.$set) {
    for (const [path, val] of Object.entries(update.$set)) {
      setDotPath(candidate, path, val);
    }
  }

  if (update.$unset) {
    for (const path of update.$unset) {
      unsetDotPath(candidate, path);
    }
  }

  if (update.$inc) {
    for (const [path, delta] of Object.entries(update.$inc)) {
      const current = getDotPath(candidate, path);
      if (current === undefined) {
        setDotPath(candidate, path, delta);
      } else if (typeof current === 'number' && Number.isFinite(current)) {
        setDotPath(candidate, path, current + delta);
      } else {
        throw new ValidationError(`Cannot apply "$inc" on non-numeric field "${path}".`);
      }
    }
  }

  if (update.$min) {
    for (const [path, bound] of Object.entries(update.$min)) {
      const current = getDotPath(candidate, path);
      const shouldSet =
        current === undefined ||
        (typeof current === 'number' && typeof bound === 'number' && bound < current) ||
        (typeof current === 'string' && typeof bound === 'string' && bound < current);
      if (shouldSet) {
        setDotPath(candidate, path, bound);
      }
    }
  }

  if (update.$max) {
    for (const [path, bound] of Object.entries(update.$max)) {
      const current = getDotPath(candidate, path);
      const shouldSet =
        current === undefined ||
        (typeof current === 'number' && typeof bound === 'number' && bound > current) ||
        (typeof current === 'string' && typeof bound === 'string' && bound > current);
      if (shouldSet) {
        setDotPath(candidate, path, bound);
      }
    }
  }

  if (update.$currentDate) {
    const nowIso = options.nowIso ?? new Date().toISOString();
    for (const path of update.$currentDate) {
      setDotPath(candidate, path, nowIso);
    }
  }

  if (update.$push) {
    for (const [path, items] of Object.entries(update.$push)) {
      const current = getDotPath(candidate, path);
      let arr: unknown[];
      if (current === undefined) {
        arr = [];
      } else if (Array.isArray(current)) {
        arr = [...(current as unknown[])];
      } else {
        throw new ValidationError(`Cannot apply "$push" on non-array field "${path}".`);
      }
      arr.push(...items.map((x) => structuredClone(x)));
      setDotPath(candidate, path, arr);
    }
  }

  if (update.$addToSet) {
    for (const [path, items] of Object.entries(update.$addToSet)) {
      const current = getDotPath(candidate, path);
      let arr: unknown[];
      if (current === undefined) {
        arr = [];
      } else if (Array.isArray(current)) {
        arr = [...(current as unknown[])];
      } else {
        throw new ValidationError(`Cannot apply "$addToSet" on non-array field "${path}".`);
      }
      for (const item of items) {
        if (!arr.some((existing) => isDeepEqualValue(existing, item))) {
          arr.push(structuredClone(item));
        }
      }
      setDotPath(candidate, path, arr);
    }
  }

  if (update.$pull) {
    for (const [path, cond] of Object.entries(update.$pull)) {
      const current = getDotPath(candidate, path);
      if (current === undefined) continue;
      if (!Array.isArray(current)) {
        throw new ValidationError(`Cannot apply "$pull" on non-array field "${path}".`);
      }
      if (isPlainRecord(cond)) {
        const subKeys = Object.keys(cond);
        const hasOp = subKeys.some((k) => k.startsWith('$'));
        if (hasOp) {
          const itemFilter = parseMongoFilter({ item: cond });
          setDotPath(
            candidate,
            path,
            current.filter((entry) => !matchesParsedFilter({ item: entry }, itemFilter))
          );
          continue;
        }
        const subFilter = parseMongoFilter(cond);
        setDotPath(
          candidate,
          path,
          current.filter(
            (entry) => !(isPlainRecord(entry) && matchesParsedFilter(entry, subFilter))
          )
        );
        continue;
      }
      setDotPath(
        candidate,
        path,
        current.filter((entry) => !isDeepEqualValue(entry, cond))
      );
    }
  }

  return candidate;
}

/**
 * Extracts safe top-level equality seed fields from a parsed filter to initialize `upsert: true` inserts.
 */
export function deriveUpsertSeedFields(parsed: ParsedFilter): Record<string, unknown> {
  const seed: Record<string, unknown> = {};
  for (const clause of parsed.clauses) {
    if (clause.kind === 'field' && clause.hasRawEq) {
      const top = clause.path.split('.')[0]!;
      if (!PROTECTED_SYSTEM_FIELDS.has(top) && clause.rawEqValue !== undefined) {
        setDotPath(seed, clause.path, clause.rawEqValue);
      }
    } else if (clause.kind === 'and') {
      for (const sub of clause.clauses) {
        const subSeed = deriveUpsertSeedFields(sub);
        for (const [k, v] of Object.entries(subSeed)) {
          seed[k] = v;
        }
      }
    }
  }
  return seed;
}
