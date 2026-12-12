import * as React from 'react';

import {
    buildSessionListBranchCollapseContextKey,
    buildSessionListCollapseKey,
    resolveSessionListBranchCollapsed,
} from '@/sync/domains/session/listing/sessionListCollapseState';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { useCollapsedGroupKeys } from '@/sync/domains/state/disclosureUiState';

import { writeSessionListGroupCollapsed } from './useSessionListFoldCommands';

type Branch = Readonly<{
    contextKey: string;
    key: string;
    defaultCollapsed: boolean;
    parentKey: string | undefined;
    sessionId: string | undefined;
    serverId: string;
}>;

const EMPTY: readonly SessionListIndexItem[] = Object.freeze([]);

/** Both list presenters use the admitted parent edges and the same device fold choices. */
export function useSessionListBranches(
    items: readonly SessionListIndexItem[] | null,
    viewerAccountIdByServerId: ReadonlyMap<string, string> | undefined,
    readSession?: (serverId: string, sessionId: string) => SessionListRenderableSession | null,
) {
    const branches = React.useMemo(() => {
        const parents = new Set((items ?? EMPTY).flatMap(item =>
            item.type !== 'header' && item.reportsParentNodeId ? [item.reportsParentNodeId] : []));
        const result = new Map<string, Branch>();
        for (const item of items ?? EMPTY) {
            if (item.type === 'header' || !item.serverId) continue;
            const nodeId = buildSessionListIndexNodeId(item);
            if (!parents.has(nodeId)) continue;
            const accountId = viewerAccountIdByServerId?.get(item.serverId);
            if (!accountId) continue;
            const contextKey = buildSessionListBranchCollapseContextKey(item.serverId, accountId);
            result.set(nodeId, {
                contextKey,
                key: buildSessionListCollapseKey(contextKey, nodeId),
                defaultCollapsed: item.type === 'session' && item.reportsDefaultCollapsed === true,
                parentKey: item.reportsParentNodeId,
                sessionId: item.type === 'session' ? item.sessionId : undefined,
                serverId: item.serverId,
            });
        }
        return result;
    }, [items, viewerAccountIdByServerId]);
    const choices = useCollapsedGroupKeys(React.useMemo(() => [...branches.values()].map(branch => branch.key), [branches]));
    const setCollapsed = React.useCallback((nodeId: string, collapsed: boolean) => {
        const branch = branches.get(nodeId);
        if (branch) writeSessionListGroupCollapsed(branch.contextKey, nodeId, collapsed);
    }, [branches]);
    const counts = React.useMemo(() => {
        const observed = new Map<string, number>();
        if (!readSession) return observed;
        for (const branch of branches.values()) {
            if (!branch.sessionId) continue;
            const reports = readSession(branch.serverId, branch.sessionId)?.managedSessions;
            if (reports) observed.set(branch.key, reports.needsYou);
        }
        return observed;
    }, [branches, readSession]);
    const previousCounts = React.useRef<ReadonlyMap<string, number>>(new Map());
    React.useLayoutEffect(() => {
        const last = previousCounts.current;
        previousCounts.current = counts;
        const toOpen = new Set<string>();
        for (const [nodeId, branch] of branches) {
            const count = counts.get(branch.key);
            if (!count) continue;
            const previous = last.get(branch.key);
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
    }, [branches, choices, counts, setCollapsed]);
    const collapsed = React.useMemo(() => Object.fromEntries([...branches].map(([nodeId, branch]) => [
        nodeId, resolveSessionListBranchCollapsed(choices[branch.key], branch.defaultCollapsed),
    ])), [branches, choices]);
    const open = React.useMemo(() => new Set(Object.keys(collapsed).filter(nodeId => !collapsed[nodeId])), [collapsed]);
    const onOpenChange = React.useCallback((nodeId: string, isOpen: boolean) => setCollapsed(nodeId, !isOpen), [setCollapsed]);
    return React.useMemo(() => ({ collapsed, open, onOpenChange, setCollapsed }), [collapsed, open, onOpenChange, setCollapsed]);
}
