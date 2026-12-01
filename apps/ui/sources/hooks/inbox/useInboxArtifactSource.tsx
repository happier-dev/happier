import * as React from 'react';
import { useActivityBoundaryRefresh } from '@/activity/source/useActivityBoundaryRefresh';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { isArtifactInventoryLoaded } from '@/sync/domains/artifacts/artifactInventory';
import { countInboxArtifactRows, INBOX_NOTICE_ARTIFACT_KINDS, projectInboxArtifactItems, type InboxArtifactItems } from '@/sync/domains/artifacts/inboxArtifacts';
import { BADGE_COUNT_MAX } from '@/components/ui/navigation/tabBadge/tabBadgeModel';
import { storage, useArtifactsLoaded, useInboxArtifactBodyHydration } from '@/sync/domains/state/storage';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

export type InboxArtifactSource = Readonly<{ scope: ServerAccountScope | null; phase: 'loading' | 'current' | 'partial' | 'failed'; retry: () => void }>;
const SourceContext = React.createContext<InboxArtifactSource | null>(null);
const ItemsContext = React.createContext<InboxArtifactItems | null>(null);
const OpenCountContext = React.createContext<number | null>(null);
const NeedsYouCountContext = React.createContext<number | null>(null);
/** Registers one presenting consumer of approval bodies; returns its release. */
const BodyDemandContext = React.createContext<(() => () => void) | null>(null);
/** Registers one consumer of Inbox rows (lists, grouping, notices); returns its release. */
const RowDemandContext = React.createContext<(() => () => void) | null>(null);
const NO_ARTIFACTS: Readonly<Record<string, DecryptedArtifact>> = Object.freeze({});

function InboxNoticeAttentionRead(): null {
    useArtifactInventoryRead(true, INBOX_NOTICE_ARTIFACT_KINDS);
    return null;
}

/** True from the first idle period after this boundary's first committed paint; it stays true. */
function useIdleAfterFirstPaint(): boolean {
    const [idle, setIdle] = React.useState(false);
    React.useEffect(() => {
        if (idle) return;
        // Passive effects run after the commit paints. Hosts without idle callbacks yield one task.
        if (typeof globalThis.requestIdleCallback === 'function' && typeof globalThis.cancelIdleCallback === 'function') {
            const handle = globalThis.requestIdleCallback(() => setIdle(true));
            return () => globalThis.cancelIdleCallback(handle);
        }
        const handle = setTimeout(() => setIdle(true), 0);
        return () => clearTimeout(handle);
    }, [idle]);
    return idle;
}

function SourceProvider(props: Readonly<{ children: React.ReactNode }>) {
    const presented = useLayoutPresentationActive();
    const order = storage(state => state.artifactInboxOrder);
    const incomplete = storage(state => state.artifactIncompleteInboxArtifacts);
    const scope = storage(state => state.profileScope);
    // A page that changes no list member republishes none of the lists (nor the value when nothing moved).
    const published = React.useRef<InboxArtifactItems | null>(null);
    const [boundaryRevision, refreshBoundary] = React.useReducer((revision: number) => revision + 1, 0);
    const items = React.useMemo(() => {
        published.current = projectInboxArtifactItems(order, scope?.accountId, published.current);
        return published.current;
    }, [order, scope?.accountId, boundaryRevision, presented]);
    useActivityBoundaryRefresh(presented ? items.nextBoundaryMs : null, refreshBoundary);
    const exhausted = useArtifactsLoaded('inboxOpen');
    const loaded = storage(state => state.isDataReady && isArtifactInventoryLoaded(state, 'inboxOpen'));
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
            rowsWantedNow.current === 0 && countInboxArtifactRows(read, accountId) > BADGE_COUNT_MAX,
        readFirstPageLimit: () => rowsWantedNow.current === 0 ? BADGE_COUNT_MAX + 1 : undefined,
    }), [accountId]);
    const onSettled = React.useCallback((outcome: 'success' | 'failed') => {
        if (outcome === 'success') setSettledWindowScope(scope);
    }, [scope]);
    const windowSatisfied = !rowsWanted && !exhausted && items.count > BADGE_COUNT_MAX;
    const inventory = useArtifactInventoryRead(
        !exhausted && (rowsWanted || !windowSettled && !windowSatisfied),
        'inboxOpen',
        { window: countWindow, onSettled },
    );
    const noticesLoaded = useArtifactsLoaded(INBOX_NOTICE_ARTIFACT_KINDS);
    // Updates can fill the badge window without answering whether a notice needs a decision.
    // The amber indicator reads that family alone and releases it after a positive or complete observation.
    const readNoticeAttention = windowSettled && windowSatisfied && items.needsYouCount === 0 && !noticesLoaded;
    // The count reads header facts. Approval bodies are read only while a presenting consumer is mounted.
    const [bodyDemand, setBodyDemand] = React.useState(0);
    const demandBodies = React.useCallback(() => {
        setBodyDemand(value => value + 1);
        return () => setBodyDemand(value => value - 1);
    }, []);
    const presenting = bodyDemand > 0;
    // Notice bodies certify the badge's count, not the first screen: a count-only shell reads them
    // once the app is idle after its first paint, so a cold open draws without them and the count
    // settles a moment later. A mounted row or body consumer reads them at once.
    const idleAfterFirstPaint = useIdleAfterFirstPaint();
    const bodiesDue = presented && (idleAfterFirstPaint || rowsWanted || presenting);
    const bodiesDeferred = presented && !bodiesDue && Object.keys(incomplete).length > 0;
    // An admitted notice still certifies the count. Approval bodies follow presenting demand.
    const bodies = useInboxArtifactBodyHydration(bodiesDue ? incomplete : NO_ARTIFACTS, scope?.serverId, scope?.accountId,
        presenting, { retainedRows: bodiesDue ? items.artifacts : NO_ARTIFACTS });
    const phase: InboxArtifactSource['phase'] = inventory.failed || bodies.failed ? 'failed'
        // The badge's count is certified past its 99+ limit by the leading census window.
        : windowSatisfied && !bodies.pending && !bodiesDeferred ? 'current'
        : (!exhausted && (rowsWanted || !windowSettled)) || bodies.pending || bodiesDeferred ? 'loading'
        : loaded && items.complete && (!presenting || items.unreadApprovalBodies === 0) ? 'current' : 'partial';
    const retry = React.useCallback(() => { inventory.retry(); bodies.retry(); }, [inventory.retry, bodies.retry]);
    const source = React.useMemo(() => ({ scope, phase, retry }), [scope, phase, retry]);
    return <SourceContext.Provider value={source}><OpenCountContext.Provider value={items.count}>
        <NeedsYouCountContext.Provider value={items.needsYouCount}>
        {readNoticeAttention ? <InboxNoticeAttentionRead /> : null}
        <RowDemandContext.Provider value={demandRows}><BodyDemandContext.Provider value={demandBodies}>
            <ItemsContext.Provider value={items}>{props.children}</ItemsContext.Provider>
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
    useInboxArtifactRowDemand(active);
    const demand = React.useContext(BodyDemandContext);
    React.useLayoutEffect(() => active && demand ? demand() : undefined, [demand, active]);
}

/**
 * A consumer of Inbox rows (lists, grouping, notices) reads the full Inbox census while mounted.
 * `useInboxArtifactItems` and `useInboxArtifactBodyDemand` register it; a consumer that reads the
 * store's Inbox projections directly calls this. The count-only shell never does.
 */
export function useInboxArtifactRowDemand(active = true): void {
    const demand = React.useContext(RowDemandContext);
    React.useLayoutEffect(() => active && demand ? demand() : undefined, [demand, active]);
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
    useInboxArtifactRowDemand();
    const value = React.useContext(ItemsContext);
    if (!value) throw new Error('Inbox Artifact source boundary is required');
    return value;
}

/** Passive activity surfaces consume the published rows without extending the inventory read. */
export function usePublishedInboxAccountNotices() {
    const scope = useOptionalInboxArtifactSource()?.scope;
    const notices = React.useContext(ItemsContext)?.accountNotices;
    return React.useMemo(() => scope && notices ? { scope, notices } : null, [scope, notices]);
}
