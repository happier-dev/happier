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

function getFocusedGroupId(details: PaneDetailsState): string | null {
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

function buildGroupView(
    details: PaneDetailsState,
    groupId: string,
    focusedGroupId: string | null,
): DetailsWorkspaceGroupView | null {
    const group = getOwnDetailsWorkspaceRecordEntry(details.groupsById, groupId);
    if (!group) return null;
    const tabs = group.tabKeys
        .map((tabKey) => getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tabKey) ?? null)
        .filter((tab): tab is NonNullable<typeof tab> => tab != null && !tab.presentation);
    const activeTabKey = readGroupActiveTabKey(details, group);
    return {
        id: group.id,
        tabKeys: tabs.map((tab) => tab.key),
        activeTabKey,
        tabs,
        isFocused: group.id === focusedGroupId,
    };
}

export function buildDetailsWorkspaceStateView(details: PaneDetailsState): PaneDetailsStateView {
    const focusedGroupId = getFocusedGroupId(details);
    const groupIds = listDetailsWorkspaceGroupIds(details.root);
    const groups = groupIds
        .map((groupId) => buildGroupView(details, groupId, focusedGroupId))
        .filter((group): group is NonNullable<typeof group> => group != null);
    const focusedGroup = groups.find((group) => group.id === focusedGroupId) ?? groups[0] ?? null;
    return {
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
}
