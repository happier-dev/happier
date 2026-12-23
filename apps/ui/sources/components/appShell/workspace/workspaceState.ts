import type { DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { SplitCanvasAxis, SplitCanvasNode, SplitCanvasPlacement, SplitCanvasState } from '../splitCanvas/model/splitCanvasTypes';
import { splitCanvasReduce } from '../splitCanvas/model/splitCanvasReducer';
import { collectSplitCanvasLeaves } from '../splitCanvas/model/splitCanvasTree';
import {
    activateGroupTab, closeGroupTab, insertGroupTab, moveGroupTab,
    removeGroupPreviewTabs, reorderGroupTab,
} from './tabGroups/tabGroupTransitions';

export type WorkspaceTab = Readonly<{
    id: string; target: DestinationRef; pinned: boolean; preview: boolean;
    /**
     * The retained tab that opened this temporary page. Valid only in this workspace lifetime, and never synced or
     * offered for reopening. It isn't a preview: opening another item must not discard what is being edited in it.
     */
    temporaryOpener?: Readonly<{ tabId: string; target: DestinationRef }>;
    /** Device-local presentation; group membership and shared tabs remain unchanged. */
    presentation?: Readonly<{ windowId: string }>;
}>;
export function sameDestinationRef(a: DestinationRef, b: DestinationRef): boolean {
    return a.kind === b.kind && Object.keys(a.params).length === Object.keys(b.params).length
        && Object.entries(a.params).every(([key, value]) => b.params[key] === value);
}

export function createWorkspaceEmptyTab(id: string): WorkspaceTab {
    return { id, target: { kind: 'newTab', params: {} }, pinned: false, preview: false };
}
export type WorkspaceGroup = Readonly<{ id: string; tabIds: readonly string[]; activeTabId: string; mru: readonly string[] }>;
export type ClosedWorkspaceTab = Readonly<{
    tab: WorkspaceTab;
    groupId: string;
    index: number;
    fallbackTitle?: string;
    placement?: Readonly<{ siblingId: string; splitId: string; axis: SplitCanvasAxis; ratio: number; side: 'first' | 'second' }>;
}>;
export type WorkspaceState = Readonly<{
    v: 1;
    tabs: Readonly<Record<string, WorkspaceTab>>;
    groups: Readonly<Record<string, WorkspaceGroup>>;
    root: SplitCanvasNode<Readonly<{ groupId: string }>>;
    focusedGroupId: string;
    maximizedGroupId: string | null;
    fallbackTitlesByTabId: Readonly<Record<string, string>>;
    tabPairs: readonly (readonly string[])[];
    recentlyClosed: readonly ClosedWorkspaceTab[];
}>;

export type WorkspacePresentationVisibility = Readonly<{
    windowId?: string;
    scope?: Readonly<{ serverId: string; accountId: string }>;
    transferringTabIds?: readonly string[];
    placedTabs?: readonly Readonly<{ tabId: string; windowId: string; serverId: string; accountId: string }>[];
}>;

/** Keep background previews out of the tab strip and saved layout. */
export function hideBackgroundWorkspacePreviews(state: WorkspaceState, group: WorkspaceGroup): WorkspaceGroup {
    const shownPreview = group.mru.find(id => state.tabs[id]?.preview);
    let hasHiddenPreview = false;
    for (let index = 0; index < group.tabIds.length; index += 1) {
        const id = group.tabIds[index]!;
        if (id !== shownPreview && state.tabs[id]?.preview) {
            hasHiddenPreview = true;
            break;
        }
    }
    if (!hasHiddenPreview) return group;
    const tabIds = group.tabIds.filter(id => id === shownPreview || !state.tabs[id]?.preview);
    const keptTabIds = new Set(tabIds);
    return { ...group, tabIds, mru: group.mru.filter(id => keptTabIds.has(id)) };
}

/** Presentation filters a layout without changing shared membership or its saved selection. */
export function selectWorkspaceVisibleGroup(state: WorkspaceState, group: WorkspaceGroup,
    presentation: WorkspacePresentationVisibility = {}, includeBackgroundPreviews = false): WorkspaceGroup {
    let hidden: Set<string> | null = null;
    if (presentation.transferringTabIds && presentation.transferringTabIds.length > 0) {
        hidden = new Set(presentation.transferringTabIds);
    }
    if (presentation.scope && presentation.placedTabs && presentation.placedTabs.length > 0) {
        for (const placed of presentation.placedTabs) {
            if (placed.windowId !== presentation.windowId && placed.serverId === presentation.scope.serverId
                && placed.accountId === presentation.scope.accountId) {
                if (!hidden) hidden = new Set<string>();
                hidden.add(placed.tabId);
            }
        }
    }
    let allVisible = true;
    for (let index = 0; index < group.tabIds.length; index += 1) {
        const id = group.tabIds[index]!;
        const tab = state.tabs[id];
        if (!tab || (hidden !== null && hidden.has(id)) || (tab.presentation && tab.presentation.windowId !== presentation.windowId)) {
            allVisible = false;
            break;
        }
    }
    if (allVisible) {
        return includeBackgroundPreviews ? group : hideBackgroundWorkspacePreviews(state, group);
    }
    const tabIds = group.tabIds.filter(id => {
        const tab = state.tabs[id];
        return tab && !(hidden !== null && hidden.has(id)) && (!tab.presentation || tab.presentation.windowId === presentation.windowId);
    });
    const visible = new Set(tabIds);
    const mru = group.mru.filter(id => visible.has(id));
    const presented = { ...group, tabIds, mru,
        activeTabId: visible.has(group.activeTabId) ? group.activeTabId : mru[0] ?? tabIds[0] ?? '' };
    return includeBackgroundPreviews ? presented : hideBackgroundWorkspacePreviews(state, presented);
}

type MeasuredSplit = Readonly<{
    availableSizePx: number;
    minimumFirstSizePx: number;
    minimumSecondSizePx: number;
}>;

export type WorkspaceAction =
    | Readonly<{ type: 'openTab'; groupId: string; tab: WorkspaceTab; fallbackTitle?: string; beforeTabId?: string | null;
        recentSessionPreviewKeepCount?: number; retainPreviewTabId?: string }>
    | (MeasuredSplit & Readonly<{ type: 'openSplitTab'; groupId: string; tab: WorkspaceTab;
        newGroupId: string; axis: SplitCanvasAxis; placement: SplitCanvasPlacement }>)
    | Readonly<{ type: 'activateTab'; groupId: string; tabId: string }>
    | Readonly<{ type: 'adoptRestoredTab'; tabId: string; restoredTabId: string; target: DestinationRef }>
    | Readonly<{ type: 'setPresentation'; tabId: string; presentation: WorkspaceTab['presentation'] | null }>
    | Readonly<{ type: 'closeTab'; groupId: string; tabId: string; newTab: WorkspaceTab; remember?: boolean }>
    | Readonly<{ type: 'closeTabs'; groupId: string; tabIds: readonly string[]; newTab: WorkspaceTab }>
    | Readonly<{ type: 'reopenTab'; tabId?: string; reuseTabId?: string }>
    | Readonly<{ type: 'moveTab'; tabId: string; sourceGroupId: string; targetGroupId: string; beforeTabId?: string | null }>
    | (Readonly<{ type: 'reorderTab'; groupId: string; tabId: string }> & (
        | Readonly<{ index: number; beforeTabId?: never }>
        | Readonly<{ beforeTabId: string | null; index?: never }>
    ))
    | Readonly<{ type: 'focusGroup'; groupId: string }>
    | Readonly<{ type: 'toggleMaximize'; groupId: string }>
    | Readonly<{ type: 'restoreMaximize' }>
    | Readonly<{ type: 'setTarget'; tabId: string; target: DestinationRef }>
    | Readonly<{ type: 'setFallbackTitle'; tabId: string; title: string }>
    | Readonly<{ type: 'setPinned'; tabId: string; pinned: boolean }>
    | Readonly<{ type: 'promoteTab'; tabId: string }>
    | (MeasuredSplit & Readonly<{
        type: 'splitTab'; tabId: string; sourceGroupId: string; targetGroupId: string;
        newGroupId: string; axis: SplitCanvasAxis; placement: SplitCanvasPlacement;
        newTabForSource?: WorkspaceTab;
    }>)
    | (MeasuredSplit & Readonly<{ type: 'resize'; splitId: string; ratio: number }>);

type WorkspaceCanvas = SplitCanvasState<Readonly<{ groupId: string }>>;

function canvasFor(state: WorkspaceState): WorkspaceCanvas {
    return {
        root: state.root,
        focusedLeafId: state.focusedGroupId,
        maximizedLeafId: state.maximizedGroupId,
    };
}

function fromCanvas(state: WorkspaceState, canvas: WorkspaceCanvas): WorkspaceState {
    if (!canvas.root) throw new Error('Workspace canvas unexpectedly empty');
    return {
        ...state,
        root: canvas.root,
        focusedGroupId: canvas.focusedLeafId ?? state.focusedGroupId,
        maximizedGroupId: canvas.maximizedLeafId,
    };
}

function withoutTabs<T>(values: Readonly<Record<string, T>>, removed: readonly string[]): Readonly<Record<string, T>> {
    if (removed.length === 0) return values;
    let hasAnyRemoved = false;
    for (let index = 0; index < removed.length; index += 1) {
        if (Object.prototype.hasOwnProperty.call(values, removed[index]!)) {
            hasAnyRemoved = true;
            break;
        }
    }
    if (!hasAnyRemoved) return values;
    if (removed.length === 1) {
        const next = { ...values } as Record<string, T>;
        delete next[removed[0]!];
        return next;
    }
    const excluded = new Set(removed);
    const next: Record<string, T> = {};
    for (const key in values) {
        if (Object.prototype.hasOwnProperty.call(values, key) && !excluded.has(key)) {
            next[key] = values[key]!;
        }
    }
    return next;
}

function groupContaining(state: WorkspaceState, tabId: string): WorkspaceGroup | null {
    return Object.values(state.groups).find((group) => group.tabIds.includes(tabId)) ?? null;
}

function leaf(groupId: string): Extract<WorkspaceState['root'], { kind: 'leaf' }> {
    return { id: groupId, kind: 'leaf', leafKind: 'workspace-group', payload: { groupId } };
}

function closedPanePlacement(node: WorkspaceState['root'], groupId: string): ClosedWorkspaceTab['placement'] {
    if (node.kind === 'leaf') return undefined;
    for (const side of ['first', 'second'] as const) {
        if (node[side].kind === 'leaf' && node[side].id === groupId) {
            return { siblingId: node[side === 'first' ? 'second' : 'first'].id, splitId: node.id, axis: node.axis, ratio: node.ratio, side };
        }
    }
    return closedPanePlacement(node.first, groupId) ?? closedPanePlacement(node.second, groupId);
}

function restoreClosedPane(root: WorkspaceState['root'], entry: ClosedWorkspaceTab): WorkspaceState['root'] {
    const placement = entry.placement;
    if (!placement) return root;
    const ids = new Set<string>();
    const collect = (node: WorkspaceState['root']): void => {
        ids.add(node.id);
        if (node.kind === 'split') { collect(node.first); collect(node.second); }
    };
    collect(root);
    let splitId = placement.splitId;
    for (let index = 1; ids.has(splitId); index++) splitId = `split:${index}`;
    const restore = (node: WorkspaceState['root']): WorkspaceState['root'] => {
        if (node.id === placement.siblingId) return {
            id: splitId, kind: 'split', axis: placement.axis, ratio: placement.ratio,
            first: placement.side === 'first' ? leaf(entry.groupId) : node,
            second: placement.side === 'second' ? leaf(entry.groupId) : node,
        };
        if (node.kind === 'leaf') return node;
        const first = restore(node.first);
        const second = restore(node.second);
        return first === node.first && second === node.second ? node : { ...node, first, second };
    };
    return restore(root);
}

export function projectWorkspaceSplitTabPairs(state: Pick<WorkspaceState, 'root' | 'groups'>): WorkspaceState['tabPairs'] {
    const ids = collectSplitCanvasLeaves(state.root).map(leaf => state.groups[leaf.payload.groupId].activeTabId);
    return ids.length >= 2 ? [ids] : [];
}

function discardParkedPreviewsFor(state: WorkspaceState, group: WorkspaceGroup, tab: WorkspaceTab) {
    return tab.preview && group.mru.find(id => state.tabs[id]?.preview) === tab.id
        ? removeGroupPreviewTabs(group, state.tabs, tab.id) : { group, removedTabIds: [] };
}

function keepPreviewTab(state: WorkspaceState, group: WorkspaceGroup, tab: WorkspaceTab, pinned: boolean): WorkspaceState {
    const parked = discardParkedPreviewsFor(state, group, tab);
    return {
        ...state,
        tabs: { ...withoutTabs(state.tabs, parked.removedTabIds), [tab.id]: { ...tab, pinned, preview: false } },
        groups: parked.group === group ? state.groups : { ...state.groups, [group.id]: parked.group as WorkspaceGroup },
        fallbackTitlesByTabId: withoutTabs(state.fallbackTitlesByTabId, parked.removedTabIds),
        tabPairs: removePairMembers(state, parked.removedTabIds),
    };
}

function removePairMembers(state: WorkspaceState, ids: readonly string[]): WorkspaceState['tabPairs'] {
    if (ids.length === 0) return state.tabPairs;
    const removedIds = new Set(ids);
    if (!state.tabPairs.some(pair => pair.some(id => removedIds.has(id)))) return state.tabPairs;
    return state.tabPairs.map(pair => pair.filter(id => !removedIds.has(id))).filter(pair => pair.length >= 2);
}

export function createWorkspaceState(tab: WorkspaceTab): WorkspaceState {
    return {
        v: 1,
        tabs: { [tab.id]: tab },
        groups: { 'group:1': { id: 'group:1', tabIds: [tab.id], activeTabId: tab.id, mru: [tab.id] } },
        root: { id: 'group:1', kind: 'leaf', leafKind: 'workspace-group', payload: { groupId: 'group:1' } },
        focusedGroupId: 'group:1',
        maximizedGroupId: null,
        fallbackTitlesByTabId: {},
        tabPairs: [],
        recentlyClosed: [],
    };
}

/** Bulk commands retain pins and use strip order, independent of caller order or duplicate ids. */
export function selectWorkspaceClosableTabIds(state: WorkspaceState, groupId: string, requestedIds: readonly string[]): readonly string[] {
    const requested = new Set(requestedIds);
    return state.groups[groupId]?.tabIds.filter(id => requested.has(id) && state.tabs[id] && !state.tabs[id].pinned) ?? [];
}

/**
 * Tabs whose destination is known gone (a deleted Project): each group's closable ones, never the tab a group shows,
 * which keeps its own not-found page and Back, and never a pin.
 */
export function selectWorkspaceTabsForGoneDestinations(state: WorkspaceState, isGone: (target: WorkspaceTab['target']) => boolean):
    readonly Readonly<{ groupId: string; tabIds: readonly string[] }>[] {
    return Object.values(state.groups).flatMap(group => {
        const tabIds = selectWorkspaceClosableTabIds(state, group.id, group.tabIds.filter(id => id !== group.activeTabId
            && state.tabs[id] && isGone(state.tabs[id].target)));
        return tabIds.length ? [{ groupId: group.id, tabIds }] : [];
    });
}

export function reduceWorkspaceState(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
    switch (action.type) {
        case 'setPresentation': {
            const tab = state.tabs[action.tabId];
            if (!tab || tab.presentation?.windowId === action.presentation?.windowId) return state;
            const { presentation: _presentation, ...retained } = tab;
            return { ...state, tabs: { ...state.tabs, [tab.id]: {
                ...retained, ...(action.presentation ? { presentation: action.presentation } : {}),
            } } };
        }
        case 'openSplitTab': {
            if (!state.groups[action.groupId] || state.tabs[action.tab.id]) return state;
            const opened = reduceWorkspaceState(state, { type: 'openTab', groupId: action.groupId,
                tab: { ...action.tab, preview: false } });
            const split = reduceWorkspaceState(opened, { ...action, type: 'splitTab', tabId: action.tab.id,
                sourceGroupId: action.groupId, targetGroupId: action.groupId });
            return split.root === state.root ? state : split;
        }
        case 'openTab': {
            const group = state.groups[action.groupId];
            if (!group) return state;
            const existing = groupContaining(state, action.tab.id);
            if (existing) return reduceWorkspaceState(state, { type: 'activateTab', groupId: existing.id, tabId: action.tab.id });
            const retainedPreviews = action.recentSessionPreviewKeepCount && action.recentSessionPreviewKeepCount > 1
                ? new Set(group.mru.filter(id => state.tabs[id]?.preview && state.tabs[id]?.target.kind === 'session')
                    .slice(0, action.recentSessionPreviewKeepCount - 1))
                : undefined;
            const preview = action.tab.preview
                ? removeGroupPreviewTabs(group, state.tabs, action.retainPreviewTabId, retainedPreviews)
                : { group, removedTabIds: [] };
            const nextGroup = insertGroupTab(preview.group, action.tab.id, action.beforeTabId);
            const focused = splitCanvasReduce(canvasFor(state), { type: 'focusLeaf', leafId: group.id });
            const baseFallbackTitles = withoutTabs(state.fallbackTitlesByTabId, preview.removedTabIds);
            return {
                ...fromCanvas(state, focused),
                tabs: { ...withoutTabs(state.tabs, preview.removedTabIds), [action.tab.id]: action.tab },
                groups: { ...state.groups, [group.id]: nextGroup as WorkspaceGroup },
                fallbackTitlesByTabId: action.fallbackTitle === undefined
                    ? baseFallbackTitles
                    : { ...baseFallbackTitles, [action.tab.id]: action.fallbackTitle },
                tabPairs: removePairMembers(state, preview.removedTabIds),
            };
        }
        case 'adoptRestoredTab': {
            const tab = state.tabs[action.tabId];
            const saved = state.tabs[action.restoredTabId];
            const source = groupContaining(state, action.tabId);
            const destination = groupContaining(state, action.restoredTabId);
            if (!tab?.preview || !saved || saved.preview || !source || !destination) return state;
            const moved = reduceWorkspaceState(state, { type: 'moveTab', tabId: tab.id,
                sourceGroupId: source.id, targetGroupId: destination.id, beforeTabId: saved.id });
            const closed = reduceWorkspaceState(moved, { type: 'closeTab', groupId: destination.id, tabId: saved.id,
                newTab: tab, remember: false });
            const title = state.fallbackTitlesByTabId[tab.id] ?? state.fallbackTitlesByTabId[saved.id];
            return {
                ...closed,
                tabs: { ...closed.tabs, [tab.id]: { ...tab, preview: false, pinned: saved.pinned, target: action.target } },
                fallbackTitlesByTabId: title === undefined ? closed.fallbackTitlesByTabId
                    : { ...closed.fallbackTitlesByTabId, [tab.id]: title },
                tabPairs: state.tabPairs.map(pair => pair.map(id => id === saved.id ? tab.id : id)),
            };
        }
        case 'activateTab': {
            const group = state.groups[action.groupId];
            if (!group || !group.tabIds.includes(action.tabId)) return state;
            const nextGroup = activateGroupTab(group, action.tabId);
            const focused = splitCanvasReduce(canvasFor(state), { type: 'focusLeaf', leafId: group.id });
            if (nextGroup === group && focused.focusedLeafId === state.focusedGroupId
                && focused.maximizedLeafId === state.maximizedGroupId) return state;
            return { ...fromCanvas(state, focused), groups: { ...state.groups, [group.id]: nextGroup as WorkspaceGroup } };
        }
        case 'closeTabs': {
            const group = state.groups[action.groupId];
            const tabIds = selectWorkspaceClosableTabIds(state, action.groupId, action.tabIds);
            if (!group || tabIds.length === 0) return state;
            const singleGroup = Object.keys(state.groups).length === 1;
            if (tabIds.length === group.tabIds.length && singleGroup
                && (action.newTab.target.kind !== 'newTab' || state.tabs[action.newTab.id])) return state;
            const originalIndexById = new Map<string, number>();
            const memberSet = new Set<string>();
            for (let index = 0; index < group.tabIds.length; index += 1) {
                const id = group.tabIds[index]!;
                originalIndexById.set(id, index);
                memberSet.add(id);
            }
            const seenMru = new Set<string>();
            const normalizedMru: string[] = [];
            const pushMru = (id: string | null | undefined) => {
                if (id != null && memberSet.has(id) && !seenMru.has(id)) {
                    seenMru.add(id);
                    normalizedMru.push(id);
                }
            };
            pushMru(group.activeTabId);
            for (let index = 0; index < group.mru.length; index += 1) pushMru(group.mru[index]);
            for (let index = group.tabIds.length - 1; index >= 0; index -= 1) pushMru(group.tabIds[index]);

            const removedSet = new Set<string>();
            const closedInOrder: string[] = [];
            let firstStep = true;
            let parkedPruned = false;
            for (let index = 0; index < tabIds.length; index += 1) {
                const tabId = tabIds[index]!;
                if (removedSet.has(tabId)) continue;
                const tab = state.tabs[tabId];
                if (!tab) continue;
                if (tab.preview && !parkedPruned) {
                    const mruSource = firstStep ? group.mru : normalizedMru;
                    let shownPreview: string | undefined;
                    for (let m = 0; m < mruSource.length; m += 1) {
                        const candidateId = mruSource[m]!;
                        if (!removedSet.has(candidateId) && state.tabs[candidateId]?.preview) {
                            shownPreview = candidateId;
                            break;
                        }
                    }
                    if (shownPreview === tabId) {
                        parkedPruned = true;
                        for (let g = 0; g < group.tabIds.length; g += 1) {
                            const id = group.tabIds[g]!;
                            if (id !== tabId && state.tabs[id]?.preview) removedSet.add(id);
                        }
                    }
                }
                removedSet.add(tabId);
                closedInOrder.push(tabId);
                firstStep = false;
            }

            const remainingTabIds: string[] = [];
            for (let index = 0; index < group.tabIds.length; index += 1) {
                const id = group.tabIds[index]!;
                if (!removedSet.has(id)) remainingTabIds.push(id);
            }
            if (remainingTabIds.length === 0 && singleGroup
                && (action.newTab.target.kind !== 'newTab' || state.tabs[action.newTab.id])) return state;

            const removedList = [...removedSet];
            const tabs = withoutTabs(state.tabs, removedList);
            const titles = withoutTabs(state.fallbackTitlesByTabId, removedList);
            const tabPairs = removePairMembers(state, removedList);

            const recordedIds = new Set<string>();
            const prependedClosed: ClosedWorkspaceTab[] = [];
            const placement = remainingTabIds.length === 0 ? closedPanePlacement(state.root, group.id) : undefined;
            for (let index = closedInOrder.length - 1; index >= 0; index -= 1) {
                const tabId = closedInOrder[index]!;
                const tab = state.tabs[tabId]!;
                if (tab.target.kind === 'newTab' || tab.temporaryOpener || recordedIds.has(tabId)) continue;
                recordedIds.add(tabId);
                const fallbackTitle = state.fallbackTitlesByTabId[tabId];
                prependedClosed.push({
                    tab,
                    groupId: group.id,
                    index: originalIndexById.get(tabId)!,
                    ...(fallbackTitle === undefined ? {} : { fallbackTitle }),
                    ...(remainingTabIds.length === 0 && index === closedInOrder.length - 1 ? { placement } : {}),
                });
            }
            const recentlyClosed = prependedClosed.length === 0
                ? state.recentlyClosed
                : [...prependedClosed, ...state.recentlyClosed.filter(entry => !recordedIds.has(entry.tab.id))];

            if (remainingTabIds.length > 0) {
                const remainingMru: string[] = [];
                for (let index = 0; index < normalizedMru.length; index += 1) {
                    const id = normalizedMru[index]!;
                    if (!removedSet.has(id)) remainingMru.push(id);
                }
                const activeTabId = removedSet.has(group.activeTabId) ? (remainingMru[0] ?? '') : group.activeTabId;
                const nextGroup: WorkspaceGroup = { ...group, tabIds: remainingTabIds, activeTabId, mru: remainingMru };
                return { ...state, recentlyClosed, tabs, fallbackTitlesByTabId: titles, groups: { ...state.groups, [group.id]: nextGroup }, tabPairs };
            }
            if (singleGroup) {
                const replacement = insertGroupTab({ ...group, tabIds: [], activeTabId: null, mru: [] }, action.newTab.id);
                return {
                    ...state, recentlyClosed, tabs: { ...tabs, [action.newTab.id]: action.newTab },
                    groups: { [group.id]: replacement as WorkspaceGroup }, fallbackTitlesByTabId: titles, tabPairs,
                };
            }
            const closed = splitCanvasReduce(canvasFor(state), { type: 'closeLeaf', leafId: group.id });
            const groups = { ...state.groups };
            delete groups[group.id];
            return { ...fromCanvas(state, closed), recentlyClosed, tabs, groups, fallbackTitlesByTabId: titles, tabPairs };
        }
        case 'closeTab': {
            const group = state.groups[action.groupId];
            if (!group?.tabIds.includes(action.tabId)) return state;
            const tab = state.tabs[action.tabId];
            const pruned = discardParkedPreviewsFor(state, group, tab);
            const removed = [tab.id, ...pruned.removedTabIds];
            const tabs = withoutTabs(state.tabs, removed);
            const titles = withoutTabs(state.fallbackTitlesByTabId, removed);
            const nextGroup = closeGroupTab(pruned.group, tab.id);
            const recentlyClosed = action.remember === false || tab.temporaryOpener || tab.target.kind === 'newTab' ? state.recentlyClosed : [
                { tab, groupId: group.id, index: group.tabIds.indexOf(tab.id),
                    ...(state.fallbackTitlesByTabId[tab.id] === undefined ? {} : { fallbackTitle: state.fallbackTitlesByTabId[tab.id] }),
                    ...(nextGroup.tabIds.length === 0 ? { placement: closedPanePlacement(state.root, group.id) } : {}),
                },
                ...state.recentlyClosed.filter(entry => entry.tab.id !== tab.id),
            ];
            if (nextGroup.tabIds.length > 0) {
                return { ...state, recentlyClosed, tabs, fallbackTitlesByTabId: titles, groups: { ...state.groups, [group.id]: nextGroup as WorkspaceGroup }, tabPairs: removePairMembers(state, removed) };
            }
            if (Object.keys(state.groups).length === 1) {
                if (action.newTab.target.kind !== 'newTab' || action.newTab.id === action.tabId || state.tabs[action.newTab.id]) return state;
                const replacement = insertGroupTab({ ...nextGroup, activeTabId: null }, action.newTab.id);
                return {
                    ...state, recentlyClosed, tabs: { ...tabs, [action.newTab.id]: action.newTab },
                    groups: { [group.id]: replacement as WorkspaceGroup }, fallbackTitlesByTabId: titles,
                    tabPairs: removePairMembers(state, removed),
                };
            }
            const closed = splitCanvasReduce(canvasFor(state), { type: 'closeLeaf', leafId: group.id });
            const groups = { ...state.groups };
            delete groups[group.id];
            return { ...fromCanvas(state, closed), recentlyClosed, tabs, groups, fallbackTitlesByTabId: titles, tabPairs: removePairMembers(state, removed) };
        }
        case 'reopenTab': {
            const entry = action.tabId ? state.recentlyClosed.find(item => item.tab.id === action.tabId) : state.recentlyClosed[0];
            if (!entry) return state;
            const recentlyClosed = state.recentlyClosed.filter(item => item !== entry);
            const existingTabId = action.reuseTabId ?? entry.tab.id;
            const existing = groupContaining(state, existingTabId);
            if (existing) {
                const retargeted = reduceWorkspaceState(state, { type: 'setTarget', tabId: existingTabId, target: entry.tab.target });
                const kept = reduceWorkspaceState(retargeted, { type: 'promoteTab', tabId: existingTabId });
                return { ...reduceWorkspaceState(kept, { type: 'activateTab', groupId: existing.id, tabId: existingTabId }), recentlyClosed };
            }
            const root = state.groups[entry.groupId] ? state.root : restoreClosedPane(state.root, entry);
            const restoredPane = root !== state.root;
            const groupId = state.groups[entry.groupId] || restoredPane ? entry.groupId : state.focusedGroupId;
            const group = state.groups[groupId] ?? { id: groupId, tabIds: [], activeTabId: '', mru: [] };
            const restoredGroup = insertGroupTab(group, entry.tab.id, group.tabIds[entry.index] ?? null);
            const reopened = {
                ...state, root, recentlyClosed, focusedGroupId: groupId, maximizedGroupId: null,
                tabs: { ...state.tabs, [entry.tab.id]: { ...entry.tab, preview: false } },
                groups: { ...state.groups, [groupId]: restoredGroup as WorkspaceGroup },
                fallbackTitlesByTabId: { ...state.fallbackTitlesByTabId, ...(entry.fallbackTitle === undefined ? {} : { [entry.tab.id]: entry.fallbackTitle }) },
            };
            return restoredPane ? { ...reopened, tabPairs: projectWorkspaceSplitTabPairs(reopened) } : reopened;
        }
        case 'reorderTab': {
            const group = state.groups[action.groupId];
            if (!group) return state;
            let beforeTabId = action.beforeTabId;
            if (action.index !== undefined) {
                if (!Number.isInteger(action.index) || action.index < 0 || action.index >= group.tabIds.length) return state;
                beforeTabId = group.tabIds.filter(id => id !== action.tabId)[action.index] ?? null;
            }
            const reordered = reorderGroupTab(group, action.tabId, beforeTabId ?? null);
            return reordered === group ? state : { ...state, groups: { ...state.groups, [group.id]: reordered as WorkspaceGroup } };
        }
        case 'moveTab': {
            const source = state.groups[action.sourceGroupId];
            const target = state.groups[action.targetGroupId];
            const tab = state.tabs[action.tabId];
            if (!source || !target || !tab || !source.tabIds.includes(tab.id)) return state;
            // Moving an existing view is an explicit keep intent. Its destination's
            // current preview remains open rather than being replaced by the move.
            const kept = source.id !== target.id && tab.preview ? keepPreviewTab(state, source, tab, tab.pinned) : state;
            const moved = moveGroupTab(kept.groups[source.id], target, kept.tabs[tab.id], kept.tabs, action.beforeTabId);
            if (source.id === target.id) {
                const activated = reduceWorkspaceState(state, { type: 'activateTab', groupId: target.id, tabId: tab.id });
                return moved.target === target ? activated : { ...activated, groups: { ...activated.groups, [target.id]: moved.target as WorkspaceGroup } };
            }
            const groups = { ...kept.groups, [source.id]: moved.source as WorkspaceGroup, [target.id]: moved.target as WorkspaceGroup };
            let canvas = canvasFor(kept);
            if (moved.source.tabIds.length === 0) {
                delete groups[source.id];
                canvas = splitCanvasReduce(canvas, { type: 'closeLeaf', leafId: source.id });
            }
            canvas = splitCanvasReduce(canvas, { type: 'focusLeaf', leafId: target.id });
            return {
                ...fromCanvas(kept, canvas), groups,
                tabPairs: projectWorkspaceSplitTabPairs({ root: canvas.root!, groups }),
            };
        }
        case 'splitTab': {
            const source = state.groups[action.sourceGroupId];
            const target = state.groups[action.targetGroupId];
            const tab = state.tabs[action.tabId];
            if (!source || !target || !tab || !source.tabIds.includes(tab.id) || state.groups[action.newGroupId]) return state;
            const pruned = discardParkedPreviewsFor(state, source, tab);
            if (source.id === target.id && pruned.group.tabIds.length === 1
                && (!action.newTabForSource || action.newTabForSource.target.kind !== 'newTab'
                    || state.tabs[action.newTabForSource.id])) return state;
            let canvas = splitCanvasReduce(canvasFor(state), {
                type: 'splitLeaf', targetLeafId: target.id, axis: action.axis,
                placement: action.placement, newLeaf: leaf(action.newGroupId),
                availableSizePx: action.availableSizePx,
                minimumFirstSizePx: action.minimumFirstSizePx,
                minimumSecondSizePx: action.minimumSecondSizePx,
            });
            if (canvas.root === state.root) return state;
            const remainder = closeGroupTab(pruned.group, tab.id);
            const groups = {
                ...state.groups,
                [source.id]: remainder as WorkspaceGroup,
                [action.newGroupId]: {
                    id: action.newGroupId, tabIds: [tab.id], activeTabId: tab.id, mru: [tab.id],
                },
            };
            let tabs = withoutTabs(state.tabs, pruned.removedTabIds);
            if (remainder.tabIds.length === 0) {
                if (source.id === target.id && action.newTabForSource) {
                    const replacement = insertGroupTab({ ...remainder, activeTabId: null }, action.newTabForSource.id);
                    groups[source.id] = replacement as WorkspaceGroup;
                    tabs = { ...tabs, [action.newTabForSource.id]: action.newTabForSource };
                } else {
                    delete groups[source.id];
                    canvas = splitCanvasReduce(canvas, { type: 'closeLeaf', leafId: source.id });
                }
            }
            canvas = splitCanvasReduce(canvas, { type: 'focusLeaf', leafId: action.newGroupId });
            return {
                ...fromCanvas(state, canvas), tabs, groups,
                fallbackTitlesByTabId: withoutTabs(state.fallbackTitlesByTabId, pruned.removedTabIds),
                tabPairs: projectWorkspaceSplitTabPairs({ root: canvas.root!, groups }),
            };
        }
        case 'resize': {
            const canvas = splitCanvasReduce(canvasFor(state), {
                type: 'setSplitRatio', splitId: action.splitId, ratio: action.ratio,
                availableSizePx: action.availableSizePx,
                minimumFirstSizePx: action.minimumFirstSizePx,
                minimumSecondSizePx: action.minimumSecondSizePx,
            });
            return canvas.root === state.root ? state : fromCanvas(state, canvas);
        }
        case 'focusGroup': {
            if (!state.groups[action.groupId]) return state;
            const canvas = splitCanvasReduce(canvasFor(state), { type: 'focusLeaf', leafId: action.groupId });
            return canvas.focusedLeafId === state.focusedGroupId && canvas.maximizedLeafId === state.maximizedGroupId
                ? state : fromCanvas(state, canvas);
        }
        case 'toggleMaximize': {
            if (!state.groups[action.groupId]) return state;
            return fromCanvas(state, splitCanvasReduce(canvasFor(state), { type: 'toggleMaximizeLeaf', leafId: action.groupId }));
        }
        case 'restoreMaximize': {
            if (!state.maximizedGroupId) return state;
            return fromCanvas(state, splitCanvasReduce(canvasFor(state), { type: 'restoreMaximize' }));
        }
        case 'setTarget': {
            const tab = state.tabs[action.tabId];
            // Header declarations and mounted controls belong to this retained
            // target. Re-adopting equal route data does not replace its lifetime.
            if (!tab || sameDestinationRef(tab.target, action.target)) return state;
            // A temporary page's tab that shows something else is an ordinary tab again.
            const { temporaryOpener: _temporaryOpener, ...kept } = tab;
            return { ...state, tabs: { ...state.tabs, [tab.id]: { ...kept, target: action.target } },
                fallbackTitlesByTabId: withoutTabs(state.fallbackTitlesByTabId, [tab.id]) };
        }
        case 'setFallbackTitle': {
            if (!state.tabs[action.tabId] || state.fallbackTitlesByTabId[action.tabId] === action.title) return state;
            return { ...state, fallbackTitlesByTabId: { ...state.fallbackTitlesByTabId, [action.tabId]: action.title } };
        }
        case 'promoteTab': {
            const tab = state.tabs[action.tabId];
            const group = groupContaining(state, action.tabId);
            return tab?.preview && group ? keepPreviewTab(state, group, tab, tab.pinned) : state;
        }
        case 'setPinned': {
            const tab = state.tabs[action.tabId];
            const group = groupContaining(state, action.tabId);
            if (!tab || !group) return state;
            if (action.pinned && tab.preview) return keepPreviewTab(state, group, tab, true);
            if (tab.pinned === action.pinned) return state;
            return { ...state, tabs: { ...state.tabs, [tab.id]: { ...tab, pinned: action.pinned } } };
        }
    }
}
