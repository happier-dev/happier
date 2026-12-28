import {
    createDetailsTabRehydrationFallbackState,
    getOwnDetailsWorkspaceRecordEntry,
    hasOwnDetailsWorkspaceRecordEntry,
    readDetailsTabRehydrationFallbackState,
    setOwnDetailsWorkspaceRecordEntry,
} from './detailsWorkspaceTypes';
import type {
    DetailsTab,
    DetailsTabOpenMode,
    DetailsTabState,
    DetailsWorkspaceAxis,
    DetailsWorkspaceGroupState,
    DetailsWorkspaceNode,
    DetailsWorkspacePlacement,
    DetailsWorkspaceOverlayState,
    PaneDetailsState,
} from './detailsWorkspaceTypes';
import type {
    PluginUiDestinationReferenceV1,
    PluginUiInstanceKeyV1,
} from '@happier-dev/protocol/plugins/ui';
import {
    applyDetailsWorkspaceSplitCanvasAction,
    createDetailsWorkspaceLeafNode,
    listDetailsWorkspaceGroupIds,
    mapDetailsWorkspaceAxisToSplitCanvasAxis,
} from './detailsWorkspaceSplitCanvas';
import { arePaneStateJsonValuesEqual } from '../../model/paneStateStructuralEquality';
import { readWorkspaceFileEditorDraft } from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileEditorDraft';
import {
    activateGroupTab,
    closeGroupTab,
    insertGroupTab,
    moveGroupTab,
    removeGroupPreviewTabs,
    replaceGroupTabId,
    setGroupTabPinned,
    type TabGroupState,
} from '@/components/appShell/workspace/tabGroups/tabGroupTransitions';

const ROOT_GROUP_ID = 'group:1';

function asTabGroup(group: DetailsWorkspaceGroupState): TabGroupState {
    return {
        id: group.id,
        tabIds: group.tabKeys,
        activeTabId: group.activeTabKey,
        mru: group.mru ?? [],
    };
}

function asDetailsGroup(group: TabGroupState): DetailsWorkspaceGroupState {
    return {
        id: group.id,
        tabKeys: group.tabIds,
        activeTabKey: group.activeTabId,
        mru: group.mru,
    };
}

function asGroupTab(tab: DetailsTabState) {
    return { id: tab.key, pinned: tab.isPinned, preview: tab.isPreview };
}

function withPinnedState(tab: DetailsTabState, pinned: boolean): DetailsTabState {
    const disposition = setGroupTabPinned(asGroupTab(tab), pinned);
    return { ...tab, isPinned: disposition.pinned, isPreview: disposition.preview };
}

export function createEmptyPaneDetailsState(): PaneDetailsState {
    return {
        isOpen: false,
        tabState: {},
        tabsByKey: {},
        groupsById: {},
        root: null,
        focusedGroupId: null,
        maximizedGroupId: null,
        nextGroupOrdinal: 1,
        overlay: null,
    };
}

function getNextGroupId(details: PaneDetailsState): string {
    return `group:${Math.max(1, details.nextGroupOrdinal)}`;
}

function extractGroupOrdinal(groupId: string): number {
    const match = /^group:(\d+)$/.exec(groupId);
    if (!match) return 0;
    return Number.parseInt(match[1] ?? '0', 10) || 0;
}

function getFirstGroupId(details: Readonly<Pick<PaneDetailsState, 'root'>>): string | null {
    return listDetailsWorkspaceGroupIds(details.root)[0] ?? null;
}

function findGroupIdByTabKey(details: PaneDetailsState, tabKey: string): string | null {
    for (const [groupId, group] of Object.entries(details.groupsById)) {
        if (group.tabKeys.includes(tabKey)) return groupId;
    }
    return null;
}

function sanitizeTabKeys(
    group: DetailsWorkspaceGroupState,
    tabsByKey: Readonly<Record<string, DetailsTabState>>,
): DetailsWorkspaceGroupState {
    let allPresent = true;
    for (let index = 0; index < group.tabKeys.length; index += 1) {
        if (getOwnDetailsWorkspaceRecordEntry(tabsByKey, group.tabKeys[index]!) == null) {
            allPresent = false;
            break;
        }
    }
    const tabKeys = allPresent
        ? group.tabKeys
        : group.tabKeys.filter((tabKey) => (
            getOwnDetailsWorkspaceRecordEntry(tabsByKey, tabKey) != null
        ));
    const activeTabKey = group.activeTabKey && tabKeys.includes(group.activeTabKey)
        ? group.activeTabKey
        : tabKeys.at(-1) ?? null;
    if (tabKeys === group.tabKeys && activeTabKey === group.activeTabKey) return group;
    return {
        ...group,
        tabKeys,
        activeTabKey,
    };
}

function ensureRootGroup(details: PaneDetailsState): PaneDetailsState {
    if (details.root) return details;
    return {
        ...details,
        groupsById: {
            [ROOT_GROUP_ID]: {
                id: ROOT_GROUP_ID,
                tabKeys: [],
                activeTabKey: null,
            },
        },
        root: createDetailsWorkspaceLeafNode(ROOT_GROUP_ID),
        focusedGroupId: ROOT_GROUP_ID,
        nextGroupOrdinal: Math.max(details.nextGroupOrdinal, 2),
    };
}

function withFocusedGroup(details: PaneDetailsState, targetGroupId?: string | null): string {
    return targetGroupId && getOwnDetailsWorkspaceRecordEntry(details.groupsById, targetGroupId)
        ? targetGroupId
        : details.focusedGroupId && getOwnDetailsWorkspaceRecordEntry(details.groupsById, details.focusedGroupId)
            ? details.focusedGroupId
            : getFirstGroupId(details)
                ?? ROOT_GROUP_ID;
}

function asDestinationGroupTab(tab: DetailsTabState): ReturnType<typeof asGroupTab> {
    const groupTab = asGroupTab(tab);
    return tab.presentation ? { ...groupTab, preview: false } : groupTab;
}

function removePreviewTabsFromGroup(
    details: PaneDetailsState,
    groupId: string,
    exceptTabKey?: string,
): PaneDetailsState {
    const group = getOwnDetailsWorkspaceRecordEntry(details.groupsById, groupId);
    if (!group) return details;

    let hasRemovablePreview = false;
    for (let index = 0; index < group.tabKeys.length; index += 1) {
        const id = group.tabKeys[index]!;
        if (id === exceptTabKey) continue;
        const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, id);
        if (tab && tab.isPreview && !tab.presentation) {
            hasRemovablePreview = true;
            break;
        }
    }
    if (!hasRemovablePreview) return details;

    const groupTabs: Record<string, ReturnType<typeof asGroupTab>> = {};
    for (let index = 0; index < group.tabKeys.length; index += 1) {
        const id = group.tabKeys[index]!;
        const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, id);
        if (!tab) continue;
        groupTabs[id] = asDestinationGroupTab(tab);
    }
    const previewResult = removeGroupPreviewTabs(asTabGroup(group), groupTabs, exceptTabKey);
    const removedKeys = previewResult.removedTabIds;
    if (removedKeys.length === 0) return details;

    const nextTabState = { ...details.tabState } as Record<string, unknown>;
    const nextTabsByKey = { ...details.tabsByKey } as Record<string, DetailsTabState>;
    for (const key of removedKeys) {
        delete nextTabsByKey[key];
        delete nextTabState[key];
    }
    return {
        ...details,
        tabState: nextTabState,
        tabsByKey: nextTabsByKey,
        groupsById: {
            ...details.groupsById,
            [groupId]: asDetailsGroup(previewResult.group),
        },
    };
}

function cleanupDetailsState(details: PaneDetailsState): PaneDetailsState {
    const groupIdsList = listDetailsWorkspaceGroupIds(details.root);
    const groupIdsInTree = new Set(groupIdsList);
    let groupsChanged = false;
    let groupCount = 0;
    let maxObservedOrdinal = 0;
    let mutableGroupsById: Record<string, DetailsWorkspaceGroupState> | null = null;

    const existingGroupEntries = Object.entries(details.groupsById);
    for (let index = 0; index < existingGroupEntries.length; index += 1) {
        const [groupId, group] = existingGroupEntries[index]!;
        if (!groupIdsInTree.has(groupId)) {
            if (!groupsChanged) {
                groupsChanged = true;
                mutableGroupsById = {};
                for (let prev = 0; prev < index; prev += 1) {
                    const [prevId, prevGroup] = existingGroupEntries[prev]!;
                    mutableGroupsById[prevId] = prevGroup;
                }
            }
            continue;
        }
        const sanitized = sanitizeTabKeys(group, details.tabsByKey);
        if (sanitized !== group && !groupsChanged) {
            groupsChanged = true;
            mutableGroupsById = {};
            for (let prev = 0; prev < index; prev += 1) {
                const [prevId, prevGroup] = existingGroupEntries[prev]!;
                mutableGroupsById[prevId] = prevGroup;
            }
        }
        if (mutableGroupsById) {
            mutableGroupsById[groupId] = sanitized;
        }
        groupCount += 1;
        const ordinal = extractGroupOrdinal(groupId);
        if (ordinal > maxObservedOrdinal) maxObservedOrdinal = ordinal;
    }

    const nextGroupsById = mutableGroupsById ?? details.groupsById;
    const nextGroupOrdinal = Math.max(details.nextGroupOrdinal, maxObservedOrdinal + 1, 1);

    if (groupCount === 0 || details.root == null) {
        return {
            ...createEmptyPaneDetailsState(),
            // A full-bleed overlay may be the only visible Details content.
            // Do not let routine tab/group cleanup erase its qualified user
            // selection or its return facts.
            isOpen: details.overlay ? true : false,
            overlay: details.overlay,
            nextGroupOrdinal,
        };
    }

    const referencedTabKeys = new Set<string>();
    for (const groupId in nextGroupsById) {
        if (!Object.prototype.hasOwnProperty.call(nextGroupsById, groupId)) continue;
        const tabKeys = nextGroupsById[groupId]!.tabKeys;
        for (let index = 0; index < tabKeys.length; index += 1) {
            referencedTabKeys.add(tabKeys[index]!);
        }
    }

    let tabsChanged = false;
    let nextTabsByKey: Readonly<Record<string, DetailsTabState>> = details.tabsByKey;
    for (const tabKey in details.tabsByKey) {
        if (Object.prototype.hasOwnProperty.call(details.tabsByKey, tabKey) && !referencedTabKeys.has(tabKey)) {
            tabsChanged = true;
            break;
        }
    }
    if (tabsChanged) {
        const filtered: Record<string, DetailsTabState> = {};
        for (const tabKey in details.tabsByKey) {
            if (Object.prototype.hasOwnProperty.call(details.tabsByKey, tabKey) && referencedTabKeys.has(tabKey)) {
                filtered[tabKey] = details.tabsByKey[tabKey]!;
            }
        }
        nextTabsByKey = filtered;
    }

    let tabStateChanged = false;
    let nextTabState: Readonly<Record<string, unknown>> = details.tabState;
    for (const tabKey in details.tabState) {
        if (Object.prototype.hasOwnProperty.call(details.tabState, tabKey) && !referencedTabKeys.has(tabKey)) {
            tabStateChanged = true;
            break;
        }
    }
    if (tabStateChanged) {
        const filtered: Record<string, unknown> = {};
        for (const tabKey in details.tabState) {
            if (Object.prototype.hasOwnProperty.call(details.tabState, tabKey) && referencedTabKeys.has(tabKey)) {
                filtered[tabKey] = details.tabState[tabKey];
            }
        }
        nextTabState = filtered;
    }

    const firstGroupId = groupIdsList[0] ?? null;
    const focusedGroupId =
        details.focusedGroupId && getOwnDetailsWorkspaceRecordEntry(nextGroupsById, details.focusedGroupId)
            ? details.focusedGroupId
            : firstGroupId;

    const maximizedGroupId =
        details.maximizedGroupId && getOwnDetailsWorkspaceRecordEntry(nextGroupsById, details.maximizedGroupId)
            ? details.maximizedGroupId
            : null;

    if (
        !groupsChanged
        && !tabsChanged
        && !tabStateChanged
        && focusedGroupId === details.focusedGroupId
        && maximizedGroupId === details.maximizedGroupId
        && nextGroupOrdinal === details.nextGroupOrdinal
    ) {
        return details;
    }

    return {
        ...details,
        tabState: nextTabState,
        tabsByKey: nextTabsByKey,
        groupsById: nextGroupsById,
        focusedGroupId,
        maximizedGroupId,
        nextGroupOrdinal,
    };
}

export function applyOpenDetailsTab(
    detailsState: PaneDetailsState,
    params: Readonly<{ tab: DetailsTab; openAs: DetailsTabOpenMode }>,
): PaneDetailsState {
    let details = ensureRootGroup(detailsState);
    const existingGroupId = findGroupIdByTabKey(details, params.tab.key);
    const targetGroupId = existingGroupId ?? withFocusedGroup(details);

    if (existingGroupId) {
        const existing = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, params.tab.key);
        const existingGroup = getOwnDetailsWorkspaceRecordEntry(details.groupsById, existingGroupId);
        if (!existing || !existingGroup) return details;
        const isPinned = params.openAs === 'pinned' ? true : existing.isPinned;
        const isPreview = isPinned ? false : existing.isPreview;
        const nextTabState = {
            ...params.tab,
            isPinned,
            isPreview,
            ...(existing.presentation ? { presentation: existing.presentation } : {}),
        };
        if (
            details.isOpen === true
            && details.focusedGroupId === existingGroupId
            && existingGroup.activeTabKey === params.tab.key
            && arePaneStateJsonValuesEqual(existing, nextTabState)
        ) {
            return details;
        }
        return cleanupDetailsState({
            ...details,
            isOpen: true,
            focusedGroupId: existingGroupId,
            tabsByKey: {
                ...details.tabsByKey,
                [params.tab.key]: nextTabState,
            },
            groupsById: {
                ...details.groupsById,
                [existingGroupId]: asDetailsGroup(activateGroupTab(asTabGroup(existingGroup), params.tab.key)),
            },
        });
    }

    if (params.openAs === 'preview') {
        details = removePreviewTabsFromGroup(details, targetGroupId);
    }

    const nextTab: DetailsTabState = {
        ...params.tab,
        isPinned: params.openAs === 'pinned',
        isPreview: params.openAs === 'preview',
    };

    const group = getOwnDetailsWorkspaceRecordEntry(details.groupsById, targetGroupId)
        ?? { id: targetGroupId, tabKeys: [], activeTabKey: null };
    return cleanupDetailsState({
        ...details,
        isOpen: true,
        focusedGroupId: targetGroupId,
        tabsByKey: {
            ...details.tabsByKey,
            [nextTab.key]: nextTab,
        },
        groupsById: {
            ...details.groupsById,
            [targetGroupId]: asDetailsGroup(insertGroupTab(asTabGroup(group), nextTab.key)),
        },
    });
}

export function applyReplaceDetailsTab(
    detailsState: PaneDetailsState,
    params: Readonly<{
        tabKey: string;
        tab: DetailsTab;
        openAs?: DetailsTabOpenMode;
        restoreSourceOnRehydrate?: boolean;
        openIfMissing?: boolean;
    }>,
): PaneDetailsState {
    const sourceGroupId = findGroupIdByTabKey(detailsState, params.tabKey);
    const existing = getOwnDetailsWorkspaceRecordEntry(detailsState.tabsByKey, params.tabKey);
    if (!sourceGroupId || !existing) {
        if (!params.openIfMissing) return detailsState;
        // Empty Browser pages are rendered before they hold a tab. Their first navigation uses
        // the same tab admission as an ordinary open, while staying in the pane already on screen.
        return { ...applyOpenDetailsTab(detailsState, { tab: params.tab, openAs: params.openAs ?? 'pinned' }),
            isOpen: detailsState.isOpen };
    }

    const isPinned =
        params.openAs === 'pinned'
            ? true
            : params.openAs === 'preview'
                ? false
                : existing.isPinned;
    const isPreview =
        isPinned
            ? false
            : params.openAs === 'preview'
                ? true
                : existing.isPreview;

    let details = isPreview
        ? removePreviewTabsFromGroup(detailsState, sourceGroupId, params.tabKey)
        : detailsState;
    const sourceGroup = getOwnDetailsWorkspaceRecordEntry(details.groupsById, sourceGroupId);
    if (!sourceGroup) return detailsState;

    const nextTab: DetailsTabState = {
        ...params.tab,
        isPinned,
        isPreview,
        ...(existing.presentation ? { presentation: existing.presentation } : {}),
    };
    let nextTabsByKey = { ...details.tabsByKey } as Record<string, DetailsTabState>;
    let nextTabState = { ...details.tabState } as Record<string, unknown>;

    delete nextTabsByKey[params.tabKey];
    nextTabsByKey = setOwnDetailsWorkspaceRecordEntry(nextTabsByKey, nextTab.key, nextTab);

    if (params.restoreSourceOnRehydrate) {
        // A viewer switch may replace an already-selected plugin tab. Preserve
        // its original source fallback instead of making the prior plugin tab
        // durable without the private launch custody needed to restore it.
        const existingRehydrationFallback = readDetailsTabRehydrationFallbackState(
            getOwnDetailsWorkspaceRecordEntry(nextTabState, params.tabKey),
        );
        nextTabState = setOwnDetailsWorkspaceRecordEntry<unknown>(
            nextTabState,
            nextTab.key,
            createDetailsTabRehydrationFallbackState(existingRehydrationFallback ?? existing),
        );
        if (params.tabKey !== nextTab.key) {
            delete nextTabState[params.tabKey];
        }
    } else {
        const rehydrationFallback = readDetailsTabRehydrationFallbackState(
            getOwnDetailsWorkspaceRecordEntry(nextTabState, params.tabKey),
        );
        if (rehydrationFallback && arePaneStateJsonValuesEqual(rehydrationFallback, nextTab)) {
            delete nextTabState[params.tabKey];
        } else if (params.tabKey !== nextTab.key && hasOwnDetailsWorkspaceRecordEntry(nextTabState, params.tabKey)) {
            nextTabState = setOwnDetailsWorkspaceRecordEntry(
                nextTabState,
                nextTab.key,
                getOwnDetailsWorkspaceRecordEntry(nextTabState, params.tabKey),
            );
            delete nextTabState[params.tabKey];
        }
    }

    const nextGroupsById = Object.fromEntries(
        Object.entries(details.groupsById).map(([groupId, group]) => {
            if (groupId !== sourceGroupId) {
                let otherGroup = asTabGroup(group);
                if (otherGroup.tabIds.includes(params.tabKey)) otherGroup = closeGroupTab(otherGroup, params.tabKey);
                if (otherGroup.tabIds.includes(nextTab.key)) otherGroup = closeGroupTab(otherGroup, nextTab.key);
                return [groupId, asDetailsGroup(otherGroup)];
            }
            return [groupId, asDetailsGroup(replaceGroupTabId(asTabGroup(group), params.tabKey, nextTab.key))];
        }),
    ) as Record<string, DetailsWorkspaceGroupState>;

    return cleanupDetailsState({
        ...details,
        tabsByKey: nextTabsByKey,
        tabState: nextTabState,
        groupsById: nextGroupsById,
    });
}

export function applySetDetailsTabState(
    details: PaneDetailsState,
    tabKey: string,
    nextState: unknown,
): PaneDetailsState {
    if (nextState == null) {
        if (!hasOwnDetailsWorkspaceRecordEntry(details.tabState, tabKey)) return details;
        const nextTabState = { ...details.tabState } as Record<string, unknown>;
        delete nextTabState[tabKey];
        return { ...details, tabState: nextTabState };
    }
    if (arePaneStateJsonValuesEqual(getOwnDetailsWorkspaceRecordEntry(details.tabState, tabKey), nextState)) {
        return details;
    }
    return {
        ...details,
        tabState: {
            ...details.tabState,
            [tabKey]: nextState,
        },
    };
}

export function applyPinDetailsTab(details: PaneDetailsState, tabKey: string): PaneDetailsState {
    const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tabKey);
    if (!tab || (tab.isPinned && !tab.isPreview)) return details;
    return {
        ...details,
        tabsByKey: {
            ...details.tabsByKey,
            [tabKey]: withPinnedState(tab, true),
        },
    };
}

export function applyUnpinDetailsTab(detailsState: PaneDetailsState, tabKey: string): PaneDetailsState {
    const groupId = findGroupIdByTabKey(detailsState, tabKey);
    const tab = getOwnDetailsWorkspaceRecordEntry(detailsState.tabsByKey, tabKey);
    const group = groupId
        ? getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, groupId)
        : undefined;
    if (!groupId || !tab || !group) return detailsState;

    if (tab.kind === 'file') {
        const draftState = getOwnDetailsWorkspaceRecordEntry(detailsState.tabState, tabKey);
        const accountId = draftState && typeof draftState === 'object'
            ? (draftState as Readonly<{ accountId?: unknown }>).accountId
            : null;
        // This only preserves membership; reading private bytes still requires the active Account.
        if (readWorkspaceFileEditorDraft(draftState, typeof accountId === 'string' ? accountId : null)?.isEditingFile) {
            return detailsState;
        }
    }

    let details = removePreviewTabsFromGroup(detailsState, groupId, tabKey);
    const retainedGroup = getOwnDetailsWorkspaceRecordEntry(details.groupsById, groupId) ?? group;
    details = {
        ...details,
        focusedGroupId: groupId,
        tabsByKey: {
            ...details.tabsByKey,
            [tabKey]: withPinnedState(tab, false),
        },
        groupsById: {
            ...details.groupsById,
            [groupId]: asDetailsGroup(activateGroupTab(asTabGroup(retainedGroup), tabKey)),
        },
    };
    return cleanupDetailsState(details);
}

export function applyCloseDetails(details: PaneDetailsState): PaneDetailsState {
    // A full close is still terminal for the Details pane, but it must first
    // pass through the overlay's canonical return owner. An overlay can open
    // a retained Details tab while it is active, so clearing it directly
    // would otherwise leave the hidden workspace focused/maximized somewhere
    // other than the state that opened the overlay.
    const restored = applyCloseDetailsOverlay(details);
    return restored.isOpen ? { ...restored, isOpen: false } : restored;
}

function isSameOverlayDestination(
    left: DetailsWorkspaceOverlayState,
    right: Readonly<{
        destination: PluginUiDestinationReferenceV1;
        instanceKey?: PluginUiInstanceKeyV1;
    }>,
): boolean {
    return left.destination.pluginId === right.destination.pluginId
        && left.destination.localId === right.destination.localId
        && left.instanceKey === right.instanceKey;
}

/**
 * Opens the host-owned full-bleed overlay without rewriting any existing
 * Details tab/group. The retained workspace state is the return destination;
 * it is not a plugin-owned snapshot or a second Details driver.
 */
export function applyOpenDetailsOverlay(
    details: PaneDetailsState,
    input: Readonly<{
        destination: PluginUiDestinationReferenceV1;
        instanceKey?: PluginUiInstanceKeyV1;
    }>,
): PaneDetailsState {
    if (details.overlay && isSameOverlayDestination(details.overlay, input)) {
        return details.isOpen ? details : { ...details, isOpen: true };
    }
    // Replacing an already-open overlay is a change to its qualified selected
    // destination, not a new trip away from the retained workspace. Carry the
    // original return facts forward so closing the replacement returns to the
    // state that opened the first overlay.
    const returnOverlay = details.overlay;
    return {
        ...details,
        isOpen: true,
        overlay: {
            destination: Object.freeze({ ...input.destination }),
            ...(returnOverlay?.presentation ? { presentation: returnOverlay.presentation } : {}),
            ...(input.instanceKey === undefined ? {} : { instanceKey: input.instanceKey }),
            returnFocusedGroupId: returnOverlay?.returnFocusedGroupId ?? details.focusedGroupId,
            returnMaximizedGroupId: returnOverlay?.returnMaximizedGroupId ?? details.maximizedGroupId,
            returnIsOpen: returnOverlay?.returnIsOpen ?? details.isOpen,
        },
    };
}

/** Restores the saved host workspace focus/maximize state on overlay close. */
export function applyCloseDetailsOverlay(details: PaneDetailsState): PaneDetailsState {
    const overlay = details.overlay;
    if (!overlay) return details;
    const focusedGroupId = overlay.returnFocusedGroupId
        && getOwnDetailsWorkspaceRecordEntry(details.groupsById, overlay.returnFocusedGroupId)
        ? overlay.returnFocusedGroupId
        : getFirstGroupId(details);
    const maximizedGroupId = overlay.returnMaximizedGroupId
        && getOwnDetailsWorkspaceRecordEntry(details.groupsById, overlay.returnMaximizedGroupId)
        ? overlay.returnMaximizedGroupId
        : null;
    return {
        ...details,
        isOpen: overlay.returnIsOpen,
        overlay: null,
        focusedGroupId,
        maximizedGroupId,
    };
}

export function applyCloseDetailsTab(detailsState: PaneDetailsState, tabKey: string): PaneDetailsState {
    const groupId = findGroupIdByTabKey(detailsState, tabKey);
    if (!groupId) return detailsState;
    const group = getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, groupId);
    if (!group) return detailsState;

    const nextTabsByKey = { ...detailsState.tabsByKey } as Record<string, DetailsTabState>;
    const nextTabState = { ...detailsState.tabState } as Record<string, unknown>;
    delete nextTabsByKey[tabKey];
    delete nextTabState[tabKey];

    const nextGroup = closeGroupTab(asTabGroup(group), tabKey);
    const nextTabKeys = nextGroup.tabIds;
    let nextGroupsById = { ...detailsState.groupsById } as Record<string, DetailsWorkspaceGroupState>;
    let nextDetails: PaneDetailsState = {
        ...detailsState,
        tabsByKey: nextTabsByKey,
        tabState: nextTabState,
        groupsById: nextGroupsById,
    };

    if (nextTabKeys.length === 0) {
        delete nextGroupsById[groupId];
        nextDetails = applyDetailsWorkspaceSplitCanvasAction(nextDetails, {
            type: 'closeLeaf',
            leafId: groupId,
        });
    } else {
        nextGroupsById = setOwnDetailsWorkspaceRecordEntry<DetailsWorkspaceGroupState>(nextGroupsById, groupId, asDetailsGroup(nextGroup));
        nextDetails = { ...nextDetails, groupsById: nextGroupsById };
    }

    return cleanupDetailsState({
        ...nextDetails,
        isOpen: Object.keys(nextGroupsById).length > 0 || nextDetails.overlay !== null
            ? detailsState.isOpen
            : false,
    });
}

export function applySetActiveDetailsTab(detailsState: PaneDetailsState, tabKey: string): PaneDetailsState {
    const groupId = findGroupIdByTabKey(detailsState, tabKey);
    if (!groupId) return detailsState;
    const group = getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, groupId);
    if (!group) return detailsState;
    return applyDetailsWorkspaceSplitCanvasAction({
        ...detailsState,
        groupsById: {
            ...detailsState.groupsById,
            [groupId]: asDetailsGroup(activateGroupTab(asTabGroup(group), tabKey)),
        },
    }, {
        type: 'focusLeaf',
        leafId: groupId,
    });
}

export function applySplitDetailsGroup(
    detailsState: PaneDetailsState,
    params: Readonly<{ axis: DetailsWorkspaceAxis; groupId?: string; placement?: DetailsWorkspacePlacement }>,
): PaneDetailsState {
    const details = ensureRootGroup(detailsState);
    const sourceGroupId = params.groupId ?? withFocusedGroup(details);
    if (!getOwnDetailsWorkspaceRecordEntry(details.groupsById, sourceGroupId) || !details.root) return detailsState;

    const newGroupId = getNextGroupId(details);
    const nextDetails = applyDetailsWorkspaceSplitCanvasAction({
        ...details,
        maximizedGroupId: null,
        groupsById: {
            ...details.groupsById,
            [newGroupId]: {
                id: newGroupId,
                tabKeys: [],
                activeTabKey: null,
            },
        },
        nextGroupOrdinal: details.nextGroupOrdinal + 1,
    }, {
        type: 'splitLeaf',
        targetLeafId: sourceGroupId,
        axis: mapDetailsWorkspaceAxisToSplitCanvasAxis(params.axis),
        placement: params.placement ?? 'after',
        newLeaf: createDetailsWorkspaceLeafNode(newGroupId),
    });

    return cleanupDetailsState({
        ...nextDetails,
        isOpen: true,
    });
}

export function applyMoveDetailsTabToGroup(
    detailsState: PaneDetailsState,
    params: Readonly<{ tabKey: string; targetGroupId: string; beforeTabKey?: string | null }>,
): PaneDetailsState {
    const sourceGroupId = findGroupIdByTabKey(detailsState, params.tabKey);
    if (!sourceGroupId) return detailsState;
    if (!getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, params.targetGroupId)) return detailsState;
    if (sourceGroupId === params.targetGroupId && params.beforeTabKey === undefined) {
        return applySetActiveDetailsTab(detailsState, params.tabKey);
    }

    const movingTab = getOwnDetailsWorkspaceRecordEntry(detailsState.tabsByKey, params.tabKey);
    if (!movingTab) return detailsState;

    const details = detailsState;
    const sourceGroup = getOwnDetailsWorkspaceRecordEntry(details.groupsById, sourceGroupId);
    const targetGroup = getOwnDetailsWorkspaceRecordEntry(details.groupsById, params.targetGroupId);
    if (!sourceGroup || !targetGroup) return detailsState;

    const groupTabs: Record<string, ReturnType<typeof asGroupTab>> = {};
    if (movingTab.isPreview) {
        for (let index = 0; index < targetGroup.tabKeys.length; index += 1) {
            const id = targetGroup.tabKeys[index]!;
            const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, id);
            if (tab) groupTabs[id] = asDestinationGroupTab(tab);
        }
    }
    const moved = moveGroupTab(asTabGroup(sourceGroup), asTabGroup(targetGroup), asGroupTab(movingTab), groupTabs, params.beforeTabKey);
    let nextTabsByKey: Readonly<Record<string, DetailsTabState>> = details.tabsByKey;
    let nextTabState: Readonly<Record<string, unknown>> = details.tabState;
    if (moved.replacedPreviewTabIds.length > 0) {
        const mutableTabs = { ...details.tabsByKey } as Record<string, DetailsTabState>;
        let mutableTabState: Record<string, unknown> | null = null;
        for (let index = 0; index < moved.replacedPreviewTabIds.length; index += 1) {
            const id = moved.replacedPreviewTabIds[index]!;
            delete mutableTabs[id];
            if (hasOwnDetailsWorkspaceRecordEntry(details.tabState, id)) {
                if (!mutableTabState) mutableTabState = { ...details.tabState } as Record<string, unknown>;
                delete mutableTabState[id];
            }
        }
        nextTabsByKey = mutableTabs;
        if (mutableTabState) nextTabState = mutableTabState;
    }

    let nextGroupsById = { ...details.groupsById } as Record<string, DetailsWorkspaceGroupState>;
    nextGroupsById = setOwnDetailsWorkspaceRecordEntry<DetailsWorkspaceGroupState>(nextGroupsById, sourceGroupId, asDetailsGroup(moved.source));
    nextGroupsById = setOwnDetailsWorkspaceRecordEntry<DetailsWorkspaceGroupState>(nextGroupsById, params.targetGroupId, asDetailsGroup(moved.target));

    let nextDetails: PaneDetailsState = {
        ...details,
        tabsByKey: nextTabsByKey,
        tabState: nextTabState,
        groupsById: nextGroupsById,
        focusedGroupId: params.targetGroupId,
    };

    if (moved.source.tabIds.length === 0) {
        delete nextGroupsById[sourceGroupId];
        nextDetails = applyDetailsWorkspaceSplitCanvasAction(nextDetails, {
            type: 'closeLeaf',
            leafId: sourceGroupId,
        });
    }

    return cleanupDetailsState(nextDetails);
}

export function applyFocusDetailsGroup(detailsState: PaneDetailsState, groupId: string): PaneDetailsState {
    if (!getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, groupId)) return detailsState;
    if (detailsState.focusedGroupId === groupId) return detailsState;
    return applyDetailsWorkspaceSplitCanvasAction(detailsState, {
        type: 'focusLeaf',
        leafId: groupId,
    });
}

export function applySetMaximizedDetailsGroup(detailsState: PaneDetailsState, groupId: string | null): PaneDetailsState {
    if (groupId && !getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, groupId)) return detailsState;
    if (groupId == null) {
        if (detailsState.maximizedGroupId == null) return detailsState;
        return applyDetailsWorkspaceSplitCanvasAction(detailsState, {
            type: 'restoreMaximize',
        });
    }
    if (detailsState.maximizedGroupId === groupId) return detailsState;
    return applyDetailsWorkspaceSplitCanvasAction(detailsState, {
        type: 'toggleMaximizeLeaf',
        leafId: groupId,
    });
}

export function applySetDetailsSplitRatio(
    detailsState: PaneDetailsState,
    splitId: string,
    ratio: number,
): PaneDetailsState {
    return applyDetailsWorkspaceSplitCanvasAction(detailsState, {
        type: 'setSplitRatio',
        splitId,
        ratio,
    });
}

export function applyCloseDetailsGroup(detailsState: PaneDetailsState, groupId: string): PaneDetailsState {
    const group = getOwnDetailsWorkspaceRecordEntry(detailsState.groupsById, groupId);
    if (!group) return detailsState;

    let nextTabsByKey: Readonly<Record<string, DetailsTabState>> = detailsState.tabsByKey;
    let nextTabState: Readonly<Record<string, unknown>> = detailsState.tabState;
    if (group.tabKeys.length > 0) {
        const removedTabKeys = new Set(group.tabKeys);
        const filteredTabs: Record<string, DetailsTabState> = {};
        for (const tabKey in detailsState.tabsByKey) {
            if (Object.prototype.hasOwnProperty.call(detailsState.tabsByKey, tabKey) && !removedTabKeys.has(tabKey)) {
                filteredTabs[tabKey] = detailsState.tabsByKey[tabKey]!;
            }
        }
        nextTabsByKey = filteredTabs;

        let tabStateRemoved = false;
        for (let index = 0; index < group.tabKeys.length; index += 1) {
            if (hasOwnDetailsWorkspaceRecordEntry(detailsState.tabState, group.tabKeys[index]!)) {
                tabStateRemoved = true;
                break;
            }
        }
        if (tabStateRemoved) {
            const filteredTabState: Record<string, unknown> = {};
            for (const tabKey in detailsState.tabState) {
                if (Object.prototype.hasOwnProperty.call(detailsState.tabState, tabKey) && !removedTabKeys.has(tabKey)) {
                    filteredTabState[tabKey] = detailsState.tabState[tabKey];
                }
            }
            nextTabState = filteredTabState;
        }
    }

    const nextGroupsById = { ...detailsState.groupsById } as Record<string, DetailsWorkspaceGroupState>;
    delete nextGroupsById[groupId];

    const closedCanvas = applyDetailsWorkspaceSplitCanvasAction({
        ...detailsState,
        tabsByKey: nextTabsByKey,
        tabState: nextTabState,
        groupsById: nextGroupsById,
    }, {
        type: 'closeLeaf',
        leafId: groupId,
    });

    return cleanupDetailsState({
        ...closedCanvas,
        isOpen: Object.keys(nextGroupsById).length > 0 || closedCanvas.overlay !== null
            ? detailsState.isOpen
            : false,
    });
}

function areTabStateRecordsEqual(
    left: Readonly<Record<string, unknown>>,
    right: Readonly<Record<string, unknown>>,
): boolean {
    if (left === right) return true;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
        if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
        if (!arePaneStateJsonValuesEqual(left[key], right[key])) return false;
    }
    return true;
}

function areDetailsTabStatesEqual(
    left: DetailsTabState | undefined,
    right: DetailsTabState | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return (
        left.key === right.key
        && left.kind === right.kind
        && left.title === right.title
        && left.subtitle === right.subtitle
        && Object.is(left.resource, right.resource)
        && left.isPreview === right.isPreview
        && left.isPinned === right.isPinned
    );
}

function areGroupStatesEqual(
    left: DetailsWorkspaceGroupState | undefined,
    right: DetailsWorkspaceGroupState | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    if (left.id !== right.id || left.activeTabKey !== right.activeTabKey) return false;
    if (left.tabKeys.length !== right.tabKeys.length) return false;
    for (let index = 0; index < left.tabKeys.length; index += 1) {
        if (left.tabKeys[index] !== right.tabKeys[index]) return false;
    }
    return true;
}

function areNodesEqual(left: DetailsWorkspaceNode | null, right: DetailsWorkspaceNode | null): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    if (left.kind !== right.kind || left.id !== right.id) return false;
    if (left.kind === 'leaf' && right.kind === 'leaf') {
        return left.leafKind === right.leafKind && left.payload.groupId === right.payload.groupId;
    }
    if (left.kind === 'split' && right.kind === 'split') {
        return (
            left.axis === right.axis
            && left.ratio === right.ratio
            && areNodesEqual(left.first, right.first)
            && areNodesEqual(left.second, right.second)
        );
    }
    return false;
}

function areOverlayStatesEqual(
    left: DetailsWorkspaceOverlayState | null,
    right: DetailsWorkspaceOverlayState | null,
): boolean {
    return left === right || (
        left !== null
        && right !== null
        && left.destination.pluginId === right.destination.pluginId
        && left.destination.localId === right.destination.localId
        && left.instanceKey === right.instanceKey
        && left.presentation?.windowId === right.presentation?.windowId
        && left.returnFocusedGroupId === right.returnFocusedGroupId
        && left.returnMaximizedGroupId === right.returnMaximizedGroupId
        && left.returnIsOpen === right.returnIsOpen
    );
}

export function arePaneDetailsStatesEqual(left: PaneDetailsState, right: PaneDetailsState): boolean {
    if (left === right) return true;
    if (
        left.isOpen !== right.isOpen
        || left.focusedGroupId !== right.focusedGroupId
        || left.maximizedGroupId !== right.maximizedGroupId
        || left.nextGroupOrdinal !== right.nextGroupOrdinal
        || !areOverlayStatesEqual(left.overlay, right.overlay)
        || !areNodesEqual(left.root, right.root)
        || !areTabStateRecordsEqual(left.tabState, right.tabState)
    ) {
        return false;
    }

    const leftTabKeys = Object.keys(left.tabsByKey);
    const rightTabKeys = Object.keys(right.tabsByKey);
    if (leftTabKeys.length !== rightTabKeys.length) return false;
    for (const tabKey of leftTabKeys) {
        if (!areDetailsTabStatesEqual(
            getOwnDetailsWorkspaceRecordEntry(left.tabsByKey, tabKey),
            getOwnDetailsWorkspaceRecordEntry(right.tabsByKey, tabKey),
        )) return false;
    }

    const leftGroupIds = Object.keys(left.groupsById);
    const rightGroupIds = Object.keys(right.groupsById);
    if (leftGroupIds.length !== rightGroupIds.length) return false;
    for (const groupId of leftGroupIds) {
        if (!areGroupStatesEqual(
            getOwnDetailsWorkspaceRecordEntry(left.groupsById, groupId),
            getOwnDetailsWorkspaceRecordEntry(right.groupsById, groupId),
        )) return false;
    }
    return true;
}
/** Change presentation without changing the tab's group/index, resource or persisted draft. */
export function applyDetailsTabPresentation(
    details: PaneDetailsState,
    tabKey: string,
    presentation: DetailsTabState['presentation'] | null,
): PaneDetailsState {
    const tab = getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tabKey);
    if (!tab || tab.presentation?.windowId === presentation?.windowId) return details;
    const { presentation: _previous, ...retained } = tab;
    return { ...details, tabsByKey: setOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tabKey,
        presentation ? { ...retained, presentation } : retained) };
}
