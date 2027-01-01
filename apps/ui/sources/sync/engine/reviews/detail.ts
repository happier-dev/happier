import { createActionExecuteFailureError, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readReviewDetail } from '@/sync/api/reviews/detail';
import { storage } from '@/sync/domains/state/storage';
import { isFocusedAccountStoreScope } from '@/sync/domains/state/focusedAccountStoreScope';
import type { OpenedArtifactViewContent } from '@/sync/engine/artifacts/syncArtifacts';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { homeAccountChangeAffectsArtifactKinds } from '@/sync/runtime/orchestration/changesPlanner';
import { applyReviewDetail, applyReviewDetailFailure, beginReviewDetailLoad, getReviewDetailSnapshot,
    invalidateReviewDetail, retireReviewDetail, reviewDetailKey, subscribeReviewDetail } from '@/sync/store/domains/reviews/detail';

type OpenedReviewDetailInput = Readonly<{
    openedContent?: OpenedArtifactViewContent; openedArtifact?: DecryptedArtifact;
}>;
type Target = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope; reviewId: string;
    takeOpenedInput?: () => OpenedReviewDetailInput | undefined;
    takeAdmittedGet?: () => Promise<ActionExecuteResult> | undefined;
}>;
const kinds = Object.freeze([REVIEW_ARTIFACT_KIND_V1]);
// The Workflow page needs the opened history; ordinary summaries need only metadata and a current partial round.
const recordConsumers = new Map<string, number>();
function targetFor(scope: ServerAccountScope, reviewId: string): Target {
    return { key: reviewDetailKey(scope, reviewId), serverId: scope.serverId, scope, reviewId };
}
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: (target, handlers) => subscribeAccountCatalogInvalidation(target, {
        ...handlers, retire: () => { retireReviewDetail(target.key); handlers.retire(); },
    }),
    load: async (target, context) => {
        const pending = target.takeAdmittedGet?.();
        const admittedGet = pending ? await pending : undefined;
        if (context.signal.aborted) return;
        // A plugin caller's refusal belongs to that invocation. Do not publish it
        // as a refusal for an independently admitted Review page.
        if (admittedGet?.ok === false && !context.isObserved()) return;
        const retainedDetail = getReviewDetailSnapshot(target.key).data;
        const stored = isFocusedAccountStoreScope(target.scope) ? storage.getState().artifacts[target.reviewId] : undefined;
        const opened = target.takeOpenedInput?.();
        const warmArtifact = opened?.openedArtifact ?? (stored?.sourceServerId
            && areServerProfileIdentifiersEquivalent(stored.sourceServerId, target.scope.serverId) ? stored : undefined);
        beginReviewDetailLoad(target.key);
        const result = await readReviewDetail(target.scope, target.reviewId, context.signal,
            { includeRecord: () => admittedGet?.ok === true || recordConsumers.has(target.key),
                openedContent: opened?.openedContent, retainedDetail, warmArtifact,
                ...(admittedGet?.ok ? { admittedGet } : {}) });
        if (context.signal.aborted) return;
        if (result.kind === 'completed') {
            applyReviewDetail(target.key, result.value, context.isCurrent());
            // The Review's Artifact this read opened is the one the page shows and its list row titles; it joins the
            // Artifact store as the Artifact view's own read does, so nothing reads its header a second time.
            if (result.value.artifact?.isDecrypted && context.isCurrent() && isFocusedAccountStoreScope(target.scope)) {
                storage.getState().updateArtifact(result.value.artifact);
            }
        }
        else applyReviewDetailFailure(target.key, result.failure);
    },
    shouldLoadOnObserve: target => {
        const snapshot = getReviewDetailSnapshot(target.key);
        return snapshot.stale || recordConsumers.has(target.key) && snapshot.data?.record === undefined;
    },
    invalidateServer: () => {},
    invalidateTarget: target => invalidateReviewDetail(target.key),
    matchesWake: event => homeAccountChangeAffectsArtifactKinds(event, kinds),
    prepareWake: (event, target) => event.entityIds === undefined || event.entityIds.includes(target.reviewId),
    onCredentialMutation: (_event, target) => { retireReviewDetail(target.key); return true; },
});

/** Sends the Entry's admitted Review Get into the same snapshot used by its forge body. */
export function shareMountedEntryReviewGet(lifetime: ServerAccountScopeLifetime, reviewId: string, selection: AbortSignal,
    read: (includeContentArtifact: boolean) => Promise<ActionExecuteResult>): Promise<ActionExecuteResult> {
    const target = targetFor(lifetime.scope, reviewId);
    const snapshot = getReviewDetailSnapshot(target.key);
    if (selection.aborted || !lifetime.isCurrent() || (!snapshot.stale && snapshot.data?.record !== undefined)) {
        return read(false);
    }
    const unsubscribe = subscribeReviewDetail(target.key, () => {});
    let retired: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    let released = false;
    function release() {
        if (released) return;
        released = true;
        selection.removeEventListener('abort', release);
        retired?.dispose();
        unsubscribe();
    }
    selection.addEventListener('abort', release, { once: true });
    retired = lifetime.onRetire(release);
    let admittedGet: Promise<ActionExecuteResult> | undefined = Promise.resolve().then(() => read(true));
    const result = admittedGet;
    const takeAdmittedGet = () => {
        const value = admittedGet;
        admittedGet = undefined;
        return value;
    };
    void loader.refresh({ ...target, takeAdmittedGet }, selection).catch(release);
    void result.then(outcome => { if (!outcome.ok) release(); }, release);
    return result;
}

export function observeReviewDetail(scope: ServerAccountScope, reviewId: string,
    options?: OpenedReviewDetailInput & Readonly<{ includeRecord?: boolean }>): () => void {
    const identity = targetFor(scope, reviewId);
    // Borrow only for the cold admission. A wake or explicit Retry reads through
    // the normal owner after this finite continuation has been consumed.
    let opened = getReviewDetailSnapshot(identity.key).status === 'idle' && (options?.openedContent || options?.openedArtifact)
        ? options : undefined;
    const target = opened ? { ...identity, takeOpenedInput: () => {
        const borrowed = opened;
        opened = undefined;
        return borrowed;
    } } : identity;
    if (options?.includeRecord) {
        const count = recordConsumers.get(target.key) ?? 0;
        recordConsumers.set(target.key, count + 1);
        const snapshot = getReviewDetailSnapshot(target.key);
        if (count === 0 && snapshot.status === 'ready' && snapshot.data?.record === undefined) {
            // Metadata can wake the first record reader before the metadata-only
            // flight settles. Queue the body read instead of joining that flight.
            void loader.invalidate(target).catch(() => {});
        }
    }
    const release = loader.observe(target);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        opened = undefined;
        if (options?.includeRecord) {
            const count = (recordConsumers.get(target.key) ?? 1) - 1;
            if (count > 0) recordConsumers.set(target.key, count);
            else recordConsumers.delete(target.key);
        }
        release();
    };
}
/** The first native comment list can start while this mounted Review's Artifact codec is opening. */
export function openedReviewDetailContent(scope: ServerAccountScope, reviewId: string): OpenedArtifactViewContent {
    const target = targetFor(scope, reviewId);
    return {
        scope, artifactId: reviewId,
        read: async signal => {
            const status = getReviewDetailSnapshot(target.key).status;
            if (status === 'loading' || status === 'refreshing') await loader.readIfNeeded(target, signal);
            signal?.throwIfAborted();
            const snapshot = getReviewDetailSnapshot(target.key);
            const content = snapshot.data?.openedContent;
            if (content) return content.read(signal);
            const failure = snapshot.error ?? snapshot.data?.recordFailure;
            if (failure?.code) {
                throw createActionExecuteFailureError({
                    ok: false, errorCode: failure.code, error: failure.code, details: failure.details,
                    requestId: failure.requestId, effectAttempted: failure.effectAttempted, failureCause: failure.failureCause,
                });
            }
            return null;
        },
    };
}

export function refreshReviewDetail(scope: ServerAccountScope, reviewId: string): Promise<void> {
    return loader.refresh(targetFor(scope, reviewId));
}
