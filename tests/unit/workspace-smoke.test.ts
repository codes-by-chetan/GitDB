import { describe, expect, it } from 'vitest';
import { SCHEMA_PACKAGE_NAME } from '@gitdb/schema';
import { CORE_PACKAGE_NAME } from '@gitdb/core';
import { GITHUB_PROVIDER_PACKAGE_NAME } from '@gitdb/provider-github';
import { LOCAL_GIT_PROVIDER_PACKAGE_NAME } from '@gitdb/provider-local-git';
import { CLIENT_PACKAGE_NAME } from '@gitdb/client';

describe('workspace smoke test', () => {
  it('resolves all workspace packages cleanly', () => {
    expect(SCHEMA_PACKAGE_NAME).toBe('@gitdb/schema');
    expect(CORE_PACKAGE_NAME).toBe('@gitdb/core');
    expect(GITHUB_PROVIDER_PACKAGE_NAME).toBe('@gitdb/provider-github');
    expect(LOCAL_GIT_PROVIDER_PACKAGE_NAME).toBe('@gitdb/provider-local-git');
    expect(CLIENT_PACKAGE_NAME).toBe('@gitdb/client');
  });
});
