import { describe, expect, it } from 'vitest';
import { createWorkspaceState, reduceWorkspaceState } from './workspaceState';
import { applyWorkspaceTabIntents, collectWorkspaceTabIntents, reconcileWorkspaceSyncedTabs, emptyWorkspaceTabs } from './workspaceSyncedTabs';
import { parseWorkspaceLayout, serializeWorkspaceLayout } from './workspacePersistence';

const tab = (id: string) => ({ id, target: { kind: 'session', params: { id, serverId: 'home' } }, pinned: false, preview: false });
const record = (...ids: string[]) => ({ v: 1 as const, tabsById: Object.fromEntries(ids.map(id => [id, tab(id)])), order: ids, pairs: [] });

describe('workspace synced tab intent owner', () => {
    it('does not enumerate tab entries for an empty replay and still applies a real pin edit', () => {
        const original = record('a', 'b', 'c');
        let enumeratedEntries = 0;
        // Forward native table enumeration, including replay copies and equality serialization.
        const observed = { ...original, tabsById: new Proxy(original.tabsById, {
            ownKeys: target => {
                const keys = Reflect.ownKeys(target);
                enumeratedEntries += keys.length;
                return keys;
            },
        }) };
        expect(applyWorkspaceTabIntents(observed, [])).toBe(observed);
        expect(enumeratedEntries).toBe(0);
        const changed = applyWorkspaceTabIntents(observed, [{ type: 'patch', tabId: 'a', pinned: true }]);
        expect(changed.tabsById.a.pinned).toBe(true);
        expect(changed.order).toEqual(original.order);
        expect(observed.tabsById.a.pinned).toBe(false);
    });
    it('reconciles a shared record with membership work linear in the tab count', () => {
        // Elements scanned by array membership lookups during one reconcile of a remote reorder.
        const scanned = (count: number) => {
            const ids = Array.from({ length: count }, (_, index) => `t${index}`);
            let state = createWorkspaceState(tab(ids[0]!));
            for (const id of ids.slice(1)) state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab(id) });
            const remote = { ...record(...ids), order: [...ids.slice(1), ids[0]!] };
            const { includes, indexOf } = Array.prototype;
            let elements = 0;
            Array.prototype.includes = function (this: unknown[], ...args: Parameters<typeof includes>) { elements += this.length; return includes.apply(this, args); };
            Array.prototype.indexOf = function (this: unknown[], ...args: Parameters<typeof indexOf>) { elements += this.length; return indexOf.apply(this, args); };
            let reconciled;
            try { reconciled = reconcileWorkspaceSyncedTabs(state, remote); }
            finally { Array.prototype.includes = includes; Array.prototype.indexOf = indexOf; }
            expect(reconciled.groups['group:1'].tabIds).toEqual(remote.order);
            return elements;
        };
        const small = scanned(100);
        const large = scanned(1000);
        expect({ small, large, linear: large <= 12 * Math.max(small, 1000) }).toMatchObject({ linear: true });
    });
    // Elements scanned by array lookups and filters while `run` executes (counts O(T) vs O(T²) work, not time).
    const scannedElements = (run: () => void) => {
        const { includes, indexOf, filter } = Array.prototype;
        let elements = 0;
        Array.prototype.includes = function (this: unknown[], ...args: Parameters<typeof includes>) { elements += this.length; return includes.apply(this, args); };
        Array.prototype.indexOf = function (this: unknown[], ...args: Parameters<typeof indexOf>) { elements += this.length; return indexOf.apply(this, args); };
        Array.prototype.filter = function (this: unknown[], ...args: Parameters<typeof filter>) { elements += this.length; return filter.apply(this, args as never); } as typeof filter;
        try { run(); } finally { Array.prototype.includes = includes; Array.prototype.indexOf = indexOf; Array.prototype.filter = filter; }
        return elements;
    };
    const openTabs = (count: number) => {
        const ids = Array.from({ length: count }, (_, index) => `t${index}`);
        let state = createWorkspaceState(tab(ids[0]!));
        for (const id of ids.slice(1)) state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab(id) });
        return { ids, state };
    };
    it('reconciles bulk shared additions and removals with linear membership work', () => {
        const reconcile = (count: number) => {
            const { ids, state } = openTabs(count);
            const visible = ids.at(-1)!;
            const imported = Array.from({ length: count }, (_, index) => `remote${index}`);
            const shared = record(...imported);
            let next = state;
            const scanned = scannedElements(() => { next = reconcileWorkspaceSyncedTabs(state, shared); });
            expect(next.groups['group:1']).toEqual({
                id: 'group:1',
                activeTabId: visible,
                tabIds: [...imported, visible],
                mru: [visible, ...imported],
            });
            expect(Object.keys(next.tabs).sort()).toEqual([...imported, visible].sort());
            expect(next.recentlyClosed).toBe(state.recentlyClosed);
            return scanned;
        };
        const small = reconcile(100);
        const large = reconcile(1000);
        expect({ small, large, linear: large <= 12 * Math.max(small, 1000) }).toMatchObject({ linear: true });
    });
    it('collects no shared-tab work for a tab switch, however many tabs are open', () => {
        // A switch moves only the active tab and focus; shared membership, order and pairs stand.
        const { ids, state } = openTabs(1000);
        const switched = reduceWorkspaceState(state, { type: 'activateTab', groupId: 'group:1', tabId: ids[10]! });
        let intents: ReturnType<typeof collectWorkspaceTabIntents> = [];
        const elements = scannedElements(() => { intents = collectWorkspaceTabIntents(state, switched); });
        expect({ intents, elements }).toEqual({ intents: [], elements: 0 });
        // A real membership edit still projects both sides.
        const opened = reduceWorkspaceState(switched, { type: 'openTab', groupId: 'group:1', tab: tab('fresh') });
        expect(collectWorkspaceTabIntents(switched, opened).map(intent => intent.type === 'open' ? `open:${intent.tab.id}` : intent.type)).toEqual(['open:fresh']);
    });
    it('restores a saved layout with membership work linear in the tab count', () => {
        const scanned = (count: number) => {
            const { state } = openTabs(count);
            const saved: unknown = JSON.parse(JSON.stringify(serializeWorkspaceLayout(state)));
            let parsed: ReturnType<typeof parseWorkspaceLayout> = null;
            const elements = scannedElements(() => { parsed = parseWorkspaceLayout(saved); });
            expect(parsed).toEqual(state);
            return elements;
        };
        const small = scanned(100);
        const large = scanned(1000);
        expect({ small, large, linear: large <= 12 * Math.max(small, 1000) }).toMatchObject({ linear: true });
    });
    it('collects and replays a local reorder with order work linear in the tab count', () => {
        const scanned = (count: number) => {
            const { ids, state } = openTabs(count);
            const reordered = reduceWorkspaceState(state, { type: 'reorderTab', groupId: 'group:1', tabId: ids[0]!, index: count - 1 });
            const shared = record(...ids);
            let replayed: ReturnType<typeof applyWorkspaceTabIntents> = shared;
            const elements = scannedElements(() => { replayed = applyWorkspaceTabIntents(shared, collectWorkspaceTabIntents(state, reordered)); });
            expect(replayed.order).toEqual([...ids.slice(1), ids[0]]);
            return elements;
        };
        const small = scanned(100);
        const large = scanned(1000);
        expect({ small, large, linear: large <= 12 * Math.max(small, 1000) }).toMatchObject({ linear: true });
    });
    it('keeps the device active destination when another client retargets its shared tab', () => {
        const local = createWorkspaceState({ ...tab('workflows'), pinned: true, target: {
            kind: 'workflows', params: { workspacePathname: '/workflows/new', definitionDraftSeedId: 'SECOND' },
        } });
        const remote = { ...record('workflows', 'remote'), tabsById: {
            ...record('workflows', 'remote').tabsById,
            workflows: { id: 'workflows', pinned: true, target: { kind: 'workflows', params: { workspacePathname: '/workflows/QA-FIN30' } } },
        } };
        const reconciled = reconcileWorkspaceSyncedTabs(local, remote);
        expect(reconciled.tabs.workflows.target).toBe(local.tabs.workflows.target);
        expect(reconciled.groups['group:1'].activeTabId).toBe('workflows');
        expect(reconciled.tabs.remote).toBeDefined();
        expect(collectWorkspaceTabIntents(reconciled, reduceWorkspaceState(reconciled, {
            type: 'activateTab', groupId: 'group:1', tabId: 'remote',
        }))).toEqual([]);
    });

    it.each([false, true])('keeps each visible pane when another client closes its shared tab (split: %s)', split => {
        let local = createWorkspaceState(tab('a'));
        local = reduceWorkspaceState(local, { type: 'openTab', groupId: 'group:1', tab: tab('b') });
        if (split) local = reduceWorkspaceState(local, { type: 'splitTab', tabId: 'b', sourceGroupId: 'group:1', targetGroupId: 'group:1',
            newGroupId: 'group:2', axis: 'row', placement: 'after', availableSizePx: 1200, minimumFirstSizePx: 320, minimumSecondSizePx: 320 });
        const groupId = split ? 'group:2' : 'group:1';
        const reconciled = reconcileWorkspaceSyncedTabs(local, record('a', 'remote'));
        expect(reconciled.groups[groupId].activeTabId).toBe('b');
        expect(reconciled.root).toBe(local.root);
        expect(reconciled.focusedGroupId).toBe(local.focusedGroupId);
        expect(reconciled.tabs.b.target).toBe(local.tabs.b.target);
        expect(reconciled.tabs.b).toBe(local.tabs.b);
        expect(reconcileWorkspaceSyncedTabs(reconciled, record('a', 'remote'))).toBe(reconciled);
        if (split) {
            const closedBoth = reconcileWorkspaceSyncedTabs(reconciled, record('remote'));
            expect(closedBoth.groups['group:1'].activeTabId).toBe('a');
            expect(closedBoth.tabs.a).toBe(local.tabs.a);
            expect(closedBoth.root).toBe(local.root);
        }
        const left = reduceWorkspaceState(reconciled, { type: 'openTab', groupId, tab: tab('replacement') });
        expect(reconcileWorkspaceSyncedTabs(left, record('a', 'remote')).tabs.b).toBeUndefined();
    });
    it('rebases a close and a reorder without dropping a concurrent open or resurrecting a closed tab', () => {
        const winner = record('a', 'c', 'remote');
        const next = applyWorkspaceTabIntents(winner, [
            { type: 'close', tabId: 'a' }, { type: 'patch', tabId: 'b', pinned: true },
            { type: 'move', tabId: 'c', beforeId: 'remote' }, { type: 'open', tab: tab('local') },
        ]);
        expect(next.order).toEqual(['c', 'remote', 'local']);
        expect(next.tabsById.b).toBeUndefined();
        expect(Object.keys(next.tabsById).sort()).toEqual(['c', 'local', 'remote']);
        const paired = applyWorkspaceTabIntents(next, [{ type: 'pairs', pairs: [['c', 'c'], ['c', 'remote']] }]);
        expect(paired.pairs).toEqual([['c', 'remote']]);
    });

    it('preserves focus, geometry, local previews and reference identity for duplicate remote echoes', () => {
        let local = createWorkspaceState(tab('a'));
        local = reduceWorkspaceState(local, { type: 'openTab', groupId: 'group:1', tab: { ...tab('preview'), preview: true } });
        const root = local.root;
        const synced = reconcileWorkspaceSyncedTabs(local, record('a', 'remote'));
        expect(synced.root).toBe(root);
        expect(synced.groups['group:1'].activeTabId).toBe('preview');
        expect(synced.tabs.preview).toBe(local.tabs.preview);
        expect(synced.groups['group:1'].tabIds).toEqual(['a', 'remote', 'preview']);
        expect(reconcileWorkspaceSyncedTabs(synced, record('a', 'remote'))).toBe(synced);
    });

    it('publishes only intentional tab mutations and never focus, resize, preview or titles', () => {
        const before = createWorkspaceState(tab('a'));
        const preview = reduceWorkspaceState(before, { type: 'openTab', groupId: 'group:1', tab: { ...tab('p'), preview: true } });
        expect(collectWorkspaceTabIntents(before, preview)).toEqual([]);
        const next = reduceWorkspaceState(before, { type: 'openTab', groupId: 'group:1', tab: tab('b') });
        const intents = collectWorkspaceTabIntents(before, next);
        expect(applyWorkspaceTabIntents(emptyWorkspaceTabs(), intents).order).toEqual(['b']);
        expect(collectWorkspaceTabIntents(next, reduceWorkspaceState(next, { type: 'activateTab', groupId: 'group:1', tabId: 'a' }))).toEqual([]);
        expect(collectWorkspaceTabIntents(next, reduceWorkspaceState(next, { type: 'setFallbackTitle', tabId: 'b', title: 'Private name' }))).toEqual([]);
    });

    it('shares the page a tab shows when it is pinned, not the page it began with', () => {
        const page = { kind: 'settings', params: { pageId: 'appearance' } };
        const started = createWorkspaceState(tab('a'));
        const setTarget = { type: 'setTarget', tabId: 'a', target: page } as const;
        const moved = reduceWorkspaceState(started, setTarget);
        expect(collectWorkspaceTabIntents(started, moved, setTarget)).toEqual([]);
        const pin = { type: 'setPinned', tabId: 'a', pinned: true } as const;
        const shared = applyWorkspaceTabIntents(record('a'), collectWorkspaceTabIntents(moved, reduceWorkspaceState(moved, pin), pin));
        expect(shared.tabsById.a).toMatchObject({ target: page, pinned: true });
    });
    it('shares an empty tab once it shows a page, so another tab can be opened beside it', () => {
        const blank = (id: string) => ({ id, target: { kind: 'newTab', params: {} }, pinned: false, preview: false });
        const shared = record('a');
        const empty = reduceWorkspaceState(createWorkspaceState(tab('a')), { type: 'openTab', groupId: 'group:1', tab: blank('chosen') });
        expect(collectWorkspaceTabIntents(createWorkspaceState(tab('a')), empty)).toEqual([]);
        const choose = { type: 'setTarget', tabId: 'chosen', target: tab('session').target } as const;
        const filled = reduceWorkspaceState(empty, choose);
        const saved = applyWorkspaceTabIntents(shared, collectWorkspaceTabIntents(empty, filled, choose));
        expect(saved.order).toEqual(['a', 'chosen']);
        const beside = reduceWorkspaceState(filled, { type: 'openTab', groupId: 'group:1', tab: blank('next') });
        expect(reconcileWorkspaceSyncedTabs(beside, saved).groups['group:1'].tabIds).toEqual(['a', 'chosen', 'next']);
        // Moving on inside that tab stays on this device.
        const onward = { type: 'setTarget', tabId: 'chosen', target: tab('other').target } as const;
        expect(collectWorkspaceTabIntents(filled, reduceWorkspaceState(filled, onward), onward)).toEqual([]);
    });

    it.each(['preview', 'newTab'])('keeps a reordered local %s in its saved position after reload and a shared echo', kind => {
        let local = createWorkspaceState(tab('a'));
        local = reduceWorkspaceState(local, { type: 'openTab', groupId: 'group:1', tab: tab('b') });
        local = reduceWorkspaceState(local, { type: 'openTab', groupId: 'group:1', tab: {
            ...tab('local'), preview: kind === 'preview', target: kind === 'newTab' ? { kind: 'newTab', params: {} } : tab('local').target,
        } });
        const reordered = reduceWorkspaceState(local, { type: 'reorderTab', groupId: 'group:1', tabId: 'local', index: 1 });
        expect(collectWorkspaceTabIntents(local, reordered)).toEqual([]);
        const restored = parseWorkspaceLayout(serializeWorkspaceLayout(reordered));
        expect(restored).not.toBeNull();
        const echoed = reconcileWorkspaceSyncedTabs(restored!, record('a', 'b'));
        expect(echoed.groups['group:1'].tabIds).toEqual(['a', 'local', 'b']);
        expect(echoed.groups['group:1'].activeTabId).toBe('local');
        expect(echoed.tabs.local).toEqual(reordered.tabs.local);
        expect(echoed).toBe(restored);
        const updated = reconcileWorkspaceSyncedTabs(echoed, record('b', 'a', 'remote'));
        expect(updated.groups['group:1'].tabIds).toEqual(['b', 'local', 'a', 'remote']);
        expect(updated.groups['group:1'].activeTabId).toBe('local');
    });
});
