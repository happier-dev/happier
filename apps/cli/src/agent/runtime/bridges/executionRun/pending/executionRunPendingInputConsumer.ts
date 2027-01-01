import { isDeepStrictEqual } from 'node:util';
import { readSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import { createSessionProviderPendingDrainAdapter } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import type { SessionProviderInputConsumerSession } from '@/agent/runtime/session/input/_types';
import type {
    ExecutionRunAdmittedPendingInputV1,
    ExecutionRunPendingInputBinding,
} from '@/api/session/client/transport/sessionClientInteractionApi';
import type { PendingClaimForegroundState } from '@/api/session/pendingQueueV2Transport';
import type {
    DurableProviderInputAcceptanceV1,
    SessionProviderInputOutcome,
    SessionProviderInputRejectedBeforeEffectReason,
} from '@happier-dev/agent-session-host/providerInputOutcome';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentSessionSendResult } from '@happier-dev/plugin-sdk/agents/runtime';
import { waitForInputPreparationRecovery, waitForSessionMetadataRetryBackoff } from '@/agent/runtime/session/metadataWaitRetryBackoff';
import { isStructuredInputPreparationPending } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { resolveOfflineReconnectionBackoffDelayMs } from '@/api/offline/serverConnectionErrors';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { logger } from '@/ui/logger';

/**
 * The Session-client custody port for one exact Execution Run target, as returned
 * by `ApiSessionClient.bindExecutionRunPendingInput`. It is a
 * `SessionProviderInputConsumerSession` so the incumbent pending drain owner can
 * be composed unchanged for this target.
 */
export type ExecutionRunPendingInputPortLike = SessionProviderInputConsumerSession & Readonly<{
    observeProviderInputSettlement: (outcome: SessionProviderInputOutcome) => Promise<boolean>;
    readDurableProviderInputAcceptanceV1: (localId: string) => Promise<DurableProviderInputAcceptanceV1>;
    /** The live connection to the Home, or null while there is none. */
    readHomeConnection: () => number | null;
    /** Settles with the next live connection; rejects when this Session won't get one, or on `signal`. */
    waitForHomeConnection: (signal: AbortSignal) => Promise<void>;
    runPendingInputWithAdmission?: <T>(signal: AbortSignal, operation: () => Promise<T>, canContinueWhilePaused?: () => boolean) => Promise<T | undefined>;
    /** Lets go of a claimed message the Agent never got. The Home hands it to this Run's next binding first. */
    releaseUndeliveredInput: (localId: string) => void;
    dispose: () => void;
}>;

/**
 * What this exact retained runtime did with one admitted input.
 *
 * `outcome_unknown` deliberately has no settlement: the durable row stays
 * `delivering` so the incumbent reconciliation owner classifies it, and this
 * consumer never reroutes the input to the parent Session or another Run.
 */
export type ExecutionRunRuntimeDeliveryOutcome =
    | AgentSessionSendResult
    | Readonly<{
        status: 'rejected_before_effect';
        reason: SessionProviderInputRejectedBeforeEffectReason;
        /** The runtime's actual refusal diagnostic; a refusal is never reported without one. */
        diagnostic: PluginDiagnosticData;
        retryable: boolean;
    }>
    | Readonly<{ status: 'outcome_unknown'; issue: string }>;

export type ExecutionRunPendingInputDelivery = Readonly<{
    deliver: (input: ExecutionRunAdmittedPendingInputV1, signal: AbortSignal) => Promise<ExecutionRunRuntimeDeliveryOutcome>;
    subscribeProviderInputOutcomes?: (handler: (outcome: SessionProviderInputOutcome) => void) => () => void;
}>;

/** Target-local activity, read from this Run's controller and never the parent Session. */
export type ExecutionRunRuntimeActivity = Readonly<{
    turnInFlight: boolean;
    supportsSteer: boolean;
}>;

export type ExecutionRunPendingInputConsumerOptions = Readonly<{
    recipient: Readonly<{ kind: 'execution_run'; runId: string }>;
    sidechainId: string;
    /** Bind through the exact parent Session client custody owner. */
    bindPendingInput: (binding: ExecutionRunPendingInputBinding) => ExecutionRunPendingInputPortLike;
    readRuntimeActivity: () => ExecutionRunRuntimeActivity;
    readTogetherOpeningInputId?: () => string | undefined;
    allowInputDuringRunnerReplacement?: boolean;
    /** The exact input this occurrence was opened to take from its predecessor. */
    reopeningInput?: Readonly<{ localId: string; isPending: () => boolean; settle: () => void }>;
    onUnsettledInputDrained?: () => void;
    /** The exact current controller occurrence for this run. */
    isCurrent: () => boolean;
    getMetadataSnapshot?: () => ReturnType<ExecutionRunPendingInputBinding['getMetadataSnapshot']>;
    readPermissionCeiling?: ExecutionRunPendingInputBinding['readPermissionCeiling'];
    onClaimRefused?: ExecutionRunPendingInputBinding['onClaimRefused'];
    /** Returns the claim and ends this occurrence's queue drain. */
    holdInput?: (input: ExecutionRunAdmittedPendingInputV1) => Promise<boolean>;
    onHeldInputReturned?: () => void;
    /** A message its sender may not give this Run. It is refused alone; the Run goes on. */
    refuseInput?: (input: ExecutionRunAdmittedPendingInputV1) => SessionProviderInputRejectedBeforeEffectReason | null;
    /** A message was refused for good; its queue row shows the diagnostic's code. */
    onInputRefused?: (outcome: Extract<SessionProviderInputOutcome, { kind: 'rejected_before_effect' }>) => void;
    /** A one-input reopen rejoins through the Run's Pending target after the preparation wait. */
    rejoinAfterPreparationWait?: (isCurrent: () => boolean) => Promise<void>;
    delivery: ExecutionRunPendingInputDelivery;
    /** Aborted once the Home refused this computer for good: it won't confirm a message any more. */
    homeRefused?: AbortSignal;
    /**
     * The Run lifecycle owner may open the Run again for a refused message instead of settling the refusal.
     * It calls `release` once it does; the reopened Run then claims that message again, before any later one.
     */
    reopenForInput?: (refused: Extract<SessionProviderInputOutcome, { kind: 'rejected_before_effect' }>, release: () => void) => Promise<boolean>;
    /** The Run lifecycle owner observes a proven refusal; unknown effects never enter this path. */
    onInputRejectedBeforeEffect?: (outcome: Extract<SessionProviderInputOutcome, { kind: 'rejected_before_effect' }>) => Promise<void>;
}>;

export type ExecutionRunPendingInputConsumer = Readonly<{
    /** Wake this exact target from a pending-change hint or reconnect observation. */
    wake: () => void;
    /** One claim pass now, settled once every message it claimed was delivered or refused. */
    drain: () => Promise<void>;
    /** Claimed or in-flight handover for runner replacement. Durable Home settlement is separate. */
    hasUnsettledInput: () => boolean;
    /**
     * The durable native-acceptance anchor for one admitted input.
     *
     * Agent output produced before the user anchor commits must be held until this
     * resolves `accepted`. A resolved settlement promise alone is not that proof:
     * only the durable reader survives restart and proves explicit native settlement
     * on that exact committed row. Host admission may publish the row earlier and
     * manual handling does not establish this output anchor.
     */
    awaitAcceptedUserAnchor: (localId: string) => Promise<DurableProviderInputAcceptanceV1>;
    /** Lets the ending Run use the Agent's acceptance without waiting for Home. */
    endHomeAdmissionWait: () => void;
    dispose: () => Promise<void>;
}>;

function resolveForegroundState(activity: ExecutionRunRuntimeActivity): PendingClaimForegroundState {
    if (!activity.turnInFlight) return 'ready';
    return activity.supportsSteer ? 'active_steerable' : 'active_unsteerable';
}

type AdmittedEntry = Readonly<{
    localId: string;
    input: ExecutionRunAdmittedPendingInputV1;
    admission: PendingInputAdmission;
}>;

type PendingInputAdmission = Readonly<{
    resolve: (value: DurableProviderInputAcceptanceV1) => void;
    promise: Promise<DurableProviderInputAcceptanceV1>;
}>;

/**
 * One target-bound pending consumer for a live retained Execution Run.
 *
 * It is a lifecycle-bound composition of the existing Session custody owner and
 * the incumbent pending drain loop — not a second client, queue, or poller. It
 * claims only this exact `(sessionId, runId)` target, reads activity from this
 * Run's controller, and is disposed with the exact controller occurrence.
 */
export function createExecutionRunPendingInputConsumer(
    options: ExecutionRunPendingInputConsumerOptions,
): ExecutionRunPendingInputConsumer {
    const admitted = new Map<string, AdmittedEntry>();
    const pendingAdmissions = new Map<string, PendingInputAdmission>();
    const claimed: AdmittedEntry[] = [];
    const takenByAgent = new Set<string>();
    const abortController = new AbortController();
    let disposed = false;
    let claimingDuringTurn = false;
    let handingOver: string | null = null;
    const hasUnsettledInput = () => !disposed && (claimingDuringTurn || claimed.length > 0 || handingOver !== null);
    const notifyInputDrained = (wasUnsettled: boolean): void => {
        if (wasUnsettled && !hasUnsettledInput()) options.onUnsettledInputDrained?.();
    };
    const finishHandover = (localId: string): void => {
        if (handingOver !== localId) return;
        const wasUnsettled = hasUnsettledInput();
        handingOver = null;
        notifyInputDrained(wasUnsettled);
    };
    const wakeWaiters = new Set<() => void>();
    let pumping: Promise<void> | null = null;
    let waitingSendNowLocalIds: readonly string[] = [];
    let openingInput: { localId: string; meta: ExecutionRunAdmittedPendingInputV1['meta'] } | undefined;
    const readTogetherWithLocalId = () => openingInput?.localId === options.readTogetherOpeningInputId?.()
        ? openingInput?.localId : undefined;
    const readInputConfiguration = (meta: ExecutionRunAdmittedPendingInputV1['meta']) => {
        const model = readSessionMessageModelSelectionV1(meta);
        return model.status === 'invalid' ? null : {
            model: model.status === 'valid' ? model.selection : meta?.model,
            permissionMode: meta?.permissionMode,
        };
    };
    /** Messages the Agent didn't take into the working turn, which wait at the Home again. */
    let returned = 0;

    const wake = (): void => {
        for (const waiter of wakeWaiters) waiter();
    };

    const getOrCreatePendingAdmission = (localId: string): PendingInputAdmission => {
        const existing = pendingAdmissions.get(localId);
        if (existing) return existing;
        let resolve!: (value: DurableProviderInputAcceptanceV1) => void;
        const promise = new Promise<DurableProviderInputAcceptanceV1>((next) => {
            resolve = next;
        });
        const admission = Object.freeze({ resolve, promise });
        pendingAdmissions.set(localId, admission);
        return admission;
    };

    const admit = (input: ExecutionRunAdmittedPendingInputV1, waitingBeforeClaim?: readonly string[]): boolean => {
        const localId = typeof input.localId === 'string' ? input.localId.trim() : '';
        if (localId.length === 0) return false;
        // A claim whose answer was lost is handed out again; the Agent gets it once.
        if (admitted.has(localId)) return true;
        if (input.pendingProviderAction !== 'steer') {
            waitingSendNowLocalIds = waitingBeforeClaim ?? [];
            openingInput = input.pendingProviderAction === 'send' && input.pendingRequestedAction?.kind === 'enqueue'
                ? { localId, meta: input.meta } : undefined;
        }
        const checkTogetherTurn = input.isTogetherRunTurnCurrent;
        const openingConfiguration = checkTogetherTurn ? readInputConfiguration(openingInput?.meta) : null;
        const entry = {
            localId,
            input: checkTogetherTurn ? {
                ...input,
                isTogetherRunTurnCurrent: () => openingConfiguration !== null
                    && isDeepStrictEqual(openingConfiguration, readInputConfiguration(input.meta)) && checkTogetherTurn(),
            } : input,
            admission: getOrCreatePendingAdmission(localId),
        };
        admitted.set(localId, entry);
        claimed.push(entry);
        if (options.reopeningInput?.localId === localId) options.reopeningInput.settle();
        return true;
    };

    const port = options.bindPendingInput(Object.freeze({
        recipient: options.recipient,
        sidechainId: options.sidechainId,
        isCurrent: () => !disposed && options.isCurrent(),
        foregroundState: () => resolveForegroundState(options.readRuntimeActivity()),
        readWaitingSendNowLocalIds: () => waitingSendNowLocalIds,
        ...(options.readTogetherOpeningInputId ? { readTogetherWithLocalId } : {}),
        getMetadataSnapshot: options.getMetadataSnapshot ?? (() => null),
        ...(options.readPermissionCeiling ? { readPermissionCeiling: options.readPermissionCeiling } : {}),
        consume: admit,
        ...(options.onClaimRefused ? { onClaimRefused: options.onClaimRefused } : {}),
        wake,
    }));

    /** Without a Home to confirm it, the Agent's own word that it took the message is the proof; the outbox keeps it. */
    const acceptWithoutHome = (): void => {
        for (const localId of takenByAgent) pendingAdmissions.get(localId)?.resolve('accepted');
    };
    options.homeRefused?.addEventListener('abort', acceptWithoutHome, { once: true });

    const settleAcceptance = async (
        localId: string,
        outcome: SessionProviderInputOutcome | 'outcome_unknown' | null,
        concernsRun = true,
    ): Promise<void> => {
        const providerOutcome = outcome === 'outcome_unknown' ? null : outcome;
        // Custody observed by the provider isn't a delivery outcome. Once delivery
        // ends, the durable read only settles the user anchor and local custody.
        if (providerOutcome?.kind !== 'custody_observed') finishHandover(localId);
        const entry = admitted.get(localId);
        const pendingAdmission = entry?.admission ?? pendingAdmissions.get(localId);
        try {
            if (providerOutcome) {
                await port.observeProviderInputSettlement(providerOutcome);
                if (providerOutcome.kind === 'rejected_before_effect' && !providerOutcome.retryable) options.onInputRefused?.(providerOutcome);
            }
            // The durable reader — not the settlement promise or transcript presence —
            // proves the native-accepted user anchor. An unavailable or unclassified row stays `unknown` so no
            // caller may read it as either outcome.
            const acceptance = await port.readDurableProviderInputAcceptanceV1(localId);
            if (pendingAdmission && acceptance !== 'unknown') {
                pendingAdmission.resolve(acceptance);
                admitted.delete(localId);
                pendingAdmissions.delete(localId);
                takenByAgent.delete(localId);
                for (const wake of wakeWaiters) wake();
            }
        } finally {
            // Release the working turn's waiter. Keep the claim for late custody evidence.
            if (entry?.input.pendingProviderAction === 'steer'
                && (outcome === 'outcome_unknown' || providerOutcome?.kind === 'effect_may_have_occurred')) {
                entry.admission.resolve('unknown');
            }
            // Pending publication can be unavailable, but a positively observed
            // pre-effect refusal still belongs to this exact Run's lifecycle.
            // A refused steer never decides about the Run: that turn was not its own.
            if (concernsRun && entry?.input.pendingProviderAction !== 'steer' && providerOutcome?.kind === 'rejected_before_effect' && !disposed && options.isCurrent()) {
                await options.onInputRejectedBeforeEffect?.(providerOutcome);
            }
        }
    };

    const settleProviderOutcome = async (outcome: SessionProviderInputOutcome): Promise<void> => {
        const { localId } = outcome;
        const entry = admitted.get(localId);
        if (outcome.kind === 'rejected_before_effect' && entry && entry.input.pendingProviderAction !== 'steer'
            && !disposed && options.isCurrent()
            && await options.reopenForInput?.(outcome, () => {
                for (const undelivered of [localId, ...claimed.splice(0).map(entry => entry.localId)]) port.releaseUndeliveredInput(undelivered);
            })) return;
        await settleAcceptance(localId, outcome);
    };

    const unsubscribeOutcomes = options.delivery.subscribeProviderInputOutcomes?.((outcome) => {
        if (disposed || !options.isCurrent() || !admitted.has(outcome.localId)) return;
        if (outcome.kind === 'accepted') {
            takenByAgent.add(outcome.localId);
            finishHandover(outcome.localId);
        }
        if (options.homeRefused?.aborted) acceptWithoutHome();
        void settleProviderOutcome(outcome).catch((error) => {
            logger.debug('[executionRunPendingInput] settlement remains unresolved', error);
        });
    });

    const waitForInputChange = async (signal: AbortSignal): Promise<boolean> => await new Promise<boolean>((resolve) => {
        const onWake = () => finish(true);
        const onAbort = () => finish(false);
        const finish = (changed: boolean) => {
            wakeWaiters.delete(onWake);
            signal.removeEventListener('abort', onAbort);
            resolve(changed);
        };
        wakeWaiters.add(onWake);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
    });

    const deliverOne = async (input: ExecutionRunAdmittedPendingInputV1, localId: string): Promise<string | void> => {
        if (disposed || !options.isCurrent()) {
            // The Run ended between the claim and the Agent, so its sender gets this message back.
            await settleAcceptance(localId, {
                kind: 'rejected_before_effect', localId, userMessageSeq: null,
                reason: 'provider_unavailable_before_acceptance',
                diagnostic: { code: 'execution_run_not_provisioned', severity: 'error' }, retryable: true,
            });
            return;
        }
        const refused = options.refuseInput?.(input);
        if (refused) {
            await settleAcceptance(localId, { kind: 'rejected_before_effect', localId, userMessageSeq: null, reason: refused,
                diagnostic: { code: refused, severity: 'error' }, retryable: false }, false);
            return;
        }
        let outcome: ExecutionRunRuntimeDeliveryOutcome;
        try {
            if (input.pendingClaimUpdatedAt !== undefined && port.returnInputForPreparation && await options.holdInput?.(input)) {
                try {
                    await port.returnInputForPreparation(localId, input.pendingClaimUpdatedAt, abortController.signal);
                } catch {
                    logger.debug('[executionRunPendingInput] held report return was not confirmed', {
                        runId: options.recipient.runId, localId,
                    });
                }
                abortController.abort();
                options.onHeldInputReturned?.();
                return localId;
            }
            outcome = await options.delivery.deliver(input, abortController.signal);
        } catch (error) {
            if (isStructuredInputPreparationPending(error) && port.returnInputForPreparation
                && input.pendingClaimUpdatedAt !== undefined) {
                try {
                    await port.returnInputForPreparation(localId, input.pendingClaimUpdatedAt, abortController.signal);
                } catch {
                    // There was no native effect. The next claim rejoins the Home's decision if the answer was lost.
                    logger.debug('[executionRunPendingInput] preparation return was not confirmed', {
                        runId: options.recipient.runId, localId,
                    });
                }
                admitted.delete(localId);
                finishHandover(localId);
                await waitForInputPreparationRecovery({
                    waitForQueueChange: waitForInputChange,
                    waitForMetadataUpdate: port.waitForMetadataUpdate,
                    abortSignal: abortController.signal,
                    preparationRetryDelayMs: resolveOfflineReconnectionBackoffDelayMs(1),
                });
                if (!disposed && options.isCurrent()) {
                    if (options.rejoinAfterPreparationWait) {
                        await options.rejoinAfterPreparationWait(() => !disposed && options.isCurrent());
                    } else {
                        returned += 1;
                        wake();
                    }
                }
                return localId;
            }
            // An unobserved delivery failure cannot be reported as a refusal:
            // the provider effect may already have occurred.
            logger.debug('[executionRunPendingInput] delivery threw; leaving row delivering', {
                runId: options.recipient.runId,
                localId,
                error: error instanceof Error ? error.message : String(error),
            });
            await settleAcceptance(localId, 'outcome_unknown');
            return;
        }
        // A proven refusal can outlive the controller. The Session port can
        // settle that exact claim while it still owns the original input.
        if ((disposed || !options.isCurrent()) && outcome.status !== 'rejected_before_effect') return;
        // Command admission is not provider acceptance. The native input event
        // owns settlement, including events emitted after this promise resolves.
        if (outcome.status === 'admitted') return;
        if (outcome.status === 'rejected' || outcome.status === 'unavailable' || outcome.status === 'unsupported') {
            await settleProviderOutcome({
                kind: 'rejected_before_effect', localId, userMessageSeq: null,
                reason: 'provider_rejected_before_acceptance',
                diagnostic: outcome.diagnostic, retryable: outcome.retryable,
            });
            return;
        }
        if (outcome.status === 'rejected_before_effect') {
            await settleProviderOutcome({
                kind: 'rejected_before_effect',
                localId,
                userMessageSeq: null,
                reason: outcome.reason,
                diagnostic: outcome.diagnostic,
                retryable: outcome.retryable,
            });
            if (outcome.reason === 'conditional_steer_unavailable') returned += 1;
            return;
        }
        await settleAcceptance(localId, 'outcome_unknown');
    };

    /** Hands over in order. Once the Agent has a message, a late answer to its command holds nothing that comes after it. */
    const deliverClaimed = async (): Promise<string | void> => {
        while (claimed.length > 0) {
            const { localId, input, admission } = claimed.shift()!;
            handingOver = localId;
            try {
                const waitingForPreparation = await Promise.race([deliverOne(input, localId), new Promise<void>((resolve) => {
                    void admission.promise.then((acceptance) => {
                        if (acceptance === 'accepted' || (acceptance === 'unknown' && input.pendingProviderAction === 'steer')) resolve();
                    });
                })]);
                if (waitingForPreparation !== undefined) return waitingForPreparation;
            } finally {
                finishHandover(localId);
            }
        }
    };

    const runWithAdmission = options.allowInputDuringRunnerReplacement ? undefined : port.runPendingInputWithAdmission;
    const drainAdapter = createSessionProviderPendingDrainAdapter(port, {
        ...(runWithAdmission ? { runPass: async drain => await runWithAdmission(abortController.signal, async () => {
            claimingDuringTurn = options.readRuntimeActivity().turnInFlight;
            try {
                const result = await drain();
                if (result.stoppedReason === 'no_pending' || result.stoppedReason === 'auth_failure') {
                    options.reopeningInput?.settle();
                }
                return result;
            } finally {
                const wasUnsettled = hasUnsettledInput();
                claimingDuringTurn = false;
                notifyInputDrained(wasUnsettled);
            }
        }, // The hold defers new work. A live turn or an already admitted reopen can continue.
        () => options.readRuntimeActivity().turnInFlight || options.reopeningInput?.isPending() === true)
            ?? { materialized: 0, stoppedReason: 'aborted' as const } } : {}),
        afterDrain: async () => {
            const waitingForPreparation = await deliverClaimed();
            for (const localId of pendingAdmissions.keys()) {
                // A returned input is still awaiting admission, even though its queued row proves no effect yet.
                if (localId !== waitingForPreparation) await settleAcceptance(localId, null);
            }
        },
        waitForInputChange,
    });
    pumping = drainAdapter.pumpPendingWhileActive({
        abortSignal: abortController.signal,
        shouldContinue: () => !disposed && options.isCurrent(),
    }).catch((error) => {
        logger.debug('[executionRunPendingInput] target consumer stopped', {
            runId: options.recipient.runId,
            error: error instanceof Error ? error.message : String(error),
        });
    });

    return Object.freeze({
        hasUnsettledInput,
        wake: () => {
            wake();
        },
        drain: async () => {
            if (abortController.signal.aborted || !options.isCurrent()) return;
            // Only the Home knows whether a message still waits. A look that lost its connection, or that a new
            // connection wasn't ready for (it names no retry time), is not an empty queue.
            for (;;) {
                const connection = port.readHomeConnection();
                const returnedBefore = returned;
                const pass = await drainAdapter.drainPending({ abortSignal: abortController.signal });
                if (pass.stoppedReason !== 'error' || disposed || !options.isCurrent()
                    || pass.retryAfterMs !== undefined && connection !== null && port.readHomeConnection() === connection) {
                    if (returned !== returnedBefore && !disposed && options.isCurrent()) continue;
                    break;
                }
                if (port.readHomeConnection() === null) {
                    // Nobody answers in an outage: ask again when the Session is connected, not on a timer.
                    try {
                        await port.waitForHomeConnection(abortController.signal);
                    } catch (error) {
                        logger.debug('[executionRunPendingInput] look ended without a connection', {
                            runId: options.recipient.runId, error: error instanceof Error ? error.message : String(error),
                        });
                        break;
                    }
                    if (port.readHomeConnection() !== null) continue;
                }
                await waitForSessionMetadataRetryBackoff({ abortSignal: abortController.signal,
                    backoffMs: pass.retryAfterMs ?? DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs });
            }
        },
        awaitAcceptedUserAnchor: async (localId): Promise<DurableProviderInputAcceptanceV1> => {
            if (disposed || !options.isCurrent()) return 'unknown';
            const entry = admitted.get(localId);
            if (entry) return await entry.admission.promise;
            const durable = await port.readDurableProviderInputAcceptanceV1(localId);
            // Disposal can win while the exact read is pending. Never install a
            // waiter after disposal has already settled this occurrence's waiters.
            if (disposed || !options.isCurrent()) return 'unknown';
            if (durable !== 'unknown') return durable;
            // Materialization can race the durable read. Recheck the admitted map
            // before installing the event waiter so an already-claimed input can
            // never strand its observer on a different promise.
            return await (admitted.get(localId)?.admission ?? getOrCreatePendingAdmission(localId)).promise;
        },
        endHomeAdmissionWait: () => {
            acceptWithoutHome();
            for (const admission of pendingAdmissions.values()) admission.resolve('unknown');
        },
        dispose: async () => {
            if (disposed) return;
            disposed = true;
            unsubscribeOutcomes?.();
            options.homeRefused?.removeEventListener('abort', acceptWithoutHome);
            abortController.abort();
            // Disposal alone does not establish acceptance for an unresolved anchor.
            for (const admission of pendingAdmissions.values()) admission.resolve('unknown');
            pendingAdmissions.clear();
            port.dispose();
            options.reopeningInput?.settle();
            // Revocation is synchronous with this occurrence's authority. A provider
            // delivery already in flight may never settle and must not hold stop or
            // supersession open; the pump retains its own terminal catch above.
            void pumping;
        },
    });
}
