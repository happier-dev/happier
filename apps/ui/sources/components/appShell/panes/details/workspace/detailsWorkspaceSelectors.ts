import {
    listDetailsWorkspaceGroupIds,
} from './detailsWorkspaceSplitCanvas';
import {
    getOwnDetailsWorkspaceRecordEntry,
    readDetailsTabRehydrationFallbackState,
} from './detailsWorkspaceTypes';

/** A viewer switch keeps its original file identity through the existing restoration fallback. */
export function resolveDetailsPresentationTabKey(details: PaneDetailsState, requestedKey: string): string {
    if (getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, requestedKey)) return requestedKey;
    return Object.keys(details.tabsByKey).find(key =>
        readDetailsTabRehydrationFallbackState(getOwnDetailsWorkspaceRecordEntry(details.tabState, key))?.key === requestedKey,
    ) ?? requestedKey;
}
import type {
    DetailsWorkspaceGroupView,
    PaneDetailsState,
    PaneDetailsStateView,
} from './detailsWorkspaceTypes';

/** What a view of the groups reads; opening order counters are the writer's own. */
type DetailsWorkspaceSource = Omit<PaneDetailsState, 'nextGroupOrdinal'>;

function getFocusedGroupId(details: DetailsWorkspaceSource): string | null {
    if (
        details.focusedGroupId
        && getOwnDetailsWorkspaceRecordEntry(details.groupsById, details.focusedGroupId)
    ) {
        return details.focusedGroupId;
    }
    const groupIds = listDetailsWorkspaceGroupIds(details.root);
    return groupIds[0] ?? null;
}

function readGroupActiveTabKey(details: PaneDetailsState, group: PaneDetailsState['groupsById'][string]): string | null {
    let fallback: string | null = null;
    for (const key of group.tabKeys) {
        const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, key);
        if (!tab || tab.presentation) continue;
        if (tab.key === group.activeTabKey) return tab.key;
        fallback = tab.key;
    }
    return fallback;
}

/** Navigation chrome needs the focused tab identity, without building every group's view or reading drafts. */
export function readDetailsWorkspaceActiveTabKey(details: PaneDetailsState): string | null {
    const focusedGroupId = getFocusedGroupId(details);
    const groupIds = listDetailsWorkspaceGroupIds(details.root);
    const groupId = groupIds.find(id => id === focusedGroupId && getOwnDetailsWorkspaceRecordEntry(details.groupsById, id))
        ?? groupIds.find(id => getOwnDetailsWorkspaceRecordEntry(details.groupsById, id));
    const group = groupId ? getOwnDetailsWorkspaceRecordEntry(details.groupsById, groupId) : undefined;
    return group ? readGroupActiveTabKey(details, group) : null;
}

const detailsWorkspaceStateViewCache = new WeakMap<DetailsWorkspaceSource, PaneDetailsStateView>();

function buildGroupView(
    details: DetailsWorkspaceSource,
    groupId: string,
    focusedGroupId: string | null,
): DetailsWorkspaceGroupView | null {
    const group = getOwnDetailsWorkspaceRecordEntry(details.groupsById, groupId);
    if (!group) return null;
    const tabs: NonNullable<ReturnType<typeof getOwnDetailsWorkspaceRecordEntry<PaneDetailsState['tabsByKey'][string]>>>[] = [];
    const tabKeys: string[] = [];
    let activeTabKey: string | null = null;
    let matchedActive = false;
    for (let i = 0; i < group.tabKeys.length; i += 1) {
        const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, group.tabKeys[i]!);
        if (!tab || tab.presentation) continue;
        tabs.push(tab);
        tabKeys.push(tab.key);
        if (tab.key === group.activeTabKey) {
            activeTabKey = tab.key;
            matchedActive = true;
        } else if (!matchedActive) {
            activeTabKey = tab.key;
        }
    }
    return {
        id: group.id,
        tabKeys,
        activeTabKey,
        tabs,
        isFocused: group.id === focusedGroupId,
    };
}

export function buildDetailsWorkspaceStateView(details: DetailsWorkspaceSource): PaneDetailsStateView {
    const cached = detailsWorkspaceStateViewCache.get(details);
    if (cached !== undefined) return cached;
    const focusedGroupId = getFocusedGroupId(details);
    const groupIds = listDetailsWorkspaceGroupIds(details.root);
    const groups: DetailsWorkspaceGroupView[] = [];
    let focusedGroup: DetailsWorkspaceGroupView | null = null;
    for (let i = 0; i < groupIds.length; i += 1) {
        const groupView = buildGroupView(details, groupIds[i]!, focusedGroupId);
        if (!groupView) continue;
        groups.push(groupView);
        if (groupView.id === focusedGroupId) focusedGroup = groupView;
    }
    focusedGroup ??= groups[0] ?? null;
    const view: PaneDetailsStateView = {
        isOpen: details.isOpen,
        tabState: details.tabState,
        tabs: focusedGroup?.tabs ?? [],
        activeTabKey: focusedGroup?.activeTabKey ?? null,
        groups,
        root: details.root,
        focusedGroupId,
        maximizedGroupId: details.maximizedGroupId,
        overlay: details.overlay,
    };
    detailsWorkspaceStateViewCache.set(details, view);
    return view;
}
