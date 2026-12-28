import * as React from 'react';

import { buildSessionFolderCollapseKey } from '@/sync/domains/session/folders/collapseKeys';
import {
    buildSessionListBranchCollapseContextKey,
    buildSessionListCollapseKey,
    resolveSessionListBranchCollapsed,
} from '@/sync/domains/session/listing/sessionListCollapseState';
import { readSessionListRowForServerId, type SessionListRowStateByServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { useCollapsedGroupKeys } from '@/sync/domains/state/disclosureUiState';
import { useSessionListRowsByServerId } from '@/sync/domains/state/storage';
import { usePreferredLanguage } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import { resolveSessionListHeaderCollapseKey } from './resolveSessionListHeaderViewState';
import { writeSessionListGroupCollapsed } from './useSessionListFoldCommands';

type Branch = Readonly<{
    contextKey: string;
    key: string;
    groupKey: string;
    defaultCollapsed: boolean;
    parentKey: string | undefined;
    sessionId: string | undefined;
    serverId: string;
}>;

const EMPTY: readonly SessionListIndexItem[] = Object.freeze([]);
type ParentFacts = Readonly<{ needsYou: number | undefined; title: string }>;
const EMPTY_PARENT_FACTS: ReadonlyMap<string, ParentFacts> = new Map();

/** Both list presenters use the admitted parent edges and the same device fold choices. */
export function useSessionListBranches(
    items: readonly SessionListIndexItem[] | null,
    viewerAccountIdByServerId: ReadonlyMap<string, string> | undefined,
    displayedParentKeys?: ReadonlyMap<string, string | null>,
) {
    const branches = React.useMemo(() => {
        const parents = new Set((items ?? EMPTY).flatMap(item =>
            item.type !== 'header' && item.reportsParentNodeId ? [item.reportsParentNodeId] : []));
        const result = new Map<string, Branch>();
        const addFolder = (item: Extract<SessionListIndexItem, { type: 'header' }>, nodeId: string, parentKey?: string) => {
            const { serverId } = item;
            const accountId = serverId && viewerAccountIdByServerId?.get(serverId);
            if (!serverId || !accountId) return;
            const workspace = item.folderWorkspace ?? item.workspace;
            const groupKey = workspace && item.folderId
                ? buildSessionFolderCollapseKey({ serverId, workspace, folderId: item.folderId })
                : resolveSessionListHeaderCollapseKey(item);
            const contextKey = buildSessionListBranchCollapseContextKey(serverId, accountId);
            result.set(nodeId, { contextKey, key: buildSessionListCollapseKey(contextKey, groupKey), groupKey,
                defaultCollapsed: false, parentKey, sessionId: undefined, serverId });
        };
        const sidebarFolderPath: string[] = [];
        for (const item of items ?? EMPTY) {
            if (item.type === 'header') {
                if (item.headerKind !== 'folder') {
                    sidebarFolderPath.length = 0;
                    continue;
                }
                if (!displayedParentKeys) {
                    const key = resolveSessionListHeaderCollapseKey(item);
                    const depth = item.folderDepth ?? 0;
                    addFolder(item, key, sidebarFolderPath[depth - 1]);
                    sidebarFolderPath.length = depth;
                    sidebarFolderPath.push(key);
                } else {
                    const nodeId = buildSessionListIndexNodeId(item);
                    const parentKey = displayedParentKeys.get(nodeId);
                    if (parentKey !== undefined) addFolder(item, nodeId, parentKey ?? undefined);
                }
                continue;
            }
            if (!item.serverId) continue;
            const nodeId = buildSessionListIndexNodeId(item);
            if (!parents.has(nodeId)) continue;
            const accountId = viewerAccountIdByServerId?.get(item.serverId);
            if (!accountId) continue;
            const contextKey = buildSessionListBranchCollapseContextKey(item.serverId, accountId);
            const parentKey = displayedParentKeys ? displayedParentKeys.get(nodeId)
                : item.reportsParentNodeId ?? (item.groupKind === 'folder' ? item.groupKey : undefined);
            result.set(nodeId, {
                contextKey,
                key: buildSessionListCollapseKey(contextKey, nodeId),
                groupKey: nodeId,
                defaultCollapsed: item.type === 'session' && item.reportsDefaultCollapsed === true,
                parentKey: parentKey === undefined ? item.reportsParentNodeId : parentKey ?? undefined,
                sessionId: item.type === 'session' ? item.sessionId : undefined,
                serverId: item.serverId,
            });
        }
        return result;
    }, [items, viewerAccountIdByServerId, displayedParentKeys]);
    const choices = useCollapsedGroupKeys(React.useMemo(() => [...branches.values()].map(branch => branch.key), [branches]));
    const setCollapsed = React.useCallback((nodeId: string, collapsed: boolean) => {
        const branch = branches.get(nodeId);
        if (branch) writeSessionListGroupCollapsed(branch.contextKey, branch.groupKey, collapsed);
    }, [branches]);
    const sessionParents = React.useMemo(() => [...branches.values()].flatMap(({ key, serverId, sessionId }) =>
        sessionId !== undefined ? [{ key, serverId, sessionId }] : [],
    ), [branches]);
    const parentHomeIds = React.useMemo(() => [...new Set(sessionParents.map(parent => parent.serverId))], [sessionParents]);
    const language = usePreferredLanguage(parentHomeIds.length > 0);
    const selectParentFacts = React.useMemo(() => {
        let facts = EMPTY_PARENT_FACTS;
        return (rows: SessionListRowStateByServerId) => {
            let changed: Map<string, ParentFacts> | undefined;
            for (const { key, serverId, sessionId } of sessionParents) {
                const row = readSessionListRowForServerId(rows, serverId, sessionId);
                const needsYou = row?.managedSessions?.needsYou;
                const title = row ? getSessionName(row, serverId, { snapshotOnly: true }) : undefined;
                const previous = facts.get(key);
                if (needsYou === previous?.needsYou && title === previous?.title) continue;
                changed ??= new Map(facts);
                if (title === undefined) changed.delete(key);
                else changed.set(key, { needsYou, title });
            }
            facts = changed ?? facts;
            return facts;
        };
    // Parent title fallbacks come from the active locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionParents, language]);
    const parentFacts = useSessionListRowsByServerId(parentHomeIds, selectParentFacts);
    const previousFacts = React.useRef(EMPTY_PARENT_FACTS);
    React.useLayoutEffect(() => {
        const last = previousFacts.current;
        if (parentFacts === last) return;
        previousFacts.current = parentFacts;
        const toOpen = new Set<string>();
        for (const [nodeId, branch] of branches) {
            const count = parentFacts.get(branch.key)?.needsYou;
            if (!count) continue;
            const previous = last.get(branch.key)?.needsYou;
            if (previous === undefined ? choices[branch.key] === undefined && branch.defaultCollapsed : count > previous) {
                let current: string | undefined = nodeId;
                while (current && !toOpen.has(current)) {
                    toOpen.add(current);
                    current = branches.get(current)?.parentKey;
                }
            }
        }
        for (const nodeId of toOpen) {
            const branch = branches.get(nodeId);
            if (branch && resolveSessionListBranchCollapsed(choices[branch.key], branch.defaultCollapsed)) setCollapsed(nodeId, false);
        }
    }, [branches, choices, parentFacts, setCollapsed]);
    const collapsed = React.useMemo(() => Object.fromEntries([...branches].map(([nodeId, branch]) => [
        nodeId, resolveSessionListBranchCollapsed(choices[branch.key], branch.defaultCollapsed),
    ])), [branches, choices]);
    const storageKey = React.useCallback((nodeId: string) => branches.get(nodeId)?.key, [branches]);
    const open = React.useMemo(() => new Set(Object.keys(collapsed).filter(nodeId => !collapsed[nodeId])), [collapsed]);
    const onOpenChange = React.useCallback((nodeId: string, isOpen: boolean) => setCollapsed(nodeId, !isOpen), [setCollapsed]);
    const title = React.useCallback((item: Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' }>) => {
        const branch = branches.get(buildSessionListIndexNodeId(item));
        return branch ? parentFacts.get(branch.key)?.title : undefined;
    }, [branches, parentFacts]);
    return React.useMemo(() => ({ collapsed, open, onOpenChange, setCollapsed, storageKey, title }),
        [collapsed, open, onOpenChange, setCollapsed, storageKey, title]);
}
