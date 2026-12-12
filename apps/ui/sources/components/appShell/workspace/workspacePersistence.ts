import type { DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { SplitCanvasNode } from '../splitCanvas/model/splitCanvasTypes';
import { hideBackgroundWorkspacePreviews, type WorkspaceGroup, type WorkspaceState, type WorkspaceTab } from './workspaceState';

function record(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function nonempty(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

function parseTarget(value: unknown): DestinationRef | null {
    const candidate = record(value);
    const params = record(candidate?.params);
    if (!candidate || !nonempty(candidate.kind) || !params) return null;
    for (const key in params) {
        if (Object.hasOwn(params, key) && typeof params[key] !== 'string') return null;
    }
    // A removed catalog kind remains intact so the destination host can show its tombstone.
    return { kind: candidate.kind, params: params as Record<string, string> };
}

function parseTab(value: unknown, id: string): WorkspaceTab | null {
    const candidate = record(value);
    const target = parseTarget(candidate?.target);
    if (!candidate || candidate.id !== id || !target
        || typeof candidate.pinned !== 'boolean' || typeof candidate.preview !== 'boolean'
        || (candidate.pinned && candidate.preview)) return null;
    const presentation = candidate.presentation === undefined ? null : record(candidate.presentation);
    if (candidate.presentation !== undefined && !nonempty(presentation?.windowId)) return null;
    return { id, target, pinned: candidate.pinned, preview: candidate.preview,
        ...(presentation ? { presentation: { windowId: presentation.windowId as string } } : {}),
    };
}

function parseGroup(value: unknown, id: string): WorkspaceGroup | null {
    const candidate = record(value);
    const tabIds = candidate?.tabIds;
    const mru = candidate?.mru;
    if (!candidate || candidate.id !== id || !Array.isArray(tabIds) || tabIds.length === 0
        || !nonempty(candidate.activeTabId) || !Array.isArray(mru)) return null;
    // Membership by set: a restored layout can hold a thousand tabs, and each check runs once per tab.
    const members = new Set<string>();
    for (let i = 0; i < tabIds.length; i += 1) {
        const tabId = tabIds[i];
        if (!nonempty(tabId) || members.has(tabId)) return null;
        members.add(tabId);
    }
    if (!members.has(candidate.activeTabId)) return null;
    const seenMru = new Set<string>();
    for (let i = 0; i < mru.length; i += 1) {
        const tabId = mru[i];
        if (!nonempty(tabId) || !members.has(tabId) || seenMru.has(tabId)) return null;
        seenMru.add(tabId);
    }
    if (!seenMru.has(candidate.activeTabId)) return null;
    return {
        id,
        tabIds: tabIds as string[],
        activeTabId: candidate.activeTabId,
        mru: mru as string[],
    };
}

function parseNode(
    value: unknown,
    leafIds: Set<string>,
    splitIds: Set<string>,
): WorkspaceState['root'] | null {
    const candidate = record(value);
    if (!candidate || !nonempty(candidate.id)) return null;
    if (candidate.kind === 'leaf') {
        const payload = record(candidate.payload);
        if (candidate.leafKind !== 'workspace-group' || payload?.groupId !== candidate.id
            || leafIds.has(candidate.id)) return null;
        leafIds.add(candidate.id);
        return { id: candidate.id, kind: 'leaf', leafKind: 'workspace-group', payload: { groupId: candidate.id } };
    }
    if (candidate.kind !== 'split' || (candidate.axis !== 'row' && candidate.axis !== 'column')
        || typeof candidate.ratio !== 'number' || !Number.isFinite(candidate.ratio)
        || candidate.ratio <= 0 || candidate.ratio >= 1 || splitIds.has(candidate.id)) return null;
    splitIds.add(candidate.id);
    const first = parseNode(candidate.first, leafIds, splitIds);
    const second = parseNode(candidate.second, leafIds, splitIds);
    if (!first || !second) return null;
    return {
        id: candidate.id, kind: 'split', axis: candidate.axis,
        ratio: candidate.ratio, first, second,
    } satisfies SplitCanvasNode<Readonly<{ groupId: string }>>;
}

export function serializeWorkspaceLayout(state: WorkspaceState): Omit<WorkspaceState, 'recentlyClosed'> {
    const { recentlyClosed: _recentlyClosed, ...layout } = state;
    let groupsChanged = false;
    let savedTabCount = 0;
    let groups: Record<string, WorkspaceGroup> | null = null;
    for (const id in layout.groups) {
        if (!Object.hasOwn(layout.groups, id)) continue;
        const group = layout.groups[id]!;
        const filtered = hideBackgroundWorkspacePreviews(state, group);
        savedTabCount += filtered.tabIds.length;
        if (filtered !== group) {
            if (groups === null) {
                groups = { ...layout.groups };
            }
            groups[id] = filtered;
            groupsChanged = true;
        }
    }
    let totalTabCount = 0;
    for (const id in layout.tabs) {
        if (Object.hasOwn(layout.tabs, id)) totalTabCount += 1;
    }
    if (!groupsChanged && savedTabCount === totalTabCount) {
        return layout;
    }
    const finalGroups = groups ?? layout.groups;
    const savedIds = new Set<string>();
    for (const id in finalGroups) {
        if (!Object.hasOwn(finalGroups, id)) continue;
        const tabIds = finalGroups[id]!.tabIds;
        for (let i = 0; i < tabIds.length; i += 1) {
            savedIds.add(tabIds[i]!);
        }
    }
    if (savedIds.size === totalTabCount) return layout;
    const tabs: Record<string, WorkspaceTab> = {};
    for (const id in layout.tabs) {
        if (Object.hasOwn(layout.tabs, id) && savedIds.has(id)) {
            tabs[id] = layout.tabs[id]!;
        }
    }
    const fallbackTitlesByTabId: Record<string, string> = {};
    for (const id in layout.fallbackTitlesByTabId) {
        if (Object.hasOwn(layout.fallbackTitlesByTabId, id) && savedIds.has(id)) {
            fallbackTitlesByTabId[id] = layout.fallbackTitlesByTabId[id]!;
        }
    }
    const tabPairs: (readonly string[])[] = [];
    for (let i = 0; i < layout.tabPairs.length; i += 1) {
        const pair = layout.tabPairs[i]!;
        const kept: string[] = [];
        for (let j = 0; j < pair.length; j += 1) {
            const id = pair[j]!;
            if (savedIds.has(id)) kept.push(id);
        }
        if (kept.length > 1) tabPairs.push(kept);
    }
    return {
        ...layout,
        groups: finalGroups,
        tabs,
        fallbackTitlesByTabId,
        tabPairs,
    };
}

export type WorkspaceLayoutScope = Readonly<{ serverId: string; accountId: string; windowId: string }>;

export function workspaceLayoutScopeKey(scope: WorkspaceLayoutScope): string {
    return JSON.stringify([scope.serverId, scope.accountId, scope.windowId]);
}

export function parseWorkspaceLayout(value: unknown): WorkspaceState | null {
    const candidate = record(value);
    const rawTabs = record(candidate?.tabs);
    const rawGroups = record(candidate?.groups);
    const rawTitles = candidate?.fallbackTitlesByTabId === undefined
        ? {} : record(candidate.fallbackTitlesByTabId);
    if (!candidate || candidate.v !== 1 || !rawTabs || !rawGroups || !rawTitles
        || !nonempty(candidate.focusedGroupId)
        || (candidate.maximizedGroupId !== null && !nonempty(candidate.maximizedGroupId))) return null;

    const tabs: Record<string, WorkspaceTab> = {};
    let tabCount = 0;
    for (const id in rawTabs) {
        if (!Object.hasOwn(rawTabs, id)) continue;
        const parsedTab = parseTab(rawTabs[id], id);
        if (parsedTab === null) return null;
        tabs[id] = parsedTab;
        tabCount += 1;
    }
    const groups: Record<string, WorkspaceGroup> = {};
    let groupCount = 0;
    for (const id in rawGroups) {
        if (!Object.hasOwn(rawGroups, id)) continue;
        const parsedGroup = parseGroup(rawGroups[id], id);
        if (parsedGroup === null) return null;
        groups[id] = parsedGroup;
        groupCount += 1;
    }
    if (groupCount === 0) return null;
    const leafIds = new Set<string>();
    const root = parseNode(candidate.root, leafIds, new Set<string>());
    if (!root || leafIds.size !== groupCount
        || !Object.hasOwn(groups, candidate.focusedGroupId)
        || (candidate.maximizedGroupId !== null && !Object.hasOwn(groups, candidate.maximizedGroupId))) return null;
    for (const id of leafIds) {
        if (!Object.hasOwn(groups, id)) return null;
    }
    const seenMemberships = new Set<string>();
    for (const groupId in groups) {
        if (!Object.hasOwn(groups, groupId)) continue;
        const group = groups[groupId]!;
        let previewCount = 0;
        for (let i = 0; i < group.tabIds.length; i += 1) {
            const tabId = group.tabIds[i]!;
            if (!Object.hasOwn(tabs, tabId) || seenMemberships.has(tabId)) return null;
            seenMemberships.add(tabId);
            if (tabs[tabId]!.preview) {
                previewCount += 1;
                if (previewCount > 1) return null;
            }
        }
    }
    if (seenMemberships.size !== tabCount) return null;
    for (const id in rawTitles) {
        if (!Object.hasOwn(rawTitles, id)) continue;
        if (!Object.hasOwn(tabs, id) || typeof rawTitles[id] !== 'string') return null;
    }
    const tabPairs = candidate.tabPairs;
    if (!Array.isArray(tabPairs)) return null;
    const paired = new Set<string>();
    for (let i = 0; i < tabPairs.length; i += 1) {
        const pair = tabPairs[i];
        if (!Array.isArray(pair) || pair.length < 2) return null;
        for (let j = 0; j < pair.length; j += 1) {
            const id = pair[j];
            if (!nonempty(id) || !Object.hasOwn(tabs, id) || paired.has(id)) return null;
            paired.add(id);
        }
    }
    return {
        v: 1,
        tabs,
        groups,
        root,
        focusedGroupId: candidate.focusedGroupId,
        maximizedGroupId: candidate.maximizedGroupId as string | null,
        fallbackTitlesByTabId: rawTitles as Record<string, string>,
        tabPairs,
        recentlyClosed: [],
    };
}
