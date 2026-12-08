import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LoadingPanel, LoadingSpinner, SkeletonRows } from '../src/components/Loading.js';
import { extractSchemaIndexes, extractSchemaRelations } from '../src/components/schema-insights.js';
import { CollectionsPage } from '../src/pages/CollectionsPage.js';
import { NetworkAccessPage } from '../src/pages/NetworkAccessPage.js';
import { SecurityUsersPage } from '../src/pages/SecurityUsersPage.js';

describe('Admin Studio UI Components & Schema Insights (TASK-112)', () => {
  it('renders initial loading spinners and skeletons without stale row leaks', () => {
    const spinnerHtml = renderToStaticMarkup(
      createElement(LoadingSpinner, { size: 'sm', label: 'Loading collections...' })
    );
    expect(spinnerHtml).toContain('role="status"');
    expect(spinnerHtml).toContain('spinner-sm');
    expect(spinnerHtml).toContain('Loading collections...');

    const skeletonHtml = renderToStaticMarkup(
      createElement(SkeletonRows, { rows: 3, cols: 3, label: 'Loading rows...' })
    );
    expect(skeletonHtml).toContain('skeleton-row');
    expect(skeletonHtml).toContain('Loading rows...');

    const panelHtml = renderToStaticMarkup(
      createElement(LoadingPanel, { label: 'Loading details...' })
    );
    expect(panelHtml).toContain('loading-panel');

    // Initial page renders show loading placeholders immediately before async data arrives
    const colsHtml = renderToStaticMarkup(createElement(CollectionsPage));
    expect(colsHtml).toContain('Loading databases...');

    const usersHtml = renderToStaticMarkup(createElement(SecurityUsersPage));
    expect(usersHtml).toContain('Loading database users...');

    const netHtml = renderToStaticMarkup(createElement(NetworkAccessPage));
    expect(netHtml).toContain('Loading IP allowlist...');
  });

  it('extracts field & compound indexes and bidirectional relation edges from Schema v2 JSON', () => {
    const collections = [
      {
        name: 'users',
        hasSchema: true,
        schema: {
          version: 2,
          fields: {
            email: { type: 'string', unique: true, caseInsensitive: true },
            role: { type: 'string', index: true },
          },
          indexes: [
            {
              name: 'uniq_org_handle',
              fields: { orgId: 1, handle: 1 },
              unique: true,
              sparse: true,
            },
          ],
        },
      },
      {
        name: 'orders',
        hasSchema: true,
        schema: {
          version: 2,
          fields: {
            buyerId: {
              type: 'string',
              ref: 'users',
              required: true,
              onDelete: 'restrict',
              index: true,
            },
            reviewerIds: { type: 'array', ref: 'users', onDelete: 'setNull' },
            meta: {
              type: 'object',
              fields: {
                couponCode: { type: 'string', index: true },
              },
            },
          },
        },
      },
    ];

    const userIndexes = extractSchemaIndexes(collections[0]!.schema);
    expect(userIndexes).toEqual([
      {
        name: 'idx_email',
        fields: ['email'],
        unique: true,
        sparse: false,
        caseInsensitive: true,
        source: 'field',
      },
      {
        name: 'idx_role',
        fields: ['role'],
        unique: false,
        sparse: false,
        caseInsensitive: false,
        source: 'field',
      },
      {
        name: 'uniq_org_handle',
        fields: ['orgId', 'handle'],
        unique: true,
        sparse: true,
        caseInsensitive: false,
        source: 'compound',
      },
    ]);

    const orderIndexes = extractSchemaIndexes(collections[1]!.schema);
    expect(orderIndexes.map((i) => i.fields[0])).toEqual(['buyerId', 'meta.couponCode']);

    const userGraph = extractSchemaRelations('users', collections, 'default');
    expect(userGraph.outgoing).toEqual([]);
    expect(userGraph.incoming).toEqual([
      {
        sourceCollection: 'orders',
        fieldPath: 'buyerId',
        targetCollection: 'users',
        onDelete: 'restrict',
        required: true,
        isArray: false,
      },
      {
        sourceCollection: 'orders',
        fieldPath: 'reviewerIds',
        targetCollection: 'users',
        onDelete: 'setNull',
        required: false,
        isArray: true,
      },
    ]);

    const orderGraph = extractSchemaRelations('orders', collections, 'default');
    expect(orderGraph.outgoing).toHaveLength(2);
    expect(orderGraph.incoming).toHaveLength(0);
  });
});
