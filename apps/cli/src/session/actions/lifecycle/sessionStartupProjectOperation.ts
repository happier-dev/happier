import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { SPAWN_SESSION_ERROR_CODES, projectDaemonSpawnUnavailable } from '@/session/shared/spawnSessionContract';
import { SessionStartupInputRefusalError } from '@/agent/runtime/session/input/sessionStartupInputRefusal';
import { resolveSessionStartupTimeoutMs } from '@/daemon/spawn/waitForSessionWebhook';
import type { ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';
import { logger } from '@/ui/logger';
import type { ExactTrackedRunnerStopWitness } from '@/daemon/sessions/stopSession';
import { NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE } from '@happier-dev/agent-session-host/nativeSessionBoundaryError';
import { readSessionStartupFailurePreview, SESSION_PREPARATION_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { isSessionSpawnBrokerUnavailable } from '@happier-dev/protocol/spawnSession';
import { isSharedModelRefusedByItsComputerV1, SHARED_MODEL_REFUSED_BY_ITS_COMPUTER_TEXT_V1 } from '@happier-dev/protocol/providers/refusalTextV1';

import type { SessionLifecycleActionHandler, SessionLifecycleMachineDeps, SessionLifecycleMachineHandlers } from './sessionLifecycleTypes';

/** Keep the original operation live until the tracked-runner owner observes native open or refusal. */
export function createSessionStartupProjectSpawn(input: Readonly<{
    context: Parameters<SessionLifecycleActionHandler>[1];
    spawnSession: SessionLifecycleMachineHandlers['spawnSession'];
    stopSession?: SessionLifecycleMachineHandlers['stopSession'];
    awaitAgentSessionOpen?: SessionLifecycleMachineDeps['awaitAgentSessionOpen'];
}>): SessionLifecycleMachineHandlers['spawnSession'] {
    const context = input.context;
    const local = context?.localActionContext;
    const authorization = context?.callerInputAuthorization ?? local?.externalActionExecutionAuthorization;
    const originalActionEnvelope = context?.callerInputAuthorization ? context.originalActionEnvelope : local?.originalActionEnvelope;
    const operation: ProjectSetupOperationContext | undefined = context?.signal && local?.operationAcceptance
        && local.operationProgress && local.operationOwnerUpdate && local.operationReview
        ? { signal: context.signal, actionRequestId: local.actionRequestId ?? undefined,
            operationProgress: local.operationProgress, operationOwnerUpdate: local.operationOwnerUpdate,
            operationAcceptance: local.operationAcceptance, operationReview: local.operationReview,
            ...(local.actionCaller ? { actionCaller: local.actionCaller } : {}),
            ...(local.setupAutostart ? { setupAutostart: local.setupAutostart } : {}),
            ...(authorization ? { externalActionExecutionAuthorization: authorization,
                externalActionTarget: authorization.binding.target,
                ...(originalActionEnvelope ? { originalActionEnvelope } : {}) } : {}),
            ...(local.operationCancellation ? { operationCancellation: local.operationCancellation } : {}),
            ...(local.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: local.requesterWorkAttributionV1 } : {}) }
        : undefined;
    const retireRefusedRunner = async (sessionId: string, expectedTrackedRunner: ExactTrackedRunnerStopWitness) => {
        try {
            const stopped = await input.stopSession!(sessionId, { expectedTrackedRunner });
            if (stopped !== true && (typeof stopped === 'boolean' || stopped.status !== 'stopped')) {
                logger.infoFile('[SESSION STARTUP] Refused runner retirement incomplete', { sessionId, stopResult: stopped });
            }
        } catch {
            logger.infoFile('[SESSION STARTUP] Refused runner retirement failed', { sessionId });
        }
    };
    const stopOpeningRunner = async (sessionId: string) => {
        try {
            const stopped = await input.stopSession!(sessionId, { stopIntent: 'lifecycle_control' });
            if (stopped !== true && (typeof stopped === 'boolean' || stopped.status !== 'stopped')) {
                logger.infoFile('[SESSION STARTUP] Stop of the opening runner incomplete', { sessionId, stopResult: stopped });
            }
        } catch {
            logger.infoFile('[SESSION STARTUP] Stop of the opening runner failed', { sessionId });
        }
    };
    return async options => {
        // Webhook acknowledgement and native open consume one startup budget.
        // Human setup review retains this original operation and pauses that
        // budget; it is not evidence that native startup failed.
        let reviewElapsedMs = 0;
        let pendingReview: Promise<void> | undefined;
        // Resume likewise requires native startup observation.
        const observeNativeOpen = Boolean(operation || (options.existingSessionId && !options.freshSessionCreation));
        const startupDeadline = observeNativeOpen ? Date.now() + resolveSessionStartupTimeoutMs() : null;
        const remainingStartupMs = () => Math.max(0, startupDeadline! + reviewElapsedMs - Date.now());
        const startupOperation: ProjectSetupOperationContext | undefined = operation ? { ...operation, remainingStartupMs, operationReview: {
            waitForResume: (details, producer) => {
                const startedAtMs = Date.now();
                const waiting = operation.operationReview!.waitForResume(details, producer).finally(() => {
                    reviewElapsedMs += Date.now() - startedAtMs;
                    if (pendingReview === waiting) pendingReview = undefined;
                });
                pendingReview = waiting;
                return waiting;
            },
        } } : undefined;
        if (observeNativeOpen && (!input.awaitAgentSessionOpen || !input.stopSession)) {
            return projectDaemonSpawnUnavailable('session_startup_observation_unavailable', 'Session native startup observation or retirement unavailable');
        }
        const spawnOptions = startupOperation ? { ...options, projectSetupOperation: startupOperation } : options;
        let result: Awaited<ReturnType<typeof input.spawnSession>>;
        try {
            result = context?.signal
                ? await input.spawnSession(spawnOptions, context.signal)
                : await input.spawnSession(spawnOptions);
        } catch (error) {
            // The launch owner throws only before it starts anything; from then on it returns its result.
            if (!context?.signal?.aborted) throw error;
            return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, errorMessage: 'cancelled' };
        }
        if (result.type !== 'success') return result;
        if (result.adoptedExistingRunner) return { type: 'success', sessionId: result.sessionId };
        if (!result.sessionId || !observeNativeOpen) return result;
        // The native-fork owner awaits this same attestation inside its child
        // cleanup scope. Keep its physical child id available before refusal.
        if (options.nativeForkSource) return result;
        // Runner-created Sessions first prove their committed id at the webhook.
        // Daemon-committed launches already offered the same acceptance after attach.
        // In either case the original operation retains native/input custody.
        if (operation?.operationAcceptance?.actionId === 'session.spawn_new') {
            const { workerHasInitialInput, sessionCreationTag } = options;
            operation.operationAcceptance.accept({
                type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: result.sessionId,
                ...(workerHasInitialInput && sessionCreationTag ? { initialInputLocalId: buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag }) } : {}),
            });
        }
        const observe = () => input.awaitAgentSessionOpen!({ sessionId: result.sessionId!,
            timeoutMs: remainingStartupMs(), signal: context?.signal });
        const sessionId = result.sessionId;
        // Project setup runs in the reported runner. A person's Stop then ends that runner,
        // so it leaves no failed answer, and the start itself says that it was cancelled.
        const stop: { ended?: Promise<void> } = {};
        const stopObservingCancellation = operation?.operationCancellation?.onRequest(() => {
            stop.ended ??= stopOpeningRunner(sessionId);
        });
        let opened: Awaited<ReturnType<typeof observe>> | undefined;
        try {
            let accountedReviewMs = reviewElapsedMs;
            opened = await observe();
            while (opened.status === 'timeout' && (pendingReview || reviewElapsedMs > accountedReviewMs)) {
                await pendingReview;
                context?.signal?.throwIfAborted();
                accountedReviewMs = reviewElapsedMs;
                opened = await observe();
            }
            context?.signal?.throwIfAborted();
        } catch (error) {
            if (!stop.ended) throw error;
        } finally {
            stopObservingCancellation?.();
        }
        if (stop.ended || !opened) {
            await stop.ended;
            return { type: 'error', sessionId, errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, errorMessage: 'cancelled' };
        }
        // A native-mode refusal remains terminal after row commitment;
        // creation reconciliation must not reinterpret it as success.
        if (opened.status === 'refused') {
            // This operation spawned the refused runner and has not offered its
            // original input. Retire it through the daemon's normal Stop owner,
            // which also suppresses respawn, before releasing startup custody.
            // Native-fork children retain their existing fork cleanup scope above.
            await retireRefusedRunner(result.sessionId, opened.expectedTrackedRunner);
            throw new SessionStartupInputRefusalError({ code: opened.code,
                message: 'The selected native Agent mode is not available in this Session.' });
        }
        if (opened.status === 'timeout') {
            const message = 'Agent native Session startup did not complete within the configured startup budget';
            return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: message,
                errorDetail: { kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT, message } };
        }
        if (opened.status !== 'opened') {
            const code = opened.status === 'construction_failed' ? opened.failure.code : opened.code;
            const creation = operation?.operationAcceptance?.actionId === 'session.spawn_new';
            // The same answer as for a Stop that came before the process: what waits for this Session keeps waiting.
            if (opened.status === 'runner_exited' && code === 'daemon_shutting_down' && creation) {
                const message = SESSION_PREPARATION_FAILURE_PREVIEWS[code];
                return { type: 'error', sessionId, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: message,
                    errorDetail: { kind: 'launch_error', code, message } };
            }
            if (code === 'intent_changed' || (opened.status === 'runner_exited' && code === 'daemon_shutting_down')) {
                return creation ? { type: 'error', sessionId, errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, errorMessage: 'cancelled' }
                    : projectDaemonSpawnUnavailable('intent_changed', 'The Session was stopped while it was starting');
            }
            const failureCause = opened.status === 'construction_failed' ? opened.failure.failureCause : opened.failureCause;
            const agentId = code === 'agent_cli_not_runnable' && options.backendTarget?.kind === 'backend'
                ? options.backendTarget.backendId : undefined;
            const sharedModelRefused = (options.modelSelection?.v === 2 && options.modelSelection.ref.source === 'team_resource'
                && options.modelSelection.ref.deliveryMode === 'brokered'
                || options.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model'
                    && binding.resourceId !== null && binding.deliveryMode === 'brokered') === true)
                && isSharedModelRefusedByItsComputerV1(code, failureCause);
            const providerErrorCode = failureCause?.providerErrorCode;
            const daemonOutcomeUnknown = providerErrorCode === NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE;
            const sentence = sharedModelRefused ? SHARED_MODEL_REFUSED_BY_ITS_COMPUTER_TEXT_V1
                : readSessionStartupFailurePreview(code, agentId ? resolveAgentDisplayTitle(agentId) : null, failureCause)
                    ?? (daemonOutcomeUnknown ? readSessionStartupFailurePreview(providerErrorCode) : null);
            const preview = sentence
                ?? (opened.status === 'construction_failed'
                    ? 'Agent native Session construction failed'
                    : 'Agent runner exited before native Session startup completed');
            // These are the native owner's sanitized diagnostics, retained before runner retirement.
            // The sentence already says what this failure's own code means.
            // What failed on the computer of the person who shares the model is not for the member's sentence.
            const diagnostic = sharedModelRefused || daemonOutcomeUnknown ? '' : [sentence && providerErrorCode === code ? undefined : providerErrorCode, failureCause?.providerErrorMessage]
                .filter(value => value !== undefined).join(': ');
            const message = diagnostic ? `${preview}: ${diagnostic}` : preview;
            const failure = { type: 'error' as const, sessionId: result.sessionId,
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: message,
                ...(agentId ? { agentId } : {}),
                errorDetail: { kind: 'launch_error' as const, code: code ?? SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, message,
                    ...(failureCause ? { failureCause } : {}),
                    ...(opened.status === 'runner_exited' && opened.childExit ? { childExit: opened.childExit } : {}) } };
            // The committed birth can accept input even though native open is
            // waiting on its broker. Message admission retains that input;
            // the existing Pending activation owner owns subsequent launches.
            if (creation && isSessionSpawnBrokerUnavailable(failure)) return result;
            if (opened.status === 'construction_failed') {
                // Stop holds the runner and the Resume barrier while a failed birth settles.
                const retirement = retireRefusedRunner(result.sessionId, opened.expectedTrackedRunner);
                if (!creation) await retirement;
            }
            if (creation && code) {
                // A definite failure closes this birth. Replaying its key reads
                // the settled result; opening the retained Session is a new intent.
                return { ...failure, errorDetail: { ...failure.errorDetail,
                    failureCause: { ...(failureCause ?? { phase: 'client_start', failureReason: 'unknown' }), retryable: false } } };
            }
            return failure;
        }
        return result;
    };
}
