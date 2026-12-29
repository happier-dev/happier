import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { KeptPageEntryV1 } from '@happier-dev/protocol/widgets';

import { observeAddressedSessionSurfaceItem } from '@/sync/domains/session/board/observeAddressedSessionSurfaceItem';

import { keptAreaFailure, useKeptLayoutSnapshot, useKeptPagesObservation } from './keptPagesObservation';

export type KeptPage = KeptPageEntryV1 & Readonly<{
    availability: 'loading' | 'available' | 'gone' | 'unavailable';
    title: string | null;
}>;

type KeptPagePresentation = Pick<KeptPage, 'availability' | 'title'>;

export type KeptPages = Readonly<{
    entries: readonly KeptPage[];
    loading: boolean;
    failure: ActionExecuteFailure | null;
}>;

export function useKeptPages(input: Readonly<{
    serverId: string;
    sessionIds: readonly string[];
    enabled: boolean;
}>): KeptPages {
    const enabled = input.enabled && input.sessionIds.length > 0;
    const { observation, binding, resolution } = useKeptPagesObservation(input.serverId, enabled);
    const snapshot = useKeptLayoutSnapshot(observation, enabled && !!binding);
    const sessionKey = JSON.stringify(input.sessionIds);
    const sessionIds = React.useMemo(() => new Set<string>(JSON.parse(sessionKey)), [sessionKey]);
    const pages = React.useMemo(() => snapshot.entries.filter(entry => entry.kept && sessionIds.has(entry.sessionId)),
        [snapshot.entries, sessionIds]);
    const [held, setHeld] = React.useState<{
        observation: typeof observation;
        presentations: ReadonlyMap<string, KeptPagePresentation>;
    } | null>(null);
    const presentations = held?.observation === observation ? held?.presentations : undefined;
    const watches = React.useRef(new Map<string, () => void>());

    // Retire effects at the previous Account or when hidden. The next effect then reconciles the exact item demand.
    React.useEffect(() => () => {
        for (const stop of watches.current.values()) stop();
        watches.current.clear();
    }, [binding, enabled, observation]);
    React.useEffect(() => {
        if (!binding?.isCurrent() || !enabled || !observation) return;
        const wanted = new Set(pages.filter(page => !snapshot.deletedSessions.has(page.sessionId)).map(page => page.id));
        for (const [id, stop] of watches.current) {
            if (wanted.has(id)) continue;
            stop();
            watches.current.delete(id);
        }
        for (const page of pages) {
            if (!wanted.has(page.id) || watches.current.has(page.id)) continue;
            const stop = observeAddressedSessionSurfaceItem({
                session: { serverId: page.serverId, sessionId: page.sessionId }, itemId: page.itemId, account: binding,
                onChange(item) {
                    const state = item.status === 'ready' ? item.item.state : undefined;
                    if (state?.kind === 'loading') return;
                    const presentation: KeptPagePresentation = state?.kind === 'ready'
                        ? { availability: 'available', title: state.item.title }
                        : { availability: state?.kind === 'removed' ? 'gone' : 'unavailable', title: null };
                    setHeld(previous => {
                        const current = previous?.observation === observation ? previous.presentations : undefined;
                        const heldPage = current?.get(page.id);
                        if (heldPage?.availability === presentation.availability && heldPage.title === presentation.title) return previous;
                        return { observation, presentations: new Map(current).set(page.id, presentation) };
                    });
                },
            });
            watches.current.set(page.id, stop);
        }
    }, [binding, enabled, observation, pages, snapshot.deletedSessions]);

    return React.useMemo<KeptPages>(() => ({
        entries: pages.map(page => ({
            ...page,
            ...(snapshot.deletedSessions.has(page.sessionId)
                ? { availability: 'gone', title: null }
                : presentations?.get(page.id) ?? { availability: 'loading', title: null }),
        })),
        loading: enabled && (resolution.kind === 'resolving' || (resolution.kind === 'bound' && !binding) || snapshot.loading),
        failure: enabled && resolution.kind !== 'bound' && resolution.kind !== 'resolving'
            ? keptAreaFailure(resolution.kind) : snapshot.failure,
    }), [binding, enabled, pages, resolution.kind, snapshot.deletedSessions, snapshot.failure, snapshot.loading, presentations]);
}
