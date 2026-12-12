// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { renderSurface } from './GrowthColumnSurface.js';
import { SITES } from './fixtures.testSupport.js';
import { mountSeoSurface, type MountedSeo } from './mount.testSupport.js';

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

it('opens Sites and Posts using the Site and Social Action results', async () => {
  const openSurface = vi.fn();
  const socialInputs: (JsonValue | undefined)[] = [];
  mounted = await mountSeoSurface(renderSurface, {
    executeAction: ({ action, input }) => {
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.sitesList) {
        return input && typeof input === 'object' && 'cursor' in input
          ? { items: [SITES[1]], nextCursor: null }
          : { items: [SITES[0]], nextCursor: 'next-site' };
      }
      expect(action).toEqual({ pluginId: 'happier.social', localId: 'scheduled-list' });
      socialInputs.push(input);
      if (input && typeof input === 'object' && 'cursor' in input) return {
        items: [
          { outcome: null, automation: { enabled: true, missedSchedules: [{ triggerId: 'missed' }] } },
          { outcome: null, automation: { enabled: false, missedSchedules: [{ triggerId: 'cancelled' }] } },
        ], nextCursor: null,
      };
      return { items: [
        { outcome: { status: 'failed' }, automation: null },
        { outcome: { status: 'published' }, automation: null },
        { outcome: null, automation: { enabled: true } },
      ], nextCursor: 'next-post' };
    },
    openSurface,
  }, { siteId: SITES[0].id });
  expect(mounted.text()).toContain('Social');
  await mounted.pressByName('docs.fathom.dev, Weekly crawl');
  await mounted.pressByName('Queue, 2 need you');
  await mounted.pressByName('Replies');
  expect(openSurface.mock.calls.map(([request]) => ({ view: request.view, input: request.input }))).toEqual([
    { view: { pluginId: SEO_PLUGIN_ID, localId: 'growth' }, input: { siteId: SITES[1].id } },
    { view: { pluginId: 'happier.social', localId: 'posts' }, input: { view: 'queue' } },
    { view: { pluginId: 'happier.social', localId: 'posts' }, input: { view: 'replies' } },
  ]);
  expect(socialInputs).toEqual([{}, { cursor: 'next-post' }]);
});

it('keeps Site navigation available when the Social Action is unavailable', async () => {
  const openSurface = vi.fn();
  mounted = await mountSeoSurface(renderSurface, {
    executeAction: ({ action }) => {
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID && action.localId === SEO_ACTION_IDS.keywordsList) return { items: [], nextCursor: null };
      if (typeof action === 'object' && action.pluginId === SEO_PLUGIN_ID) return { items: SITES, nextCursor: null };
      throw new PluginError({ code: 'plugin_action_unavailable' });
    },
    openSurface,
  });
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
  await mounted.pressByName('Published');
  expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({ input: { view: 'published' } }));
});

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
      return { items: [], nextCursor: null };
    },
  });
  await mounted.pressByName('Retry');
  expect(mounted.text()).toContain('docs.fathom.dev');
  expect(mounted.text()).toContain('Queue');
  expect(siteReads).toBe(2);
  expect(socialReads).toBe(1);
});

it('adds and opens a site with a Home Machine when Voice inventory is disabled', async () => {
  const openSurface = vi.fn();
  const saveSite = vi.fn((input: JsonValue | undefined) => ({ site: SITES[0] }));
  const machine = { machineId: 'machine-dev-box-2', serverId: 'server-main' };
  mounted = await mountSeoSurface(renderSurface, {
    executeAction: ({ action, input }) => {
      if (action === 'machines.list') throw new PluginError({ code: 'privacy_disabled', message: 'Voice Machine inventory is disabled.' });
      if (action === 'action.options.resolve') return {
        actionId: null, fieldPath: null, optionsSourceId: 'host-input:machine',
        options: [{ value: machine, label: 'dev-box-2' }],
      };
      if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.sitesList) return { items: [], nextCursor: null };
      if (typeof action === 'object' && action.localId === SEO_ACTION_IDS.siteSave) return saveSite(input);
      return { items: [], nextCursor: null };
    },
    openSurface,
  });
  // The header is the column's name and its one control: a count of sites says nothing the list does not.
  expect(mounted.text()).not.toContain('Growth0');
  await mounted.pressByName('Add a site');
  await type('Site URL', 'fathom.dev');
  await type('Site name', 'fathom.dev');
  await mounted.pressByName('History Machine');
  await act(async () => mounted!.kit.press(await mounted!.getByRole('menuitemradio', { name: 'dev-box-2' })));
  await mounted.pressByName('Add site');
  expect(saveSite).toHaveBeenCalledWith(expect.objectContaining({ serverId: machine.serverId, homeMachineId: machine.machineId }));
  expect(mounted.text()).toContain(SITES[0].displayName);
  expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({
    view: { pluginId: SEO_PLUGIN_ID, localId: 'growth' }, input: { siteId: SITES[0].id },
  }));
});
