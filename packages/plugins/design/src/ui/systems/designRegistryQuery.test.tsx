// @vitest-environment jsdom
import { act } from 'react';
import { beforeAll, describe, expect, it } from 'vitest';

import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { ProjectSourceV1 } from '@happier-dev/plugin-sdk/actions';
import type { RegistryListPageV1 } from '@happier-dev/plugin-sdk/resources';
import type { RegistrySourceDescriptorV1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiActionControlController, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import type { DesignSystemV1 } from '../../artifacts/designSystemV1.js';
import type { ExecuteDesignAction } from './DesignSystemCreate.js';
import type { DesignRegistryHost } from './DesignRegistryBrowser.js';
import type { DesignAppearanceSource } from '../designAppearance.js';
import type { DesignProjectSystemFlow } from '../designStudioRoutes.js';
import { mountDesignStudioView } from './mountDesignStudioViews.js';

const DESKTOP_LIGHT_APPEARANCE = { phone: false, mode: 'light', sideChatDocked: false, theme: SURFACE_CONTEXT_THEME_FIXTURE } as const;
const DESKTOP_LIGHT: DesignAppearanceSource = { current: () => DESKTOP_LIGHT_APPEARANCE, subscribe: () => () => {} };

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const source = (id: string, title: string): RegistrySourceDescriptorV1 => ({
    id, title, enabled: true, kinds: ['designSystem'], format: 'design-md', url: `https://github.com/example/${id}`,
    addedAt: 0, origin: { kind: 'user' }, removable: true,
});
const sources = [source('first', 'First catalog'), source('second', 'Second catalog')];
const commit = 'a'.repeat(40);
const savedSource: ProjectSourceV1 = {
    id: 'source', revision: 1, name: 'Project', audience: [], createdByAccountId: 'owner',
    attachments: [{ purpose: 'design_system', ref: { kind: 'design_system', artifactId: 'system' }, revision: { kind: 'pinned', bodyVersion: 1 } }],
};
const savedSystem: DesignSystemV1 = {
    v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '## Voice', tokenModes: [], provenance: [], specimens: [], assets: [],
};
function page(sourceId: string, titles: string[], nextCursor: string | null, total = titles.length): RegistryListPageV1 {
    return {
        sourceId, total, status: { state: 'ok', fetchedAt: 0 }, nextCursor,
        items: titles.map(title => ({ sourceId, itemId: title, kind: 'designSystem', title, version: commit })),
    };
}

async function mount(executeAction: ExecuteDesignAction, flow: DesignProjectSystemFlow, registryHost?: DesignRegistryHost, phone = false) {
    const container = document.createElement('div');
    document.body.append(container);
    const page = new AbortController();
    await act(async () => {
        const snapshot = phone ? { ...DESKTOP_LIGHT_APPEARANCE, phone } : DESKTOP_LIGHT_APPEARANCE;
        const appearance = { ...DESKTOP_LIGHT, current: () => snapshot };
        mountDesignStudioView({ element: container, executeAction, signal: page.signal, appearance, ...(registryHost ? { registryHost } : {}),
            view: { kind: 'project', serverId: 'server-1', project: { projectKey: 'project', name: 'Project', sourceId: savedSource.id },
                flow, onSaved() {}, onLeave() {} } });
    });
    return {
        container,
        button(name: string) {
            return [...container.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name);
        },
        async fillSearch(query: string) {
            const search = container.querySelector<HTMLInputElement>('input[aria-label="Search design systems"]')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query);
                search.dispatchEvent(new Event('input', { bubbles: true }));
            });
        },
        async unmount() {
            await act(async () => page.abort());
            container.remove();
        },
    };
}

/** The attached system as the host's `artifact.get` returns it. */
function savedSystemDocument() {
    const artifactId = savedSource.attachments![0]!.ref.artifactId;
    return { artifact: { artifactId, header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Saved system' }, body: JSON.stringify(savedSystem),
        ownerAccountId: 'account', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1, revision: { headerVersion: 1, bodyVersion: 1 } } };
}

const click = (button: HTMLButtonElement | undefined) => act(async () => {
    expect(button).toBeDefined();
    button!.click();
});

describe('Design registry demand', () => {
    it.each([false, true])('adds a detected registry through the physical host control (phone=%s)', async (phone) => {
        const added = source('added', 'Added catalog');
        const operations: unknown[] = [];
        let created = false;
        let press: (() => Promise<void>) | undefined;
        const registryHost: Pick<PluginUiHostApi, 'actionControl'> = {
            async actionControl(request, controller: PluginUiActionControlController) {
                press = async () => {
                    const prepared = await controller.prepare({ signal: new AbortController().signal });
                    if (!prepared) throw new Error('Expected the entered URL to prepare the Action');
                    operations.push([request.action, prepared.input]);
                    created = true;
                    controller.onSettled({ ok: true, result: { source: added, existing: false } });
                };
                return { dispose() { press = undefined; }, async update() {} };
            },
        };
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: savedSource, canManage: true };
            if (id === 'artifact.get') return savedSystemDocument();
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'artifact.list') return { items: [], nextCursor: null };
            if (id === 'registries.sources.list') return { sources: created ? [...sources, added] : sources };
            if (id === 'registries.items.list') return { pages: created ? [page('added', ['New Design System'], null)] : [] };
            operations.push([id, input]);
            if (id === 'registries.sources.detect') return { detected: { format: 'design-md', title: added.title, kinds: added.kinds } };
            throw new Error(id);
        };
        const view = await mount(executeAction, 'registry', registryHost, phone);
        try {
            // One search row: the field filters as it is typed, and Add URL sits at its end.
            expect(view.button('Search')).toBeUndefined();
            expect(view.button('Add URL')?.closest('.dss-stb')?.querySelector('input[aria-label="Search design systems"]')).not.toBeNull();
            await click(view.button('Add URL'));
            const input = view.container.querySelector<HTMLInputElement>('input[type="url"]')!;
            input.value = added.url;
            expect(operations).toEqual([]);
            expect(press).toBeDefined();
            await act(async () => press!());
            expect(operations).toEqual([
                ['registries.sources.detect', { url: added.url, kind: 'designSystem' }],
                ['registries.sources.create', { url: added.url, title: added.title, kinds: ['designSystem'] }],
            ]);
            expect(view.button('Import New Design System')).toBeDefined();
        } finally { await view.unmount(); }
    });

    it('says why the Home refused an added registry', async () => {
        let press: (() => Promise<void>) | undefined;
        const executeAction: ExecuteDesignAction = async id => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: savedSource, canManage: true };
            if (id === 'artifact.get') return savedSystemDocument();
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'artifact.list') return { items: [], nextCursor: null };
            if (id === 'registries.sources.list') return { sources };
            if (id === 'registries.items.list') return { pages: [] };
            if (id === 'registries.sources.detect') return { detected: { format: 'design-md', title: 'Added', kinds: ['designSystem'] } };
            throw new Error(id);
        };
        const view = await mount(executeAction, 'registry', {
            version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
            presentActionFailure: async () => ({ reason: 'You are offline.', nextStep: null, recovery: null }),
            async actionControl(_request, controller) {
                press = async () => {
                    await controller.prepare({ signal: new AbortController().signal });
                    controller.onSettled({ ok: false, errorCode: 'network_error', error: 'network_error' });
                };
                return { dispose() {}, async update() {} };
            },
        });
        try {
            await click(view.button('Add URL'));
            view.container.querySelector<HTMLInputElement>('input[type="url"]')!.value = 'https://github.com/team/designs';
            await act(async () => { await press!(); });
            expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('You are offline.');
            expect(view.button('Add URL')).toBeUndefined();
        } finally { await view.unmount(); }
    });

    it('opens the registry drawer on demand and can attach an item after the first page', async () => {
        const calls: unknown[] = [];
        let sourceReads = 0;
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'artifact.list') return { items: [], nextCursor: null };
            if (id === 'registries.sources.list') { sourceReads += 1; return { sources }; }
            if (id !== 'registries.items.list') throw new Error(id);
            calls.push(input);
            return { pages: calls.length > 1 ? [page('first', ['Eight'], null, 8)] : [page('first', ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'], 'first-more', 8)] };
        };
        const view = await mount(executeAction, 'create');
        try {
            expect(calls).toEqual([]);
            expect(sourceReads).toBe(0);
            await click(view.button('Registry'));
            expect(calls).toEqual([{ kind: 'designSystem' }]);
            expect(sourceReads).toBe(1);
            const choices = () => [...view.container.querySelectorAll('[aria-label="Design systems"] button')];
            expect(choices()).toHaveLength(7);
            await click(view.button('Load more'));
            expect(calls[1]).toEqual({ kind: 'designSystem', sourceIds: ['first'], cursor: 'first-more' });
            expect(choices()).toHaveLength(8);
            await click(choices().at(-1) as HTMLButtonElement);
            await click(view.button('Add'));
            expect(view.container.textContent).toContain('Eight');
            expect(view.container.querySelector('[aria-label="Design systems"]')).toBeNull();
        } finally {
            await view.unmount();
        }
    });

    it.each(['registry', 'create'] as const)('recovers the failed catalog for the current search in %s', async flow => {
        const lists: unknown[] = [];
        let recovered = false;
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: savedSource, canManage: true };
            if (id === 'artifact.get') return savedSystemDocument();
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'artifact.list') return { items: [], nextCursor: null };
            if (id === 'registries.sources.list') return { sources };
            if (id !== 'registries.items.list') throw new Error(id);
            lists.push(input);
            if (recovered && typeof input === 'object' && input !== null && !Array.isArray(input) && input.refresh === true) {
                return { pages: [page('second', ['Recovered design'], null)] };
            }
            return { pages: [page('first', ['Healthy design'], null),
                { ...page('second', [], null), status: { state: 'unreachable' } }] };
        };
        const view = await mount(executeAction, flow);
        try {
            if (flow === 'create') await click(view.button('Registry'));
            await view.fillSearch('design');
            expect(view.container.querySelector('[role=alert]')?.textContent).toContain('Second catalog');
            expect(view.container.textContent).toContain('Healthy design');
            recovered = true;
            await view.fillSearch('design ');
            expect(lists).toEqual([{ kind: 'designSystem' }, { kind: 'designSystem', query: 'design' }]);
            await click(view.button('Try again'));
            expect(lists.at(-1)).toEqual({ kind: 'designSystem', query: 'design', sourceIds: ['second'], refresh: true });
            expect(lists).toHaveLength(3);
            expect(view.container.querySelector('[role=alert]')).toBeNull();
            expect(view.container.textContent).toContain('Recovered design');
            expect(view.container.textContent).toContain('Healthy design');
        } finally {
            await view.unmount();
        }
    });

    it('reads source labels once, pages only the selected source, and ignores a superseded search', async () => {
        const lists: { input: unknown; signal: AbortSignal }[] = [];
        let sourceReads = 0;
        const stale = Promise.withResolvers<unknown>();
        const fresh = Promise.withResolvers<unknown>();
        const executeAction: ExecuteDesignAction = async (id, input, { signal }) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: savedSource, canManage: true };
            if (id === 'artifact.get') return savedSystemDocument();
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'artifact.list') return { items: [], nextCursor: null };
            if (id === 'registries.sources.list') { sourceReads += 1; return { sources }; }
            if (id !== 'registries.items.list') throw new Error(id);
            lists.push({ input, signal });
            if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Expected a list request.');
            if (input.query === 'first draft') return stale.promise;
            if (input.query === 'new search') return fresh.promise;
            if (input.query === 'empty') return { pages: [page('second', [], null)] };
            if (input.query === 'unavailable') throw new Error('The catalog service could not be reached.');
            if (input.cursor === 'second-more') return { pages: [page('second', ['Second next'], null, 2)] };
            return { pages: [page('first', ['First initial'], 'first-more', 2), page('second', ['Second initial'], 'second-more', 2)] };
        };
        const view = await mount(executeAction, 'registry');
        try {
            // The registry flow opens on its browser: one source-label read, then pages only on demand.
            expect(sourceReads).toBe(1);
            await click(view.button('Second catalog 2'));
            await click(view.button('Load more'));
            expect(lists.map(call => call.input)).toEqual([
                { kind: 'designSystem' }, { kind: 'designSystem', sourceIds: ['second'], cursor: 'second-more' },
            ]);
            const previousRows = [view.button('Import Second initial'), view.button('Import Second next')];
            expect(previousRows.filter(row => row?.isConnected)).toHaveLength(2);
            expect(view.button('Load more')).toBeUndefined();
            await view.fillSearch('first draft');
            expect(lists).toHaveLength(3);
            expect(lists.at(-1)?.input).toEqual({ kind: 'designSystem', query: 'first draft', sourceIds: ['second'] });
            expect(previousRows.filter(row => row?.isConnected)).toHaveLength(2);
            // A trailing space is the same search: nothing is asked again.
            await view.fillSearch('first draft ');
            expect(lists).toHaveLength(3);
            await view.fillSearch('new search');
            expect(lists.at(-1)?.input).toEqual({ kind: 'designSystem', query: 'new search', sourceIds: ['second'] });
            expect(lists.at(-2)?.signal.aborted).toBe(true);
            expect(view.container.querySelector('[role=status]')?.textContent).toContain('Loading');
            expect(view.container.textContent).not.toContain('No design systems match.');
            expect(previousRows.filter(row => row?.isConnected)).toHaveLength(2);
            await act(async () => fresh.resolve({ pages: [page('second', ['Current match'], null)] }));
            await act(async () => stale.resolve({ pages: [page('second', ['Superseded match'], null)] }));
            expect(previousRows.filter(row => row?.isConnected)).toHaveLength(0);
            expect(view.button('Import Current match')).toBeDefined();
            expect(view.button('Import Superseded match')).toBeUndefined();
            expect(view.button('Import Second next')).toBeUndefined();
            expect(view.button('Second catalog 1')).toBeDefined();
            expect(view.button('First catalog')).toBeDefined();
            await view.fillSearch('empty');
            expect(view.container.textContent).toContain('No design systems match.');
            await view.fillSearch('unavailable');
            expect(view.container.querySelector('[role=alert]')?.textContent).toBe('The catalog service could not be reached.');
            expect(view.container.textContent).not.toContain('No design systems match.');
            expect(sourceReads).toBe(1);
        } finally {
            await view.unmount();
        }
    });
});
