import * as React from 'react';
import type { ReviewEngineInventory, ReviewEngineProfileSelection, ReviewEngineScope } from '@happier-dev/protocol/reviews/reviewEngines';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { isLostReviewEnginesRead, listReviewEngines, readAgainWhenHomeAnswers } from '@/sync/ops/reviews/reviewWalkthrough';
import { captureMachineContributionRegistryProjectionScope } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readReviewLauncherSteps } from './reviewLauncherSelection';

type InventoryState =
    | Readonly<{ status: 'idle' | 'loading' }>
    | Readonly<{ status: 'ready'; inventory: ReviewEngineInventory }>
    | Readonly<{ status: 'error'; error: string; failure?: ActionExecuteFailure }>;

const NO_PROFILE_SELECTIONS: readonly ReviewEngineProfileSelection[] = Object.freeze([]);

/** Subscribe only while editing a Review draft; a changed target retires the previous read. */
export function useReviewEngineInventory(params: Readonly<{
    enabled: boolean;
    deferUntilStart?: boolean;
    scope?: ReviewEngineScope;
    includeExecutionRunProfiles?: boolean;
    actionInput?: Record<string, unknown>;
    sessionId: string | null;
    machineId?: string;
    machineReachable?: boolean;
    serverId: string | null;
    accountBinding: ServerCredentialAccountScopeBinding | null;
}>) {
    const { enabled, deferUntilStart, scope, sessionId, machineId, machineReachable, serverId, accountBinding, includeExecutionRunProfiles } = params;
    const steps = params.actionInput?.steps;
    const reviewers = params.actionInput?.reviewers;
    const selections = React.useMemo(() => enabled ? readReviewLauncherSteps({ steps, reviewers }).flatMap(step =>
        step.reviewers.flatMap(reviewer => reviewer.kind === 'engine' && reviewer.profileId
            ? [{ engineId: reviewer.engineId, profileId: reviewer.profileId, profileSourceCustody: reviewer.profileSourceCustody }]
            : [])) : NO_PROFILE_SELECTIONS, [enabled, steps, reviewers]);
    const retainedSelections = React.useRef<readonly ReviewEngineProfileSelection[]>(NO_PROFILE_SELECTIONS);
    if (retainedSelections.current !== selections
        && !sameStrictJsonValue(retainedSelections.current, selections, { omitUndefinedObjectMembers: true })) {
        retainedSelections.current = selections;
    }
    const profileSelections = retainedSelections.current;
    const targetKey = enabled && !deferUntilStart && machineId && accountBinding
        ? JSON.stringify([serverId, machineId, sessionId, scope, accountBinding.accountId, accountBinding.revision, includeExecutionRunProfiles, profileSelections]) : null;
    const read = React.useCallback((signal: AbortSignal) => {
        if (!accountBinding?.isCurrent()) return Promise.resolve({ ok: false as const, error: 'admission_unavailable', errorCode: 'admission_unavailable' });
        return listReviewEngines({ scope, includeDisabled: true, sessionId, machineId, serverId, profileSelections, includeExecutionRunProfiles,
            expectedAccountId: accountBinding.accountId, signal });
    }, [accountBinding, includeExecutionRunProfiles, machineId, profileSelections, scope, serverId, sessionId]);
    const [state, setState] = React.useState<Readonly<{ targetKey: string; authorityRevision: number; result: InventoryState }> | null>(null);
    const [revision, refresh] = React.useReducer(value => value + 1, 0);
    const projection = React.useMemo(() => targetKey && machineId
        ? captureMachineContributionRegistryProjectionScope({ serverId, machineId }) : null,
    [targetKey, serverId, machineId]);
    const subscribeProjection = React.useCallback((listener: () => void) => projection?.subscribe(listener) ?? (() => {}), [projection]);
    const readProjectionRevision = React.useCallback(() => projection?.readRevision() ?? 0, [projection]);
    const projectionRevision = React.useSyncExternalStore(subscribeProjection, readProjectionRevision, readProjectionRevision);
    const authorityRevision = projection?.readAuthorityRevision() ?? 0;
    React.useEffect(() => {
        if (!targetKey || !accountBinding) return;
        const controller = new AbortController();
        const retirement = accountBinding.onRetire(() => {
            controller.abort();
            setState(null);
        });
        // Same-authority refreshes keep the ready inventory while the new answer is in flight.
        setState(previous => previous?.result.status === 'error' ? null : previous);
        const publish = (result: InventoryState) => {
            if (controller.signal.aborted) return;
            const next = { targetKey, authorityRevision, result };
            setState(previous => previous?.targetKey === targetKey && previous.authorityRevision === authorityRevision
                ? retainDeep(previous, next) : next);
        };
        const ask = (): Promise<InventoryState> => read(controller.signal).then(result => result.ok
            ? { status: 'ready', inventory: result.inventory }
            : { status: 'error', error: result.error, failure: readActionFailureEnvelope(result) ?? undefined }, cause => {
            const failure = { ok: false as const, ...normalizeActionExecutorThrownError(cause, 'review.engines.list') };
            return { status: 'error', error: failure.error, failure };
        });
        void (async () => {
            const first = await ask();
            publish(first);
            if (controller.signal.aborted || first.status !== 'error' || !isLostReviewEnginesRead(first.failure)) return;
            // The reason and its Retry stay while the Home is away. One repeat: a Home that answers but keeps losing
            // this read is the person's to retry.
            const again = await readAgainWhenHomeAnswers(accountBinding.scope, controller.signal, ask).catch(() => null);
            if (again) publish(again);
        })();
        return () => {
            retirement?.dispose();
            controller.abort();
        };
    }, [accountBinding, authorityRevision, machineReachable, projectionRevision, read, revision, targetKey]);
    const result: InventoryState = state && state.targetKey === targetKey && state.authorityRevision === authorityRevision ? state.result
        : { status: enabled && !deferUntilStart ? 'loading' : 'idle' };
    return { ...result, refresh, read };
}
