import * as React from 'react';

import { useActiveGatedExternalStore } from '@/utils/react/activeGatedExternalStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionAttentionStandingPolicy } from '@/sync/domains/session/organization/attentionStanding';

import { CollectionRowOrder } from '@/components/ui/lists/collection/CollectionList';
import { useCollectionListExtensions, type CollectionListExtensions } from '@/components/ui/lists/collection/useCollectionListExtensions';

import { SessionListHeaderItem } from './sessionListHeaderItem';
import { useSessionListSurfaceDataActiveSignal } from './surface/sessionListSurfaceDataActive';
import type { SessionListProjectHeaderViewModelState } from './sessionListProjectHeaderViewModels';
import {
    SessionListRowViewModelBoundary,
    type SessionListRowViewModelBoundaryProps,
} from './SessionListRowViewModelBoundary';
import {
    selectSessionListRowContextInput,
    selectSessionListRowOrganizationFacts,
    type SessionListRowOrganizationFacts,
    type SessionListRowContextInput,
    type SessionListSelectedRowContextInput,
    type SessionReachableDisplay,
} from './sessionListRowViewModels';
import { sessionTagKey } from './sessionTagUtils';

/**
 * List-wide lookups that mounted rows read their own entry from: where each Session runs and the
 * Project display index. Any Session joining, leaving or changing replaces these maps.
 *
 * Mounted recycler cells redraw whenever the list's `extraData` changes, so carrying these maps there
 * redrew every mounted row (and its recycler container) for a change to one row. Delivered here, a map
 * change reaches each mounted row as a context read, and only the rows whose own entry changed redraw.
 */
export type SessionListRowFacts = Readonly<{
    reachableSessionDisplayById: ReadonlyMap<string, SessionReachableDisplay>;
    reachableSessionDisplayByKey: ReadonlyMap<string, SessionReachableDisplay>;
    projectHeaderViewModelState: SessionListProjectHeaderViewModelState;
    /**
     * The row representing the open Session. Moving the selection changes two rows (and the row above each, which drops
     * its separator), so it reaches rows here rather than through `extraData`, which redrew every cell.
     */
    selection: SessionListRowSelection;
    agentSwitchingByServerId: Readonly<Record<string, boolean | null>>;
    pinnedSessionKeys: ReadonlySet<string>;
    nativeContextMenuRowId: string | null;
    draggedTreeRowId: string | null;
    webPointerDragActive: boolean;
    serverNameByRowHomeId?: ReadonlyMap<string, string | null>;
    sessionTags: Readonly<Record<string, string[]>>;
    attentionStandingPolicy: SessionAttentionStandingPolicy;
}>;

export type SessionListRowSelection = Readonly<{
    sessionId: string | null;
    serverId: string | null;
    /** The nearest visible Run that contains the open Session. */
    workflowRunNodeId?: string;
    /** An unscoped selection (no Home in the route) marks a row only when its id is unique in the list. */
    unscopedSelectionIsUnique: boolean;
}>;

type SessionListRowSessionAddress = Readonly<{ sessionId: string; serverId?: string | null }>;
const SESSION_EXTENSION_FACTS = new Map([['branch', (branch: string) => branch]]);

export function isSelectedSessionRow(selection: SessionListRowSelection, row: SessionListRowSessionAddress): boolean {
    return selection.sessionId !== null && selection.sessionId === row.sessionId
        && (selection.serverId === null ? selection.unscopedSelectionIsUnique
            : areServerProfileIdentifiersEquivalent(selection.serverId, row.serverId));
}

type SessionListRowFactsWithExtensions = SessionListRowFacts & Readonly<{
    pluginDetails: CollectionListExtensions<string>['details'] | undefined;
}>;
type SessionListRowFactsSource = Readonly<{
    get: () => SessionListRowFactsWithExtensions;
    subscribe: (listener: () => void) => () => void;
}>;

const SessionListRowFactsContext = React.createContext<SessionListRowFactsSource | null>(null);

/**
 * Hands the list-wide lookups to mounted rows as one stable source: rows rendered in this pass read the
 * current facts, mounted rows hear about a change after commit and render only if their own entry moved.
 */
export function SessionListRowFactsProvider(props: React.PropsWithChildren<Readonly<{ value: SessionListRowFacts }>>) {
    const { details } = useCollectionListExtensions('sessionWork', SESSION_EXTENSION_FACTS);
    const value = React.useMemo(() => ({
        ...props.value, pluginDetails: details.length ? details : undefined,
    }), [props.value, details]);
    const [owner] = React.useState(() => {
        let current = value;
        const listeners = new Set<() => void>();
        return {
            source: {
                get: () => current,
                subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            } satisfies SessionListRowFactsSource,
            assign: (next: SessionListRowFactsWithExtensions) => { current = next; },
            notify: () => { for (const listener of [...listeners]) listener(); },
        };
    });
    owner.assign(value);
    React.useLayoutEffect(owner.notify, [owner, value]);
    return <SessionListRowFactsContext.Provider value={owner.source}>{props.children}</SessionListRowFactsContext.Provider>;
}

function useSessionListRowFactsSource(): SessionListRowFactsSource {
    const source = React.useContext(SessionListRowFactsContext);
    if (source === null) throw new Error('Session list rows render inside SessionListRowFactsProvider');
    return source;
}

/** One reader's selection of the facts; it renders only when `equal` says the selection changed. */
function useSessionListRowFactsSelection<T>(select: (facts: SessionListRowFactsWithExtensions) => T, equal: (left: T, right: T) => boolean): T {
    const source = useSessionListRowFactsSource();
    const gate = useSessionListSurfaceDataActiveSignal();
    const last = React.useRef<{ value: T } | null>(null);
    const getSnapshot = () => {
        const next = select(source.get());
        if (last.current && equal(last.current.value, next)) return last.current.value;
        last.current = { value: next };
        return next;
    };
    return useActiveGatedExternalStore(gate, source.subscribe, getSnapshot);
}

export function useSessionListWorkflowRunSelected(nodeId: string): boolean {
    return useSessionListRowFactsSelection(
        React.useCallback((facts: SessionListRowFacts) => facts.selection.workflowRunNodeId === nodeId, [nodeId]),
        Object.is,
    );
}


function areShallowEqual<T extends Readonly<Record<string, unknown>>>(left: T, right: T): boolean {
    if (left === right) return true;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every((key) => Object.is(left[key], right[key]));
}

type SessionRowItem = Extract<SessionListIndexItem, { type: 'session' }>;

/** The row's Project-context choices: the per-row lookups come from the row facts. */
export type SessionListRowContextChoices = Omit<SessionListRowContextInput, 'projectDisplayByKey' | 'groupProjectByGroupKey'>;

/** A Session row that reads its own reachable display and Project context from the row facts. */
export const SessionListSessionRowWithFacts = React.memo(function SessionListSessionRowWithFacts(props: Readonly<
    Omit<SessionListRowViewModelBoundaryProps, 'agentSwitchingEnabled' | 'isBeingDragged' | 'isDragActive' | 'nativeContextMenuOpen' | 'pluginDetails' | 'reachableSessionDisplay' | 'selectedSessionId' | 'selectedSessionServerId'
        | 'serverName' | 'unscopedSelectionIsUnique' | keyof SessionListSelectedRowContextInput | keyof SessionListRowOrganizationFacts> & {
        item: SessionRowItem;
        rowContextChoices: SessionListRowContextChoices;
    }
>): React.ReactElement {
    const { rowContextChoices, ...boundaryProps } = props;
    const { item, treeRowId } = props;
    const serverId = item.serverId?.trim();
    const sessionId = item.sessionId.trim();
    const sessionKey = serverId && sessionId ? sessionTagKey(serverId, sessionId, item.keyParts) : null;
    // This row's own entries: a facts change for other rows (or an equal rebuild) does not render it.
    const selected = useSessionListRowFactsSelection(React.useCallback((facts: SessionListRowFactsWithExtensions) => {
        const { projectDisplayByKey, groupProjectByGroupKey } = facts.projectHeaderViewModelState;
        // Only the selected row sees the selection: the other rows' inputs stay equal when it moves.
        const own = isSelectedSessionRow(facts.selection, item);
        return {
            agentSwitchingEnabled: item.serverId ? facts.agentSwitchingByServerId[item.serverId.trim()] === true : false,
            nativeContextMenuOpen: facts.nativeContextMenuRowId === treeRowId,
            isBeingDragged: facts.draggedTreeRowId === treeRowId,
            isDragActive: facts.webPointerDragActive,
            pluginDetails: facts.pluginDetails,
            selectedSessionId: own ? facts.selection.sessionId : null,
            selectedSessionServerId: own && facts.selection.serverId !== null ? serverId : null,
            serverName: item.serverId ? facts.serverNameByRowHomeId?.get(item.serverId) : undefined,
            unscopedSelectionIsUnique: own && facts.selection.unscopedSelectionIsUnique,
            ...selectSessionListRowOrganizationFacts(facts, sessionKey),
            ...selectSessionListRowContextInput(item, { ...rowContextChoices, projectDisplayByKey, groupProjectByGroupKey }),
            reachableSessionDisplay: (item.serverId ? facts.reachableSessionDisplayByKey.get(
                sessionAddressKey({ serverId: item.serverId, sessionId: item.sessionId }),
            ) : undefined) ?? facts.reachableSessionDisplayById.get(item.sessionId),
        };
    }, [item, rowContextChoices, sessionKey, treeRowId]), areShallowEqual);
    return <SessionListRowViewModelBoundary {...boundaryProps} {...selected} />;
});

/**
 * A list cell's row order: whether the row below it is the selected Session (the cell then drops its
 * separator) is read from the row facts, so only the cell above the old and the new selection redraws.
 */
export const SessionListRowOrderWithFacts = React.memo(function SessionListRowOrderWithFacts(props: React.PropsWithChildren<Readonly<{
    followed: boolean;
    next?: SessionListRowSessionAddress | null;
    nextSessionId?: string | null;
    nextServerId?: string | null;
}>>): React.ReactElement {
    const nextSessionId = props.nextSessionId !== undefined ? props.nextSessionId : (props.next?.sessionId ?? null);
    const nextServerId = props.nextServerId !== undefined ? props.nextServerId : (props.next?.serverId ?? null);
    const precedesSelected = useSessionListRowFactsSelection(
        React.useCallback(
            (facts: SessionListRowFacts) => nextSessionId !== null && isSelectedSessionRow(facts.selection, { sessionId: nextSessionId, serverId: nextServerId }),
            [nextSessionId, nextServerId],
        ),
        Object.is,
    );
    return <CollectionRowOrder followed={props.followed} precedesSelected={precedesSelected}>{props.children}</CollectionRowOrder>;
});

/** A group header that reads only its own Project header view model from the row facts. */
export const SessionListHeaderItemWithFacts = React.memo(function SessionListHeaderItemWithFacts(
    props: Omit<React.ComponentProps<typeof SessionListHeaderItem>, 'projectHeaderViewModelByGroupKey' | 'projectHeaderViewModel'>,
): React.ReactElement {
    const groupKey = props.item.headerKind === 'project' ? String(props.item.groupKey ?? '').trim() : null;
    const projectHeaderViewModel = useSessionListRowFactsSelection(
        React.useCallback(
            (facts: SessionListRowFacts) => (groupKey === null ? undefined : facts.projectHeaderViewModelState.projectHeaderViewModelByGroupKey.get(groupKey)),
            [groupKey],
        ),
        Object.is,
    );
    return (
        <SessionListHeaderItem
            {...props}
            projectHeaderViewModel={projectHeaderViewModel}
        />
    );
});
