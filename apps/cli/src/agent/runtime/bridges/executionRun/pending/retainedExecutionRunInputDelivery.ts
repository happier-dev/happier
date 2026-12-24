import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readSessionAttachmentDescriptorsV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readSessionInputCausalPermissionAuthorityV1, readSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveSessionInputPromptProvenanceV1, renderSessionInputContextBlockV1, renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { SessionRunPromptContextV1 } from '@happier-dev/protocol';
import { readAdmittedHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';

import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { beginExecutionRunTurn } from '@/agent/executionRuns/controllers/beginTurn';
import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { AgentSessionInput } from '@happier-dev/plugin-sdk/agents/runtime';
import {
    isSessionProviderInputOutcomeTerminal,
    type SessionProviderInputOutcome,
} from '@happier-dev/agent-session-host/providerInputOutcome';
import { readAdmittedSessionMediaInputForDispatchV1 } from '@/session/services/admitSessionStructuredInputV1';
import { resolveStructuredInputProviderDispatchContext } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import { projectExecutionRunWorkflowInputAcceptance, projectExecutionRunWorkflowTurnStart } from '../executionRunWorkflowObservation';
import type { ExecutionRunState, PrepareBoundedExecutionRunInput } from '../executionRunTypes';
import { dispatchExecutionRunInput } from '../takeExecutionRunInput';
import { appendExecutionRunControllerHostBarrier, raceExecutionRunControllerFailure } from '@/agent/executionRuns/controllers/failureSignal';
import { createExecutionRunDiagnosticError, ExecutionRunTurnCancelledError, projectExecutionRunError } from '../errors';

import type {
    ExecutionRunPendingInputDelivery,
    ExecutionRunRuntimeDeliveryOutcome,
} from './executionRunPendingInputConsumer';

/** The same text projection is used for actual delivery and its prepared reservation. */
export function renderRetainedExecutionRunInputPrompt(
    params: Parameters<typeof renderSessionInputContextPromptV1>[0] & Readonly<{ profileContext?: string }>,
): string {
    const { profileContext, ...context } = params;
    return [profileContext, renderSessionInputContextPromptV1(context)].filter(Boolean).join('\n\n');
}

export function readRetainedExecutionRunInputTextReservation(
    params: Omit<Parameters<typeof renderRetainedExecutionRunInputPrompt>[0], 'transformedUserText'>,
): number {
    // A real scalar keeps the renderer's context-to-user separator present.
    // Remove only that scalar, leaving the exact rendered envelope reservation.
    let scalars = 0;
    for (const _character of renderRetainedExecutionRunInputPrompt({ ...params, transformedUserText: 'a' })) scalars += 1;
    return scalars - 1;
}

export type RetainedExecutionRunInputDelivery = Readonly<{
    delivery: ExecutionRunPendingInputDelivery;
    /**
     * This Run's own admitted-turn witness while its turn is in flight.
     *
     * It is `null` between turns, so a tool call can never borrow authority from
     * a turn that already settled or from the parent Session's concurrent turn.
     */
    readActiveTurnAdmissionWitness: () => AgentInvocationTurnAdmissionWitness | null;
    dispose: () => void;
}>;

export type RetainedExecutionRunInputDeliveryOptions = Readonly<{
    runId: string;
    runs: Map<string, ExecutionRunState>;
    agentId?: string;
    controller: ExecutionRunBackendController;
    onInputTurnUpdated?: () => void;
    onTurnComplete?: (turn: Readonly<{ turnId: string; inputIds?: readonly string[]; rawText: string; finishedAtMs: number }>) => Promise<void>;
    onTurnFailed?: (turn: Readonly<{ turnId: string; inputIds?: readonly string[]; rawText: string; finishedAtMs: number;
        diagnostic: Readonly<{ code: string; message?: string }> }>) => Promise<void>;
    sessionRunContext?: SessionRunPromptContextV1;
    readInitialProfileContext?: () => string;
    /**
     * The incumbent connected-service generation check. It runs immediately before
     * every provider effect; canonical Session admission does not authorize the
     * use of stale credentials.
     */
    authorizeProviderEffect: () => Promise<Readonly<{ ok: boolean; errorCode?: string; error?: string }>>;
    /** Capture the profile's publication basis before this exact input can have a provider effect. */
    beforeProviderInput?: (localId: string) => Promise<void>;
    /** Let a bounded profile settle the incumbent answer and preserve the shape of the next answer. */
    prepareNextBoundedTurn?: PrepareBoundedExecutionRunInput;
    /** Install exact input custody only once this delivery can actually affect the native runtime. */
    beforeNativeInputDispatch?: (localId: string, steer?: Readonly<{ deferredRefusal?: Promise<'not_accepted'> }>) => void;
    structuredInputContext?: Omit<
        Parameters<typeof resolveStructuredInputProviderDispatchContext>[0],
        'structuredInput' | 'sessionMedia' | 'composerAttachments'
    > & Readonly<{
        composerAttachments?: Omit<
            NonNullable<Parameters<typeof resolveStructuredInputProviderDispatchContext>[0]['composerAttachments']>,
            'localId'
        >;
    }>;
}>;

/**
 * Deliver one admitted input into the exact retained Agent Session runtime.
 *
 * The provider action is chosen from the canonical pending vocabulary the server
 * already resolved for this target, combined with this Run's own turn activity —
 * never the parent Session's. A refusal is reported only when it happened before
 * any provider effect; anything else stays outcome-unknown so the durable row
 * remains `delivering` for the incumbent reconciliation owner.
 */
export function createRetainedExecutionRunInputDelivery(
    options: RetainedExecutionRunInputDeliveryOptions,
): RetainedExecutionRunInputDelivery {
    const { controller, runId } = options;
    let activeTurnId: string | null = null;
    /** A bounded implicit steer can decline before effect and get its own turn. */
    const heldInputIds = new Set<string>();
    const beginTurn = (turnId: string) => {
        if (activeTurnId === turnId) return;
        controller.initialInputPending = false;
        activeTurnId = turnId;
        // A bounded command can be admitted before the Agent emits its first event.
        if (options.prepareNextBoundedTurn && controller.turnInFlight) return;
        beginExecutionRunTurn(controller);
    };
    const unsubscribeRuntimeEvents = controller.backend.subscribeRuntimeEvents?.((event) => {
        if (controller.cancelled || controller.delegatedTurn) return;
        if (event.kind === 'input-accepted') {
            if (controller.pendingHostInput && event.inputIds.includes(controller.pendingHostInput)) {
                controller.pendingHostInput = undefined;
            }
            projectExecutionRunWorkflowInputAcceptance(controller, runId, event);
            const previous = controller.currentInputTurn;
            const inputIds = previous?.turnId === event.delivery.turnId
                ? [...new Set([...previous.inputIds, ...event.inputIds])]
                : [...event.inputIds];
            controller.currentInputTurn = {
                turnId: event.delivery.turnId,
                inputIds: [inputIds[0]!, ...inputIds.slice(1)],
                state: 'active',
            };
            beginTurn(event.delivery.turnId);
            options.onInputTurnUpdated?.();
        } else if (event.kind === 'turn-start') {
            projectExecutionRunWorkflowTurnStart(controller, runId, event);
            beginTurn(event.turnId);
            options.onInputTurnUpdated?.();
        } else if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') {
            const acceptedInput = controller.currentInputTurn?.turnId === event.turnId ? controller.currentInputTurn : undefined;
            // Earlier model deltas can still be queued behind input acceptance on this barrier.
            if (event.kind === 'turn-complete' && activeTurnId === event.turnId && options.onTurnComplete) {
                const completed = { turnId: event.turnId, finishedAtMs: event.emittedAtMs,
                    inputIds: acceptedInput?.inputIds };
                const publication = appendExecutionRunControllerHostBarrier(
                    controller, () => options.onTurnComplete!({ ...completed, rawText: controller.buffer }), options.onInputTurnUpdated,
                );
                controller.pendingHostBarrier = publication;
                if (acceptedInput) controller.hostCompletionPublication = { turnId: event.turnId, publication };
            }
            if (event.kind === 'turn-failed' && activeTurnId === event.turnId && options.onTurnFailed) {
                const failed = { turnId: event.turnId, finishedAtMs: event.emittedAtMs,
                    inputIds: controller.currentInputTurn?.turnId === event.turnId ? controller.currentInputTurn.inputIds : undefined,
                    diagnostic: event.diagnostic };
                controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
                    controller, () => options.onTurnFailed!({ ...failed, rawText: controller.buffer }), options.onInputTurnUpdated,
                );
            }
            if (controller.currentInputTurn?.turnId === event.turnId) {
                controller.lastInputTurn = {
                    ...controller.currentInputTurn,
                    state: event.kind === 'turn-complete' ? 'completed' : event.kind === 'turn-failed' ? 'failed' : 'cancelled',
                    ...(event.kind === 'turn-failed' ? { error: projectExecutionRunError(
                        createExecutionRunDiagnosticError(event.diagnostic, event.emittedAtMs, options.agentId), { runId },
                    ) } : {}),
                };
                controller.currentInputTurn = undefined;
            }
            if (activeTurnId === event.turnId) {
                activeTurnId = null;
                controller.turnInFlight = false;
            }
            if (controller.turnCancelReason === 'cancel') {
                controller.turnCancelReason = null;
                controller.turnCancelEpoch = null;
            }
            options.onInputTurnUpdated?.();
        }
    });
    // This delivery instance belongs to one provider occurrence. Explicit
    // pre-effect refusal retains its initial context; unknown custody does not
    // authorize replay, and a new occurrence gets a new delivery instance.
    let contextInitialized = false;
    let contextInputLocalId: string | null = null;

    const readProviderEffectRefusal = async (): Promise<ExecutionRunRuntimeDeliveryOutcome | null> => {
        const authorized = controller.delegatedTurn
            ? { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' }
            : await options.authorizeProviderEffect();
        const delegated = Boolean(controller.delegatedTurn);
        return authorized.ok && !delegated ? null : {
            status: 'rejected_before_effect',
            reason: 'provider_unavailable_before_acceptance',
            diagnostic: {
                code: delegated ? 'execution_run_busy' : authorized.errorCode ?? 'execution_run_provider_effect_unauthorized',
                message: authorized.error ?? `Execution run '${runId}' may not produce a provider effect.`,
                severity: 'error',
            },
            retryable: true,
        };
    };

    const deliver = async (
        input: ExecutionRunAdmittedPendingInputV1,
    ): Promise<ExecutionRunRuntimeDeliveryOutcome> => {
        const localId = typeof input.localId === 'string' ? input.localId.trim() : '';
        const runtimeId = controller.runtimeId;
        if (!runtimeId) {
            return {
                status: 'rejected_before_effect',
                reason: 'provider_unavailable_before_acceptance',
                diagnostic: {
                    code: 'execution_run_not_provisioned',
                    message: `Execution run '${runId}' has no provisioned runtime.`,
                    severity: 'error',
                },
                retryable: true,
            };
        }

        const providerAction = input.pendingProviderAction;
        const wantsSteer = providerAction === 'steer';
        if (wantsSteer && typeof controller.backend.steerInput !== 'function') {
            // Declared steer support is the authority; a missing method is never
            // silently downgraded to cancel-and-send.
            return {
                status: 'rejected_before_effect',
                reason: 'steering_unavailable',
                diagnostic: {
                    code: 'execution_run_steer_unsupported',
                    message: `Execution run '${runId}' does not support steering.`,
                    severity: 'error',
                },
                retryable: false,
            };
        }

        const admittedStructuredInput = readAdmittedHappierStructuredInputV1FromMeta(input.meta);
        const structuredInput = admittedStructuredInput.status === 'admitted'
            ? admittedStructuredInput.structuredInput
            : readHappierStructuredInputV1FromMeta(input.meta);
        const media = structuredInput
            ? readAdmittedSessionMediaInputForDispatchV1({ meta: input.meta, structuredInput })
            : { status: 'absent' as const };
        if (admittedStructuredInput.status === 'invalid' || media.status === 'invalid') {
            return {
                status: 'rejected_before_effect',
                reason: 'provider_rejected_before_acceptance',
                diagnostic: { code: 'session_structured_input_invalid', severity: 'error' },
                retryable: false,
            };
        }
        let resolved: Awaited<ReturnType<typeof resolveStructuredInputProviderDispatchContext>>;
        try {
            const {
                composerAttachments,
                ...structuredInputContext
            } = options.structuredInputContext ?? {};
            resolved = await resolveStructuredInputProviderDispatchContext({
                ...structuredInputContext,
                ...(composerAttachments
                    ? {
                        composerAttachments: {
                            ...composerAttachments,
                            localId,
                        },
                    }
                    : {}),
                structuredInput,
                attachments: readSessionAttachmentDescriptorsV1(input.meta),
                ...(media.status === 'admitted' ? { sessionMedia: media.media } : {}),
            });
        } catch {
            return {
                status: 'rejected_before_effect',
                reason: 'provider_unavailable_before_acceptance',
                diagnostic: { code: 'session_structured_input_resolution_unavailable', severity: 'error' },
                retryable: true,
            };
        }
        try {
            if (options.beforeProviderInput) await options.beforeProviderInput(localId);
        } catch {
            return {
                status: 'rejected_before_effect',
                reason: 'provider_unavailable_before_acceptance',
                diagnostic: { code: 'execution_run_input_preparation_unavailable', severity: 'error' },
                retryable: true,
            };
        }

        // Preparation can await disk. Do not send through a cancelled or
        // replaced occurrence, then ask the provider authority once at effect.
        const readOccurrenceRefusal = (): ExecutionRunRuntimeDeliveryOutcome | null =>
            controller.cancelled || controller.runtimeId !== runtimeId ? {
                status: 'rejected_before_effect',
                reason: 'provider_unavailable_before_acceptance',
                diagnostic: { code: 'execution_run_not_provisioned', severity: 'error' },
                retryable: true,
            } : null;
        const occurrenceRefusal = readOccurrenceRefusal();
        if (occurrenceRefusal) return occurrenceRefusal;
        const refusal = await readProviderEffectRefusal();
        if (refusal) return refusal;

        const causalPermissionAuthority = readSessionInputCausalPermissionAuthorityV1(input.meta, 'stored');
        const provenance = resolveSessionInputPromptProvenanceV1(input.meta);
        const authority = readSessionInputAuthority(input.meta, 'stored');
        const returnedAnswer = authority?.v === 1 ? authority.returnedAnswer : undefined;
        const sessionRunContext = !contextInitialized ? options.sessionRunContext : undefined;
        const profileContext = !contextInitialized ? options.readInitialProfileContext?.() : undefined;
        const runtimeInput = {
            text: renderRetainedExecutionRunInputPrompt({
                inputProvenance: provenance,
                returnedAnswer,
                provenanceBlock: renderSessionInputContextBlockV1({ provenance, returnedAnswer }),
                ...resolved.promptContext,
                ...(sessionRunContext ? { sessionRunContext } : {}),
                ...(profileContext ? { profileContext } : {}),
                transformedUserText: input.content.text,
            }),
            ...(resolved.structuredInput
                ? { structuredInput: normalizeStrictJsonValue(resolved.structuredInput) }
                : {}),
        };
        if (providerAction === 'interrupt_and_send') {
            try {
                await controller.backend.cancel(runtimeId);
                // The native acknowledgement precedes the incumbent turn's terminal event.
                try {
                    await controller.backend.waitForTurnCompletion?.();
                } catch (error) {
                    if (!(error instanceof ExecutionRunTurnCancelledError) || !options.prepareNextBoundedTurn) throw error;
                }
                await controller.pendingHostBarrier;
            } catch (cause) {
                const error = projectExecutionRunError(cause, { runId });
                return {
                    status: 'rejected_before_effect',
                    reason: 'provider_rejected_before_acceptance',
                    diagnostic: {
                        code: error.code,
                        message: error.message,
                        severity: 'error',
                        ...(error.failureCause ? { details: { failureCause: error.failureCause } } : {}),
                    },
                    retryable: false,
                };
            }
            const interruptedOccurrenceRefusal = readOccurrenceRefusal();
            if (interruptedOccurrenceRefusal) return interruptedOccurrenceRefusal;
        }
        try {
            const meta = {
                localId,
                ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
                ...(input.actionRequestAttributionV1 ? { actionRequestAttributionV1: input.actionRequestAttributionV1 } : {}),
            };
            if (sessionRunContext || profileContext) {
                contextInitialized = true;
                contextInputLocalId = localId;
            }
            const dispatch = (
                runtimeInput: AgentSessionInput,
                steer?: Readonly<{ deferredRefusal?: Promise<'not_accepted'> }>,
            ) => {
                options.beforeNativeInputDispatch?.(localId, steer);
                return dispatchExecutionRunInput({
                    runs: options.runs, runId, backend: controller.backend, runtimeId,
                    operation: steer ? 'steerInput' : 'deliverInput', input: runtimeInput, context: meta,
                });
            };
            let outcome: ExecutionRunRuntimeDeliveryOutcome | undefined;
            if (wantsSteer) {
                if (!options.prepareNextBoundedTurn || input.pendingRequestedAction?.kind === 'steer_now') {
                    outcome = await dispatch(runtimeInput, {});
                } else {
                    // This attempt can end without settling the Pending row. Release the incumbent
                    // turn's transcript fence on definite refusal before waiting for its terminal event.
                    let refuseAttempt!: (outcome: 'not_accepted') => void;
                    const attemptRefusal = new Promise<'not_accepted'>((resolve) => { refuseAttempt = resolve; });
                    heldInputIds.add(localId);
                    try {
                        outcome = await dispatch(runtimeInput, { deferredRefusal: attemptRefusal });
                    } finally {
                        heldInputIds.delete(localId);
                    }
                    if (outcome.status === 'unsupported' || outcome.status === 'rejected' || outcome.status === 'unavailable') {
                        refuseAttempt('not_accepted');
                        const refusal = {
                            status: 'rejected_before_effect', reason: 'provider_rejected_before_acceptance',
                            diagnostic: outcome.diagnostic, retryable: false,
                        } as const;
                        try {
                            const incumbent = async (): Promise<void> => {
                                await controller.backend.waitForTurnCompletion?.();
                                await controller.pendingHostBarrier;
                            };
                            await raceExecutionRunControllerFailure(controller, Promise.race([incumbent(), controller.terminalPromise]));
                        } catch {
                            // The incumbent failed after it had already refused this message.
                            return refusal;
                        }
                        if (readOccurrenceRefusal()) return refusal;
                        const delayedEffectRefusal = await readProviderEffectRefusal();
                        if (delayedEffectRefusal) return delayedEffectRefusal;
                        outcome = undefined;
                    }
                }
            }
            if (!outcome) {
                const prepared = options.prepareNextBoundedTurn
                    ? await options.prepareNextBoundedTurn(runtimeInput, providerAction === 'interrupt_and_send') : runtimeInput;
                const preparedOccurrenceRefusal = readOccurrenceRefusal();
                if (preparedOccurrenceRefusal) return preparedOccurrenceRefusal;
                const turnEpoch = controller.turnEpoch;
                outcome = await dispatch(prepared);
                if (options.prepareNextBoundedTurn && outcome.status === 'admitted' && controller.turnEpoch === turnEpoch && !readOccurrenceRefusal()) {
                    // This is a working turn, even before the separate durable acceptance event anchors its output.
                    beginExecutionRunTurn(controller);
                    options.onInputTurnUpdated?.();
                }
            }
            if (contextInputLocalId === localId && (
                outcome.status === 'rejected' || outcome.status === 'unavailable' || outcome.status === 'unsupported'
            )) {
                contextInitialized = false;
                contextInputLocalId = null;
            }
            return outcome;
        } catch (error) {
            // The provider may already have consumed the input, so this is never a
            // refusal. The row stays `delivering` until the canonical owner classifies it.
            return {
                status: 'outcome_unknown',
                issue: error instanceof Error ? error.message : String(error),
            };
        }
    };

    return Object.freeze({
        delivery: Object.freeze({
            deliver,
            subscribeProviderInputOutcomes: (handler: (outcome: SessionProviderInputOutcome) => void) => controller.backend.subscribeProviderInputOutcomes?.((outcome) => {
                if (outcome.kind === 'rejected_before_effect' && heldInputIds.has(outcome.localId)) return;
                if (
                    outcome.localId === contextInputLocalId
                    && isSessionProviderInputOutcomeTerminal(outcome)
                ) {
                    if (outcome.kind === 'rejected_before_effect') contextInitialized = false;
                    contextInputLocalId = null;
                }
                handler(outcome);
            }) ?? (() => {}),
        }),
        readActiveTurnAdmissionWitness: () => controller.backend.readActiveTurnAdmissionWitness?.() ?? null,
        dispose: () => unsubscribeRuntimeEvents?.(),
    });
}
