import { canCancelExternalSessionOperationV1, isExternalSessionOperationTerminalStatusV1, isRetryableExternalLinkedTakeoverFailureV1, isRetryablePersistedTakeoverAdmissionFailureV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import type {
    ExternalSessionOperationPhaseV1,
    ExternalSessionOperationProgressV1,
    ExternalSessionOperationStatusV1,
} from '@happier-dev/protocol/sessions/external/operationV1';

import type { SetupStepState } from '@/components/ui/setupBlocks/SetupSteps';

export type ExternalSessionOperationObservationContext = 'live' | 'hydrated';
/**
 * What the client actually knows about the machine that owns an operation.
 *
 * `unknown` is not a softer `offline`: a reader without a machine subscription
 * — a public or friend reader, or an owner whose machine list has not hydrated —
 * never observes liveness at all. Collapsing that absence into `offline` made the
 * UI assert a fact about the origin it had never been told. Actions stay closed
 * for everything that is not `online`; only the wording differs.
 */
export type ExternalSessionOperationOriginAvailability = 'online' | 'offline' | 'unknown';

/**
 * The one classification of observed machine liveness into an origin arm, shared
 * by the transcript operation rows and the session sharing surface.
 */
export function resolveExternalSessionOperationOriginAvailability(input: Readonly<{
    machineStatusKnown: boolean;
    machineOnline: boolean;
}>): ExternalSessionOperationOriginAvailability {
    if (!input.machineStatusKnown) return 'unknown';
    return input.machineOnline ? 'online' : 'offline';
}
export type ExternalSessionOperationActionKind =
    | 'resume'
    | 'retry'
    | 'retry_start'
    | 'cancel'
    | 'discard'
    | 'dismiss';

export type ExternalSessionOperationTranslationKey =
    | 'externalSessions.transcriptLoadFailed'
    | 'session.startFailure.cause.agent_resume_session_in_use'
    | 'externalSessions.operationTitleMaterialize'
    | 'externalSessions.operationTitleContinuedInNewSession'
    | 'externalSessions.operationTitleTakeoverLinked'
    | 'externalSessions.operationTitleTakeoverPersisted'
    | 'externalSessions.operationStatusRunning'
    | 'externalSessions.operationStatusCancelling'
    | 'externalSessions.operationStatusCancelled'
    | 'externalSessions.operationStatusCompleted'
    | 'externalSessions.operationStatusDiscarded'
    | 'externalSessions.operationStatusNeedsResume'
    | 'externalSessions.operationStatusOriginUnknown'
    | 'externalSessions.operationStatusNeedsReview'
    | 'externalSessions.operationStatusFailed'
    | 'externalSessions.operationStatusImportIncomplete'
    | 'externalSessions.operationStatusUpdateIncomplete'
    | 'externalSessions.operationStatusOriginOffline'
    | 'externalSessions.operationStatusExternalWriter'
    | 'externalSessions.operationStatusSpawnFailedAfterImport'
    | 'externalSessions.operationStatusSpawnFailedAfterTakeover'
    | 'externalSessions.operationErrorSourceUnavailable'
    | 'externalSessions.operationErrorSourceChanged'
    | 'externalSessions.operationErrorCapacity'
    | 'externalSessions.operationErrorRequiredItems'
    | 'externalSessions.operationErrorImport'
    | 'externalSessions.operationErrorSessionRunning'
    | 'externalSessions.operationErrorPublication'
    | 'externalSessions.operationErrorAdmission'
    | 'externalSessions.operationErrorAdmissionRetryable'
    | 'externalSessions.operationErrorNativeLaunchTimeout'
    | 'externalSessions.operationErrorNativeLaunchDenied'
    | 'externalSessions.operationErrorExternalWriter'
    | 'externalSessions.operationErrorInternal'
    | 'externalSessions.operationPhaseValidating'
    | 'externalSessions.operationPhaseWaitingForAgent'
    | 'externalSessions.operationPhaseReadingSource'
    | 'externalSessions.operationPhaseImporting'
    | 'externalSessions.operationPhaseCatchingUp'
    | 'externalSessions.operationPhasePreparingRuntime'
    | 'externalSessions.operationPhaseStartingRuntime'
    | 'externalSessions.operationPhaseFinalizing'
    | 'externalSessions.operationPhasePublishing'
    | 'externalSessions.operationActionResume'
    | 'externalSessions.operationActionRetryStart'
    | 'externalSessions.operationActionCancel'
    | 'externalSessions.operationActionDiscard'
    | 'externalSessions.operationActionDismiss'
    | 'common.retry';

export type ExternalSessionOperationProgressPresentation = Readonly<{
    titleKey: ExternalSessionOperationTranslationKey;
    summaryKey: ExternalSessionOperationTranslationKey;
    detailKey: ExternalSessionOperationTranslationKey | null;
    effectiveStatus: ExternalSessionOperationStatusV1;
    steps: readonly Readonly<{
        phase: ExternalSessionOperationPhaseV1;
        stepId: ExternalSessionOperationPhaseV1;
        titleKey: ExternalSessionOperationTranslationKey;
        state: SetupStepState;
    }>[];
    actions: readonly Readonly<{
        kind: ExternalSessionOperationActionKind;
        titleKey: ExternalSessionOperationTranslationKey;
        enabled: boolean;
        destructive: boolean;
    }>[];
    importProgress: Readonly<{
        importedItemCount: number;
        totalItemEstimate: number | null;
        ratio: number | null;
    }> | null;
    publishedThroughServerSeq: number | null;
    discardRequiresConfirmation: boolean;
}>;

export function isExternalSessionOperationDismissibleStatus(
    status: ExternalSessionOperationStatusV1,
): boolean {
    return isExternalSessionOperationTerminalStatusV1(status);
}

const PHASE_LABEL_KEYS: Readonly<
    Record<ExternalSessionOperationPhaseV1, ExternalSessionOperationTranslationKey>
> = {
    validating: 'externalSessions.operationPhaseValidating',
    quiescing: 'externalSessions.operationPhaseWaitingForAgent',
    staging: 'externalSessions.operationPhaseReadingSource',
    importing: 'externalSessions.operationPhaseImporting',
    final_catch_up: 'externalSessions.operationPhaseCatchingUp',
    admitting: 'externalSessions.operationPhasePreparingRuntime',
    spawning: 'externalSessions.operationPhaseStartingRuntime',
    finalizing: 'externalSessions.operationPhaseFinalizing',
    publishing: 'externalSessions.operationPhasePublishing',
};

function resolveEffectiveStatus(
    progress: ExternalSessionOperationProgressV1,
    _observationContext: ExternalSessionOperationObservationContext,
): ExternalSessionOperationStatusV1 {
    return progress.status;
}

function isPersistedTakeoverSpawnRecovery(
    progress: ExternalSessionOperationProgressV1,
): boolean {
    return progress.request.plan === 'takeover'
        && progress.request.targetStorageMode === 'persisted'
        && progress.status === 'failed'
        && progress.phase === 'spawning'
        && progress.retryTargetPhase === 'spawning'
        && progress.currentStorageState === 'hosted'
        && progress.fence.kind === 'none'
        && progress.publication === undefined
        && progress.error?.code === 'spawn_failed'
        && progress.error.retryable === true;
}

function isRetryableExternalLinkedAdmissionAcknowledgementReconciliation(
    progress: ExternalSessionOperationProgressV1,
): boolean {
    return progress.request.plan === 'takeover'
        && progress.request.targetStorageMode === 'external-linked'
        && progress.status === 'reconciliation_required'
        && progress.phase === 'admitting'
        && progress.retryTargetPhase === 'admitting'
        && progress.error?.code === 'reconciliation_required'
        && progress.error.retryable === true;
}

function resolveStepState(
    effectiveStatus: ExternalSessionOperationStatusV1,
    index: number,
    currentIndex: number,
): SetupStepState {
    if (effectiveStatus === 'completed') return 'done';
    if (index < currentIndex) return 'done';
    if (index > currentIndex) return 'upcoming';

    switch (effectiveStatus) {
        case 'running':
            return 'running';
        case 'awaiting_user_resume':
        case 'cancel_requested':
        case 'reconciliation_required':
            return 'waiting';
        case 'failed':
            return 'failed';
        case 'cancelled':
        case 'discarded':
            return 'cancelled';
    }
}

function resolveTitleKey(
    progress: ExternalSessionOperationProgressV1,
    continuedInNewSession: boolean,
): ExternalSessionOperationTranslationKey {
    if (progress.request.plan === 'materialize') {
        return continuedInNewSession
            ? 'externalSessions.operationTitleContinuedInNewSession'
            : 'externalSessions.operationTitleMaterialize';
    }
    return progress.request.targetStorageMode === 'persisted'
        ? 'externalSessions.operationTitleTakeoverPersisted'
        : 'externalSessions.operationTitleTakeoverLinked';
}

function resolveSummaryKey(
    progress: ExternalSessionOperationProgressV1,
    effectiveStatus: ExternalSessionOperationStatusV1,
    originAvailability: ExternalSessionOperationOriginAvailability,
): ExternalSessionOperationTranslationKey {
    if (progress.error?.code === 'external_writer_conflict') {
        return 'externalSessions.operationStatusExternalWriter';
    }
    if (progress.status === 'reconciliation_required') {
        return 'externalSessions.operationStatusNeedsReview';
    }
    if (originAvailability === 'online' && (effectiveStatus === 'running' || effectiveStatus === 'cancel_requested')) {
        return resolveExternalSessionOperationStatusSummaryKey(effectiveStatus);
    }
    if (progress.fence.kind === 'initial_server_partial') {
        return 'externalSessions.operationStatusImportIncomplete';
    }
    if (progress.fence.kind === 'incomplete_update') {
        return 'externalSessions.operationStatusUpdateIncomplete';
    }
    if (progress.error?.code === 'spawn_failed') {
        return progress.request.targetStorageMode === 'persisted'
            ? 'externalSessions.operationStatusSpawnFailedAfterImport'
            : 'externalSessions.operationStatusSpawnFailedAfterTakeover';
    }
    if (originAvailability !== 'online' && !isExternalSessionOperationTerminalStatusV1(effectiveStatus)) {
        return originAvailability === 'offline'
            ? 'externalSessions.operationStatusOriginOffline'
            : 'externalSessions.operationStatusOriginUnknown';
    }
    return resolveExternalSessionOperationStatusSummaryKey(effectiveStatus);
}

/** The one status line for an operation status, for surfaces that only see the pushed status. */
export function resolveExternalSessionOperationStatusSummaryKey(
    status: ExternalSessionOperationStatusV1,
): ExternalSessionOperationTranslationKey {
    switch (status) {
        case 'running':
            return 'externalSessions.operationStatusRunning';
        case 'awaiting_user_resume':
            return 'externalSessions.operationStatusNeedsResume';
        case 'cancel_requested':
            return 'externalSessions.operationStatusCancelling';
        case 'cancelled':
            return 'externalSessions.operationStatusCancelled';
        case 'failed':
            return 'externalSessions.operationStatusFailed';
        case 'reconciliation_required':
            return 'externalSessions.operationStatusNeedsReview';
        case 'completed':
            return 'externalSessions.operationStatusCompleted';
        case 'discarded':
            return 'externalSessions.operationStatusDiscarded';
    }
}

function resolveErrorDetailKey(
    progress: ExternalSessionOperationProgressV1,
): ExternalSessionOperationTranslationKey | null {
    const cause = progress.error?.failureCause;
    if (cause?.phase === 'external_session.takeover_launch' && 'nativeErrorCode' in cause) {
        switch (cause.nativeErrorCode) {
            case 'timeout':
                return 'externalSessions.operationErrorNativeLaunchTimeout';
            case 'not_authorized':
                return 'externalSessions.operationErrorNativeLaunchDenied';
        }
    }
    switch (progress.error?.code) {
        case 'spawn_failed':
            return progress.error.runtimeIssueV1?.code === 'agent_resume_session_in_use'
                ? 'session.startFailure.cause.agent_resume_session_in_use' : null;
        case undefined:
        case 'reconciliation_required':
            return null;
        case 'external_writer_conflict':
            return 'externalSessions.operationErrorExternalWriter';
        case 'source_unavailable':
            return 'externalSessions.operationErrorSourceUnavailable';
        case 'source_changed':
            return 'externalSessions.operationErrorSourceChanged';
        case 'read_failed':
            return 'externalSessions.transcriptLoadFailed';
        case 'staging_capacity_exceeded':
            return 'externalSessions.operationErrorCapacity';
        case 'JSONL_RECORD_TOO_LARGE':
        case 'required_items_failed':
            return 'externalSessions.operationErrorRequiredItems';
        case 'historical_import_failed':
            return progress.error.publicationErrorCode === 'session_active'
                ? 'externalSessions.operationErrorSessionRunning'
                : 'externalSessions.operationErrorImport';
        case 'publication_failed':
            return 'externalSessions.operationErrorPublication';
        case 'admission_failed':
            return progress.error.retryable
                ? 'externalSessions.operationErrorAdmissionRetryable'
                : 'externalSessions.operationErrorAdmission';
        case 'internal_error':
            return 'externalSessions.operationErrorInternal';
    }
}

function resolveActions(
    progress: ExternalSessionOperationProgressV1,
    effectiveStatus: ExternalSessionOperationStatusV1,
    originAvailability: ExternalSessionOperationOriginAvailability,
): ExternalSessionOperationProgressPresentation['actions'] {
    const hasInitialPartialFence = progress.fence.kind === 'initial_server_partial';
    if (isExternalSessionOperationDismissibleStatus(effectiveStatus) && !hasInitialPartialFence) {
        return [{
            kind: 'dismiss',
            titleKey: 'externalSessions.operationActionDismiss',
            enabled: true,
            destructive: false,
        }];
    }
    const retryableAdmissionAcknowledgement =
        isRetryableExternalLinkedAdmissionAcknowledgementReconciliation(progress);
    if (progress.status === 'reconciliation_required') {
        return retryableAdmissionAcknowledgement
            ? [{
                kind: 'retry',
                titleKey: 'common.retry',
                enabled: originAvailability === 'online',
                destructive: false,
            }]
            : [];
    }
    if (progress.error?.code === 'external_writer_conflict') {
        return [];
    }

    const enabled = originAvailability === 'online';
    const actions: Array<ExternalSessionOperationProgressPresentation['actions'][number]> = [];
    const hasIncompleteUpdateFence = progress.fence.kind === 'incomplete_update';
    const isPostPublicationPersistedTakeover =
        progress.request.plan === 'takeover'
        && progress.request.targetStorageMode === 'persisted'
        && (
            progress.phase === 'admitting'
            || progress.phase === 'spawning'
            || progress.phase === 'finalizing'
        );
    const isExternalLinkedTakeover =
        progress.request.plan === 'takeover'
        && progress.request.targetStorageMode === 'external-linked';
    const canResume = (
        effectiveStatus === 'awaiting_user_resume'
        && (
            !isExternalLinkedTakeover
            || progress.phase === 'validating'
            || progress.phase === 'quiescing'
            || progress.phase === 'admitting'
            || progress.phase === 'spawning'
        )
    ) || isRetryablePersistedTakeoverAdmissionFailureV1(progress);
    const canRetryStart = isPersistedTakeoverSpawnRecovery(progress);
    const canRetryExternalLinked = isRetryableExternalLinkedTakeoverFailureV1(progress);
    const canCancelExternalLinked = isExternalLinkedTakeover
        && (
            canRetryExternalLinked
            || effectiveStatus === 'cancel_requested'
            || (
                effectiveStatus === 'awaiting_user_resume'
                && (
                    progress.phase === 'validating'
                    || progress.phase === 'quiescing'
                    || progress.phase === 'admitting'
                )
            )
        );

    if (canResume || canRetryStart || canRetryExternalLinked) {
        const retryValidation = progress.request.plan === 'materialize'
            && !hasIncompleteUpdateFence
            && progress.phase === 'validating'
            && progress.retryTargetPhase === 'validating';
        actions.push({
            kind: retryValidation
                ? 'retry'
                : canRetryExternalLinked
                    ? 'retry'
                : canRetryStart
                    ? 'retry_start'
                    : 'resume',
            titleKey: retryValidation
                ? 'common.retry'
                : canRetryExternalLinked
                    ? 'common.retry'
                : canRetryStart
                    ? 'externalSessions.operationActionRetryStart'
                    : 'externalSessions.operationActionResume',
            enabled,
            destructive: false,
        });
    }

    if (
        canCancelExternalSessionOperationV1(progress)
        && !(hasIncompleteUpdateFence && effectiveStatus === 'awaiting_user_resume')
        && !isPostPublicationPersistedTakeover
        && (
            canCancelExternalLinked
            || (
                !isExternalLinkedTakeover
                && (
                    effectiveStatus === 'running'
                    || effectiveStatus === 'awaiting_user_resume'
                    || effectiveStatus === 'cancel_requested'
                )
            )
        )
    ) {
        actions.push({
            kind: 'cancel',
            titleKey: 'externalSessions.operationActionCancel',
            enabled,
            destructive: false,
        });
    }

    if (hasInitialPartialFence) {
        actions.push({
            kind: 'discard',
            titleKey: 'externalSessions.operationActionDiscard',
            enabled,
            destructive: true,
        });
    }

    return actions;
}

export function presentExternalSessionOperationProgress(
    progress: ExternalSessionOperationProgressV1,
    context: Readonly<{
        observationContext: ExternalSessionOperationObservationContext;
        originAvailability: ExternalSessionOperationOriginAvailability;
        /** The finished import was carried on in a new Session (`useExternalSessionImportContinued`). */
        continuedInNewSession?: boolean;
    }>,
): ExternalSessionOperationProgressPresentation {
    const effectiveStatus = resolveEffectiveStatus(progress, context.observationContext);
    const currentIndex = Math.max(0, progress.timeline.indexOf(progress.phase));
    const steps = progress.timeline.map((phase, index) => ({
        phase,
        stepId: phase,
        titleKey: PHASE_LABEL_KEYS[phase],
        state: resolveStepState(effectiveStatus, index, currentIndex),
    }));
    const estimate = progress.checkpoint.totalItemEstimate ?? null;
    const importProgress = progress.timeline.includes('importing')
        ? {
            importedItemCount: progress.checkpoint.importedItemCount,
            totalItemEstimate: estimate,
            // An unknown total animates as activity only while the import works; stopped, it shows the real state.
            ratio: estimate !== null && estimate > 0
                ? Math.min(1, progress.checkpoint.importedItemCount / estimate)
                : effectiveStatus === 'running' || effectiveStatus === 'cancel_requested' ? null : 0,
        }
        : null;

    return {
        titleKey: resolveTitleKey(progress, context.continuedInNewSession === true),
        summaryKey: resolveSummaryKey(progress, effectiveStatus, context.originAvailability),
        detailKey: resolveErrorDetailKey(progress),
        effectiveStatus,
        steps,
        actions: resolveActions(progress, effectiveStatus, context.originAvailability),
        importProgress,
        publishedThroughServerSeq: progress.fence.kind === 'incomplete_update'
            ? progress.fence.publication.publishedThroughServerSeq
            : progress.publication?.publishedThroughServerSeq ?? null,
        discardRequiresConfirmation: progress.fence.kind === 'initial_server_partial',
    };
}
