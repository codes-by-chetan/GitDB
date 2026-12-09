import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ConflictError,
  DB_ACTIONS,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  type CustomRoleRecord,
  type DbAction,
  type DbPrivilege,
  type DbRoleAssignment,
  type DbUserRecord,
  type RepoAuthFile,
} from '@gitdb/core';
import { DEFAULT_DATABASE_NAME, validateCollectionName, validateDatabaseName } from '@gitdb/schema';
import type { ApiKeyScope } from './api-keys.js';
import { hashPassword, verifyPassword } from './crypto.js';

export const DATA_API_USER_TOKEN_PREFIX = 'gitdb_usr.';
const USERNAME_REGEX = /^[a-zA-Z0-9._@-]{1,64}$/;
const ROLE_NAME_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;
const DEFAULT_TOKEN_TTL_SECONDS = 3600;
const MIN_TOKEN_TTL_SECONDS = 60;
const MAX_TOKEN_TTL_SECONDS = 86_400;

export const BUILTIN_ROLE_DEFINITIONS: ReadonlyArray<{
  role: string;
  scope: 'database' | 'cluster';
  description: string;
  actions: readonly DbAction[];
}> = [
  {
    role: 'read',
    scope: 'database',
    description: 'Read documents and list collections in the target database.',
    actions: ['find', 'listCollections'],
  },
  {
    role: 'readWrite',
    scope: 'database',
    description: 'Read, insert, update, and remove documents in the target database.',
    actions: ['find', 'listCollections', 'insert', 'update', 'remove'],
  },
  {
    role: 'dbAdmin',
    scope: 'database',
    description: 'Manage collections, schemas, and indexes in the target database.',
    actions: [
      'listCollections',
      'createCollection',
      'dropCollection',
      'createIndex',
      'modifySchema',
    ],
  },
  {
    role: 'userAdmin',
    scope: 'database',
    description: 'Create database users and manage role assignments in the target database.',
    actions: ['createUser', 'grantRole'],
  },
  {
    role: 'dbOwner',
    scope: 'database',
    description: 'Full database owner combining readWrite, dbAdmin, and userAdmin privileges.',
    actions: [...DB_ACTIONS],
  },
  {
    role: 'readAnyDatabase',
    scope: 'cluster',
    description: 'Read documents and list collections across all databases.',
    actions: ['find', 'listCollections'],
  },
  {
    role: 'readWriteAnyDatabase',
    scope: 'cluster',
    description: 'Read and mutate documents across all databases.',
    actions: ['find', 'listCollections', 'insert', 'update', 'remove'],
  },
  {
    role: 'dbAdminAnyDatabase',
    scope: 'cluster',
    description: 'Manage collections, schemas, and indexes across all databases.',
    actions: [
      'listCollections',
      'createCollection',
      'dropCollection',
      'createIndex',
      'modifySchema',
    ],
  },
  {
    role: 'userAdminAnyDatabase',
    scope: 'cluster',
    description: 'Manage database users and roles across all databases.',
    actions: ['createUser', 'grantRole'],
  },
  {
    role: 'clusterAdmin',
    scope: 'cluster',
    description: 'Full administrative access across all databases, collections, schemas, and RBAC.',
    actions: [...DB_ACTIONS],
  },
];

export const BUILTIN_ROLE_NAMES = new Set(BUILTIN_ROLE_DEFINITIONS.map((r) => r.role));
const VALID_ACTION_SET = new Set<string>(DB_ACTIONS);

export const API_SCOPE_TO_DB_ACTIONS: Record<ApiKeyScope, readonly DbAction[]> = {
  'collections:read': ['listCollections'],
  'schemas:write': ['modifySchema', 'createIndex', 'createCollection'],
  'documents:read': ['find'],
  'documents:write': ['insert', 'update'],
  'documents:delete': ['remove'],
};

export interface DbUserPublicView {
  id: string;
  username: string;
  authDatabase: string;
  roles: DbRoleAssignment[];
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DbTokenPayload {
  v: 1;
  tokenType: 'db-user';
  uid: string;
  username: string;
  authDatabase: string;
  iat: number;
  exp: number;
}

export interface IssuedDbUserToken {
  tokenType: 'Bearer';
  accessToken: string;
  expiresIn: number;
  expiresAt: string;
  user: DbUserPublicView;
}

export interface CreateDbUserInput {
  username: string;
  password: string;
  authDatabase?: string | undefined;
  roles: DbRoleAssignment[];
  disabled?: boolean | undefined;
}

export interface UpdateDbUserInput {
  password?: string | undefined;
  roles?: DbRoleAssignment[] | undefined;
  disabled?: boolean | undefined;
}

export interface UpsertCustomRoleInput {
  role: string;
  db: string;
  privileges: DbPrivilege[];
  inheritedRoles?: DbRoleAssignment[] | undefined;
}

function toPublicUserView(record: DbUserRecord): DbUserPublicView {
  return {
    id: record.id,
    username: record.username,
    authDatabase: record.authDatabase,
    roles: record.roles.map((r) => ({ role: r.role, db: r.db })),
    disabled: Boolean(record.disabled),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function validateUsername(raw: unknown): string {
  if (typeof raw !== 'string' || !USERNAME_REGEX.test(raw.trim())) {
    throw new ValidationError(
      'Username must be 1-64 characters matching /^[a-zA-Z0-9._@-]{1,64}$/.'
    );
  }
  return raw.trim();
}

function validateRoleName(raw: unknown): string {
  if (typeof raw !== 'string' || !ROLE_NAME_REGEX.test(raw.trim())) {
    throw new ValidationError(
      'Role name must be 1-64 characters matching /^[a-zA-Z0-9._-]{1,64}$/.'
    );
  }
  return raw.trim();
}

function validateRoleDb(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ValidationError('Role database scope must be a non-empty string.');
  }
  const trimmed = raw.trim();
  if (trimmed === 'admin' || trimmed === '*') {
    return trimmed;
  }
  return validateDatabaseName(trimmed);
}

function roleKey(db: string, role: string): string {
  return `${db}:${role}`;
}

function userLookupKey(authDatabase: string, username: string): string {
  return `${authDatabase}:${username}`;
}

function resolveBuiltinPrivileges(roleName: string, assignedDb: string): DbPrivilege[] | null {
  const def = BUILTIN_ROLE_DEFINITIONS.find((d) => d.role === roleName);
  if (!def) return null;
  const resourceDb = def.scope === 'cluster' ? '*' : assignedDb;
  return [
    {
      resource: { db: resourceDb, collection: '*' },
      actions: [...def.actions],
    },
  ];
}

function normalizePrivileges(rawPrivileges: DbPrivilege[]): DbPrivilege[] {
  if (!Array.isArray(rawPrivileges)) {
    throw new ValidationError('Custom role privileges must be an array.');
  }
  return rawPrivileges.map((priv, idx) => {
    if (!priv || typeof priv !== 'object' || typeof priv.resource !== 'object' || !priv.resource) {
      throw new ValidationError(`privileges[${idx}].resource is required.`);
    }
    const resDb = validateRoleDb(priv.resource.db);
    let resCol: string | undefined;
    if (priv.resource.collection !== undefined && priv.resource.collection !== '') {
      resCol =
        priv.resource.collection === '*' ? '*' : validateCollectionName(priv.resource.collection);
    }
    if (!Array.isArray(priv.actions) || priv.actions.length === 0) {
      throw new ValidationError(`privileges[${idx}].actions must be a non-empty array.`);
    }
    const actions: DbAction[] = [];
    for (const act of priv.actions) {
      if (typeof act !== 'string' || !VALID_ACTION_SET.has(act)) {
        throw new ValidationError(`Unsupported DbAction "${String(act)}" in privilege.`);
      }
      if (!actions.includes(act)) {
        actions.push(act);
      }
    }
    return {
      resource: {
        db: resDb,
        ...(resCol !== undefined ? { collection: resCol } : {}),
      },
      actions,
    };
  });
}

function normalizeAssignments(raw: DbRoleAssignment[], fieldName: string): DbRoleAssignment[] {
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${fieldName} must be an array.`);
  }
  const deduped: DbRoleAssignment[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      throw new ValidationError(`Invalid role assignment in ${fieldName}.`);
    }
    const role = validateRoleName(item.role);
    const db = validateRoleDb(item.db);
    const key = roleKey(db, role);
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push({ role, db });
    }
  }
  return deduped;
}

/**
 * MongoDB-inspired Database Users & Role-Based Access Control engine.
 */
export class RbacEngine {
  private usersById = new Map<string, DbUserRecord>();
  private usersByName = new Map<string, DbUserRecord>();
  private customRoles = new Map<string, CustomRoleRecord>();
  private tokenSecret: Buffer;

  constructor(initialSecret?: string) {
    this.tokenSecret = initialSecret ? Buffer.from(initialSecret, 'utf8') : randomBytes(32);
  }

  public setSigningSecret(secret: string): void {
    this.tokenSecret = Buffer.from(secret, 'utf8');
  }

  public hydrate(authFile: RepoAuthFile | null | undefined): void {
    this.usersById.clear();
    this.usersByName.clear();
    this.customRoles.clear();
    if (!authFile) return;

    for (const roleRec of authFile.customRoles ?? []) {
      this.customRoles.set(roleKey(roleRec.db, roleRec.role), {
        ...roleRec,
        privileges: roleRec.privileges.map((p) => ({
          resource: { ...p.resource },
          actions: [...p.actions],
        })),
        inheritedRoles: roleRec.inheritedRoles.map((r) => ({ ...r })),
      });
    }

    for (const userRec of authFile.dbUsers ?? []) {
      const clone: DbUserRecord = {
        ...userRec,
        roles: userRec.roles.map((r) => ({ ...r })),
      };
      this.usersById.set(clone.id, clone);
      this.usersByName.set(userLookupKey(clone.authDatabase, clone.username), clone);
    }
  }

  public exportUsers(): DbUserRecord[] {
    return [...this.usersById.values()].map((u) => ({
      ...u,
      roles: u.roles.map((r) => ({ ...r })),
    }));
  }

  public exportCustomRoles(): CustomRoleRecord[] {
    return [...this.customRoles.values()].map((r) => ({
      ...r,
      privileges: r.privileges.map((p) => ({
        resource: { ...p.resource },
        actions: [...p.actions],
      })),
      inheritedRoles: r.inheritedRoles.map((inh) => ({ ...inh })),
    }));
  }

  public listUsersPublic(authDatabase?: string): DbUserPublicView[] {
    const validDb = authDatabase ? validateRoleDb(authDatabase) : undefined;
    return [...this.usersById.values()]
      .filter((u) => (validDb ? u.authDatabase === validDb : true))
      .map(toPublicUserView);
  }

  public listRoles(): {
    builtInRoles: typeof BUILTIN_ROLE_DEFINITIONS;
    customRoles: CustomRoleRecord[];
    availableActions: readonly DbAction[];
  } {
    return {
      builtInRoles: BUILTIN_ROLE_DEFINITIONS,
      customRoles: this.exportCustomRoles(),
      availableActions: DB_ACTIONS,
    };
  }

  private assertRoleExists(assignment: DbRoleAssignment): void {
    if (BUILTIN_ROLE_NAMES.has(assignment.role)) {
      return;
    }
    if (this.customRoles.has(roleKey(assignment.db, assignment.role))) {
      return;
    }
    throw new ValidationError(
      `Role "${assignment.role}" does not exist on database "${assignment.db}".`
    );
  }

  private assertNoInheritanceCycle(candidate: CustomRoleRecord): void {
    const simulated = new Map(this.customRoles);
    const targetKey = roleKey(candidate.db, candidate.role);
    simulated.set(targetKey, candidate);

    const visited = new Set<string>();
    const dfs = (current: DbRoleAssignment): void => {
      const k = roleKey(current.db, current.role);
      if (k === targetKey) {
        throw new ValidationError(
          `Role inheritance cycle detected involving "${candidate.db}.${candidate.role}".`
        );
      }
      if (visited.has(k) || BUILTIN_ROLE_NAMES.has(current.role)) {
        return;
      }
      visited.add(k);
      const next = simulated.get(k);
      if (!next) return;
      for (const inh of next.inheritedRoles) {
        dfs(inh);
      }
    };

    for (const inh of candidate.inheritedRoles) {
      dfs(inh);
    }
  }

  public upsertCustomRole(
    input: UpsertCustomRoleInput,
    mode: 'create' | 'upsert' = 'upsert'
  ): CustomRoleRecord {
    const role = validateRoleName(input.role);
    const db = validateRoleDb(input.db);
    if (BUILTIN_ROLE_NAMES.has(role)) {
      throw new ValidationError(`Cannot override built-in role "${role}".`);
    }
    const key = roleKey(db, role);
    const existing = this.customRoles.get(key);
    if (mode === 'create' && existing) {
      throw new ConflictError(`Custom role "${db}.${role}" already exists.`);
    }

    const privileges = normalizePrivileges(input.privileges);
    const inheritedRoles = normalizeAssignments(input.inheritedRoles ?? [], 'inheritedRoles');
    const nowIso = new Date().toISOString();
    const record: CustomRoleRecord = {
      role,
      db,
      privileges,
      inheritedRoles,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    this.assertNoInheritanceCycle(record);

    for (const inh of inheritedRoles) {
      if (roleKey(inh.db, inh.role) !== key) {
        this.assertRoleExists(inh);
      }
    }

    this.customRoles.set(key, record);
    return {
      ...record,
      privileges: record.privileges.map((p) => ({
        resource: { ...p.resource },
        actions: [...p.actions],
      })),
      inheritedRoles: record.inheritedRoles.map((inh) => ({ ...inh })),
    };
  }

  public deleteCustomRole(dbRaw: string, roleRaw: string): CustomRoleRecord {
    const db = validateRoleDb(dbRaw);
    const role = validateRoleName(roleRaw);
    if (BUILTIN_ROLE_NAMES.has(role)) {
      throw new ValidationError(`Cannot delete built-in role "${role}".`);
    }
    const key = roleKey(db, role);
    const existing = this.customRoles.get(key);
    if (!existing) {
      throw new NotFoundError(`Custom role "${db}.${role}" was not found.`);
    }
    this.customRoles.delete(key);
    return existing;
  }

  public async createUser(input: CreateDbUserInput): Promise<DbUserPublicView> {
    const username = validateUsername(input.username);
    const authDatabase = validateRoleDb(input.authDatabase ?? DEFAULT_DATABASE_NAME);
    if (typeof input.password !== 'string' || input.password.length < 8) {
      throw new ValidationError('Database user password must be at least 8 characters.');
    }
    const roles = normalizeAssignments(input.roles, 'roles');
    if (roles.length === 0) {
      throw new ValidationError('Database user must be granted at least one role.');
    }
    for (const assignment of roles) {
      this.assertRoleExists(assignment);
    }

    const lookup = userLookupKey(authDatabase, username);
    if (this.usersByName.has(lookup)) {
      throw new ConflictError(
        `Database user "${username}" already exists in authDatabase "${authDatabase}".`
      );
    }

    const nowIso = new Date().toISOString();
    const record: DbUserRecord = {
      id: `dbu_${randomBytes(8).toString('hex')}`,
      username,
      authDatabase,
      passwordHash: await hashPassword(input.password),
      roles,
      disabled: Boolean(input.disabled),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.usersById.set(record.id, record);
    this.usersByName.set(lookup, record);
    return toPublicUserView(record);
  }

  public async updateUser(idOrName: string, input: UpdateDbUserInput): Promise<DbUserPublicView> {
    const record = this.findUserRecordByIdOrName(idOrName);
    if (!record) {
      throw new NotFoundError(`Database user "${idOrName}" was not found.`);
    }

    if (input.roles !== undefined) {
      const roles = normalizeAssignments(input.roles, 'roles');
      if (roles.length === 0) {
        throw new ValidationError('Database user must keep at least one role.');
      }
      for (const assignment of roles) {
        this.assertRoleExists(assignment);
      }
      record.roles = roles;
    }

    if (input.password !== undefined) {
      if (typeof input.password !== 'string' || input.password.length < 8) {
        throw new ValidationError('Database user password must be at least 8 characters.');
      }
      record.passwordHash = await hashPassword(input.password);
    }

    if (input.disabled !== undefined) {
      record.disabled = Boolean(input.disabled);
    }

    record.updatedAt = new Date().toISOString();
    return toPublicUserView(record);
  }

  public deleteUser(idOrName: string): DbUserPublicView {
    const record = this.findUserRecordByIdOrName(idOrName);
    if (!record) {
      throw new NotFoundError(`Database user "${idOrName}" was not found.`);
    }
    this.usersById.delete(record.id);
    this.usersByName.delete(userLookupKey(record.authDatabase, record.username));
    return toPublicUserView(record);
  }

  private findUserRecordByIdOrName(idOrName: string): DbUserRecord | undefined {
    const byId = this.usersById.get(idOrName);
    if (byId) return byId;
    if (idOrName.includes(':')) {
      return this.usersByName.get(idOrName);
    }
    return this.usersByName.get(userLookupKey(DEFAULT_DATABASE_NAME, idOrName));
  }

  public async authenticatePassword(
    username: string,
    password: string,
    authDatabase = DEFAULT_DATABASE_NAME
  ): Promise<DbUserPublicView> {
    const cleanUser = username.trim();
    const cleanDb = authDatabase.trim() || DEFAULT_DATABASE_NAME;
    const record = this.usersByName.get(userLookupKey(cleanDb, cleanUser));
    if (!record || record.disabled) {
      throw new UnauthorizedError('Invalid database credentials.');
    }
    const valid = await verifyPassword(password, record.passwordHash);
    if (!valid) {
      throw new UnauthorizedError('Invalid database credentials.');
    }
    return toPublicUserView(record);
  }

  public issueUserToken(
    user: DbUserPublicView,
    expiresInSeconds = DEFAULT_TOKEN_TTL_SECONDS
  ): IssuedDbUserToken {
    const clampedTtl = Math.max(
      MIN_TOKEN_TTL_SECONDS,
      Math.min(Math.floor(expiresInSeconds), MAX_TOKEN_TTL_SECONDS)
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const payload: DbTokenPayload = {
      v: 1,
      tokenType: 'db-user',
      uid: user.id,
      username: user.username,
      authDatabase: user.authDatabase,
      iat: nowSec,
      exp: nowSec + clampedTtl,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.tokenSecret).update(encoded).digest('base64url');
    return {
      tokenType: 'Bearer',
      accessToken: `${DATA_API_USER_TOKEN_PREFIX}${encoded}.${sig}`,
      expiresIn: clampedTtl,
      expiresAt: new Date((nowSec + clampedTtl) * 1000).toISOString(),
      user,
    };
  }

  public verifyUserToken(rawToken: string): DbUserPublicView {
    if (!rawToken.startsWith(DATA_API_USER_TOKEN_PREFIX)) {
      throw new UnauthorizedError('Malformed database access token.');
    }
    const tokenBody = rawToken.slice(DATA_API_USER_TOKEN_PREFIX.length);
    const dot = tokenBody.indexOf('.');
    if (dot <= 0) {
      throw new UnauthorizedError('Malformed database access token.');
    }
    const encoded = tokenBody.slice(0, dot);
    const providedSig = tokenBody.slice(dot + 1);
    const expectedSig = createHmac('sha256', this.tokenSecret).update(encoded).digest('base64url');
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      providedBuf.byteLength !== expectedBuf.byteLength ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new UnauthorizedError('Invalid or expired database access token.');
    }

    let claims: DbTokenPayload;
    try {
      claims = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as DbTokenPayload;
    } catch {
      throw new UnauthorizedError('Corrupted database access token.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      claims.v !== 1 ||
      claims.tokenType !== 'db-user' ||
      typeof claims.uid !== 'string' ||
      typeof claims.exp !== 'number' ||
      claims.exp <= nowSec
    ) {
      throw new UnauthorizedError('Invalid or expired database access token.');
    }

    const liveUser = this.usersById.get(claims.uid);
    if (!liveUser || liveUser.disabled) {
      throw new UnauthorizedError('Database user account has been revoked or disabled.');
    }
    return toPublicUserView(liveUser);
  }

  private resolveEffectivePrivileges(roles: readonly DbRoleAssignment[]): DbPrivilege[] {
    const visited = new Set<string>();
    const privileges: DbPrivilege[] = [];

    const visit = (assignment: DbRoleAssignment): void => {
      const k = roleKey(assignment.db, assignment.role);
      if (visited.has(k)) return;
      visited.add(k);

      const builtin = resolveBuiltinPrivileges(assignment.role, assignment.db);
      if (builtin) {
        privileges.push(...builtin);
        return;
      }

      const custom = this.customRoles.get(k);
      if (!custom) return;
      privileges.push(...custom.privileges);
      for (const inh of custom.inheritedRoles) {
        visit(inh);
      }
    };

    for (const assignment of roles) {
      visit(assignment);
    }
    return privileges;
  }

  public isAuthorized(
    user: DbUserPublicView,
    target: { db: string; collection?: string | undefined; action: DbAction }
  ): boolean {
    if (user.disabled) return false;
    const privileges = this.resolveEffectivePrivileges(user.roles);
    for (const priv of privileges) {
      if (!priv.actions.includes(target.action)) continue;
      if (priv.resource.db !== '*' && priv.resource.db !== target.db) continue;

      const colScope = priv.resource.collection ?? '*';
      if (target.collection !== undefined) {
        if (colScope !== '*' && colScope !== target.collection) continue;
      } else if (colScope !== '*' && target.action !== 'listCollections') {
        continue;
      }
      return true;
    }
    return false;
  }

  public getAllowedDatabases(user: DbUserPublicView, action: DbAction): string[] | null {
    if (user.disabled) return [];
    const privileges = this.resolveEffectivePrivileges(user.roles);
    const dbs = new Set<string>();
    for (const priv of privileges) {
      if (!priv.actions.includes(action)) continue;
      if (priv.resource.db === '*') {
        return null;
      }
      dbs.add(priv.resource.db);
    }
    return [...dbs];
  }

  public getAllowedCollections(
    user: DbUserPublicView,
    database: string,
    action: DbAction
  ): string[] | null {
    if (user.disabled) return [];
    const privileges = this.resolveEffectivePrivileges(user.roles);
    const cols = new Set<string>();
    for (const priv of privileges) {
      if (!priv.actions.includes(action)) continue;
      if (priv.resource.db !== '*' && priv.resource.db !== database) continue;
      const col = priv.resource.collection ?? '*';
      if (col === '*') {
        return null;
      }
      cols.add(col);
    }
    return [...cols];
  }
}
