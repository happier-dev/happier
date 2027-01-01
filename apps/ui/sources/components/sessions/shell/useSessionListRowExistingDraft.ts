import * as React from 'react';

import type { ActiveSignal } from '@/utils/react/activeGatedExternalStore';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    getExistingSessionDraftProjection,
    subscribeSessionDraft,
    type ExistingSessionDraftProjection,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';

function subscribeToNothing(): () => void {
    return () => undefined;
}

/**
 * Active-gated store subscription whose updates run inside `React.startTransition` so sidebar
 * draft badges never join a synchronous composer Send commit. Preserves inactive freeze and
 * referential-equality bailout semantics.
 */
function useTransitionActiveGatedStore<T>(
    gate: ActiveSignal,
    subscribeSource: (listener: () => void) => () => void,
    read: () => T,
): T {
    const [state, setState] = React.useState<{ read: () => T; value: T }>(() => ({ read, value: read() }));
    const currentValue = state.read === read ? state.value : read();
    const committedRef = React.useRef<{ read: () => T; value: T }>({ read, value: currentValue });
    if (state.read !== read) {
        setState({ read, value: currentValue });
    }
    React.useEffect(() => {
        committedRef.current = { read, value: currentValue };
    }, [read, currentValue]);
    React.useEffect(() => {
        let active = true;
        let stopSource: (() => void) | null = null;
        const syncValue = () => {
            if (!active || !gate.get()) return;
            const next = read();
            if (committedRef.current.read === read && Object.is(committedRef.current.value, next)) return;
            committedRef.current = { read, value: next };
            React.startTransition(() => {
                if (!active) return;
                setState(previous => (
                    previous.read === read && Object.is(previous.value, next)
                        ? previous
                        : { read, value: next }
                ));
            });
        };
        const syncSubscription = () => {
            if (gate.get()) {
                if (!stopSource) stopSource = subscribeSource(syncValue);
            } else if (stopSource) {
                stopSource();
                stopSource = null;
            }
        };
        syncSubscription();
        syncValue();
        const stopGate = gate.subscribe(() => {
            syncSubscription();
            syncValue();
        });
        return () => {
            active = false;
            stopGate();
            stopSource?.();
        };
    }, [gate, read, subscribeSource]);
    return currentValue;
}

/**
 * What the row's structure depends on. The preview text changes with every key and is read by its
 * own leaf; the sync status is not shown on a row and flips with every remote flush while typing.
 */
export type SessionListRowDraft = Readonly<{
    hasPreview: boolean;
}>;

/** The row's draft preview text, observed by the leaf that renders it. */
export type SessionListRowDraftPreviewSource = Readonly<{
    /** The list surface's data demand: while off, the leaf keeps the preview it last showed. */
    gate: ActiveSignal;
    subscribe: (listener: () => void) => () => void;
    getPreview: () => string;
}>;

function readNoDraft(): SessionListRowDraft | null {
    return null;
}

function readListedDraft(scope: ServerAccountScope, sessionId: string): ExistingSessionDraftProjection | null {
    const projection = getExistingSessionDraftProjection(scope, sessionId);
    return projection?.listed ? projection : null;
}

function readListedRowDraft(scope: ServerAccountScope, sessionId: string): SessionListRowDraft | null {
    const projection = readListedDraft(scope, sessionId);
    return projection ? { hasPreview: projection.preview.length > 0 } : null;
}

function retainRowDraft(previous: SessionListRowDraft | null, next: SessionListRowDraft | null): SessionListRowDraft | null {
    return previous && next && previous.hasPreview === next.hasPreview ? previous : next;
}

/**
 * The listed draft of one session-list row, observed through that row's own draft address.
 *
 * Typing in a session changes only its row's preview text: the list never rebuilds for draft text,
 * and the row itself re-renders only when the draft appears, disappears, or gains or loses a
 * preview. The preview text is read by `preview`'s own leaf. While the surface is inactive
 * the row keeps its last observed draft; a row whose first render is inactive reads the current
 * draft once without subscribing.
 */
export function useSessionListRowExistingDraft(input: Readonly<{
    activeScope: ServerAccountScope | null;
    serverId: string | null | undefined;
    sessionId: string;
    /** The list surface's data demand; while off the row keeps the draft it last showed. */
    gate: ActiveSignal;
}>): Readonly<{ draft: SessionListRowDraft | null; preview: SessionListRowDraftPreviewSource }> {
    const { activeScope, gate, serverId, sessionId } = input;
    // Drafts are kept for the active Account; rows of another Home have none here.
    const scope = activeScope && (!serverId || serverId === activeScope.serverId) ? activeScope : null;
    const subscribe = React.useMemo(() => {
        if (!scope) return subscribeToNothing;
        const address = { kind: 'session' as const, sessionId };
        return (listener: () => void) => subscribeSessionDraft(scope, address, listener);
    }, [scope, sessionId]);
    const read = React.useMemo(() => {
        if (!scope) return readNoDraft;
        let last: SessionListRowDraft | null = null;
        return () => {
            last = retainRowDraft(last, readListedRowDraft(scope, sessionId));
            return last;
        };
    }, [scope, sessionId]);
    const draft = useTransitionActiveGatedStore(gate, subscribe, read);
    const getPreview = React.useCallback(
        () => (scope ? readListedDraft(scope, sessionId)?.preview ?? '' : ''),
        [scope, sessionId],
    );
    const preview = React.useMemo<SessionListRowDraftPreviewSource>(() => ({
        gate,
        subscribe,
        getPreview,
    }), [gate, getPreview, subscribe]);
    return { draft, preview };
}

/** The preview text of a row's draft; the only part of the row that renders on a key. */
export function useSessionListRowDraftPreview(source: SessionListRowDraftPreviewSource): string {
    return useTransitionActiveGatedStore(source.gate, source.subscribe, source.getPreview);
}
