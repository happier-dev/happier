import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isAgentStartedSession } from '@/sync/domains/session/listing/nestSessionListReports';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

import type { SessionListRowSelection } from './sessionListRowFacts';
import { resolveSessionListUnscopedSelectionIsUnique } from './sessionListRowViewModels';
import type { SessionCanvasSelection } from './view/useSessionCanvasSelection';

type SessionRow = Extract<SessionListIndexItem, { type: 'session' }>;
type WorkRow = Exclude<SessionListIndexItem, { type: 'header' }>;

const NO_SELECTION: SessionListRowSelection = { sessionId: null, serverId: null, unscopedSelectionIsUnique: false };

function indexOccurrences(items: readonly SessionListIndexItem[]) {
    const bySessionId = new Map<string, SessionRow[]>();
    const byNodeId = new Map<string, WorkRow>();
    for (const item of items) {
        if (item.type === 'header') continue;
        byNodeId.set(buildSessionListIndexNodeId(item), item);
        if (item.type !== 'session') continue;
        const occurrences = bySessionId.get(item.sessionId);
        if (occurrences) occurrences.push(item);
        else bySessionId.set(item.sessionId, [item]);
    }
    return { bySessionId, byNodeId };
}

type SessionOccurrences = ReturnType<typeof indexOccurrences>;

function findOccurrences(index: SessionOccurrences, address: SessionCanvasSelection): readonly SessionRow[] {
    const rows = index.bySessionId.get(address.sessionId) ?? [];
    return address.serverId
        ? rows.filter(row => areServerProfileIdentifiersEquivalent(row.serverId, address.serverId))
        : rows;
}

function resolveOccurrence(rows: readonly SessionRow[], address: SessionCanvasSelection): SessionRow | undefined {
    return address.serverId || resolveSessionListUnscopedSelectionIsUnique(rows, address.sessionId) ? rows[0] : undefined;
}

function findVisibleReportAncestor(
    presented: SessionOccurrences,
    unfolded: SessionOccurrences,
    report: SessionRow | undefined,
): WorkRow | undefined {
    let parentNodeId = report?.reportsParentNodeId;
    while (parentNodeId) {
        const visibleParent = presented.byNodeId.get(parentNodeId);
        if (visibleParent) return visibleParent;
        parentNodeId = unfolded.byNodeId.get(parentNodeId)?.reportsParentNodeId;
    }
    return undefined;
}

function selectionForAddress({ sessionId, serverId }: SessionCanvasSelection): SessionListRowSelection {
    return { sessionId, serverId, unscopedSelectionIsUnique: serverId === null };
}

function selectionForRow(row: WorkRow | undefined): SessionListRowSelection {
    if (!row) return NO_SELECTION;
    if (row.type === 'workflow_run') return { ...NO_SELECTION, workflowRunNodeId: buildSessionListIndexNodeId(row) };
    return selectionForAddress({ sessionId: row.sessionId, serverId: row.serverId ?? null });
}

/** Resolve the canvas address to the row that represents it in this list's presentation. */
export function useSessionListPresentedSelection(
    opened: SessionCanvasSelection | null,
    presented: readonly SessionListIndexItem[],
    unfolded: readonly SessionListIndexItem[],
): SessionListRowSelection {
    const presentedOccurrences = React.useMemo(() => indexOccurrences(presented), [presented]);
    const unfoldedOccurrences = React.useMemo(
        () => unfolded === presented ? presentedOccurrences : indexOccurrences(unfolded),
        [presented, presentedOccurrences, unfolded],
    );
    const inList = React.useMemo(() => {
        if (!opened) return NO_SELECTION;
        const visible = findOccurrences(presentedOccurrences, opened);
        if (visible.length) return resolveOccurrence(visible, opened) ? selectionForAddress(opened) : NO_SELECTION;
        const hidden = findOccurrences(unfoldedOccurrences, opened);
        if (hidden.length === 0) return null;
        return selectionForRow(findVisibleReportAncestor(presentedOccurrences, unfoldedOccurrences, resolveOccurrence(hidden, opened)));
    }, [opened, presentedOccurrences, unfoldedOccurrences]);
    // The active corpus omits archived members. Their route load carries the manager even when the list has no row for them.
    const lookupId = inList === null ? opened?.sessionId ?? '' : '';
    const archivedLead = useSessionSelector(lookupId, lookupId ? opened?.serverId ?? undefined : undefined, useShallow(session => {
        if (session?.archivedAt == null || !isAgentStartedSession(session)) return null;
        const sessionId = readSessionManagerSessionIdV1(session);
        const serverId = session.serverId ?? opened?.serverId;
        return sessionId && serverId ? { sessionId, serverId } : null;
    }));
    return React.useMemo(() => {
        if (inList) return inList;
        if (!archivedLead) return NO_SELECTION;
        const visibleLead = resolveOccurrence(findOccurrences(presentedOccurrences, archivedLead), archivedLead);
        if (visibleLead) return selectionForRow(visibleLead);
        const hiddenLead = resolveOccurrence(findOccurrences(unfoldedOccurrences, archivedLead), archivedLead);
        return selectionForRow(findVisibleReportAncestor(presentedOccurrences, unfoldedOccurrences, hiddenLead));
    }, [archivedLead, inList, presentedOccurrences, unfoldedOccurrences]);
}
