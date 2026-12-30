// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
  createPluginTestkit, createTestResourceInvocationContext,
  type PluginTestServicesFixture, type PluginUiTestkitHostHandlers,
  createSurfaceContextFixture,
} from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiResourceStore, type PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { plugin } from '../manifest.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID, SEO_SITES_RESOURCE_ID } from '../seoActionIds.js';
import { keywordLists } from '../keywords.js';
import { sites, type Site } from '../sites.js';
import { renderSurface } from './GrowthColumnSurface.js';
import { SeoSiteKeywordsSurface } from './KeywordsSurface.js';
import { renderSurface as renderGrowthPage } from './SeoSurface.js';
import { AUDIT, REPORT, SITES } from './fixtures.testSupport.js';
import { mountSeoSurface, type MountedSeo } from './mount.test-support.js';
import { SEO_SITES_RESOURCE } from './siteReads.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

/** Type into a field the way the browser reports it. */
async function type(label: string, value: string) {
  const input = document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function siteInventory(firstPage: readonly Site[] = [], nextPage: readonly Site[] = []) {
  const row = (value: Site) => ({ rowId: value.id, revision: 1, value });
  const rows = firstPage.map(row);
  const put = vi.fn(async (value: Site) => {
    const saved = row(value);
    rows.unshift(saved);
    return saved;
  });
  // Only the Account storage boundary is substituted. Save and the Resource use the same rows.
  const services = { storage: { account: { collection(definition: { id: string }) {
    expect(definition.id).toBe(sites.id);
    return {
      put,
      async query({ cursor }: { cursor?: string }) {
        if (cursor === 'next-site') return { rows: nextPage.map(row), changeCursor: 0 };
        expect(cursor).toBeUndefined();
        return { rows, nextCursor: nextPage.length ? 'next-site' : undefined, changeCursor: 0 };
      },
    };
  } } } } as unknown as PluginTestServicesFixture;
  const owner = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services });
  onTestFinished(() => owner.dispose());
  const inventory = owner.registration('resources', SEO_SITES_RESOURCE_ID);
  if (!inventory) throw new Error('Missing Account Site list Resource');
  const readSitesResource: NonNullable<PluginUiTestkitHostHandlers['readResource']> = async ({ resource, signal }) => {
    expect(resource).toEqual(SEO_SITES_RESOURCE);
    const result = await inventory.read(createTestResourceInvocationContext({ accountStorage: services.storage?.account, signal }));
    const bytes = typeof result === 'string' ? new TextEncoder().encode(result) : result;
    return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
  };
  return { owner, put, readSitesResource };
}

it('opens Sites and Posts using the Site inventory and Social Action results', async () => {
  const { readSitesResource } = await siteInventory([SITES[0]!], [SITES[1]!]);
  const openSurface = vi.fn();
  const socialInputs: (JsonValue | undefined)[] = [];
  mounted = await mountSeoSurface(renderSurface, {
    readSitesResource,
    executeAction: ({ action, input }) => {
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.keywordsList) {
        return { items: [], nextCursor: null };
      }
      expect(action).toEqual({ pluginId: 'happier.social', localId: 'scheduled-list' });
      socialInputs.push(input);
      return { needYou: 2 };
    },
    openSurface,
  }, { siteId: SITES[0].id });
  expect(mounted.text()).toContain('Social');
  await mounted.pressByName('docs.fathom.dev, Weekly crawl');
  await mounted.pressByName('Queue, 2 need you');
  await mounted.pressByName('Replies');
  expect(openSurface.mock.calls.map(([request]) => request)).toEqual([
    expect.objectContaining({ view: { pluginId: SEO_PLUGIN_ID, localId: 'growth' }, input: { siteId: SITES[1].id } }),
    expect.objectContaining({ view: { pluginId: 'happier.social', localId: 'posts' }, subPath: 'queue' }),
    expect.objectContaining({ view: { pluginId: 'happier.social', localId: 'posts' }, subPath: 'replies' }),
  ]);
  expect(socialInputs).toEqual([{ summary: true }]);
});

it('updates the Keywords navigation when the Account library changes', async () => {
  const { readSitesResource } = await siteInventory([SITES[0]!]);
  const listeners = new Set<(selection: { kind: string; collectionId: string }) => void>();
  let terms = ['winter'];
  mounted = await mountSeoSurface(context => cloneElement(renderSurface(context) as ReactElement<{ dataClient?: unknown }>, {
    dataClient: { watchAccountData: async (selection: { kind: string; collectionId: string }, callback: () => void) => {
      const notify = (changed: typeof selection) => {
        if (selection.kind === changed.kind && selection.collectionId === changed.collectionId) callback();
      };
      listeners.add(notify);
      return { dispose() { listeners.delete(notify); } };
    } },
  }), {
    readSitesResource,
    executeAction: ({ action }) => typeof action === 'object' && action.localId === SEO_ACTION_IDS.keywordsList
      ? { items: [{ id: 'list-1', name: 'Winter', terms }], nextCursor: null }
      : { needYou: 0 },
  });
  const button = () => Array.from(document.querySelectorAll('[role=button],button'))
    .find(element => element.getAttribute('aria-label')?.includes('Winter'));
  expect(button()?.getAttribute('aria-label')).toMatch(/1 keyword$/u);
  terms = [...terms, 'launch'];
  await act(async () => { for (const notify of listeners) notify({ kind: 'collection', collectionId: keywordLists.id }); });
  expect(button()?.getAttribute('aria-label')).toContain('2 keywords');
});

it.each(['the Growth column', 'the Keywords tab of a Site'])('reads Keywords again in %s once the Machine is back, without Retry', async (place) => {
  const { readSitesResource } = await siteInventory([SITES[0]!]);
  let away = true;
  const element = () => <SeoSiteKeywordsSurface site={SITES[0]!} searchSyncedAt={null} onInspect={() => {}} onAgent={() => {}} />;
  mounted = await mountSeoSurface(place === 'the Growth column' ? renderSurface : defineUiSurface(element), {
    readSitesResource,
    executeAction: ({ action }) => {
      if (typeof action !== 'object' || action.localId !== SEO_ACTION_IDS.keywordsList) return { needYou: 0 };
      if (away) throw new PluginError({ code: 'machine_target_unavailable' });
      return { items: [{ id: 'list-1', name: 'Winter', terms: [{ keyword: 'winter boots' }] }], nextCursor: null };
    },
  }, undefined, undefined, true);
  const page = mounted;
  const machine = (machineExecutionReady: boolean) => act(async () =>
    page.kit.updateSurface(createSurfaceContextFixture({ colorScheme: 'light', machineExecutionReady })));
  const shown = () => page.text() + [...document.querySelectorAll('[aria-label]')].map(node => node.getAttribute('aria-label')).join(' ');
  expect(shown()).not.toContain('Winter');
  await machine(false);
  away = false;
  await machine(true);
  await vi.waitFor(() => expect(shown()).toContain('Winter'));
});

async function readmitMachine(page: MountedSeo) {
  const setReady = (machineExecutionReady: boolean) => act(async () =>
    page.kit.updateSurface(createSurfaceContextFixture({ colorScheme: 'light', machineExecutionReady })));
  await setReady(false);
  await setReady(true);
}

it.each([
  { name: 'shows Social when the catalogue recovers before post history', catalogueFailed: true },
  { name: 'restores the Queue count when post history recovers', catalogueFailed: false },
])('$name on the mounted Growth column', async ({ catalogueFailed }) => {
  const { readSitesResource } = await siteInventory([SITES[0]!]);
  let recovered = false;
  let catalogueReads = 0;
  mounted = await mountSeoSurface(renderSurface, {
    readSitesResource,
    executeAction: ({ action }) => {
      if (action === 'action.spec.get') {
        catalogueReads++;
        if (catalogueFailed && !recovered) throw new PluginError({ code: 'internal_error' });
        return { id: 'happier.social/actions/scheduled-list' };
      }
      if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.keywordsList) return { items: [], nextCursor: null };
      expect(action).toEqual({ pluginId: 'happier.social', localId: 'scheduled-list' });
      if (!recovered || catalogueFailed) throw new PluginError({ code: 'machine_target_unavailable' });
      return { needYou: 2 };
    },
  }, undefined, undefined, true);
  expect(catalogueReads).toBe(1);
  if (catalogueFailed) expect(mounted.text()).not.toContain('Social');
  else await mounted.getByRole('button', { name: 'Queue' });

  recovered = true;
  await readmitMachine(mounted);
  await mounted.getByRole('button', { name: catalogueFailed ? 'Queue' : 'Queue, 2 need you' });
  expect(catalogueReads).toBe(catalogueFailed ? 2 : 1);
});

it('keeps Site navigation available when the Home does not have Social', async () => {
  const openSurface = vi.fn();
  mounted = await mountSeoSurface(renderSurface, {
    executeAction: ({ action }) => {
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.keywordsList) return { items: [], nextCursor: null };
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID) return { items: SITES, nextCursor: null };
      throw new PluginError({ code: 'plugin_action_unavailable' });
    },
    openSurface,
  }, undefined, undefined, true);
  expect(mounted.text()).not.toContain('Social');
  await readmitMachine(mounted);
  expect(mounted.text()).not.toContain('Queue');
  expect(mounted.text()).not.toContain('Social');
  await mounted.pressByName('docs.fathom.dev, Weekly crawl');
  expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({ input: { siteId: SITES[1].id } }));
});

it('keeps the Social views reachable when the post history cannot be read', async () => {
  const openSurface = vi.fn();
  mounted = await mountSeoSurface(renderSurface, {
    executeAction: ({ action }) => {
      if (action === 'action.spec.get') return { id: 'happier.social/actions/scheduled-list' };
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.keywordsList) return { items: [], nextCursor: null };
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID) return { items: SITES, nextCursor: null };
      throw new PluginError({ code: 'plugin_action_unavailable' });
    },
    openSurface,
  });
  expect(mounted.text()).toContain('Social');
  for (const [label, subPath] of [['Published', 'published'], ['Replies', 'replies'], ['Campaigns', 'campaigns'], ['Queue', 'queue']] as const) {
    await mounted.pressByName(label);
    expect(openSurface).toHaveBeenLastCalledWith(expect.objectContaining({ subPath }));
  }
});

it.each([['column', renderSurface], ['page', renderGrowthPage]] as const)(
  'offers the host’s machine recovery on the Growth %s when its read needs a machine',
  async (_, surface) => {
    const addMachine = vi.fn();
    const readSitesResource = vi.fn();
    const presentationHost = {
      renderIcon: () => null,
      readMachineResourceRecovery: () => ({
        description: 'Add or connect a machine to use this here.',
        action: { label: 'Add a machine', onPress: addMachine },
      }),
    } satisfies Pick<PluginUiPresentationHost, 'renderIcon' | 'readMachineResourceRecovery'>;
    const mountWithRecovery: RenderSurface = context => cloneElement(surface(context) as ReactElement<Record<string, unknown>>, {
      presentationHost,
    });
    mounted = await mountSeoSurface(mountWithRecovery, { readSitesResource, executeAction: () => ({ items: [] }) },
      {}, undefined, false);
    await mounted.pressByName('Add a machine');
    expect(addMachine).toHaveBeenCalledOnce();
    expect(mounted.text()).not.toContain('Resource execution is unavailable');
    expect(await mounted.queryByRole('button', { name: 'Retry' })).toBeUndefined();
    expect(readSitesResource).not.toHaveBeenCalled();
  },
);

it.each([['column', renderSurface], ['page', renderGrowthPage]] as const)(
  'reads the Cloud Site inventory on the Growth %s without a machine',
  async (_, surface) => {
    const [site] = SITES;
    const { readSitesResource } = await siteInventory([site]);
    const declaration = plugin.manifest.contributes.resources.find(resource => resource.id === SEO_SITES_RESOURCE_ID);
    const store = createPluginUiResourceStore({ client: {
      readResource: (resource, options) => readSitesResource({ requestId: 'site-inventory', resource,
        signal: options?.signal ?? new AbortController().signal }),
    } });
    const mountWithAccountResource: RenderSurface = context => cloneElement(surface(context) as ReactElement<Record<string, unknown>>, {
      resourceStore: { ...store, requiresMachine: (resource: unknown) =>
        resource !== SEO_SITES_RESOURCE || declaration?.execution?.target !== 'account' },
    });
    mounted = await mountSeoSurface(mountWithAccountResource, {
      executeAction: ({ action }) => {
        if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.sitePlacement) {
          return { placement: { revision: 1, placement: { kind: 'cloud' } } };
        }
        if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.audit) return AUDIT;
        if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.gscReport) return REPORT;
        return { items: [] };
      },
    }, {}, undefined, false);
    await vi.waitFor(() => expect(mounted!.text()).toContain(site.displayName));
    expect(mounted.text()).not.toContain('Resource execution is unavailable');
  },
);

it('retries the site read without fetching Social history again', async () => {
  let siteReads = 0;
  let socialReads = 0;
  mounted = await mountSeoSurface(renderSurface, {
    executeAction: ({ action }) => {
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.keywordsList) return { items: [], nextCursor: null };
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID) {
        if (++siteReads === 1) throw new PluginError({ code: 'plugin_action_unavailable' });
        return { items: SITES, nextCursor: null };
      }
      socialReads++;
      return { needYou: 0 };
    },
  });
  await mounted.pressByName('Retry');
  expect(mounted.text()).toContain('docs.fathom.dev');
  expect(mounted.text()).toContain('Queue');
  expect(siteReads).toBe(2);
  expect(socialReads).toBe(1);
});

it('adds and opens a site with a Home Machine when Voice inventory is disabled', async () => {
  const { owner, put, readSitesResource } = await siteInventory();
  const openSurface = vi.fn();
  const machine = { machineId: 'machine-dev-box-2', serverId: 'server-main' };
  mounted = await mountSeoSurface(renderSurface, {
    readSitesResource,
    executeAction: ({ action, input, signal }) => {
      if (action === 'machines.list') throw new PluginError({ code: 'privacy_disabled', message: 'Voice Machine inventory is disabled.' });
      if (action === 'action.options.resolve') return {
        actionId: null, fieldPath: null, optionsSourceId: 'host-input:machine',
        options: [{ value: machine, label: 'dev-box-2' }],
      };
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.siteSave) {
        return owner.invokeAction(action.localId, input ?? null, {
          surface: 'ui', signal, chosenMachine: { machineId: machine.machineId, installationId: 'fixture' },
        });
      }
      return { items: [], nextCursor: null };
    },
    openSurface,
  });
  // The header is the column's name and its one control: a count of sites says nothing the list does not.
  expect(mounted.text()).not.toContain('Growth0');
  await mounted.pressByName('Add a site');
  await type('Site URL', 'https://fathom.dev');
  await type('Site name', 'fathom.dev');
  await mounted.pressByName('History Machine: dev-box-2');
  await act(async () => mounted!.kit.press(await mounted!.getByRole('menuitemradio', { name: 'dev-box-2' })));
  await mounted.pressByName('Add site');
  await vi.waitFor(() => mounted!.getByRole('button', { name: 'fathom.dev, No Search Console' }));
  expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    displayName: 'fathom.dev', baseUrl: 'https://fathom.dev/',
    serverId: machine.serverId, homeMachineId: machine.machineId,
  }), expect.objectContaining({ expectedRevision: 'absent' }));
  expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({
    view: { pluginId: SEO_PLUGIN_ID, localId: 'growth' }, input: { siteId: put.mock.calls[0]![0].id },
  }));
});
