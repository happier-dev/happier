// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { SEO_ACTION_IDS } from '../seoActionIds.js';
import type { Site } from '../sites.js';
import { FATHOM, AUDIT, CRAWLS, REPORT } from './fixtures.testSupport.js';
import { mountSeoSurface, type MountedSeo } from './mount.test-support.js';
import { renderSurface } from './SeoSurface.js';
import { SEO_PLACED_HISTORY_RESOURCE } from './historyReads.js';
import { SEO_SITES_RESOURCE } from './siteReads.js';

const target = {
  kind: 'deploymentEnvironment', serverId: FATHOM.serverId,
  environmentId: FATHOM.environmentId!, controllerMachineId: 'environment-controller',
  projectSourceId: 'project-source',
} as const;

function inventory(items: readonly Site[]) {
  const snapshot = () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ items }));
    return { contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes), bytes };
  };
  return {
    read: vi.fn(async () => snapshot()),
    watch: vi.fn(() => ({ digest: snapshot().digest })),
    replace: (next: readonly Site[]) => { items = next; },
    unlink: () => { items = items.map(site => ({ ...site, environmentId: null })); },
    digest: () => snapshot().digest,
  };
}

describe('Search on the Environment Overview', () => {
  let screen: MountedSeo | undefined;
  afterEach(async () => {
    if (screen) await act(async () => screen?.dispose());
    screen = undefined;
  });

  async function open(source: ReturnType<typeof inventory>, serverId = target.serverId, report: () => JsonValue | Promise<JsonValue> = () => JSON.parse(JSON.stringify(REPORT)), surface = renderSurface,
    placedHistory?: { readResource: PluginUiTestkitHostHandlers['readResource']; watchResource: PluginUiTestkitHostHandlers['watchResource'] },
    crawlReads = { audit: () => AUDIT, crawls: () => ({ items: CRAWLS, searchSyncedAt: null as number | null }) }) {
    const openSurface = vi.fn();
    const openNewSession = vi.fn();
    const executeAction = vi.fn(async ({ action }: { action: unknown }): Promise<JsonValue> => {
      const localId = typeof action === 'object' && action !== null && 'localId' in action ? action.localId : null;
      if (localId === SEO_ACTION_IDS.sitePlacement) return { placement: { revision: 1,
        placement: placedHistory ? { kind: 'machine', machineId: FATHOM.homeMachineId } : { kind: 'cloud' } } };
      if (localId === SEO_ACTION_IDS.gscReport) return report();
      if (localId === SEO_ACTION_IDS.audit) return JSON.parse(JSON.stringify(crawlReads.audit()));
      if (localId === SEO_ACTION_IDS.crawlsList) return JSON.parse(JSON.stringify(crawlReads.crawls()));
      throw new PluginError({ code: 'unexpected_action' });
    });
    screen = await mountSeoSurface(surface, {
      readSitesResource: source.read, watchResource: placedHistory?.watchResource ?? source.watch,
      readResource: placedHistory?.readResource, executeAction, openNewSession, openSurface,
    }, undefined, 'plain', undefined, { ...target, serverId });
    return { openSurface, openNewSession, executeAction };
  }

  it.each([FATHOM, { ...FATHOM, id: 'another-site-with-the-same-name' }])(
    'opens the linked Site $id and its workspace from one inventory read', async site => {
      const source = inventory([site]);
      const host = await open(source);
      await vi.waitFor(() => expect(screen?.byTestId('seo-search-card')).not.toBeNull());
      expect(document.querySelectorAll('[data-testid="seo-search-card"]')).toHaveLength(1);
      await screen!.pressByName('Open in SEO');
      await screen!.pressByName('Fix with agent');
      expect(host.openSurface).toHaveBeenCalledWith(expect.objectContaining({ input: { siteId: site.id } }));
      expect(host.openNewSession).toHaveBeenCalledWith(expect.objectContaining({
        request: expect.objectContaining({
          placement: { kind: 'exactTarget', serverId: site.serverId, machineId: site.homeMachineId },
        }),
      }));
      const [[{ request }]] = host.openNewSession.mock.calls as unknown as [[{ request: unknown }]];
      expect(JSON.stringify(request)).toContain(site.displayName);
      expect(request).toMatchObject({ prompt: expect.stringContaining(site.id) });
      expect(source.read).toHaveBeenCalledTimes(1);
    },
  );

  it('is a summary: four numbers and one line, without the page’s own controls and notes', async () => {
    await open(inventory([FATHOM]));
    await vi.waitFor(() => expect(screen?.byTestId('seo-search-card')?.textContent).toContain('Clicks'));
    const card = screen!.byTestId('seo-search-card')!;
    for (const label of ['Clicks', 'Impressions', 'CTR', 'Avg. position']) expect(card.textContent).toContain(label);
    expect(card.textContent).not.toContain('Final data');
    expect(card.querySelector('[role="switch"], [role="checkbox"]')).toBeNull();
  });

  it('says in one sentence that a Site has no search data yet, with the way into SEO', async () => {
    const host = await open(inventory([FATHOM]), target.serverId, () => JSON.parse(JSON.stringify({ ...REPORT, daily: [] })));
    await vi.waitFor(() => expect(screen?.text()).toContain('No search data for this site yet.'));
    expect(screen!.text()).not.toContain('Clicks');
    expect(screen!.text()).not.toContain('—');
    await screen!.pressByName('Open in SEO');
    expect(host.openSurface).toHaveBeenCalledWith(expect.objectContaining({ input: { siteId: FATHOM.id } }));
  });

  it.each([
    ['unlinked', [ { ...FATHOM, environmentId: null } ], target.serverId, false],
    ['same Environment ID on another Home', [FATHOM], 'other-home', false],
    ['failed or refused inventory read', [FATHOM], target.serverId, true],
  ] as const)('leaves the slot empty when %s', async (_case, items, serverId, fails) => {
    const source = inventory(items);
    if (fails) source.read.mockRejectedValue(new PluginError({ code: 'access_denied' }));
    const host = await open(source, serverId);
    await vi.waitFor(() => expect(source.read).toHaveBeenCalledTimes(1));
    expect(screen?.text()).toBe('');
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('opens the Site from the Environment’s Home when two Homes have the same Environment ID', async () => {
    const otherSite = { ...FATHOM, serverId: 'other-home', id: 'other-home-site', homeMachineId: 'other-computer' };
    const host = await open(inventory([FATHOM, otherSite]), otherSite.serverId);
    await vi.waitFor(() => expect(screen?.text()).toContain('Fix with agent'));
    await screen!.pressByName('Open in SEO');
    expect(host.openSurface).toHaveBeenCalledWith(expect.objectContaining({ input: { siteId: otherSite.id } }));
    await screen!.pressByName('Fix with agent');
    expect(host.openNewSession).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ placement: { kind: 'exactTarget', serverId: otherSite.serverId,
        machineId: otherSite.homeMachineId } }),
    }));
  });

  it('recovers the open card through Retry when the Site’s computer returns', async () => {
    const source = inventory([FATHOM]);
    const unavailable = new PluginError({ code: 'plugin_daemon_unavailable' });
    let away = true;
    const history = () => {
      if (away) throw unavailable;
      const bytes = new TextEncoder().encode(JSON.stringify({ items: CRAWLS, searchSyncedAt: null }));
      return { bytes, contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes) };
    };
    await open(source, target.serverId, () => {
      if (away) throw unavailable;
      return JSON.parse(JSON.stringify(REPORT));
    }, renderSurface, {
      readResource: async () => history(),
      watchResource: ({ resource }) => typeof resource === 'object' && 'localId' in resource && resource.localId === SEO_SITES_RESOURCE.localId
        ? { digest: source.digest() } : { digest: history().digest },
    }, {
      audit: () => {
        if (away) throw unavailable;
        return AUDIT;
      },
      crawls: () => ({ items: CRAWLS, searchSyncedAt: null }),
    });
    await vi.waitFor(() => expect(screen?.text()).toContain('Search history could not be read'));
    expect(screen!.text()).toContain('Open in SEO');
    expect(screen!.text()).not.toContain('Fix with agent');
    away = false;
    await screen!.pressByName('Retry');
    await vi.waitFor(() => expect(screen?.text()).toContain('Fix with agent'));
    expect(screen!.text()).toContain('Clicks');
  });

  it('removes the card when the Account inventory publishes an unlink', async () => {
    const source = inventory([FATHOM]);
    await open(source);
    await vi.waitFor(() => expect(screen?.byTestId('seo-search-card')).not.toBeNull());
    await vi.waitFor(() => expect(source.watch).toHaveBeenCalledTimes(1));
    source.unlink();
    await act(async () => screen!.kit.invalidateResource(SEO_SITES_RESOURCE, source.digest()));
    await vi.waitFor(() => expect(screen?.text()).toBe(''));
    expect(source.read).toHaveBeenCalledTimes(2);
  });

  it('discards the previous property and its in-flight refresh on the linked Environment', async () => {
    const propertyB = 'https://fathom.dev/';
    let site = FATHOM;
    let searchSyncedAt = 1;
    const source = inventory([site]);
    const history = () => {
      const bytes = new TextEncoder().encode(JSON.stringify({ items: [], searchSyncedAt }));
      return { bytes, contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes) };
    };
    const report = (clicks: number): JsonValue => JSON.parse(JSON.stringify({ ...REPORT,
      daily: [{ ...REPORT.daily.at(-1), clicks, impressions: 1000 }],
    }));
    const oldRefresh = Promise.withResolvers<JsonValue>();
    const nextReport = Promise.withResolvers<JsonValue>();
    const readSearch = vi.fn(async (property: Site['gscProperty'], refreshed: boolean) => property === propertyB
      ? nextReport.promise : refreshed ? oldRefresh.promise : report(321));
    await open(source, target.serverId, () => readSearch(site.gscProperty, searchSyncedAt > 1), renderSurface, {
      readResource: async () => history(),
      watchResource: ({ resource }) => typeof resource === 'object' && 'localId' in resource && resource.localId === SEO_SITES_RESOURCE.localId
        ? { digest: source.digest() } : { digest: history().digest },
    });
    const clicks = () => screen?.byTestId('seo-kpi-clicks')?.textContent;
    await vi.waitFor(() => expect(clicks()).toContain('321'));

    searchSyncedAt += 1;
    await act(async () => screen!.kit.invalidateResource(SEO_PLACED_HISTORY_RESOURCE, history().digest));
    await vi.waitFor(() => expect(readSearch).toHaveBeenCalledWith(FATHOM.gscProperty, true));
    expect(clicks()).toContain('321');

    site = { ...site, gscProperty: propertyB };
    source.replace([site]);
    await act(async () => screen!.kit.invalidateResource(SEO_SITES_RESOURCE, source.digest()));
    expect.soft(clicks() ?? '').not.toContain('321');
    await vi.waitFor(() => expect(readSearch).toHaveBeenCalledWith(propertyB, true));
    await act(async () => nextReport.resolve(report(654)));
    await vi.waitFor(() => expect(clicks()).toContain('654'));
    await act(async () => oldRefresh.resolve(report(987)));
    expect(clicks()).toContain('654');
  });

  it.each(['cloud', 'machine'] as const)('updates linked Search data when a %s sync publishes fresh history', async placement => {
    let publishHistoryChange: (() => void) | undefined;
    const surface: typeof renderSurface = context => {
      const entry = renderSurface(context);
      if (!entry) throw new Error('Expected the SEO entry provider');
      return cloneElement(entry as unknown as ReactElement<{ dataClient?: unknown }>, { dataClient: {
        async watchAccountData(selection: { kind: string; key?: string }, notify: () => void) {
          if (selection.kind === 'kv' && selection.key === FATHOM.id) publishHistoryChange = notify;
          return { dispose() {} };
        },
      } }) as typeof entry;
    };
    let report = { ...REPORT, daily: [] as typeof REPORT.daily };
    let searchSyncedAt: number | null = null;
    const history = () => {
      const bytes = new TextEncoder().encode(JSON.stringify({ items: [], searchSyncedAt }));
      return { bytes, contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes) };
    };
    const host = await open(inventory([FATHOM]), target.serverId, () => JSON.parse(JSON.stringify(report)), surface,
      placement === 'machine' ? { readResource: async () => history(),
        watchResource: ({ resource }) => typeof resource === 'object' && 'localId' in resource && resource.localId === SEO_SITES_RESOURCE.localId
          ? { digest: inventory([FATHOM]).digest() } : { digest: history().digest } } : undefined);
    await vi.waitFor(() => expect(screen?.text()).toContain('No search data for this site yet.'));
    report = REPORT;
    searchSyncedAt = Date.now();
    await act(async () => {
      if (placement === 'machine') await screen!.kit.invalidateResource(SEO_PLACED_HISTORY_RESOURCE, history().digest);
      else publishHistoryChange?.();
    });
    await vi.waitFor(() => expect(screen?.byTestId('seo-search-card')?.textContent).toContain('Clicks'));
    const reads = host.executeAction.mock.calls.map(([{ action }]) => (action as { localId: string }).localId);
    expect(reads.filter(localId => localId === SEO_ACTION_IDS.gscReport)).toHaveLength(2);
    expect(reads.filter(localId => localId === SEO_ACTION_IDS.audit)).toHaveLength(1);
  });

  it.each(['cloud', 'machine'] as const)('updates the Agent task after a new successful %s crawl', async placement => {
    let publishHistoryChange: (() => void) | undefined;
    const surface: typeof renderSurface = context => {
      const entry = renderSurface(context);
      if (!entry) throw new Error('Expected the SEO entry provider');
      return cloneElement(entry as unknown as ReactElement<{ dataClient?: unknown }>, { dataClient: {
        async watchAccountData(selection: { kind: string; key?: string }, notify: () => void) {
          if (selection.kind === 'kv' && selection.key === FATHOM.id) publishHistoryChange = notify;
          return { dispose() {} };
        },
      } }) as typeof entry;
    };
    let audit = AUDIT;
    const crawls = () => ({ items: [audit.crawl!, ...CRAWLS.slice(1)], searchSyncedAt: null });
    const history = () => {
      const bytes = new TextEncoder().encode(JSON.stringify(crawls()));
      return { bytes, contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes) };
    };
    const source = inventory([FATHOM]);
    const host = await open(source, target.serverId, undefined, surface, placement === 'machine' ? {
      readResource: async () => history(),
      watchResource: ({ resource }) => typeof resource === 'object' && 'localId' in resource && resource.localId === SEO_SITES_RESOURCE.localId
        ? { digest: source.digest() } : { digest: history().digest },
    } : undefined, { audit: () => audit, crawls });
    const publish = async () => act(async () => {
      if (placement === 'machine') await screen!.kit.invalidateResource(SEO_PLACED_HISTORY_RESOURCE, history().digest);
      else publishHistoryChange!();
    });

    await vi.waitFor(() => expect(screen?.text()).toContain('Fix with agent'));
    await screen!.pressByName('Fix with agent');
    expect(host.openNewSession).toHaveBeenLastCalledWith(expect.objectContaining({
      request: expect.objectContaining({ prompt: expect.stringContaining('/pricing') }),
    }));

    audit = { ...AUDIT, crawl: { ...CRAWLS[0]!, crawlId: 'clean-deploy' }, findings: [], extensions: [] };
    await publish();
    await vi.waitFor(() => expect(screen?.text()).not.toContain('Fix with agent'));
    expect(screen?.text()).toContain('Open in SEO');

    audit = { ...AUDIT, crawl: { ...CRAWLS[0]!, crawlId: 'next-deploy' } };
    await publish();
    await vi.waitFor(() => expect(screen?.text()).toContain('Fix with agent'));
  });

  it('leaves the replacement Account empty on the same Home and Environment', async () => {
    const first = inventory([FATHOM]);
    await open(first);
    await vi.waitFor(() => expect(screen?.byTestId('seo-search-card')).not.toBeNull());
    await act(async () => screen!.dispose());
    const replacement = inventory([]);
    await open(replacement);
    await vi.waitFor(() => expect(replacement.read).toHaveBeenCalledTimes(1));
    expect(screen?.text()).toBe('');
    expect(first.read).toHaveBeenCalledTimes(1);
  });
});
