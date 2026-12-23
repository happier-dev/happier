import * as React from 'react';
import { type WidgetSurfaceRefV1, widgetCandidateDefinitionV1, admitWidgetCatalogueOffersV1 } from '@happier-dev/protocol/widgets';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage, useStorage } from '@/sync/domains/state/storage';
import type { WidgetCandidate } from './widgetCatalog';

type Presence = Awaited<ReturnType<typeof import('@/components/store/inventory/savedCheckOptions').readSavedCheckPresence>>;
type Publication = Readonly<{ revision: object; result: Promise<Presence> }>;
const publications = new WeakMap<ServerAccountScopeLifetime, Publication>();

/** One publication for the focused definition revision, shared by the picker and its catalogue Action. */
export async function readWidgetCatalogueSavedCheckPresence(lifetime: ServerAccountScopeLifetime | null, signal?: AbortSignal): Promise<Presence> {
    signal?.throwIfAborted();
    const active = captureActiveServerAccountScopeLifetime();
    if (!active || !lifetime?.isCurrent() || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return 'unavailable';
    const state = storage.getState();
    const revision = state.selectFocusedAccountTriggerRevision(state);
    let publication = publications.get(active);
    if (publication?.revision !== revision) {
        const result = import('@/components/store/inventory/savedCheckOptions').then(reader => reader.readSavedCheckPresence(active));
        publication = { revision, result };
        publications.set(active, publication);
        const evictFailedRead = () => { if (publications.get(active)?.result === result) publications.delete(active); };
        void result.then(presence => { if (presence === 'unavailable') evictFailedRead(); }, evictFailedRead);
    }
    const presence = await publication.result;
    signal?.throwIfAborted();
    return lifetime.isCurrent() && active.isCurrent() ? presence : 'unavailable';
}

export function useWidgetCatalogueOffers(candidates: readonly WidgetCandidate[], surface: WidgetSurfaceRefV1 | null,
    lifetime: ServerAccountScopeLifetime | null): readonly WidgetCandidate[] {
    const admission = React.useMemo(() => admitWidgetCatalogueOffersV1(candidates, surface, widgetCandidateDefinitionV1), [candidates, surface]);
    const enabled = lifetime !== null && admission.needsSavedCheck;
    const revision = useStorage(state => enabled ? state.selectFocusedAccountTriggerRevision(state) : null);
    const [answer, setAnswer] = React.useState<{ lifetime: ServerAccountScopeLifetime; revision: object; presence: Presence } | null>(null);
    React.useEffect(() => {
        if (!lifetime || !revision) return;
        const controller = new AbortController();
        void readWidgetCatalogueSavedCheckPresence(lifetime, controller.signal).then(presence => {
            setAnswer({ lifetime, revision, presence });
        }, () => {});
        return () => controller.abort();
    }, [lifetime, revision]);
    const presence = enabled && answer?.revision === revision && answer.lifetime === lifetime ? answer.presence : null;
    return admission.offers(presence);
}
