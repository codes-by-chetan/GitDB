import { validateRepoAuth } from '@gitdb/core';
import { describe, expect, it } from 'vitest';
import { RbacEngine } from '../src/auth/rbac.js';

describe('RbacEngine & RepoAuth v1/v2 Validation (TASK-103)', () => {
  it('enforces built-in database & cluster role permissions cleanly', async () => {
    const rbac = new RbacEngine('unit-test-rbac-secret-32-bytes-ok');

    const reader = await rbac.createUser({
      username: 'reader',
      password: 'ReaderPassword!1',
      roles: [{ role: 'read', db: 'default' }],
    });
    expect('passwordHash' in reader).toBe(false);
    expect(rbac.isAuthorized(reader, { db: 'default', collection: 'users', action: 'find' })).toBe(
      true
    );
    expect(rbac.isAuthorized(reader, { db: 'default', action: 'listCollections' })).toBe(true);
    expect(
      rbac.isAuthorized(reader, { db: 'default', collection: 'users', action: 'insert' })
    ).toBe(false);
    expect(rbac.isAuthorized(reader, { db: 'other_db', collection: 'users', action: 'find' })).toBe(
      false
    );

    const writer = await rbac.createUser({
      username: 'writer',
      password: 'WriterPassword!1',
      roles: [{ role: 'readWrite', db: 'analytics' }],
    });
    expect(
      rbac.isAuthorized(writer, { db: 'analytics', collection: 'events', action: 'insert' })
    ).toBe(true);
    expect(
      rbac.isAuthorized(writer, { db: 'analytics', collection: 'events', action: 'remove' })
    ).toBe(true);
    expect(
      rbac.isAuthorized(writer, { db: 'analytics', collection: 'events', action: 'modifySchema' })
    ).toBe(false);
    expect(rbac.isAuthorized(writer, { db: 'default', collection: 'users', action: 'find' })).toBe(
      false
    );

    const dbAdmin = await rbac.createUser({
      username: 'schema_mgr',
      password: 'SchemaMgrPassword!1',
      roles: [{ role: 'dbAdmin', db: 'default' }],
    });
    expect(
      rbac.isAuthorized(dbAdmin, { db: 'default', collection: 'users', action: 'modifySchema' })
    ).toBe(true);
    expect(
      rbac.isAuthorized(dbAdmin, { db: 'default', collection: 'users', action: 'createIndex' })
    ).toBe(true);
    expect(rbac.isAuthorized(dbAdmin, { db: 'default', collection: 'users', action: 'find' })).toBe(
      false
    );

    const anyReader = await rbac.createUser({
      username: 'global_reader',
      password: 'GlobalReaderPass!1',
      roles: [{ role: 'readAnyDatabase', db: 'admin' }],
    });
    expect(
      rbac.isAuthorized(anyReader, { db: 'default', collection: 'users', action: 'find' })
    ).toBe(true);
    expect(
      rbac.isAuthorized(anyReader, { db: 'tenant_x', collection: 'orders', action: 'find' })
    ).toBe(true);
    expect(
      rbac.isAuthorized(anyReader, { db: 'tenant_x', collection: 'orders', action: 'insert' })
    ).toBe(false);
    expect(rbac.getAllowedDatabases(anyReader, 'listCollections')).toBeNull();

    const clusterAdmin = await rbac.createUser({
      username: 'root_op',
      password: 'RootOpPassword!1',
      authDatabase: 'admin',
      roles: [{ role: 'clusterAdmin', db: 'admin' }],
    });
    expect(
      rbac.isAuthorized(clusterAdmin, {
        db: 'billing',
        collection: 'invoices',
        action: 'dropCollection',
      })
    ).toBe(true);
    expect(rbac.isAuthorized(clusterAdmin, { db: 'billing', action: 'grantRole' })).toBe(true);
  });

  it('supports custom collection-scoped roles, role inheritance, cycle rejection, and token revocation', async () => {
    const rbac = new RbacEngine('unit-test-rbac-secret-32-bytes-ok');

    rbac.upsertCustomRole(
      {
        role: 'ordersReader',
        db: 'shop',
        privileges: [
          { resource: { db: 'shop', collection: 'orders' }, actions: ['find', 'listCollections'] },
        ],
      },
      'create'
    );
    rbac.upsertCustomRole(
      {
        role: 'ordersManager',
        db: 'shop',
        privileges: [
          { resource: { db: 'shop', collection: 'orders' }, actions: ['insert', 'update'] },
        ],
        inheritedRoles: [{ role: 'ordersReader', db: 'shop' }],
      },
      'create'
    );

    // Reject self cycle and 2-node inheritance cycle
    expect(() =>
      rbac.upsertCustomRole({
        role: 'selfLoop',
        db: 'shop',
        privileges: [],
        inheritedRoles: [{ role: 'selfLoop', db: 'shop' }],
      })
    ).toThrow(/cycle/i);

    expect(() =>
      rbac.upsertCustomRole({
        role: 'ordersReader',
        db: 'shop',
        privileges: [{ resource: { db: 'shop', collection: 'orders' }, actions: ['find'] }],
        inheritedRoles: [{ role: 'ordersManager', db: 'shop' }],
      })
    ).toThrow(/cycle/i);

    // Reject built-in override
    expect(() =>
      rbac.upsertCustomRole({
        role: 'read',
        db: 'shop',
        privileges: [{ resource: { db: 'shop' }, actions: ['insert'] }],
      })
    ).toThrow(/built-in/i);

    const mgr = await rbac.createUser({
      username: 'orders_bot',
      password: 'OrdersBotPassword!1',
      authDatabase: 'shop',
      roles: [{ role: 'ordersManager', db: 'shop' }],
    });
    expect(rbac.isAuthorized(mgr, { db: 'shop', collection: 'orders', action: 'find' })).toBe(true);
    expect(rbac.isAuthorized(mgr, { db: 'shop', collection: 'orders', action: 'insert' })).toBe(
      true
    );
    expect(rbac.isAuthorized(mgr, { db: 'shop', collection: 'customers', action: 'find' })).toBe(
      false
    );
    expect(rbac.getAllowedCollections(mgr, 'shop', 'listCollections')).toEqual(['orders']);

    const authed = await rbac.authenticatePassword('orders_bot', 'OrdersBotPassword!1', 'shop');
    const issued = rbac.issueUserToken(authed, 300);
    expect(rbac.verifyUserToken(issued.accessToken).username).toBe('orders_bot');

    // Tampered token rejects
    const tampered = `${issued.accessToken.slice(0, -3)}xxx`;
    expect(() => rbac.verifyUserToken(tampered)).toThrow();

    // Disabling user immediately invalidates issued tokens and password login
    await rbac.updateUser(mgr.id, { disabled: true });
    expect(() => rbac.verifyUserToken(issued.accessToken)).toThrow();
    await expect(
      rbac.authenticatePassword('orders_bot', 'OrdersBotPassword!1', 'shop')
    ).rejects.toThrow();

    // Validate RepoAuth v1 and v2 round-trip
    const v1 = validateRepoAuth({
      version: 1,
      admin: {
        username: 'admin',
        passwordHash: 'scrypt$1$1$1$a$b',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      apiKeys: [],
    });
    expect(v1.version).toBe(1);

    const v2 = validateRepoAuth({
      version: 2,
      admin: {
        username: 'admin',
        passwordHash: 'scrypt$1$1$1$a$b',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      apiKeys: [],
      dbUsers: rbac.exportUsers(),
      customRoles: rbac.exportCustomRoles(),
    });
    expect(v2.version).toBe(2);
    expect(v2.dbUsers).toHaveLength(1);
    expect(v2.customRoles).toHaveLength(2);

    const listed = rbac.listRoles();
    expect(listed.availableActions).toEqual([
      'find',
      'insert',
      'update',
      'remove',
      'listCollections',
      'createCollection',
      'dropCollection',
      'createIndex',
      'modifySchema',
      'createUser',
      'grantRole',
    ]);
  });
});
