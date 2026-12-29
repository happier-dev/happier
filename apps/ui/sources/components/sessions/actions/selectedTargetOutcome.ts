import {
    isActionOutcomeUnknownErrorCodeV1,
    type ActionExecuteFailure,
    type SelectedTargetOutcome,
} from '@happier-dev/protocol/actions/actionExecutionResult';

export function selectedTargetActionFailure<TTarget>(
    target: TTarget,
    failure: ActionExecuteFailure,
): SelectedTargetOutcome<TTarget> {
    return {
        target,
        status: isActionOutcomeUnknownErrorCodeV1(failure.errorCode) ? 'unconfirmed' : 'refused',
        code: failure.errorCode,
        reason: failure.error,
        failureCause: failure.failureCause,
    };
}

/** A retry starts a new effect against the same selection, if the current owner still addresses it. */
export function selectRetryTargets<TTarget, TCurrent extends TTarget>(
    outcomes: readonly SelectedTargetOutcome<TTarget>[],
    resolveCurrentTarget: (target: TTarget) => TCurrent | null | undefined,
): TCurrent[] {
    return outcomes.flatMap(outcome => {
        if (outcome.status !== 'refused' && outcome.status !== 'unconfirmed') return [];
        const target = resolveCurrentTarget(outcome.target);
        return target == null ? [] : [target];
    });
}
