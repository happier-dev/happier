// @vitest-environment jsdom

import { act, createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { defineUiSurface, type PluginTranslate } from '@happier-dev/plugin-ui';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { WorkbenchProvider } from '../../hooks.js';
import { databaseTargetKey, useWorkbenchMount } from '../mount.js';
import { statementByline, StatementsView } from './StatementsView.js';
import { projectStatements, type StatementsObservation } from './statements.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const translate: PluginTranslate = (_key, fallback, values) =>
  (fallback ?? '').replace(/\{(\w+)\}/g, (_match, name: string) =>
    String(values?.[name] ?? ''),
  );

function observation(calls: string, totalTimeMs = 758_904): StatementsObservation {
  return {
    v: 1,
    observedAtMs: 1,
    engineId: 'postgresql',
    scope: { database: 'billing_dev' },
    intervalBasis: { bindingKey: 'binding', databaseIdentity: 'billing_dev', selectionKey: 'statements' },
    status: 'available',
    group: 'statements',
    coverage: { status: 'complete' },
    completeness: { complete: true },
    data: [
      {
        key: 'q-slow',
        database: 'billing_dev',
        shape: 'select * from invoices where id = ?',
        calls,
        totalTimeMs,
        rows: '4236600',
        nativeTimeUnit: 'milliseconds',
      },
    ],
  };
}

describe('Statement list row byline', () => {
  // A list row (a phone) draws no Calls or Mean column, so its second line carries them (lab dbInsights/statementsp).
  it('says the calls and mean a list row has no columns for', () => {
    const [view] = projectStatements(observation('18420'), null);
    expect(statementByline(view!, translate)).toBe('18,420 calls · 41.2 ms');
  });

  it('names a single call in the singular and keeps what changed since the last look', () => {
    const [view] = projectStatements(observation('1'), {
      status: 'available',
      fromMs: 0,
      toMs: 1,
      missingKeys: [],
      rows: [
        {
          key: 'q-slow',
          calls: '1',
          totalTimeMs: 40_000,
          rows: '1',
          meanTimeMs: 40_000,
        },
      ],
    });
    expect(statementByline(view!, translate)).toBe(
      '1 call · 12 min 39 s · mean 40 s since your last look',
    );
  });

  it('distinguishes a new fast statement from a first look with no comparison', () => {
    const sample = observation('46', 0.046);
    const [firstLook] = projectStatements(sample, null);
    const [newStatement] = projectStatements(sample, {
      status: 'available',
      fromMs: 0,
      toMs: 1,
      missingKeys: [],
      rows: [],
    });

    expect(statementByline(firstLook!, translate)).toBe('46 calls · <0.01 ms');
    expect(statementByline(newStatement!, translate)).toBe('46 calls · <0.01 ms · new since your last look');
  });
});

describe('Statement row comparison in Insights', () => {
  it.each([
    { layout: 'desktop table', width: 1440, columns: true,
      mean: '40.5 ms', newStatement: 'New' },
    { layout: 'phone list', width: 390, columns: false,
      mean: '18,420 calls · 41.2 ms · mean 40.5 ms since your last look', newStatement: '46 calls · <0.01 ms · new since your last look' },
  ])('matches changes to their rows in the $layout', async ({ width, columns, mean, newStatement }) => {
    const descriptor = createDatabaseDescriptorV1Fixture();
    const targetKey = databaseTargetKey(descriptor);
    const scope = { kind: 'worktree' as const, accountId: 'account', installationId: 'installation', projectKey: 'project',
      workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' } };
    const sample = observation('18420');
    const tiny = { ...observation('46', 0.046).data[0]!, key: 'q-fast', shape: 'select id from orders' };
    const views = projectStatements({ ...sample, data: [...sample.data, tiny] }, {
      status: 'available',
      fromMs: 0,
      toMs: 1,
      missingKeys: [],
      rows: [{ key: 'q-slow', calls: '2', totalTimeMs: 81, rows: '2', meanTimeMs: 40.5 }],
    });
    function Surface({ context }: { context: RenderContext }) {
      const instance = useWorkbenchMount(context, { scope, descriptor }, { targetKey, mode: 'insights', sort: [], columns: [],
        page: { rows: 50, offset: 0 }, fkTrail: [] }, { pageLocation: false });
      return instance ? createElement(WorkbenchProvider, { instance },
        createElement(StatementsView, { descriptor, views, complete: true, loading: false, mysqlPreparedStatementsNotice: false })) : null;
    }
    const measureWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
    const measureHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
    try {
      const page = await createPluginUiTestkit({
        identity: { instanceId: 'statement-comparison', mountNonce: 'statement-comparison' },
        authorPlugin: { id: 'happier.database', version: '0.0.0' },
        surface: defineUiSurface(context => createElement(Surface, { context })),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      });
      try {
        await act(async () => {});
        const text = document.body.textContent ?? '';
        expect(text.includes('Total time'), text).toBe(columns);
        const slow = document.querySelector('[data-testid="database-insights-statement:q-slow"]');
        const fast = document.querySelector('[data-testid="database-insights-statement:q-fast"]');
        expect(slow?.textContent).toContain(mean);
        expect(fast?.textContent).toContain(newStatement);
        expect(slow?.textContent?.toLowerCase()).not.toContain('new');
        expect(fast?.textContent).not.toContain('40.5 ms');
        expect(text.includes('Since last look'), text).toBe(columns);
      } finally { await page.dispose(); }
    } finally {
      measureWidth.mockRestore();
      measureHeight.mockRestore();
    }
  });
});
