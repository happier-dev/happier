// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
  renderSurface as renderSeoSurface,
  SEO_HISTORY_RESOURCE,
  SeoSiteSurface,
} from './SeoSurface.js';
import { SEO_ACTION_IDS } from '../seoActionIds.js';
import { AUDIT, CRAWLS, NOW, REPORT, SITES } from './fixtures.testSupport.js';
import { mountSeo, mountSeoSurface, type MountedSeo } from './mount.testSupport.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const history = {
  contentType: 'application/json',
  bytes: new TextEncoder().encode(
    JSON.stringify({ items: CRAWLS, searchSyncedAt: NOW }),
  ),
  digest: 'history-1',
};

/**
 * The surface through the host boundary: the SEO Actions and the history Resource are answered at the mounted Host API
 * transport, so the real reads, the view model and the pages stay under test.
 */
function handlers(offline: boolean, sessions: unknown[]) {
  const offlineError = () =>
    new PluginError({
      code: 'seo_history_machine_unavailable',
      details: { homeMachineId: 'machine-dev-box-2' },
    });
  return {
    executeAction: async ({ action }: { action: unknown }) => {
      const localId =
        typeof action === 'object' && action !== null && 'localId' in action
          ? String(action.localId)
          : '';
      if (localId === SEO_ACTION_IDS.sitesList)
        return json({ items: SITES, nextCursor: null });
      if (offline) throw offlineError();
      if (localId === SEO_ACTION_IDS.gscReport) return json(REPORT);
      if (localId === SEO_ACTION_IDS.audit) return json(AUDIT);
      throw new PluginError({ code: 'unexpected_action' });
    },
    readResource: async () => {
      if (offline) throw offlineError();
      return history;
    },
    readMachineDisplayName: async () => ({
      status: 'ready' as const,
      displayName: 'dev-box-2',
    }),
    openNewSession: async ({ request }: { request: unknown }) => {
      sessions.push(request);
    },
  };
}

async function settle(page: MountedSeo, text: string) {
  for (let attempt = 0; attempt < 50 && !page.text().includes(text); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
}

describe('the site surface', () => {
  it.each([true, false])('reads newly committed crawl history once, with watch support %s', async (live) => {
    const boundary = handlers(false, []);
    let content = { ...history, digest: `sha256:${'a'.repeat(64)}` };
    const readResource = vi.fn(() => content);
    const executeAction = vi.fn(async (call: { action: unknown }) => {
      if ((call.action as { localId: string }).localId !== SEO_ACTION_IDS.crawlRun) return boundary.executeAction(call);
      content = {
        ...content, digest: `sha256:${'b'.repeat(64)}`,
        bytes: new TextEncoder().encode(JSON.stringify({
          items: [{ ...CRAWLS[0], crawlId: 'new-crawl', state: 'succeeded', pagesTotal: 777 }, ...CRAWLS],
          searchSyncedAt: NOW,
        })),
      };
      if (live) mounted!.kit.invalidateResource(SEO_HISTORY_RESOURCE, content.digest);
      return { crawlId: 'new-crawl', state: 'succeeded' };
    });
    mounted = await mountSeo(
      () => <SeoSiteSurface siteId="site-fathom" now={NOW} />,
      { ...boundary, executeAction, readResource, ...(live ? { watchResource: () => ({ digest: content.digest }) } : {}) },
    );
    await settle(mounted, '11.7k');
    expect(mounted.text()).toContain('11.7k');
    const initialReads = readResource.mock.calls.length;
    await mounted.pressByName('Crawl now');
    await settle(mounted, '777 pages');
    expect(mounted.text()).toContain('777 pages');
    expect(readResource.mock.calls.length - initialReads).toBe(1);
    for (const localId of [SEO_ACTION_IDS.gscReport, SEO_ACTION_IDS.audit]) {
      expect(executeAction.mock.calls.filter(([call]) => (call.action as { localId: string }).localId === localId)).toHaveLength(2);
    }
  });

  it('loads one report and one audit when the first history snapshot is delayed', async () => {
    const boundary = handlers(false, []);
    const readHistory = Promise.withResolvers<typeof history>();
    const executeAction = vi.fn(boundary.executeAction);
    const readResource = vi.fn(() => readHistory.promise);
    mounted = await mountSeo(
      () => <SeoSiteSurface siteId="site-fathom" now={NOW} />,
      { ...boundary, executeAction, readResource } as never,
    );
    await settle(mounted, 'fathom.dev');
    expect(mounted.text()).toContain('fathom.dev');
    expect(readResource).toHaveBeenCalledTimes(1);
    const count = (localId: string) => executeAction.mock.calls.filter(([call]) =>
      (call.action as { localId: string }).localId === localId).length;
    expect.soft(count(SEO_ACTION_IDS.gscReport)).toBe(0);
    expect.soft(count(SEO_ACTION_IDS.audit)).toBe(0);
    await act(async () => { readHistory.resolve(history); });
    await settle(mounted, '11.7k');
    expect(mounted.text()).toContain('11.7k');
    for (const localId of [SEO_ACTION_IDS.gscReport, SEO_ACTION_IDS.audit]) {
      expect(count(localId)).toBe(1);
    }
  });

  it('reads the site, its history and audit, and asks the agent for the critical fix', async () => {
    const sessions: unknown[] = [];
    mounted = await mountSeo(
      () => <SeoSiteSurface siteId="site-fathom" now={NOW} />,
      handlers(false, sessions) as never,
    );
    await settle(mounted, '11.7k');
    const text = mounted.text();
    for (const fact of [
      'fathom.dev',
      'History on dev-box-2',
      'Search Console through Nov 29',
      '11.7k',
      '462k',
      '398',
    ])
      expect(text).toContain(fact);
    await mounted.pressByName('Fix 3 critical with agent');
    expect(sessions).toHaveLength(1);
    expect(JSON.stringify(sessions[0])).toContain('seo-regressions');
  });

  it('uses the rail site result without listing sites again', async () => {
    const boundary = handlers(false, []);
    const executeAction = vi.fn(boundary.executeAction);
    mounted = await mountSeoSurface(renderSeoSurface, { ...boundary, executeAction }, {});
    await settle(mounted, '11.7k');
    expect(mounted.text()).toContain('11.7k');
    expect(executeAction.mock.calls.filter(([call]) =>
      (call.action as { localId: string }).localId === SEO_ACTION_IDS.sitesList)).toHaveLength(1);
  });

  it('loads the report and audit while the machine label is pending', async () => {
    const boundary = handlers(false, []);
    const label = Promise.withResolvers<Awaited<ReturnType<typeof boundary.readMachineDisplayName>>>();
    const readMachineDisplayName = vi.fn(() => label.promise);
    const executeAction = vi.fn(boundary.executeAction);
    mounted = await mountSeo(() => <SeoSiteSurface siteId="site-fathom" now={NOW} />,
      { ...boundary, readMachineDisplayName, executeAction });
    await settle(mounted, '11.7k');
    const count = (id: string) => executeAction.mock.calls.filter(([call]) =>
      (call.action as { localId: string }).localId === id).length;
    expect.soft(count(SEO_ACTION_IDS.gscReport)).toBe(1);
    expect.soft(count(SEO_ACTION_IDS.audit)).toBe(1);
    expect.soft(mounted.text()).toContain('History on its home Machine');
    await act(async () => { label.resolve(await boundary.readMachineDisplayName()); });
    await settle(mounted, 'History on dev-box-2');
    expect(mounted.text()).toContain('History on dev-box-2');
    expect(readMachineDisplayName).toHaveBeenCalledTimes(1);
    expect(count(SEO_ACTION_IDS.gscReport)).toBe(1);
    expect(count(SEO_ACTION_IDS.audit)).toBe(1);
  });

  it('says the history Machine is offline instead of drawing an empty chart', async () => {
    mounted = await mountSeo(
      () => <SeoSiteSurface siteId="site-fathom" now={NOW} />,
      handlers(true, []) as never,
    );
    await settle(mounted, 'currently offline');
    const text = mounted.text();
    expect(text).toContain('History lives on dev-box-2, currently offline.');
    expect(text).not.toContain('11.7k');
    expect(
      await mounted.queryByRole('button', { name: 'Crawl now' }),
    ).toBeUndefined();
  });

  it('shows the first-run scene when Growth opens from the rail with no sites yet', async () => {
    const sessions: unknown[] = [];
    mounted = await mountSeoSurface(
      renderSeoSurface,
      {
        executeAction: ({ action }) => {
          if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.sitesList) return { items: [] };
          throw new Error(`unexpected ${JSON.stringify(action)}`);
        },
        openNewSession: (input) => {
          sessions.push(input);
        },
      },
      {},
    );
    await settle(mounted, 'See how search finds your site');
    expect(mounted.text()).toContain('Add a site');
    await mounted.pressByName('Add a site');
    expect(sessions).toHaveLength(1);
    expect(JSON.stringify(sessions[0])).toContain('seo-growth');
  });
});
