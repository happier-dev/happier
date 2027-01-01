import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readSessionAttachmentDescriptorsV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { isConditionalPendingSteerClaim, TEAM_ACCESS_REMOVED } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
    readSessionInputCausalPermissionAuthorityV1, readSessionInputAuthority, type SessionInputAdmissionReceiptV1,
    type SessionInputReturnedAnswerV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readSessionInputForgeEvidenceV1, resolveSessionInputPromptProvenanceV1, renderSessionInputContextBlockV1, renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { ExecutionRunError, ExecutionRunResultContractV1, SessionRunPromptContextV1 } from '@happier-dev/protocol';
import { readAdmittedHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';

import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { beginExecutionRunTurn } from '@/agent/executionRuns/controllers/beginTurn';
import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import { isVerifiedRunPersonInput } from '@/session/services/transcript/typedSender';
import { nameTurnStoppedByPerson } from '@/agent/runtime/session/turn/nameTurnStoppedByPerson';
import { readStopAndSendRefusal } from '@/agent/runtime/session/transcripts/runtimeFailureTranscript';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { AgentSessionInput } from '@happier-dev/plugin-sdk/agents/runtime';
import {
    isSessionProviderInputOutcomeTerminal,
    type SessionProviderInputOutcome,
} from '@happier-dev/agent-session-host/providerInputOutcome';
import { readRuntimeTurnFailureAlreadySurfacedEvent } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { readAdmittedSessionMediaInputForDispatchV1 } from '@/session/services/admitSessionStructuredInputV1';
import { resolveStructuredInputProviderDispatchContext } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import {
    isStructuredInputPreparationPending,
    readStructuredInputPreparationFailure,
} from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { projectExecutionRunWorkflowInputAcceptance, projectExecutionRunWorkflowTurnStart } from '../executionRunWorkflowObservation';
import type { ExecutionRunState, PrepareBoundedExecutionRunInput } from '../executionRunTypes';
import type { ExecutionRunHostRuntimeEvent } from '../executionRunHostRuntime';
import { bindToTranscriptSecretScope } from '@/api/session/client/transport/transcriptSecretRedaction';
import { logger } from '@/ui/logger';
import type { createDirectCredentialWithdrawalError } from '@/session/services/sessionTeamCredentialLaunchError';
import { createAssistantTurnOutput } from '../messages/assistantTurnOutput';
import { dispatchExecutionRunInput, withWorkSource } from '../takeExecutionRunInput';
import { readRunCancellationCause } from '../cancelCurrentExecutionRunTurn';
import { deriveExecutionRunWorkerUpdateLocalId } from '../executionRunWorkerUpdate';
import { readRetainedExecutionRunStarter } from '../retainedState';
import { deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import {
    appendExecutionRunControllerHostBarrier, raceExecutionRunControllerFailure, throwIfExecutionRunControllerFailed,
} from '@/agent/executionRuns/controllers/failureSignal';
import { readExecutionRunTurnResult, readUnfinishedExecutionRunTurnResult } from '../turnResult';
import { createExecutionRunDiagnosticError, EXECUTION_RUN_ACCOUNTS_CHANGED, ExecutionRunTurnCancelledError, projectExecutionRunError, readExecutionRunRefusedTool } from '../errors';

import type {
    ExecutionRunPendingInputDelivery,
    ExecutionRunRuntimeDeliveryOutcome,
} from './executionRunPendingInputConsumer';

const inputPreparationUnavailable = {
    status: 'rejected_before_effect',
    reason: 'provider_unavailable_before_acceptance',
    diagnostic: { code: 'execution_run_input_preparation_unavailable', severity: 'error' },
    retryable: true,
} as const satisfies ExecutionRunRuntimeDeliveryOutcome;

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
    readWorkflowReturn?: (input: ExecutionRunAdmittedPendingInputV1) => SessionInputReturnedAnswerV1 | undefined;
    agentId?: string;
    controller: ExecutionRunBackendController;
    reopenedForInput?: string;
    onInputTurnUpdated?: () => void;
    onTurnComplete?: (turn: Readonly<{ turnId: string; inputIds?: readonly string[]; rawText: string; finishedAtMs: number;
        resultContract?: ExecutionRunBackendController['turnResultContract'] }>) => Promise<void>;
    onTurnFailed?: (turn: Readonly<{ turnId: string; inputIds?: readonly string[]; rawText: string; finishedAtMs: number;
        failure: Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-failed' }> }>) => Promise<void>;
    onTurnCancelled?: (event: Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-cancelled' }>,
        turn: Readonly<{ inputIds?: readonly string[]; rawText: string }>) => Promise<void>;
    sessionRunContext?: SessionRunPromptContextV1;
    readInitialProfileContext?: () => string;
    /** The input the Run starts with: the task as the Agent reads it, and the form only this input's turn answers in. */
    firstInput?: Readonly<{ localId: string; render: (text: string) => string; resultContract?: ExecutionRunResultContractV1 }>;
    /**
     * The incumbent connected-service generation check. It runs immediately before
     * every provider effect; canonical Session admission does not authorize the
     * use of stale credentials.
     */
    authorizeProviderEffect: () => Promise<Readonly<{ ok: boolean; errorCode?: string; error?: string }>>;
    /** The refusal of a message's own turn once the sharing of the Run's model was withdrawn. */
    readAccessWithdrawal?: () => Promise<ReturnType<typeof createDirectCredentialWithdrawalError> | null>;
    /** Capture the profile's publication basis before this exact input can have a provider effect. */
    beforeProviderInput?: (localId: string) => Promise<void>;
    /** Let a bounded profile settle the incumbent answer and preserve the shape of the next answer. */
    prepareNextBoundedTurn?: PrepareBoundedExecutionRunInput;
    /** Install exact input custody only once this delivery can actually affect the native runtime. */
    beforeNativeInputDispatch?: (localId: string, steer: boolean, afterAcceptance?: () => void) => void;
    preparePersonInputReports?: (localId: string, receipt: SessionInputAdmissionReceiptV1 | null | undefined) => Promise<
      Readonly<{ text: string; acknowledgeAccepted: () => void }> | undefined>;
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

/** Rejoin a returned answer to the exact terminal occurrence the local host produced. */
export function findExecutionRunReturnSource(
    runs: ReadonlyMap<string, ExecutionRunState>,
    runId: string,
    localId: string,
    receipt: SessionInputAdmissionReceiptV1 | null | undefined,
    returnedAnswer?: SessionInputReturnedAnswerV1,
) {
    const source = receipt?.issuer === 'authenticatedMachine' ? receipt.startedWorkReturn : undefined;
    if (source?.kind !== 'execution_run' || source.localId !== localId || runs.get(runId)?.sessionId !== source.sessionId) return undefined;
    const run = runs.get(source.runId);
    const meantFor = returnedAnswer?.meantFor;
    const starterRunId = meantFor?.kind === 'execution_run' && meantFor.sessionId === source.sessionId ? meantFor.runId : runId;
    return run?.parentRunId === starterRunId && run.sessionId === source.sessionId && run.terminalOccurrenceId
        && deriveExecutionRunWorkerUpdateLocalId(run.terminalOccurrenceId) === source.localId ? run : undefined;
}

export async function findStartedSessionReturnSource(
    runId: string,
    localId: string,
    receipt: SessionInputAdmissionReceiptV1 | null | undefined,
    returnedAnswer?: SessionInputReturnedAnswerV1,
) {
    const source = receipt?.issuer === 'authenticatedMachine' ? receipt.startedWorkReturn : undefined;
    if (source?.kind !== 'session' || source.localId !== localId
        || deriveStartedSessionTurnReturnLocalIdV1(source) !== localId) return undefined;
    const meantFor = returnedAnswer?.meantFor;
    const starterRunId = meantFor?.kind === 'execution_run' && meantFor.sessionId === source.sessionId ? meantFor.runId : runId;
    const record = await readRetainedExecutionRunRecord(starterRunId);
    if (record?.state.sessionId !== source.sessionId) return undefined;
    return record.startedSessions?.find(child => child.sessionId === source.sourceSessionId
        && child.sourceTurn?.id === source.sourceTurn.id && child.sourceTurn.status === source.sourceTurn.status);
}

/**
 * The work the host itself goes on with: this Run's, or that of the child Run whose report it hands over. The host
 * made the report's id, so the outside source and its limit also hold for a report that came without Home's receipt.
 */
function readContinuedWork({ controller, runId, runs }: RetainedExecutionRunInputDeliveryOptions, localId: string) {
    const reporting = [...runs.values()].find(run => run.parentRunId === runId && run.terminalOccurrenceId
        && deriveExecutionRunWorkerUpdateLocalId(run.terminalOccurrenceId) === localId);
    if (reporting) return reporting;
    if (localId === controller.pendingHostInput || localId === controller.initialHostInput) return runs.get(runId);
    return undefined;
}

/** Observe the turn lifecycle independently of the transport that delivers input. */
export function observeRetainedExecutionRunTurns(options: Pick<RetainedExecutionRunInputDeliveryOptions,
    'controller' | 'runId' | 'agentId' | 'onInputTurnUpdated' | 'onTurnComplete' | 'onTurnFailed' | 'onTurnCancelled'
    | 'prepareNextBoundedTurn'> & Readonly<{
    autonomousOnly?: true;
    takeResultContract?: () => ExecutionRunResultContractV1 | undefined;
    readPersonInterruptedTurnId?: () => string | null;
}>) {
    const { controller, runId } = options;
    let activeTurnId: string | null = null;
    let endedEpoch = 0;
    const beginTurn = (turnId: string, autonomous = false) => {
        if (activeTurnId === turnId) return;
        controller.initialInputPending = false;
        activeTurnId = turnId;
        if (autonomous) controller.currentInputTurn = { turnId, inputIds: [], state: 'active' };
        // A direct prompt can reserve its turn before the Agent emits its first event.
        const directEpoch = controller.directTurnAdmission?.epoch ?? controller.directTurnCompletion?.epoch;
        if (controller.turnInFlight && (options.prepareNextBoundedTurn || (!autonomous && directEpoch === controller.turnEpoch))) return;
        beginExecutionRunTurn(controller, options.takeResultContract?.());
    };
    /** Reads the finished turn's answer in the form that was asked for; until then the turn counts as working. */
    const settleTurnResult = (event: Extract<ExecutionRunHostRuntimeEvent, { kind: 'turn-complete' }>, rawText: string,
        resultContract: ExecutionRunBackendController['turnResultContract']) => {
        if (controller.lastInputTurn?.turnId !== event.turnId || !controller.lastInputTurn.awaitsResult) return;
        const { awaitsResult: _awaitsResult, ...turn } = controller.lastInputTurn;
        const answered = readExecutionRunTurnResult(rawText.trim(), resultContract);
        const notice = event.lengthStop && projectExecutionRunError(
            createExecutionRunDiagnosticError(event.lengthStop, event.emittedAtMs, options.agentId), { runId },
        );
        controller.lastInputTurn = { ...turn, ...(notice ? { error: notice } : {}),
            ...(answered.error ? { state: 'failed' as const } : {}), ...answered };
    };
    const settleDetachedReport = (event: ExecutionRunHostRuntimeEvent): void => {
        if (event.kind === 'turn-start' && event.startedBy === 'provider') {
            const publication = Promise.withResolvers<void>();
            controller.detachedReport = {
                turn: { turnId: event.turnId, inputIds: [], state: 'active' },
                output: createAssistantTurnOutput(),
                publication: publication.promise,
                published: publication.resolve,
            };
            options.onInputTurnUpdated?.();
            return;
        }
        if (event.kind !== 'turn-complete' && event.kind !== 'turn-failed' && event.kind !== 'turn-cancelled') return;
        const report = controller.detachedReport;
        if (report?.turn.turnId !== event.turnId) {
            endedEpoch = controller.turnEpoch;
            return;
        }
        // A dispatched input can still be waiting for the Agent to take it.
        const completion = controller.directTurnCompletion;
        const storing = completion && completion.epoch <= endedEpoch ? completion.settled : undefined;
        controller.detachedReport = undefined;
        const rawText = report.output.read();
        const turn = { turnId: event.turnId, inputIds: report.turn.inputIds, rawText, finishedAtMs: event.emittedAtMs };
        // A report may finish while another input is in flight. Its result has its own identity.
        controller.lastInputTurn = event.kind === 'turn-complete'
            ? { ...report.turn, state: 'completed', ...readExecutionRunTurnResult(rawText.trim(), undefined),
                ...(event.lengthStop ? { error: projectExecutionRunError(
                    createExecutionRunDiagnosticError(event.lengthStop, event.emittedAtMs, options.agentId), { runId },
                ) } : {}) }
            : event.kind === 'turn-cancelled'
                ? { ...report.turn, state: 'cancelled',
                    ...(controller.personStopTurnId === event.turnId ? { stoppedByPerson: true as const } : {}),
                    ...readUnfinishedExecutionRunTurnResult(rawText) }
                : { ...report.turn, state: 'failed', ...readUnfinishedExecutionRunTurnResult(rawText),
                    error: projectExecutionRunError(createExecutionRunDiagnosticError(event.diagnostic, event.emittedAtMs, options.agentId), { runId }) };
        const stoppedByPerson = controller.turnCancelReason === 'cancel' && controller.turnCancelEpoch === controller.turnEpoch;
        if (stoppedByPerson) {
            controller.turnCancelReason = null;
            controller.turnCancelEpoch = null;
        }
        const publish = async () => {
            await storing;
            if ('reportCleanup' in event) await event.reportCleanup;
            if (event.kind === 'turn-complete') await options.onTurnComplete?.(turn);
            else if (event.kind === 'turn-failed') await options.onTurnFailed?.({ ...turn, failure: event });
            else await options.onTurnCancelled?.(nameTurnStoppedByPerson(event, stoppedByPerson), turn);
        };
        // This is the report's publication, independent of the pending person's input.
        void publish().catch(() => {
            logger.warnLocalFile('[EXECUTION RUN] Could not publish autonomous report', { runId, turnId: turn.turnId });
        }).finally(() => {
            report.published();
            options.onInputTurnUpdated?.();
        });
        options.onInputTurnUpdated?.();
    };
    const reportInSecretScope = options.autonomousOnly ? bindToTranscriptSecretScope(settleDetachedReport) : undefined;
    const unsubscribeRuntimeEvents = controller.backend.subscribeRuntimeEvents?.((event) => {
        if (controller.cancelled || controller.delegatedTurn) return;
        if (reportInSecretScope) {
            reportInSecretScope(event);
            return;
        }
        if (event.kind === 'input-accepted') {
            if (controller.pendingHostInput && event.inputIds.includes(controller.pendingHostInput)) {
                controller.pendingHostInput = undefined;
            }
            projectExecutionRunWorkflowInputAcceptance(controller, runId, event);
            const previous = controller.currentInputTurn;
            const accepted = 'hostPromptInputId' in event
                ? event.inputIds.filter(inputId => inputId !== event.hostPromptInputId)
                : event.inputIds;
            const inputIds = previous?.turnId === event.delivery.turnId
                ? [...new Set([...previous.inputIds, ...accepted])]
                : [...accepted];
            if (inputIds.length > 0) {
                controller.currentInputTurn = {
                    turnId: event.delivery.turnId,
                    inputIds: [inputIds[0]!, ...inputIds.slice(1)],
                    state: 'active',
                };
            }
            beginTurn(event.delivery.turnId);
            options.onInputTurnUpdated?.();
        } else if (event.kind === 'turn-start') {
            projectExecutionRunWorkflowTurnStart(controller, runId, event);
            beginTurn(event.turnId, event.startedBy === 'provider');
            options.onInputTurnUpdated?.();
        } else if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') {
            const acceptedInput = controller.currentInputTurn?.turnId === event.turnId ? controller.currentInputTurn
                : controller.lastInputTurn?.turnId === event.turnId ? controller.lastInputTurn : undefined;
            if (event.kind === 'turn-failed' && activeTurnId === event.turnId && options.onTurnFailed) {
                const failed = { turnId: event.turnId, finishedAtMs: event.emittedAtMs,
                    inputIds: controller.currentInputTurn?.turnId === event.turnId ? controller.currentInputTurn.inputIds : undefined,
                    failure: event };
                controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
                    controller, () => options.onTurnFailed!({ ...failed, rawText: controller.buffer }), options.onInputTurnUpdated,
                );
            }
            if (event.kind === 'turn-cancelled' && activeTurnId === event.turnId && options.onTurnCancelled) {
                const interruptedTurnId = options.readPersonInterruptedTurnId?.();
                const personStopTurnId = interruptedTurnId != null && interruptedTurnId === event.turnId
                    ? interruptedTurnId : controller.personStopTurnId;
                const cancelled = { ...event, cause: readRunCancellationCause(event, personStopTurnId) };
                controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
                    controller, () => options.onTurnCancelled!(cancelled, {
                        inputIds: acceptedInput?.inputIds, rawText: controller.buffer,
                    }), options.onInputTurnUpdated,
                );
            }
            if (controller.currentInputTurn?.turnId === event.turnId) {
                controller.lastInputTurn = {
                    ...controller.currentInputTurn,
                    state: event.kind === 'turn-complete' ? 'completed' : event.kind === 'turn-failed' ? 'failed' : 'cancelled',
                    ...(event.kind === 'turn-cancelled' && controller.personStopTurnId === event.turnId
                        ? { stoppedByPerson: true as const } : {}),
                    ...(event.kind === 'turn-complete' && activeTurnId === event.turnId && options.onTurnComplete
                        ? { awaitsResult: true as const } : {}),
                    ...(event.kind === 'turn-failed' ? { error: projectExecutionRunError(
                        createExecutionRunDiagnosticError(event.diagnostic, event.emittedAtMs, options.agentId), { runId },
                    ) } : {}),
                };
                controller.currentInputTurn = undefined;
                if (event.kind !== 'turn-complete') {
                    controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(controller, async () => {
                        if (controller.lastInputTurn?.turnId === event.turnId) {
                            controller.lastInputTurn = { ...controller.lastInputTurn, ...readUnfinishedExecutionRunTurnResult(controller.buffer) };
                        }
                    }, options.onInputTurnUpdated);
                }
            }
            // Record the ended input first. Without earlier queued deltas the barrier starts inline.
            if (event.kind === 'turn-complete' && activeTurnId === event.turnId && options.onTurnComplete) {
                const completed = { turnId: event.turnId, finishedAtMs: event.emittedAtMs,
                    inputIds: acceptedInput?.inputIds, resultContract: controller.turnResultContract };
                const publication = appendExecutionRunControllerHostBarrier(
                    controller, async () => {
                        const rawText = controller.buffer;
                        settleTurnResult(event, rawText, completed.resultContract);
                        await options.onTurnComplete!({ ...completed, rawText });
                    }, options.onInputTurnUpdated,
                );
                controller.pendingHostBarrier = publication;
                if (acceptedInput) controller.hostCompletionPublication = { turnId: event.turnId, publication };
            }
            if (activeTurnId === event.turnId) {
                activeTurnId = null;
                controller.turnInFlight = false;
                const bounded = controller.boundedInput;
                if (event.kind === 'turn-complete' && acceptedInput && bounded) {
                    // The accepted input's output can still be queued behind its user anchor.
                    controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
                        controller, async () => bounded.keepFinishedAnswer(), options.onInputTurnUpdated,
                    );
                }
            }
            options.onInputTurnUpdated?.();
        }
    });
    return { readActiveTurnId: () => activeTurnId, dispose: () => unsubscribeRuntimeEvents?.() };
}

/** Provider usage and resume identity are written before the result is available to the next turn. */
export async function waitForPublishedExecutionRunTurn(
    controller: ExecutionRunBackendController,
    runClass: 'bounded' | 'long_lived' = 'long_lived',
): Promise<ExecutionRunError | void> {
    const epoch = controller.turnEpoch;
    const takePersonStop = () => {
        if (controller.turnCancelEpoch !== epoch || controller.turnCancelReason !== 'cancel') return false;
        controller.turnCancelReason = null;
        controller.turnCancelEpoch = null;
        return true;
    };
    let notice: ExecutionRunError | void;
    try {
        notice = controller.backend.waitForTurnCompletion
            ? await raceExecutionRunControllerFailure(controller, controller.backend.waitForTurnCompletion())
            : undefined;
    } catch (error) {
        const stopped = takePersonStop();
        await controller.pendingHostBarrier?.catch(() => {});
        if (!(error instanceof ExecutionRunTurnCancelledError) || error.outcome !== undefined) throw error;
        // ACP reports a diagnostic for an unexplained interruption.
        const outcome = stopped ? 'stopped_by_person'
            : error.cause === undefined && (runClass === 'long_lived' || controller.backend.toolNormalizationSource?.protocol === 'acp')
                ? 'cancelled_by_agent' : 'failed';
        throw new ExecutionRunTurnCancelledError(error.cause instanceof Error ? error.cause : undefined, outcome);
    }
    takePersonStop();
    await controller.pendingHostBarrier;
    throwIfExecutionRunControllerFailed(controller);
    return notice;
}

/** A refused Stop prevents delivery. Once accepted, only that turn's result may be ignored. */
export async function stopExecutionRunTurnForReplacement(
    controller: ExecutionRunBackendController, runtimeId: string, turnId: string | null | undefined,
    completion?: Promise<unknown>,
    exactReport = false,
): Promise<void> {
    const cancelActiveTurn = controller.backend.cancelActiveTurn;
    if (exactReport && cancelActiveTurn && turnId) {
        await cancelActiveTurn(runtimeId, turnId);
    } else await controller.backend.cancel(runtimeId);
    try {
        await (completion ?? waitForPublishedExecutionRunTurn(controller));
    } catch (error) {
        throwIfExecutionRunControllerFailed(controller);
        const failed = readRuntimeTurnFailureAlreadySurfacedEvent(error);
        const incumbent = controller.currentInputTurn;
        if (failed && failed.turnId === turnId) {
            if (incumbent?.turnId === failed.turnId) {
                controller.lastInputTurn = { ...incumbent, state: 'failed', error: projectExecutionRunError(error, { runId: failed.sessionId }) };
                controller.currentInputTurn = undefined;
            }
        } else if (!readExecutionRunRefusedTool(error) && !(error instanceof ExecutionRunTurnCancelledError)) throw error;
    }
}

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
    /** Asked for with the input handed to the Agent last, until its turn starts. */
    let nextResultContract: ExecutionRunResultContractV1 | undefined;
    /** The exact turn being interrupted for an admitted person input. */
    let personInterruptedTurnId: string | null = null;
    /** Messages whose refused steer lets them wait instead of settling them. */
    const heldInputIds = new Set<string>();
    const turnObservation = observeRetainedExecutionRunTurns({
        ...options,
        takeResultContract: () => {
            const contract = nextResultContract;
            nextResultContract = undefined;
            return contract;
        },
        readPersonInterruptedTurnId: () => personInterruptedTurnId,
    });
    // This delivery instance belongs to one provider occurrence. Explicit
    // pre-effect refusal retains its initial context; unknown custody does not
    // authorize replay, and a new occurrence gets a new delivery instance.
    let contextInitialized = false;
    let contextInputLocalId: string | null = null;

    const readProviderEffectRefusal = async (): Promise<Extract<ExecutionRunRuntimeDeliveryOutcome, { status: 'rejected_before_effect' }> | null> => {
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
        /** Added to the working turn if possible; the Home lets it wait for a turn of its own when the Agent refuses it. */
        const waitsWhenRefused = isConditionalPendingSteerClaim({ requestedAction: input.pendingRequestedAction, providerAction });
        const waitForOwnTurn = (diagnostic: PluginDiagnosticData): ExecutionRunRuntimeDeliveryOutcome => ({
            status: 'rejected_before_effect', reason: 'conditional_steer_unavailable', diagnostic, retryable: true,
        });
        if (wantsSteer && typeof controller.backend.steerInput !== 'function') {
            // Declared steer support is the authority; a missing method is never
            // silently downgraded to cancel-and-send.
            const diagnostic = {
                code: 'execution_run_steer_unsupported',
                message: `Execution run '${runId}' does not support steering.`,
                severity: 'error',
            } as const;
            return waitsWhenRefused ? waitForOwnTurn(diagnostic)
                : { status: 'rejected_before_effect', reason: 'steering_unavailable', diagnostic, retryable: false };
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
        } catch (error) {
            if (isStructuredInputPreparationPending(error)) throw error;
            const preparation = readStructuredInputPreparationFailure(error);
            return {
                status: 'rejected_before_effect',
                reason: 'provider_unavailable_before_acceptance',
                diagnostic: {
                    code: preparation?.code ?? 'session_structured_input_resolution_unavailable',
                    severity: 'error',
                },
                retryable: preparation?.retryable ?? true,
            };
        }
        try {
            if (options.beforeProviderInput) await options.beforeProviderInput(localId);
        } catch {
            return inputPreparationUnavailable;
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
        if (refusal) {
            // The Run can take up its changed accounts only between two turns.
            if (refusal.diagnostic.code === EXECUTION_RUN_ACCOUNTS_CHANGED) {
                if (waitsWhenRefused) return waitForOwnTurn(refusal.diagnostic);
                if (providerAction === 'interrupt_and_send' && !options.prepareNextBoundedTurn
                    && controller.turnInFlight && controller.backend.waitForTurnCompletion) {
                    // Keep the claim while the old account finishes. Reopening owns publication and the successor's claim.
                    await raceExecutionRunControllerFailure(controller, controller.backend.waitForTurnCompletion())
                        .catch(() => undefined);
                }
            }
            return refusal;
        }
        const withdrawn = wantsSteer ? null : await options.readAccessWithdrawal?.();
        if (withdrawn) return { status: 'rejected_before_effect', reason: TEAM_ACCESS_REMOVED, retryable: false,
            diagnostic: { code: withdrawn.code, severity: 'error',
                details: { source: 'team_credential', failureCause: withdrawn.failureCause } } };

        const provenance = resolveSessionInputPromptProvenanceV1(input.meta);
        const authority = readSessionInputAuthority(input.meta, 'stored');
        const admittedAuthority = readSessionInputCausalPermissionAuthorityV1(input.meta, 'stored');
        const receipt = input.inputAdmissionReceipt;
        const returnedAnswer = authority?.v === 1 ? authority.returnedAnswer : undefined;
        let sessionReturn: Awaited<ReturnType<typeof findStartedSessionReturnSource>>;
        if (receipt?.issuer === 'authenticatedMachine' && receipt.startedWorkReturn?.kind === 'session') {
            sessionReturn = await findStartedSessionReturnSource(runId, localId, receipt, returnedAnswer);
            if (!sessionReturn) {
                return { status: 'rejected_before_effect', reason: 'provider_unavailable_before_acceptance',
                    diagnostic: { code: 'execution_run_not_allowed', severity: 'error' }, retryable: false };
            }
            const claimOccurrenceRefusal = readOccurrenceRefusal();
            if (claimOccurrenceRefusal) return claimOccurrenceRefusal;
        }
        const workflowReturn = receipt?.issuer === 'authenticatedMachine' && receipt.startedWorkReturn?.kind === 'workflow_run'
            ? options.readWorkflowReturn?.(input) : undefined;
        if (receipt?.issuer === 'authenticatedMachine' && receipt.startedWorkReturn?.kind === 'workflow_run' && !workflowReturn) {
            return { status: 'rejected_before_effect', reason: 'provider_unavailable_before_acceptance',
                diagnostic: { code: 'execution_run_not_allowed', severity: 'error' }, retryable: false };
        }
        const continuedWork = readContinuedWork(options, localId);
        const redirectedWork = returnedAnswer?.meantFor
            ? findExecutionRunReturnSource(options.runs, options.runId, localId, input.inputAdmissionReceipt, returnedAnswer)
            : undefined;
        const causalPermissionAuthority = admittedAuthority && withWorkSource(
            admittedAuthority, sessionReturn?.causalPermissionAuthority?.sourceAuthority
                ?? (redirectedWork ?? continuedWork)?.launch?.workPermissionAuthority?.sourceAuthority,
        );
        const requestLocalId = redirectedWork || (sessionReturn || workflowReturn) && returnedAnswer?.meantFor ? undefined
            : workflowReturn?.requestLocalId ?? sessionReturn?.requestLocalId ?? readRetainedExecutionRunStarter(continuedWork)?.requestLocalId;
        const senderLimits = input.inputAdmissionReceipt?.callerInputConstraints;
        const sessionRunContext = !contextInitialized ? options.sessionRunContext : undefined;
        const profileContext = !contextInitialized ? options.readInitialProfileContext?.() : undefined;
        const firstInput = options.firstInput?.localId === localId ? options.firstInput : undefined;
        const reports = await options.preparePersonInputReports?.(localId, input.inputAdmissionReceipt);
        const runtimeInput = {
            text: renderRetainedExecutionRunInputPrompt({
                inputProvenance: provenance,
                returnedAnswer,
                provenanceBlock: renderSessionInputContextBlockV1({ provenance, returnedAnswer }),
                ...resolved.promptContext,
                forgeEvidence: readSessionInputForgeEvidenceV1(input.meta) ?? undefined,
                ...(sessionRunContext ? { sessionRunContext } : {}),
                ...(profileContext ? { profileContext } : {}),
                transformedUserText: [firstInput?.render(input.content.text) ?? input.content.text, reports?.text].filter(Boolean).join('\n\n'),
            }),
            ...(resolved.structuredInput
                ? { structuredInput: normalizeStrictJsonValue(resolved.structuredInput) }
                : {}),
        };
        // The rejoined Send now keeps its original action, even when its old turn is already over.
        const rejoinedWithoutIncumbent = options.reopenedForInput === localId && !controller.turnInFlight;
        if (providerAction === 'interrupt_and_send' && !rejoinedWithoutIncumbent) {
            try {
                const interruptedTurnId = turnObservation.readActiveTurnId();
                personInterruptedTurnId = isVerifiedRunPersonInput(input.inputAdmissionReceipt) ? interruptedTurnId : null;
                await stopExecutionRunTurnForReplacement(controller, runtimeId, interruptedTurnId ?? controller.lastInputTurn?.turnId);
            } catch (cause) {
                personInterruptedTurnId = null;
                const refusal = readStopAndSendRefusal(cause);
                const error = projectExecutionRunError(cause, { runId });
                return {
                    status: 'rejected_before_effect',
                    reason: 'provider_rejected_before_acceptance',
                    diagnostic: refusal ?? {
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
        let prepared: AgentSessionInput;
        let turnEpoch: number;
        try {
            prepared = options.prepareNextBoundedTurn && !wantsSteer
                ? await options.prepareNextBoundedTurn(runtimeInput, providerAction === 'interrupt_and_send') : runtimeInput;
            const preparedOccurrenceRefusal = readOccurrenceRefusal();
            if (preparedOccurrenceRefusal) return preparedOccurrenceRefusal;
            if (wantsSteer && input.pendingRequestedAction?.kind === 'enqueue'
                && input.isTogetherRunTurnCurrent?.() !== true) {
                return waitForOwnTurn({ code: 'execution_run_steer_unsupported',
                    message: 'The current turn cannot take this input.', severity: 'error' });
            }
            turnEpoch = controller.turnEpoch;
            options.beforeNativeInputDispatch?.(localId, wantsSteer, reports?.acknowledgeAccepted);
        } catch {
            return inputPreparationUnavailable;
        }

        const meta = {
            localId,
            ...(requestLocalId ? { requestLocalId } : {}),
            ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
            ...(senderLimits ? { senderLimits } : {}),
            ...(input.actionRequestAttributionV1 ? { actionRequestAttributionV1: input.actionRequestAttributionV1 } : {}),
            ...(firstInput?.resultContract ? { resultContract: firstInput.resultContract } : {}),
        };
        if (sessionRunContext || profileContext) {
            contextInitialized = true;
            contextInputLocalId = localId;
        }
        if (!wantsSteer) nextResultContract = firstInput?.resultContract;
        // The Agent also reports its refusal as an event, which would settle the message as refused for good.
        if (waitsWhenRefused) heldInputIds.add(localId);
        try {
            const outcome = await dispatchExecutionRunInput({
                runs: options.runs, runId, backend: controller.backend, runtimeId,
                operation: wantsSteer ? 'steerInput' : 'deliverInput', input: prepared, context: meta,
            }).finally(() => heldInputIds.delete(localId));
            if (!wantsSteer && options.prepareNextBoundedTurn && outcome.status === 'admitted' && controller.turnEpoch === turnEpoch && !readOccurrenceRefusal()) {
                // This is a working turn, even before the separate durable acceptance event anchors its output.
                beginExecutionRunTurn(controller);
                options.onInputTurnUpdated?.();
            }
            if (contextInputLocalId === localId && (
                outcome.status === 'rejected' || outcome.status === 'unavailable' || outcome.status === 'unsupported'
            )) {
                contextInitialized = false;
                contextInputLocalId = null;
            }
            if (waitsWhenRefused && (outcome.status === 'rejected' || outcome.status === 'unavailable' || outcome.status === 'unsupported')) {
                return waitForOwnTurn(outcome.diagnostic);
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
        dispose: turnObservation.dispose,
    });
}
