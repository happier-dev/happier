import type { CompactAppDestination, DestinationRef } from '../destinations/compactAppDestinationCatalog';
import { hrefForDestinationRef, readWorkspacePluginAppPageAddress } from '../destinations/compactAppDestinationCatalog';
import { matchWorkspaceDestinationRoute, workspaceMachinePageRouteKey } from './workspaceRoutes';
import { pruneWorkspaceTabPairs, type SharedWorkspaceTabs } from './workspaceSyncedTabs';
import { createWorkspaceEmptyTab, reduceWorkspaceState, type WorkspaceState, type WorkspaceTab } from './workspaceState';
import { collectSplitCanvasLeaves } from '../splitCanvas/model/splitCanvasTree';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

function sameTabPairs(left: SharedWorkspaceTabs['pairs'], right: SharedWorkspaceTabs['pairs']): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const leftPair = left[i]!;
        const rightPair = right[i]!;
        if (leftPair === rightPair) continue;
        if (leftPair.length !== rightPair.length) return false;
        for (let j = 0; j < leftPair.length; j += 1) {
            if (leftPair[j] !== rightPair[j]) return false;
        }
    }
    return true;
}

export function workspaceSingletonDestinationIds(catalog: readonly CompactAppDestination[]): readonly string[] {
    return catalog.filter(item => item.id === 'workflows' || (item.kind === 'plugin' && item.container === 'appPage')).map(item => item.id);
}

/** New workflow documents are independent editors, even though their route belongs to the hub. */
export function isWorkflowDraftDestination(target: DestinationRef): boolean {
    return target.kind === 'workflows' && target.params.workspacePathname === '/workflows/new';
}

export function isWorkspaceSingletonDestination(catalog: readonly CompactAppDestination[], target: DestinationRef): boolean {
    return destinationAdmissionKey(target, new Set(workspaceSingletonDestinationIds(catalog))) !== null;
}

/** Keep the door in the URL, while the catalog's Machine policy owns its resource identity. */
function navigationResourceTarget(target: DestinationRef, catalog: readonly CompactAppDestination[]): DestinationRef {
    if (target.kind !== 'settings') return target;
    const href = hrefForDestinationRef(catalog, target);
    const route = href ? matchWorkspaceDestinationRoute(href) : null;
    return route && workspaceMachinePageRouteKey(route.routeKey)
        ? { kind: 'machines', params: { ...target.params, ...route.params } } : target;
}

/** Qualify a catalog-addressed resource once, at admission, so later Home changes cannot retarget it. */
export function resolveWorkspaceDestinationScope(target: DestinationRef, catalog: readonly CompactAppDestination[], scope?: ServerAccountScope | null): DestinationRef {
    const resourceTarget = navigationResourceTarget(target, catalog);
    const destination = catalog.find(item => item.id === resourceTarget.kind);
    const policy = destination?.kind === 'builtin' ? destination.workspaceNavigationIdentity : undefined;
    if (!policy || resourceTarget.params[policy.resourceParam] === undefined || !policy.scopeParams.includes('serverId')
        || target.params.serverId !== undefined || !scope?.serverId) return target;
    return { ...target, params: { ...target.params, serverId: scope.serverId } };
}

/** Catalog-declared resource identity; an index has no resource or Home qualifier. */
export function workspaceDestinationNavigationIdentity(target: DestinationRef, catalog: readonly CompactAppDestination[], scope?: ServerAccountScope | null): string | null {
    target = resolveWorkspaceDestinationScope(target, catalog, scope);
    target = navigationResourceTarget(target, catalog);
    const destination = catalog.find(item => item.id === target.kind);
    const policy = destination?.kind === 'builtin' ? destination.workspaceNavigationIdentity : undefined;
    if (!policy) return null;
    const resource = target.params[policy.resourceParam];
    return JSON.stringify(resource === undefined ? [target.kind] : [target.kind, resource,
        policy.scopeParams.map(key => [key, target.params[key] ?? null])]);
}

/** Identity of an admitted merge, also used to validate retained and pending sync aliases. */
export function workspaceDestinationAdmissionIdentity(target: DestinationRef, catalog: readonly CompactAppDestination[] = []): string {
    const navigationIdentity = workspaceDestinationNavigationIdentity(target, catalog);
    if (navigationIdentity !== null) return navigationIdentity;
    if (target.kind !== 'workflow' && target.kind !== 'workflowRun' && !isWorkflowDraftDestination(target)) return target.kind;
    return JSON.stringify([target.kind, Object.keys(target.params).sort().map(key => [key, target.params[key]])]);
}

function destinationAdmissionKey(target: DestinationRef, singletonKinds: ReadonlySet<string>): string | null {
    if (isWorkflowDraftDestination(target)) return null;
    // An app page's subpaths share one mount even before its declaration arrives.
    if (readWorkspacePluginAppPageAddress(target) || singletonKinds.has(target.kind)) return workspaceDestinationAdmissionIdentity(target);
    return null;
}

/**
 * Navigation admission and portable CAS rebase share one singleton policy. A passive retarget stays out of the
 * shared record, so `deviceTabs` supplies this device's current targets: a tab it left for another destination
 * no longer holds that singleton, and the tab opened there since survives.
 */
export function normalizeWorkspaceSingletonTabs(record: SharedWorkspaceTabs, catalog: readonly CompactAppDestination[],
    deviceTabs?: Readonly<Record<string, Pick<WorkspaceTab, 'target' | 'temporaryOpener'>>>): SharedWorkspaceTabs {
    const firstByDestination = new Map<string, string>();
    const singletonKinds = new Set(workspaceSingletonDestinationIds(catalog));
    const retiredIds = new Map<string, string>();
    let tabsById: Record<string, SharedWorkspaceTabs['tabsById'][string]> | null = null;
    const order: string[] = [];
    for (const id of record.order) {
        const tab = record.tabsById[id];
        const deviceTab = deviceTabs?.[id];
        const key = deviceTab?.temporaryOpener ? null : destinationAdmissionKey(deviceTab?.target ?? tab.target, singletonKinds);
        const first = key === null ? undefined : firstByDestination.get(key);
        if (first) {
            tabsById ??= { ...record.tabsById };
            tabsById[first] = { ...tab, id: first };
            delete tabsById[id];
            retiredIds.set(id, first);
        } else {
            if (key !== null) firstByDestination.set(key, id);
            order.push(id);
        }
    }
    if (!tabsById) return record;
    const pairs = pruneWorkspaceTabPairs(record.pairs.map(pair => pair.map(id => retiredIds.get(id) ?? id)), tabsById);
    return { ...record, tabsById, order, pairs };
}

/** Local admission preserves disposition; remote sharing separately excludes previews. */
export function admitWorkspaceSingletonState(state: WorkspaceState, catalog: readonly CompactAppDestination[], createId: () => string, retainedState?: WorkspaceState): WorkspaceState {
    // A peer may use a different shared ID for an already-open singleton. Its
    // membership must not retire this window's retained instance or navigate it.
    // Ordinary local navigation/restoration still uses the usual admission below.
    const singletonKinds = new Set(workspaceSingletonDestinationIds(catalog));
    const buildGroupIdByTabId = (groups: WorkspaceState['groups']) => {
        const map = new Map<string, string>();
        for (const group of Object.values(groups)) {
            for (const tabId of group.tabIds) map.set(tabId, group.id);
        }
        return map;
    };
    if (retainedState) {
        const retainedKeys = new Set<string>();
        for (const tab of Object.values(retainedState.tabs)) {
            if (tab.temporaryOpener || !state.tabs[tab.id]) continue;
            const key = destinationAdmissionKey(tab.target, singletonKinds);
            if (key !== null) retainedKeys.add(key);
        }
        if (retainedKeys.size > 0) {
            const groupIdByTabId = buildGroupIdByTabId(state.groups);
            for (const tab of Object.values(state.tabs)) {
                if (tab.temporaryOpener || retainedState.tabs[tab.id]) continue;
                const key = destinationAdmissionKey(tab.target, singletonKinds);
                if (key === null || !retainedKeys.has(key)) continue;
                const groupId = groupIdByTabId.get(tab.id);
                if (groupId && state.groups[groupId]) {
                    state = reduceWorkspaceState(state, { type: 'closeTab', groupId, tabId: tab.id,
                        newTab: createWorkspaceEmptyTab(createId()), remember: false });
                }
            }
        }
    }
    const order = collectSplitCanvasLeaves(state.root).flatMap(leaf => state.groups[leaf.payload.groupId].tabIds);
    const intentionalPinByDestination = new Map<string, boolean>();
    const localTabs: SharedWorkspaceTabs = { v: 1, order, pairs: state.tabPairs,
        tabsById: Object.fromEntries(order.map(id => {
            const tab = state.tabs[id];
            const key = tab.temporaryOpener ? null : destinationAdmissionKey(tab.target, singletonKinds);
            if (!tab.preview && key !== null) intentionalPinByDestination.set(key, tab.pinned);
            // A preview retarget preserves the intentional pin, just like a known singleton reopen.
            return [id, { id, target: tab.target, pinned: (key === null ? undefined : intentionalPinByDestination.get(key)) ?? tab.pinned }];
        })) };
    const normalized = normalizeWorkspaceSingletonTabs(localTabs, catalog, state.tabs);
    if (normalized === localTabs) return state;
    const retired: string[] = [];
    const retiredSet = new Set<string>();
    const mergedStickyDestinations = new Set<string | null>();
    for (const id of order) {
        if (!normalized.tabsById[id]) {
            retired.push(id);
            retiredSet.add(id);
            if (!state.tabs[id].preview) {
                mergedStickyDestinations.add(destinationAdmissionKey(state.tabs[id].target, singletonKinds));
            }
        }
    }
    const focusedId = state.groups[state.focusedGroupId].activeTabId;
    const focusedKey = retiredSet.has(focusedId)
        ? destinationAdmissionKey(state.tabs[focusedId].target, singletonKinds) : null;
    const retainedFocusedId = focusedKey === null ? undefined : normalized.order.find(id =>
        !state.tabs[id].temporaryOpener && destinationAdmissionKey(normalized.tabsById[id].target, singletonKinds) === focusedKey);
    let next = state;
    for (const id of normalized.order) {
        const tab = normalized.tabsById[id];
        if (next.tabs[id].target !== tab.target) next = reduceWorkspaceState(next, { type: 'setTarget', tabId: id, target: tab.target });
        if (next.tabs[id].pinned !== tab.pinned) next = reduceWorkspaceState(next, { type: 'setPinned', tabId: id, pinned: tab.pinned });
        if (next.tabs[id].preview && mergedStickyDestinations.has(destinationAdmissionKey(tab.target, singletonKinds))) {
            next = reduceWorkspaceState(next, { type: 'promoteTab', tabId: id });
        }
    }
    const groupIdByTabId = buildGroupIdByTabId(next.groups);
    for (const id of retired) {
        const groupId = groupIdByTabId.get(id);
        if (groupId && next.groups[groupId]) {
            next = reduceWorkspaceState(next, { type: 'closeTab', groupId, tabId: id, newTab: createWorkspaceEmptyTab(createId()), remember: false });
        }
    }
    if (retainedFocusedId) {
        const groupId = groupIdByTabId.get(retainedFocusedId);
        if (groupId && next.groups[groupId]) {
            next = reduceWorkspaceState(next, { type: 'activateTab', groupId, tabId: retainedFocusedId });
        }
    }
    return sameTabPairs(next.tabPairs, normalized.pairs) ? next : { ...next, tabPairs: normalized.pairs };
}
