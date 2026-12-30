import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginHostedHtmlSourceV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlSourceV1';
import type { KeptPageEntryV1 } from '@happier-dev/protocol/widgets';

import { observeAddressedSessionSurfaceItem } from '@/sync/domains/session/board/observeAddressedSessionSurfaceItem';

import { keptAreaFailure, useKeptLayoutSnapshot, useKeptPagesObservation } from './keptPagesObservation';

export type KeptPage = KeptPageEntryV1 & Readonly<{
    availability: 'loading' | 'available' | 'gone' | 'unavailable';
    title: string | null;
    /** The page itself, for its small picture. A drawn widget has none. */
    page?: PluginHostedHtmlSourceV1;
    /** When the page itself was last written. */
    changedAt?: number;
}>;

type KeptPagePresentation = Pick<KeptPage, 'availability' | 'title' | 'page' | 'changedAt'>;

export type KeptPages = Readonly<{
    entries: readonly KeptPage[];
    loading: boolean;
    failure: ActionExecuteFailure | null;
}>;

export function useKeptPages(input: Readonly<{
    serverId: string;
    /** Whose pages to show: one Session's, or those of a Project's Sessions. Keep its identity while the answer stays the same. */
    belongs: (sessionId: string) => boolean;
    enabled: boolean;
}>): KeptPages {
    const { belongs, enabled } = input;
    const { observation, binding, resolution } = useKeptPagesObservation(input.serverId, enabled);
    const snapshot = useKeptLayoutSnapshot(observation, enabled && !!binding);
    const pages = React.useMemo(() => snapshot.entries.filter(entry => entry.kept && belongs(entry.sessionId)),
        [snapshot.entries, belongs]);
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
                        ? { availability: 'available', title: state.item.title, changedAt: item.status === 'ready' ? item.item.changedAt : undefined,
                            ...(state.item.source.kind === 'hostedHtml' ? { page: state.item.source.source } : {}) }
                        : { availability: state?.kind === 'removed' ? 'gone' : 'unavailable', title: null };
                    setHeld(previous => {
                        const current = previous?.observation === observation ? previous.presentations : undefined;
                        const heldPage = current?.get(page.id);
                        if (heldPage?.availability === presentation.availability && heldPage.title === presentation.title && heldPage.page === presentation.page
                            && heldPage.changedAt === presentation.changedAt) return previous;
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
