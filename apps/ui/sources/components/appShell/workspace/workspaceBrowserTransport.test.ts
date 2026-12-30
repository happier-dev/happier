/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import { bindWorkspaceBrowserHistory, createWorkspaceBrowserTransport, installWorkspaceBrowserHistory } from './workspaceBrowserTransport';
import { createAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import { expandAgentRoutingIdAliases } from '@happier-dev/agents/runtime/identity/routing';
import { createWorkspaceNavigationAdapter } from './workspaceNavigationAdapter';
import { createWorkspaceState, reduceWorkspaceState } from './workspaceState';
import { resolveCompactAppDestinations } from '../destinations/compactAppDestinationCatalog';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { runUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { trackBrowserHistoryNavigation } from '@/utils/navigation/browserHistoryNavigation';

installPanelCommonModuleMocks();
// Browser navigation never renders Markdown; fail on use of this vendor/native SDK boundary.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in workspace browser test'); },
}));
// Recipient-envelope HTTP/process APIs are outside this deterministic browser owner harness.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unavailable = () => { throw new Error('Unexpected recipient-envelope API in workspace browser test'); };
    return { createSessionDataKeyEnvelopeClient: unavailable, readSessionDataKeyEnvelopeCollectionPage: unavailable,
        prepareSessionDataKeyEnvelopesForScope: unavailable, prepareSessionDataKeyEnvelopesDetached: unavailable };
});

describe('workspace browser URL transport', () => {
    it('restores Home when the Expo root mirror reuses its preceding Settings entry ID', async () => {
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [] });
        const expoEntryId = 'expo:settings';
        window.history.pushState({ id: expoEntryId }, '', '/settings/appearance');
        let layout = createWorkspaceState({ id: 'tab', target: { kind: 'newTab', params: {} }, pinned: false, preview: true });
        let id = 0;
        const href = () => window.location.pathname + window.location.search + window.location.hash;
        const transport = createWorkspaceBrowserTransport({
            history: window.history, getHref: href, createId: () => `workspace:${++id}`,
            mirror: url => {
                // Expo retains its focused entry's ID on replace, even after the
                // workspace pushed a different native browser entry for Home.
                if (url === '/') window.history.replaceState({ id: expoEntryId }, '', url);
            },
            accept: (url, entry, position) => adapter.acceptUrl(url, entry, position),
        });
        const adapter = createWorkspaceNavigationAdapter({
            getCatalog: () => catalog, getState: () => layout,
            dispatch: action => { layout = reduceWorkspaceState(layout, action); },
            transport, createId: () => `tab:${++id}`, onChange: () => {},
        });
        const selected = () => layout.tabs[layout.groups[layout.focusedGroupId].activeTabId];
        let traversed = createDeferred<void>();
        const unbind = bindWorkspaceBrowserHistory({ acceptPopState: (state, event) => {
            const accepted = transport.acceptPopState(state, event);
            traversed.resolve();
            return accepted;
        } });
        const traverse = async (direction: -1 | 1) => {
            traversed = createDeferred<void>();
            adapter.step(direction);
            await traversed.promise;
        };
        try {
            adapter.initialize(href());
            const settings = selected();
            expect(adapter.openHref('/', { section: true })).toBe(true);
            const home = selected();
            expect(home.target.kind).toBe('sessions');
            expect(adapter.openHref('/session/A1')).toBe(true);
            const session = selected();
            expect(session.target.kind).toBe('session');

            await traverse(-1);
            expect(href()).toBe('/');
            expect(selected()).toEqual(home);
            await traverse(1);
            expect(href()).toBe('/session/A1');
            expect(selected()).toEqual(session);
            await traverse(-1);
            await traverse(-1);
            expect(href()).toBe('/settings/appearance');
            expect(selected()).toEqual(settings);
        } finally {
            unbind();
            transport.enterHref('/', true);
        }
    });

    it('retains admitted Settings URLs through Expo parent mirrors and permits real navigation away', () => {
        window.history.replaceState({ id: 'initial' }, '', '/settings/agents');
        installWorkspaceBrowserHistory();
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [] });
        let layout = createWorkspaceState({ id: 'A', target: { kind: 'settings', params: {} }, pinned: false, preview: false });
        let id = 0;
        const href = () => window.location.pathname + window.location.search + window.location.hash;
        const transport = createWorkspaceBrowserTransport({
            history: window.history, getHref: href, createId: () => `mirror:${++id}`,
            // React Navigation's observed createMemoryHistory.replace shape.
            mirror: () => window.history.replaceState({ id: window.history.state.id }, '', '/'),
            accept: (url, entry, position) => adapter.acceptUrl(url, entry, position),
        });
        const adapter = createWorkspaceNavigationAdapter({
            getCatalog: () => catalog, getState: () => layout,
            dispatch: action => { layout = reduceWorkspaceState(layout, action); },
            transport, createId: () => `tab:${++id}`, onChange: () => {},
        });
        adapter.initialize(href());
        const qualifiedId = expandAgentRoutingIdAliases(['claude']).find(value => value !== 'claude')!;
        const destinations = [
            `/settings/agents/${encodeURIComponent(qualifiedId)}`,
            createAgentSettingsRoute({ agentId: qualifiedId, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }).replace('/(app)', ''),
            '/settings/appearance', '/settings/providers', '/settings/agents/custom',
        ];
        try {
            for (const destination of destinations) {
                expect(adapter.openHref(destination)).toBe(true);
                expect(href()).toBe(destination);
                // Later asynchronous useLinking publications must obey the same owner.
                window.history.replaceState({ id: window.history.state.id }, '', '/');
                expect(href()).toBe(destination);
            }
            expect(adapter.openHref('/not-a-workspace-destination')).toBe(false);
            expect(adapter.openHref('/plugins/not-installed/private')).toBe(false);
            expect(href()).toBe(destinations.at(-1));
            // An unadmitted entry does not acquire retention or block Expo's fallback.
            transport.enterHref('/not-a-workspace-destination', false);
            expect(href()).toBe('/');
            expect(adapter.openHref('/')).toBe(true);
            expect(href()).toBe('/');
            window.history.pushState({ id: 'reloaded-detail' }, '', destinations[0]);
            expect(transport.acceptPopState(window.history.state)).toBe(true);
            expect(href()).toBe(destinations[0]);
        } finally {
            transport.enterHref('/', true);
        }
    });
    it('lets a phone leave a Session Details address for Chat of the same Session', () => {
        const href = () => window.location.pathname + window.location.search;
        const details = '/session/s1/details?details=computer&serverId=home-a';
        window.history.replaceState({ id: 'details' }, '', details);
        installWorkspaceBrowserHistory();
        const transport = createWorkspaceBrowserTransport({
            history: window.history, getHref: href, createId: () => 'details-entry', mirror: () => {}, accept: () => true,
        });
        try {
            transport.retainCurrentHref();
            // The parent of the page that is still mounting names nothing new.
            window.history.replaceState({ id: 'details' }, '', '/session/s1?serverId=home-a');
            expect(href()).toBe(details);
            window.history.replaceState({ id: 'details' }, '', '/session/s1?mobileSurface=chat&serverId=home-a');
            expect(href()).toBe('/session/s1?mobileSurface=chat&serverId=home-a');
        } finally {
            transport.enterHref('/', true);
        }
    });

    it('returns a reloaded phone Details page to the Files address that opened it', async () => {
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [] });
        const files = '/session/reopen?mobileSurface=browse';
        const details = '/session/reopen/details?details=file&path=prices.xlsx';
        let id = 0;
        const href = () => window.location.pathname + window.location.search;
        const mount = () => {
            let layout = createWorkspaceState({ id: 'tab', target: { kind: 'newTab', params: {} }, pinned: false, preview: true });
            const transport = createWorkspaceBrowserTransport({
                history: window.history, getHref: href, createId: () => `workspace:${++id}`,
                mirror: (url) => window.history.replaceState({ id: 'expo' }, '', url),
                accept: (url, entry, position) => adapter.acceptUrl(url, entry, position),
            });
            const adapter = createWorkspaceNavigationAdapter({
                getCatalog: () => catalog, getState: () => layout,
                dispatch: action => { layout = reduceWorkspaceState(layout, action); },
                transport, createId: () => `tab:${++id}`, onChange: () => {},
            });
            adapter.initialize(href());
            return { adapter, transport, selected: () => layout.tabs[layout.groups[layout.focusedGroupId].activeTabId] };
        };
        installWorkspaceBrowserHistory();
        window.history.pushState({ id: 'files' }, '', files);
        const first = mount();
        expect(first.adapter.openHref(details, { retainSourceTab: true })).toBe(true);
        expect(first.adapter.canReturnToRetained(first.selected().id)).toBe(true);

        const reloaded = mount();
        const traversed = createDeferred<void>();
        const unbind = bindWorkspaceBrowserHistory({ acceptPopState: (state, event) => {
            const accepted = reloaded.transport.acceptPopState(state, event);
            traversed.resolve();
            return accepted;
        } });
        try {
            expect(reloaded.selected().target.kind).toBe('sessionDetails');
            expect(reloaded.adapter.canReturnToRetained(reloaded.selected().id)).toBe(true);
            reloaded.adapter.step(-1);
            await traversed.promise;
            expect(href()).toBe(files);
            expect(reloaded.selected().target.params.mobileSurface).toBe('browse');

            // A new address entry may still have native Back history with no Files opener.
            window.history.pushState({ id: 'address' }, '', details);
            const addressed = mount();
            expect(addressed.adapter.canGoBack).toBe(true);
            expect(addressed.adapter.canReturnToRetained(addressed.selected().id)).toBe(false);
        } finally {
            unbind();
            reloaded.transport.enterHref('/', true);
        }
    });

    it('enables Forward after pushing a detail and returning with Previous', () => {
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [] });
        let layout = createWorkspaceState({ id: 'A', target: { kind: 'session', params: { id: 'A1' } }, pinned: false, preview: false });
        const entries: Array<{ state: unknown; href: string }> = [{ state: { id: 'initial' }, href: '/session/A1' }];
        let position = 0;
        let id = 0;
        const browser = {
            get state() { return entries[position].state; },
            pushState(state: unknown, _title: string, href?: string | URL | null) {
                entries.splice(position + 1);
                entries.push({ state, href: String(href) });
                position++;
            },
            replaceState(state: unknown, _title: string, href?: string | URL | null) {
                entries[position] = { state, href: href ? String(href) : entries[position].href };
            },
            go(delta: number) {
                if (position + delta < 0 || position + delta >= entries.length) return;
                position += delta;
                transport.acceptPopState(browser.state);
            },
        };
        const stopTracking = trackBrowserHistoryNavigation(browser, () => {});
        const transport = createWorkspaceBrowserTransport({
            history: browser, getHref: () => entries[position].href, createId: () => `browser:${++id}`,
            mirror: () => {},
            accept: (href, entry, index) => adapter.acceptUrl(href, entry, index),
        });
        const adapter = createWorkspaceNavigationAdapter({
            getCatalog: () => catalog, getState: () => layout,
            dispatch: action => { layout = reduceWorkspaceState(layout, action); },
            transport, createId: () => `tab:${++id}`, onChange: () => {},
        });
        try {
            adapter.initialize('/session/A1');
            adapter.openHref('/session/A2');
            expect(adapter.canGoForward).toBe(false);
            adapter.step(-1);
            expect(entries[position].href).toBe('/session/A1');
            expect(adapter.canGoForward).toBe(true);
            adapter.step(1);
            expect(entries[position].href).toBe('/session/A2');
        } finally { stopTracking(); }
    });
    it.each([false, true])('pops retained entries after reload and restores guarded Forward without replacing them (dirty before readmission=%s)', async dirtyBeforeReadmission => {
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [] });
        const entries: Array<{ state: unknown; href: string }> = [{ state: { id: 'initial' }, href: '/session/A1' }];
        let position = 0;
        let id = 0;
        const decision = createDeferred<'discard'>();
        const guard = { isDirtyRef: { current: false }, requestDecision: () => decision.promise, tag: 'reloaded-browser-transport' };
        let guarded: ReturnType<typeof runUnsavedChangesGuard> = true;
        let transport: ReturnType<typeof createWorkspaceBrowserTransport>;
        const browser = {
            get state() { return entries[position].state; },
            pushState(state: unknown, _title: string, href?: string | URL | null) {
                entries.splice(position + 1);
                entries.push({ state, href: String(href) });
                position++;
            },
            replaceState(state: unknown, _title: string, href?: string | URL | null) {
                entries[position] = { state, href: href ? String(href) : entries[position].href };
            },
            go(delta: number) {
                const next = position + delta;
                // Like native history.go, an out-of-range traversal emits no popstate.
                if (next < 0 || next >= entries.length) return;
                position = next;
                transport.acceptPopState(browser.state);
            },
        };
        let stopTracking = trackBrowserHistoryNavigation(browser, () => {});
        const mount = () => {
            let layout = createWorkspaceState({ id: 'A', target: { kind: 'session', params: { id: 'A1' } }, pinned: false, preview: false });
            transport = createWorkspaceBrowserTransport({
                history: browser, getHref: () => entries[position].href, createId: () => `browser:${++id}`,
                mirror: () => {},
                accept: (href, entry, index) => adapter.acceptUrl(href, entry, index),
                needsGuard: () => guard.isDirtyRef.current,
                guard: (_direction, proceed) => {
                    guarded = runUnsavedChangesGuard(guard, proceed);
                    return guarded;
                },
            });
            const adapter = createWorkspaceNavigationAdapter({
                getCatalog: () => catalog, getState: () => layout,
                dispatch: action => { layout = reduceWorkspaceState(layout, action); },
                transport, createId: () => `tab:${++id}`, onChange: () => {},
            });
            adapter.initialize(entries[position].href);
            return adapter;
        };
        const original = mount();
        original.openHref('/session/A2');
        original.openHref('/session/A3');
        if (dirtyBeforeReadmission) original.step(-1);
        const baseline = entries.map(entry => ({ ...entry }));
        stopTracking();
        stopTracking = trackBrowserHistoryNavigation(browser, () => {});
        try {
            const reloaded = mount();
            expect(reloaded.history.index).toBe(0);
            expect(reloaded.canGoBack).toBe(true);
            if (dirtyBeforeReadmission) {
                guard.isDirtyRef.current = true;
                reloaded.step(1);
                expect(position).toBe(1);
                expect(reloaded.history.index).toBe(0);
                expect(reloaded.history.entries.map(entry => entry.target.params.id)).toEqual(['A2']);
                expect(entries).toEqual(baseline);
                decision.resolve('discard');
                await guarded;
                expect(position).toBe(2);
                expect(entries[position].href).toBe('/session/A3');
                expect(reloaded.history.entries.map(entry => entry.target.params.id)).toEqual(['A2', 'A3']);
                expect(entries).toEqual(baseline);
                return;
            }
            reloaded.step(-1);
            expect(entries[position].href).toBe('/session/A2');
            reloaded.step(-1);
            expect(entries[position].href).toBe('/session/A1');
            expect(entries).toEqual(baseline);
            guard.isDirtyRef.current = true;
            reloaded.step(1);
            expect(entries[position].href).toBe('/session/A1');
            expect(entries).toEqual(baseline);
            decision.resolve('discard');
            await guarded;
            expect(entries[position].href).toBe('/session/A2');
            expect(entries).toEqual(baseline);
        } finally { stopTracking(); }
    });
    it.each([
        { case: 'a single Back that keeps the editor draft', delta: -1, keepsDraft: true, prompts: false },
        { case: 'a single Back that leaves the editor', delta: -1, keepsDraft: false, prompts: true },
        { case: 'a multi-entry Back that leaves the editor', delta: -2, keepsDraft: true, prompts: true },
    ])('restores the current browser entry and applies the draft decision for $case', async ({ delta, keepsDraft, prompts }) => {
        const entries = [{ state: { id: 'initial' }, href: '/session/A1' }];
        let position = 0;
        let nextId = 0;
        const decision = createDeferred<'discard'>();
        const requestDecision = vi.fn(() => decision.promise);
        const guard = { isDirtyRef: { current: true }, requestDecision,
            canLeaveHistoryWithoutDiscard: () => keepsDraft, tag: 'browser-transport' };
        let guarded: ReturnType<typeof runUnsavedChangesGuard> = true;
        const accepted: string[] = [];
        const browser = {
            get state() { return entries[position].state; },
            pushState(state: { id: string }, _title: string, href?: string | URL | null) {
                entries.splice(position + 1);
                entries.push({ state, href: String(href) });
                position++;
            },
            replaceState(state: { id: string }, _title: string, href?: string | URL | null) {
                entries[position] = { state, href: String(href) };
            },
            go(delta: number) { position += delta; transport.acceptPopState(browser.state); },
        };
        const transport = createWorkspaceBrowserTransport({
            history: browser, getHref: () => entries[position].href,
            mirror: () => {}, createId: () => `id:${++nextId}`,
            accept: (href) => { accepted.push(href); },
            guard: (_direction: -1 | 1, proceed: () => void, intent?: 'traversal') => {
                guarded = runUnsavedChangesGuard(guard, proceed, intent);
                return guarded;
            },
        });
        const entry = { tabId: 'A', groupId: 'group:1', target: { kind: 'session', params: { id: 'A1' } } };
        transport.commit('/session/A1', entry, true, 0);
        transport.commit('/session/A2', { ...entry, target: { kind: 'session', params: { id: 'A2' } } }, false, 1);
        transport.commit('/session/A3', { ...entry, target: { kind: 'session', params: { id: 'A3' } } }, false, 2);
        browser.go(delta);
        const destination = delta === -1 ? '/session/A2' : '/session/A1';
        if (prompts) {
            expect(entries[position].href).toBe('/session/A3');
            expect(accepted).toEqual([]);
            decision.resolve('discard');
            await guarded;
        }
        expect(requestDecision).toHaveBeenCalledTimes(prompts ? 1 : 0);
        expect(accepted).toEqual([destination]);
        expect(entries[position].href).toBe(destination);
        expect(entries).toHaveLength(3);
        expect(guard.isDirtyRef.current).toBe(!prompts);
    });
    it('uses browser Back and app Forward to restore exact entries, including a closed tab', () => {
        const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [{
            id: 'plugin:acme.notes:notes', pluginId: 'acme.notes', descriptorId: 'notes', localId: 'notes',
            label: 'Notes', icon: 'note', order: 40, disabledReason: null,
            placement: {} as NonNullable<Parameters<typeof resolveCompactAppDestinations>[0]['pages'][number]>['placement'],
            target: { kind: 'app' },
            visible: true,
            routePath: '/plugins/acme.notes/notes',
        }] });
        let layout = createWorkspaceState({ id: 'A', target: { kind: 'session', params: { id: 'A1', serverId: 'home-a' } }, pinned: false, preview: false });
        const entries: Array<{ state: unknown; href: string }> = [{ state: { id: 'expo-initial' }, href: '/session/A1?serverId=home-a' }];
        let position = 0;
        let id = 0;
        const mirrors: string[] = [];
        const browser = {
            get state() { return entries[position].state; },
            pushState(state: unknown, _title: string, href?: string | URL | null) {
                entries.splice(position + 1);
                entries.push({ state, href: String(href) });
                position++;
            },
            replaceState(state: unknown, _title: string, href?: string | URL | null) {
                entries[position] = { state, href: href ? String(href) : entries[position].href };
            },
            go(delta: number) {
                position += delta;
                transport.acceptPopState(entries[position].state);
            },
        };
        const transport = createWorkspaceBrowserTransport({
            history: browser, getHref: () => entries[position].href,
            createId: () => `browser:${++id}`,
            mirror: href => { mirrors.push(href); },
            accept: (href, entry, index) => adapter.acceptUrl(href, entry, index),
        });
        const adapter = createWorkspaceNavigationAdapter({
            getCatalog: () => catalog, getState: () => layout,
            dispatch: (action) => { layout = reduceWorkspaceState(layout, action); },
            transport, createId: () => `tab:${++id}`, onChange: () => {},
        });
        adapter.initialize(entries[position].href);
        adapter.openHref('/session/A2?serverId=home-a', { tabId: 'A' });
        adapter.openHref('/settings/appearance', { mode: 'newTab' });
        adapter.openHref('/session/A1?serverId=home-a', { tabId: 'A' });
        expect(adapter.history.index).toBe(3);
        browser.go(-1);
        expect(layout.groups[layout.focusedGroupId].activeTabId).not.toBe('A');
        expect(entries[position].href).toBe('/settings/appearance');
        adapter.closeTab('group:1', 'A');
        browser.go(-1);
        expect(layout.tabs.A).toMatchObject({ preview: true, target: { params: { id: 'A2', serverId: 'home-a' } } });
        adapter.step(1);
        expect(entries[position].href).toBe('/settings/appearance');
        expect(entries).toHaveLength(4);
        expect(mirrors.at(-1)).toBe('/settings/appearance');
        // Unknown ids at an admitted URL are reconstructed after a document reload.
        expect(transport.acceptPopState({ id: 'foreign' })).toBe(true);
        const currentHref = entries[position].href;
        entries[position].href = '/not-a-workspace-destination';
        expect(transport.acceptPopState({ id: 'outside-workspace' })).toBe(false);
        entries[position].href = currentHref;
        // Expo may ingest a deep link before the provider observes its URL.
        browser.pushState({ id: 'external-link' }, '', '/session/C1?serverId=home-c');
        adapter.acceptUrl('/session/C1?serverId=home-c');
        expect(entries).toHaveLength(4);
        adapter.step(-1);
        expect(entries[position].href).toBe('/settings/appearance');
        adapter.step(1);
        expect(layout.tabs[layout.groups[layout.focusedGroupId].activeTabId].target.params).toEqual({ id: 'C1', serverId: 'home-c' });
        expect(adapter.history.index).toBe(3);
        adapter.openHref('/plugins/acme.notes/notes/first', { mode: 'newTab' });
        const historicalTabId = layout.groups[layout.focusedGroupId].activeTabId;
        adapter.openHref('/session/D1?serverId=home-a', { tabId: historicalTabId });
        adapter.openHref('/session/E1?serverId=home-a', { mode: 'splitRight',
            availableSizePx: 1000, minimumFirstSizePx: 320, minimumSecondSizePx: 320 });
        adapter.openHref('/plugins/acme.notes/notes/second', { mode: 'newTab' });
        const liveTabId = layout.groups[layout.focusedGroupId].activeTabId;
        const liveGroupId = layout.focusedGroupId;
        browser.go(-3);
        expect(layout.focusedGroupId).toBe(liveGroupId);
        expect(layout.groups[liveGroupId].activeTabId).toBe(liveTabId);
        expect(layout.tabs[liveTabId].target.params.subPath).toBe('first');
        expect(Object.values(layout.tabs).filter((tab) => tab.target.kind === 'plugin:acme.notes:notes')).toHaveLength(1);
        expect(entries[position].href).toBe('/plugins/acme.notes/notes/first');
        adapter.step(1);
        expect(layout.tabs[layout.groups[layout.focusedGroupId].activeTabId].target.params.id).toBe('D1');
        expect(entries[position].href).toBe('/session/D1?serverId=home-a');
        adapter.closeTab('group:1', historicalTabId);
        browser.go(-2);
        expect(layout.groups[layout.focusedGroupId].activeTabId).toBe(liveTabId);
        expect(layout.tabs[historicalTabId]).toBeUndefined();
        expect(Object.values(layout.tabs).filter((tab) => tab.target.kind === 'plugin:acme.notes:notes')).toHaveLength(1);
    });
});
