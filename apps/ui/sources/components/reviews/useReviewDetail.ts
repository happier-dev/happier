import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBindingState } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { applyReviewDetail, getReviewDetailSnapshot, reviewDetailKey, subscribeReviewDetail } from '@/sync/store/domains/reviews/detail';
import { observeReviewDetail, refreshReviewDetail } from '@/sync/engine/reviews/detail';
import type { OpenedArtifactViewContent } from '@/sync/engine/artifacts/syncArtifacts';

import { useReviewSnapshotContinuity } from './useReviewSnapshotContinuity';

const snapshotOwner = {
    get: getReviewDetailSnapshot, subscribe: subscribeReviewDetail,
    restore: (key: string, snapshot: ReturnType<typeof getReviewDetailSnapshot>) => {
        if (snapshot.data) applyReviewDetail(key, snapshot.data, false);
    },
};
/** The opened Review demands metadata; its Artifact and comments retain their existing owners. */
export function useReviewDetail(reviewId: string, options?: Readonly<{ scope?: ServerAccountScope | null; enabled?: boolean; includeRecord?: boolean; openedContent?: OpenedArtifactViewContent }>) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const usesActiveLifetime = options?.scope === undefined || areServerAccountScopesEqual(options.scope, activeLifetime?.scope);
    const resolvedBinding = useServerCredentialAccountScopeBinding(usesActiveLifetime ? null : options?.scope?.serverId ?? null);
    const { binding } = resolvedBinding;
    const lifetime = usesActiveLifetime ? activeLifetime
        : options?.scope && binding?.accountId === options.scope.accountId ? binding : null;
    const bindingState = React.useMemo<ServerCredentialAccountScopeBindingState>(() => {
        if (!usesActiveLifetime || !activeLifetime) return resolvedBinding;
        return { resolution: { kind: 'bound', scope: activeLifetime.scope }, binding: {
            ...activeLifetime, serverId: activeLifetime.scope.serverId, accountId: activeLifetime.scope.accountId,
            // Active scope identity/currentness come from its lifetime, not a credential lookup revision.
            revision: 0,
        } };
    }, [activeLifetime, resolvedBinding, usesActiveLifetime]);
    const presented = useLayoutPresentationActive();
    const enabled = options?.enabled !== false && presented && reviewId.length > 0;
    const includeRecord = options?.includeRecord === true;
    const openedContent = options?.openedContent;
    const key = lifetime ? reviewDetailKey(lifetime.scope, reviewId) : '';
    const snapshot = useReviewSnapshotContinuity(key, enabled, lifetime, snapshotOwner);
    React.useEffect(() => {
        if (!enabled || !lifetime?.isCurrent()) return;
        return observeReviewDetail(lifetime.scope, reviewId, { includeRecord, openedContent });
    }, [enabled, includeRecord, lifetime, openedContent, reviewId]);
    const refresh = React.useCallback(async () => {
        if (enabled && lifetime?.isCurrent()) await refreshReviewDetail(lifetime.scope, reviewId);
    }, [enabled, lifetime, reviewId]);
    return { ...snapshot, scope: lifetime?.scope ?? null, bindingState, refresh };
}
