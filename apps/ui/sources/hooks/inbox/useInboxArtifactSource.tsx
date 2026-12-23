import * as React from 'react';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { readOwnSignInId } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { useLaunchUsable } from '@/boot/launchCurtain';
import { useActivityBoundaryRefresh } from '@/activity/source/useActivityBoundaryRefresh';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { isArtifactInventoryLoaded } from '@/sync/domains/artifacts/artifactInventory';
import { countInboxArtifactRows, INBOX_NOTICE_ARTIFACT_KINDS, projectInboxArtifactItems, type InboxArtifactItems } from '@/sync/domains/artifacts/inboxArtifacts';
import { BADGE_COUNT_MAX } from '@/components/ui/navigation/tabBadge/tabBadgeModel';
import { useStorage, useArtifactsLoaded, useInboxArtifactBodyHydration } from '@/sync/domains/state/storage';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

export type InboxArtifactSource = Readonly<{ scope: ServerAccountScope | null; phase: 'loading' | 'current' | 'partial' | 'failed'; retry: () => void }>;
const SourceContext = React.createContext<InboxArtifactSource | null>(null);
const ItemsContext = React.createContext<InboxArtifactItems | null>(null);
const OpenCountContext = React.createContext<number | null>(null);
const NeedsYouCountContext = React.createContext<number | null>(null);
/** Registers one presenter of notice or approval bodies and returns its release. */
const BodyDemandContext = React.createContext<((approvals: boolean) => () => void) | null>(null);
/** Registers one consumer of Inbox rows (lists, grouping, notices); returns its release. */
const RowDemandContext = React.createContext<(() => () => void) | null>(null);
/** Whether the Inbox sources read now (`useInboxSourceReadsAdmitted`). Outside a source boundary nothing defers them. */
const ReadsAdmittedContext = React.createContext(true);
const NO_ARTIFACTS: Readonly<Record<string, DecryptedArtifact>> = Object.freeze({});
const NO_ARTIFACT_KINDS: readonly string[] = Object.freeze([]);

function InboxNoticeAttentionRead(): null {
    useArtifactInventoryRead(true, INBOX_NOTICE_ARTIFACT_KINDS);
    return null;
}

function SourceProvider(props: Readonly<{ children: React.ReactNode }>) {
    const presented = useLayoutPresentationActive();
    const order = useStorage(state => state.artifactInboxOrder);
    const incomplete = useStorage(state => state.artifactIncompleteInboxArtifacts);
    const scope = useStorage(state => state.profileScope);
    // The list leaves out the notice about this device's own sign-in, so the count does too.
    const token = useOptionalAuth()?.credentials?.token;
    const ownSignInId = React.useMemo(() => token ? readOwnSignInId(token) : null, [token]);
    // A page that changes no list member republishes none of the lists (nor the value when nothing moved).
    const published = React.useRef<InboxArtifactItems | null>(null);
    const [boundaryRevision, refreshBoundary] = React.useReducer((revision: number) => revision + 1, 0);
    const items = React.useMemo(() => {
        published.current = projectInboxArtifactItems(order, scope?.accountId, published.current, ownSignInId);
        return published.current;
    }, [order, scope?.accountId, ownSignInId, boundaryRevision, presented]);
    useActivityBoundaryRefresh(presented ? items.nextBoundaryMs : null, refreshBoundary);
    const exhausted = useArtifactsLoaded('inboxOpen');
    const loaded = useStorage(state => state.isDataReady && isArtifactInventoryLoaded(state, 'inboxOpen'));
    // The count-only shell owns one physical page. A row consumer extends the same read
    // while presented, even when it mounts midway through the first page.
    const [rowsWanted, setRowsWanted] = React.useState(false);
    const rowsWantedNow = React.useRef(0);
    const demandRows = React.useCallback(() => {
        if (++rowsWantedNow.current === 1) setRowsWanted(true);
        return () => {
            if (--rowsWantedNow.current === 0) setRowsWanted(false);
        };
    }, []);
    const [settledWindowScope, setSettledWindowScope] = React.useState<ServerAccountScope | null>(null);
    const windowSettled = areServerAccountScopesEqual(scope, settledWindowScope);
    const accountId = scope?.accountId;
    const countWindow = React.useMemo(() => ({
        isSatisfied: (read: readonly DecryptedArtifact[]) =>
            rowsWantedNow.current === 0 && countInboxArtifactRows(read, accountId, ownSignInId) > BADGE_COUNT_MAX,
        readFirstPageLimit: () => rowsWantedNow.current === 0 ? BADGE_COUNT_MAX + 1 : undefined,
    }), [accountId, ownSignInId]);
    const onSettled = React.useCallback((outcome: 'success' | 'failed') => {
        if (outcome === 'success') setSettledWindowScope(scope);
    }, [scope]);
    const windowSatisfied = !rowsWanted && !exhausted && items.count > BADGE_COUNT_MAX;
    // The count-only badge is waiting for nothing at launch: its sources read once the destination is usable,
    // or at once while a surface presents Inbox rows or counts (an open Inbox, Home's attention).
    const usable = useLaunchUsable();
    const readsAdmitted = rowsWanted || usable;
    // Until then it is not a mounted consumer either: Bootstrap reads the census for every one.
    const inventory = useArtifactInventoryRead(
        !exhausted && (rowsWanted || usable && !windowSettled && !windowSatisfied),
        readsAdmitted ? 'inboxOpen' : NO_ARTIFACT_KINDS,
        { window: countWindow, onSettled },
    );
    const noticesLoaded = useArtifactsLoaded(INBOX_NOTICE_ARTIFACT_KINDS);
    // Updates can fill the badge window without answering whether a notice needs a decision.
    // The amber indicator reads that family alone and releases it after a positive or complete observation.
    const readNoticeAttention = windowSettled && windowSatisfied && items.needsYouCount === 0 && !noticesLoaded;
    const [noticeDemand, setNoticeDemand] = React.useState(0);
    const [approvalDemand, setApprovalDemand] = React.useState(0);
    const demandBodies = React.useCallback((approvals: boolean) => {
        const setDemand = approvals ? setApprovalDemand : setNoticeDemand;
        setDemand(value => value + 1);
        return () => setDemand(value => value - 1);
    }, []);
    const presentingApprovals = presented && approvalDemand > 0;
    const bodiesDue = presented && (noticeDemand > 0 || presentingApprovals);
    const bodies = useInboxArtifactBodyHydration(bodiesDue ? incomplete : NO_ARTIFACTS, scope?.serverId, scope?.accountId,
        presentingApprovals, { retainedRows: bodiesDue ? items.artifacts : NO_ARTIFACTS });
    const bodiesComplete = (!bodiesDue || items.unreadNoticeBodies === 0)
        && (!presentingApprovals || items.unreadApprovalBodies === 0);
    const phase: InboxArtifactSource['phase'] = inventory.failed || bodies.failed ? 'failed'
        // The badge's count is certified past its 99+ limit by the leading census window.
        : windowSatisfied && !bodies.pending && bodiesComplete ? 'current'
        : (!exhausted && (rowsWanted || !windowSettled)) || bodies.pending ? 'loading'
        : loaded && items.complete && bodiesComplete ? 'current' : 'partial';
    const retry = React.useCallback(() => { inventory.retry(); bodies.retry(); }, [inventory.retry, bodies.retry]);
    const source = React.useMemo(() => ({ scope, phase, retry }), [scope, phase, retry]);
    return <SourceContext.Provider value={source}><OpenCountContext.Provider value={items.count}>
        <NeedsYouCountContext.Provider value={items.needsYouCount}>
        {readNoticeAttention ? <InboxNoticeAttentionRead /> : null}
        <RowDemandContext.Provider value={demandRows}><BodyDemandContext.Provider value={demandBodies}>
            <ReadsAdmittedContext.Provider value={readsAdmitted}>
                <ItemsContext.Provider value={items}>{props.children}</ItemsContext.Provider>
            </ReadsAdmittedContext.Provider>
        </BodyDemandContext.Provider></RowDemandContext.Provider>
        </NeedsYouCountContext.Provider>
    </OpenCountContext.Provider></SourceContext.Provider>;
}

/**
 * A consumer that presents approval rows (their request, grouping or quick actions) demands their
 * bodies while mounted. Count-only readers never call this, so a cold shell reads no approval body.
 * Outside a source boundary no source hydrates, so there is nothing to demand.
 */
export function useInboxArtifactBodyDemand(active = true): void {
    const presented = useLayoutPresentationActive();
    useInboxArtifactRowDemand(active && presented);
    usePresentingBodyDemand(active && presented, true);
}

function usePresentingBodyDemand(active: boolean, approvals: boolean): void {
    const demand = React.useContext(BodyDemandContext);
    React.useLayoutEffect(() => active && demand ? demand(approvals) : undefined, [demand, active, approvals]);
}

/**
 * Inbox lists, grouping and exact-count consumers read the full Inbox census while mounted.
 * `useInboxArtifactItems` and `useInboxArtifactBodyDemand` register it; a consumer that reads the
 * store's Inbox projections directly calls this. The count-only shell never does.
 */
export function useInboxArtifactRowDemand(active = true): void {
    const demand = React.useContext(RowDemandContext);
    React.useLayoutEffect(() => active && demand ? demand() : undefined, [demand, active]);
}

/**
 * Whether the shell's Inbox sources (the summary's own reads, Workflow and Automation attention) read now:
 * once the launch destination is usable, or at once while a surface presents Inbox rows or counts
 * (`useInboxArtifactRowDemand`). Before that they publish only what is already known.
 */
export function useInboxSourceReadsAdmitted(): boolean {
    return React.useContext(ReadsAdmittedContext);
}

/** The shell summary and its open model share one mounted inventory/body demand. */
export function InboxArtifactSourceBoundary(props: Readonly<{ children: React.ReactNode }>) {
    const existing = React.useContext(SourceContext);
    return existing ? <>{props.children}</> : <SourceProvider>{props.children}</SourceProvider>;
}
export function useInboxArtifactSource(): InboxArtifactSource {
    const source = useOptionalInboxArtifactSource();
    if (!source) throw new Error('Inbox Artifact source boundary is required');
    return source;
}

/** A standalone record reader can expose unavailable without acquiring another inventory. */
export function useOptionalInboxArtifactSource(): InboxArtifactSource | null {
    return React.useContext(SourceContext);
}

/** The shell badge reads only the count, so a page that moves no count renders nothing. */
export function useInboxArtifactOpenCount(): number {
    const value = React.useContext(OpenCountContext);
    if (value === null) throw new Error('Inbox Artifact source boundary is required');
    return value;
}

/** Needs-you readers share the admitted projection without subscribing to ordinary Updates. */
export function useInboxArtifactNeedsYouCount(): number {
    const value = React.useContext(NeedsYouCountContext);
    if (value === null) throw new Error('Inbox Artifact source boundary is required');
    return value;
}

export function useInboxArtifactItems(): InboxArtifactItems {
    const presented = useLayoutPresentationActive();
    useInboxArtifactRowDemand(presented);
    usePresentingBodyDemand(presented, false);
    const value = React.useContext(ItemsContext);
    if (!value) throw new Error('Inbox Artifact source boundary is required');
    return value;
}

/** An active Activity item presenter reads bodies from the published window. */
export function usePublishedInboxAccountNotices(active: boolean) {
    usePresentingBodyDemand(active, false);
    const scope = useOptionalInboxArtifactSource()?.scope;
    const notices = React.useContext(ItemsContext)?.accountNotices;
    return React.useMemo(() => scope && notices ? { scope, notices } : null, [scope, notices]);
}
