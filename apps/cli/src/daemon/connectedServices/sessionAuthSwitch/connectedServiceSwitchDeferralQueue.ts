import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { ConnectedAccountServiceKey, QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';

import { SessionRunnerRestartAdmissionUnsupportedError, type SessionRunnerRestartAdmissionRelease } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';

type ConnectedServiceSwitchDeferralPolicy =
    | 'defer_until_turn_boundary'
    | 'defer_until_idle';

type ConnectedServiceSwitchSource = 'manual' | 'automatic';

type ConnectedServiceSwitchDeferralCompletionReason =
    | 'completed_at_boundary'
    | 'switch_cancelled'
    | 'session_terminated'
    | 'daemon_shutdown';

export type ConnectedServiceSwitchTarget = Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    groupId: string;
    generation: number;
}>;

type TurnDeferralTarget = ConnectedServiceSwitchTarget | Readonly<{
    kind: 'model';
    ref: PersonalSessionModelRef;
    connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
}>;

export type ConnectedServiceTurnLifecycleEvent =
    | 'prompt_or_steer'
    | 'task_started'
    | 'assistant_message_end'
    | 'turn_cancelled';

/** The account a person chose, as the Session's events name it: ids only. */
export type AnnouncedConnectedServiceSwitch = Readonly<{
    serviceId: string;
    groupId: string | null;
    toProfileId: string | null;
}>;

type RunHeldSwitch = Readonly<{
    signal: AbortSignal;
    acknowledge: () => void;
    apply: (signal: AbortSignal, admission: SessionRunnerRestartAdmissionRelease) => Promise<unknown>;
}>;

export async function withConnectedServiceRunnerHold(
    { signal, acknowledge, apply }: RunHeldSwitch,
    prepare: (signal: AbortSignal, acknowledge: () => void) => Promise<SessionRunnerRestartAdmissionRelease | null>,
    onReleaseFailure?: () => void,
): Promise<unknown> {
    const admission = await prepare(signal, acknowledge);
    if (!admission) return { ok: false, errorCode: signal.aborted ? 'switch_cancelled' : 'restart_failed' };
    try {
        return await apply(admission.signal, admission);
    } finally {
        await admission().catch(() => onReleaseFailure?.());
    }
}

type RunnerHeldSwitch = Readonly<{
    receipt: unknown;
    credentialRevision: string;
    keepOnShutdown: () => Promise<unknown>;
    onSettledAfterAcknowledgement: (result: unknown) => Promise<void>;
    run: (input: RunHeldSwitch) => Promise<unknown>;
    // The receiving runner may already be answering before the daemon sees a turn event.
    probe?: Readonly<{
        /** False while another restart holds the runner; a second hold would end that one. */
        canStart: () => boolean;
        prepare: (signal: AbortSignal, acknowledge: () => void) => Promise<SessionRunnerRestartAdmissionRelease | null>;
        onReleaseFailure?: () => void;
    }>;
}>;

type RunSwitch = (signal?: AbortSignal, acknowledgeBoundary?: () => void,
    heldAdmission?: SessionRunnerRestartAdmissionRelease) => Promise<unknown>;

type ConnectedServiceSwitchRequest = Readonly<{
    sessionId: string;
    policy: ConnectedServiceSwitchDeferralPolicy;
    source: ConnectedServiceSwitchSource;
    target: TurnDeferralTarget;
    requestIdentity: string;
    signal?: AbortSignal;
    announceAccountSwitch?: false;
    announcedSwitch?: AnnouncedConnectedServiceSwitch;
    runnerHold?: RunnerHeldSwitch;
    waitForRunBoundary?: (signal: AbortSignal) => Promise<void>;
    runSwitch: RunSwitch;
}>;

type ConnectedServiceSwitchDeferralQueueParams = Readonly<{
    disableDeferral: boolean;
    emitSessionEvent?: (sessionId: string, event: unknown) => void | Promise<void>;
}>;

type DeferredRequest = Readonly<{
    signal?: AbortSignal;
    matchesTarget: boolean;
    resolve: (result: unknown) => void;
    reject: (error: unknown) => void;
}>;

type PendingSwitch = {
    sessionId: string;
    policy: ConnectedServiceSwitchDeferralPolicy;
    source: ConnectedServiceSwitchSource;
    target: TurnDeferralTarget;
    noticeOccurrenceId: string | null;
    runnerHold?: RunnerHeldSwitch;
    waitingForRunBoundary: boolean;
    runSwitch: RunSwitch;
    executionCancellation: AbortController;
    requests: DeferredRequest[];
    settled: boolean;
    // Claimed synchronously when execution begins (before the runSwitch await) so a second terminal
    // turn event arriving during that await cannot re-invoke runSwitch on the same pending.
    executing: boolean;
    // POST-EFFECT SETTLEMENT: set once runSwitch has RESOLVED, i.e. the switch already produced its
    // (possibly irreversible) effect — for a planned runner restart that is the emitted signal. From
    // that moment the request can only be applied or applied-with-incomplete-evidence, never
    // rollback-safe-failed, so `settlePending` refuses to reject it.
    effectApplied: boolean;
    selectedResult: unknown;
    admissionTail: Promise<void>;
};

type SessionTurnState = {
    inFlight: boolean;
    lastEvent: ConnectedServiceTurnLifecycleEvent | 'foreground_stop_requested' | null;
    hasProviderActivityThisTurn: boolean;
};

export type ConnectedServiceSwitchTurnLifecycleState = Readonly<SessionTurnState>;

export class ConnectedServiceSwitchDeferralConflictError extends Error {
    public readonly code:
        | 'group_generation_conflict'
        | 'switch_cancelled'
        | 'session_terminated'
        | 'daemon_shutdown';

    public constructor(input: Readonly<{
        code: ConnectedServiceSwitchDeferralConflictError['code'];
        message: string;
    }>) {
        super(input.message);
        this.name = 'ConnectedServiceSwitchDeferralConflictError';
        this.code = input.code;
    }
}

function normalizeTarget(target: ConnectedServiceSwitchTarget): ConnectedServiceSwitchTarget {
    return {
        serviceId: String(target.serviceId ?? '').trim(),
        profileId: String(target.profileId ?? '').trim(),
        groupId: String(target.groupId ?? '').trim(),
        generation: Number.isFinite(target.generation) ? Math.max(0, Math.trunc(target.generation)) : 0,
    };
}

export function isSameConnectedServiceSwitchTarget(first: ConnectedServiceSwitchTarget, second: ConnectedServiceSwitchTarget): boolean {
    const a = normalizeTarget(first);
    const b = normalizeTarget(second);
    return a.serviceId === b.serviceId
        && a.profileId === b.profileId
        && a.groupId === b.groupId
        && a.generation === b.generation;
}

function isOlderGeneration(input: Readonly<{
    pending: ConnectedServiceSwitchTarget;
    next: ConnectedServiceSwitchTarget;
}>): boolean {
    if (input.pending.serviceId !== input.next.serviceId) return false;
    if (input.pending.groupId !== input.next.groupId) return false;
    return input.next.generation < input.pending.generation;
}

function shouldReplacePending(input: Readonly<{
    pendingSource: ConnectedServiceSwitchSource;
    nextSource: ConnectedServiceSwitchSource;
}>): boolean {
    if (input.pendingSource === 'manual' && input.nextSource !== 'manual') {
        return false;
    }
    return true;
}

function createNoticeOccurrenceId(requestIdentity: string, target: ConnectedServiceSwitchTarget): string {
    return createHash('sha256')
        .update(JSON.stringify([requestIdentity, target.serviceId, target.groupId, target.profileId, target.generation]))
        .digest('hex');
}

function createDeferredPromise(signal: AbortSignal | undefined, matchesTarget: boolean): Readonly<{
    promise: Promise<unknown>;
    request: DeferredRequest;
}> {
    let resolve: ((result: unknown) => void) | null = null;
    let reject: ((error: unknown) => void) | null = null;
    const promise = new Promise<unknown>((promiseResolve, promiseReject) => {
        resolve = promiseResolve;
        reject = promiseReject;
    });
    return {
        promise,
        request: {
            signal,
            matchesTarget,
            resolve: (result) => resolve?.(result),
            reject: (error) => reject?.(error),
        },
    };
}

export type ConnectedServiceSwitchDeferralQueue = Readonly<{
    requestSwitch: (input: ConnectedServiceSwitchRequest) => Promise<unknown>;
    recordTurnLifecycleEvent: (input: Readonly<{
        sessionId: string;
        event: ConnectedServiceTurnLifecycleEvent;
        activeTurnIdWitness?: string | null;
    }>) => void | Promise<void>;
    recordForegroundStop: (sessionId: string) => void;
    subscribeForegroundStop: (sessionId: string, listener: () => void) => () => void;
    clearForegroundStop: (sessionId: string) => void;
    hasForegroundStop: (sessionId: string) => boolean;
    isTurnInFlight: (sessionId: string) => boolean;
    getTurnLifecycleState: (sessionId: string) => ConnectedServiceSwitchTurnLifecycleState;
    cancelSession: (sessionId: string, reason: 'session_terminated' | 'session_restarting') => Promise<void>;
    hasRunnerHeldSwitch: (sessionId: string) => boolean;
    keepAcknowledgedRunnerHeldSwitches: () => Promise<void>;
    cancelAll: (reason: 'daemon_shutdown') => Promise<void>;
}>;

export function createConnectedServiceSwitchDeferralQueue(
    params: ConnectedServiceSwitchDeferralQueueParams,
): ConnectedServiceSwitchDeferralQueue {
    const turnStateBySessionId = new Map<string, SessionTurnState>();
    const foregroundStopListeners = new Map<string, Set<() => void>>();
    const pendingAccounts = new Map<string, PendingSwitch>();
    const pendingModels = new Map<string, PendingSwitch>();
    const runnerProbes = new Map<string, Readonly<{
        decision: Promise<'busy' | 'resting' | 'cancelled'>;
        cancel: () => void;
    }>>();
    const pendingFor = (target: TurnDeferralTarget) => 'kind' in target ? pendingModels : pendingAccounts;

    const emit = (sessionId: string, event: unknown): void | Promise<void> => (
        params.emitSessionEvent?.(sessionId, event)
    );

    const readTurnState = (sessionId: string): SessionTurnState => {
        const existing = turnStateBySessionId.get(sessionId);
        if (existing) return existing;
        const created: SessionTurnState = {
            inFlight: false,
            lastEvent: null,
            hasProviderActivityThisTurn: false,
        };
        turnStateBySessionId.set(sessionId, created);
        return created;
    };

    const settlePending = (pending: PendingSwitch, action: 'resolve' | 'reject', error?: unknown): void => {
        if (pending.settled) return;
        pending.settled = true;
        pending.executionCancellation.abort();
        const pendingBySessionId = pendingFor(pending.target);
        if (pendingBySessionId.get(pending.sessionId) === pending) {
            pendingBySessionId.delete(pending.sessionId);
        }
        // Once the switch effect has landed, every later failure (completion-event admission,
        // session teardown, daemon shutdown) is missing EVIDENCE, not an
        // un-happened switch. Rejecting here would tell the caller the switch can be rolled back
        // over an effect it can no longer undo, so the post-effect witness wins at this one seam.
        const settledAction = pending.effectApplied ? 'resolve' : action;
        const requests = [...pending.requests];
        pending.requests.length = 0;
        for (const request of requests) {
            if (settledAction === 'resolve') {
                request.resolve(pending.selectedResult);
            } else {
                request.reject(error);
            }
        }
    };

    const admitPendingEvent = (pending: PendingSwitch, event: Readonly<Record<string, unknown>>): void => {
        if (pending.noticeOccurrenceId === null) return;
        const admission = emit(pending.sessionId, { ...event, occurrenceId: pending.noticeOccurrenceId });
        if (!admission) return;
        pending.admissionTail = pending.admissionTail.then(async () => await admission);
        void pending.admissionTail.catch((error) => {
            settlePending(pending, 'reject', error);
        });
    };

    const admitCompletedSwitch = (
        pending: PendingSwitch,
        reason: ConnectedServiceSwitchDeferralCompletionReason,
    ): void => {
        const result = pending.selectedResult;
        if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
            if (!('errorCode' in result) || result.errorCode !== 'switch_cancelled') return;
            reason = 'switch_cancelled';
        }
        admitPendingEvent(pending, {
            type: 'connected_service_account_switch_deferral_completed',
            policy: pending.policy,
            reason,
        });
    };

    const executePendingSwitch = async (
        pending: PendingSwitch,
        reason: ConnectedServiceSwitchDeferralCompletionReason,
        acknowledgeBoundary: (() => void) | undefined,
        heldAdmission?: SessionRunnerRestartAdmissionRelease,
    ): Promise<void> => {
        if (pending.settled || pending.executing || pending.executionCancellation.signal.aborted) return;
        // Claim execution synchronously, before the first await, so concurrent terminal events (or a
        // cancellation racing a terminal event) cannot both pass the guard and double-invoke runSwitch.
        pending.executing = true;
        try {
            const signal = heldAdmission
                ? AbortSignal.any([pending.executionCancellation.signal, heldAdmission.signal])
                : pending.executionCancellation.signal;
            pending.selectedResult = await pending.runSwitch(signal, acknowledgeBoundary, heldAdmission);
            pending.effectApplied = true;
            if (pending.settled) return;
            admitCompletedSwitch(pending, reason);
            await pending.admissionTail;
            settlePending(pending, 'resolve');
        } catch (error) {
            if (pending.settled) return;
            settlePending(pending, 'reject', error);
        }
    };

    const rejectPending = async (
        pending: PendingSwitch,
        reason: Extract<ConnectedServiceSwitchDeferralCompletionReason, 'session_terminated' | 'daemon_shutdown'>,
    ): Promise<void> => {
        if (pending.settled) return;
        pending.executionCancellation.abort();
        admitPendingEvent(pending, {
            type: 'connected_service_account_switch_deferral_completed',
            policy: pending.policy,
            reason,
        });
        await pending.admissionTail;
        const error = new ConnectedServiceSwitchDeferralConflictError({
            code: reason,
            message: `Connected-service deferred switch cancelled: ${reason}`,
        });
        settlePending(pending, 'reject', error);
    };

    const switchCancelled = () => new ConnectedServiceSwitchDeferralConflictError({
        code: 'switch_cancelled',
        message: 'Connected-service deferred switch was cancelled',
    });

    const rejectSupersededPending = async (pending: PendingSwitch): Promise<void> => {
        if (pending.settled) return;
        pending.executionCancellation.abort();
        admitPendingEvent(pending, {
            type: 'connected_service_account_switch_deferral_completed',
            policy: pending.policy,
            reason: 'switch_cancelled',
        });
        await pending.admissionTail;
        settlePending(pending, 'reject', switchCancelled());
    };

    const shouldRunImmediately = (input: ConnectedServiceSwitchRequest): boolean => {
        if (params.disableDeferral) return true;
        const state = readTurnState(input.sessionId);
        if (input.policy === 'defer_until_idle') {
            return state.inFlight !== true;
        }
        return state.inFlight !== true;
    };

    const joinPending = async (pending: PendingSwitch, signal: AbortSignal | undefined, matchesTarget: boolean): Promise<unknown> => {
        if (pending.runnerHold && pending.selectedResult !== undefined) return pending.runnerHold.receipt;
        const { promise, request } = createDeferredPromise(signal, matchesTarget);
        pending.requests.push(request);
        const withdraw = () => {
            if (pending.settled || pending.effectApplied
                || (pending.runnerHold && pending.selectedResult !== undefined)) return;
            if (!pending.executing) {
                pending.requests.splice(pending.requests.indexOf(request), 1);
                request.reject(switchCancelled());
            }
            // Only requests for this target can keep its switch alive. An automatic
            // request waiting behind a different manual target is a passive join.
            if (pending.requests.some(waiter => waiter.matchesTarget && !waiter.signal?.aborted)) return;
            if (pending.executing) {
                // Let the selected callback settle. The restart owner observes the signal
                // at the effect boundary and keeps its resulting receipt if it committed.
                pending.executionCancellation.abort();
            } else {
                settlePending(pending, 'reject', switchCancelled());
                admitPendingEvent(pending, {
                    type: 'connected_service_account_switch_deferral_completed',
                    policy: pending.policy,
                    reason: 'switch_cancelled',
                });
            }
        };
        signal?.addEventListener('abort', withdraw, { once: true });
        try {
            return await promise;
        } finally {
            signal?.removeEventListener('abort', withdraw);
        }
    };

    const probeRunner = async (
        sessionId: string,
        input: ConnectedServiceSwitchRequest,
        hold: RunnerHeldSwitch,
        probe: NonNullable<RunnerHeldSwitch['probe']>,
    ): Promise<unknown> => {
        const previous = runnerProbes.get(sessionId);
        if (previous) {
            const decision = await previous.decision;
            if (input.signal?.aborted) throw switchCancelled();
            if (decision === 'resting') return await input.runSwitch(input.signal);
            return await requestSwitch(input);
        }
        if (!probe.canStart()) return await input.runSwitch(input.signal);

        const controller = new AbortController();
        const decision = Promise.withResolvers<'busy' | 'resting' | 'cancelled'>();
        const cancel = () => controller.abort();
        const probing = { decision: decision.promise, cancel };
        runnerProbes.set(sessionId, probing);
        input.signal?.addEventListener('abort', cancel, { once: true });
        const finishProbe = (result: 'busy' | 'resting' | 'cancelled') => {
            if (runnerProbes.get(sessionId) === probing) runnerProbes.delete(sessionId);
            input.signal?.removeEventListener('abort', cancel);
            decision.resolve(result);
        };

        const result = Promise.withResolvers<unknown>();
        let busy = false;
        // The real queue takes custody synchronously on the receiving runner's
        // busy receipt. The same RPC attempt remains live through the boundary.
        const admission = Promise.resolve().then(() => probe.prepare(controller.signal, () => {
            if (controller.signal.aborted || busy) return;
            busy = true;
            let adopted = false;
            const selected = requestSwitch({
                ...input,
                runnerHold: { ...hold, probe: undefined, run: async (run) => {
                    adopted = true;
                    run.signal.addEventListener('abort', cancel, { once: true });
                    if (run.signal.aborted) cancel();
                    try {
                        return await withConnectedServiceRunnerHold(run, async (_signal, acknowledge) => {
                            acknowledge();
                            return await admission;
                        }, probe.onReleaseFailure);
                    } finally {
                        run.signal.removeEventListener('abort', cancel);
                        cancel();
                    }
                } },
            });
            result.resolve(selected.finally(() => { if (!adopted) cancel(); }));
            finishProbe('busy');
        }));
        void (async () => {
            try {
                const ready = await admission.catch((error: unknown) => {
                    if (!busy && error instanceof SessionRunnerRestartAdmissionUnsupportedError) return null;
                    throw error;
                });
                if (busy) return;
                await ready?.().catch(() => probe.onReleaseFailure?.());
                if (controller.signal.aborted) throw switchCancelled();
                // Enter the normal Session transition before releasing followers.
                // Each resting choice queues its own effect in arrival order.
                result.resolve(input.runSwitch(input.signal));
                finishProbe('resting');
            } catch (error) {
                if (busy) return; // The selected runner-held switch owns settlement.
                result.reject(error);
                finishProbe('cancelled');
            }
        })();
        return await result.promise;
    };

    const requestSwitch = async (input: ConnectedServiceSwitchRequest): Promise<unknown> => {
        const sessionId = String(input.sessionId ?? '').trim();
        if (!sessionId) return;
        if (input.signal?.aborted) throw switchCancelled();
        const target = 'kind' in input.target ? input.target : normalizeTarget(input.target);
        const pendingBySessionId = pendingFor(target);
        const pending = pendingBySessionId.get(sessionId);
        const probe = input.runnerHold?.probe;
        if (input.runnerHold && probe && !pending?.runnerHold) {
            return await probeRunner(sessionId, input, input.runnerHold, probe);
        }
        if (!input.runnerHold && !pending?.runnerHold && !input.waitForRunBoundary && shouldRunImmediately(input)) {
            return await input.runSwitch(input.signal);
        }
        if (pending?.runnerHold && input.runnerHold && !pending.settled && !pending.executionCancellation.signal.aborted) {
            const sameSelection = pending.runnerHold.credentialRevision === input.runnerHold.credentialRevision
                && isDeepStrictEqual(pending.target, target);
            if (pending.executing && !sameSelection) throw switchCancelled();
            // The same exact runner is still held. Only the selected effect changes.
            if (!sameSelection) {
                for (const waiter of pending.requests.splice(0)) waiter.reject(switchCancelled());
                pending.target = target;
                pending.runSwitch = input.runSwitch;
                pending.runnerHold = input.runnerHold;
                if (pending.noticeOccurrenceId !== null && !('kind' in target)) {
                    pending.noticeOccurrenceId = createNoticeOccurrenceId(input.requestIdentity, target);
                    admitPendingEvent(pending, {
                        type: 'connected_service_account_switch_deferral_superseded',
                        policy: pending.policy,
                        ...input.announcedSwitch,
                    });
                }
            }
            return await joinPending(pending, input.signal, true);
        }
        // A person's runner hold takes over a queued automatic move even for
        // the same target, so the acknowledgement carries manual input custody.
        const replacesQueuedAutomatic = pending?.source === 'automatic' && !pending.executing
            && input.source === 'manual' && input.runnerHold !== undefined;
        if (pending && isDeepStrictEqual(pending.target, target) && !replacesQueuedAutomatic) {
            return await joinPending(pending, input.signal, true);
        }
        if (pending && !('kind' in pending.target) && !('kind' in target)
            && isOlderGeneration({ pending: pending.target, next: target })) {
            throw new ConnectedServiceSwitchDeferralConflictError({
                code: 'group_generation_conflict',
                message: 'Connected-service switch generation is older than pending deferred switch',
            });
        }
        if (pending && !shouldReplacePending({ pendingSource: pending.source, nextSource: input.source })) {
            return await joinPending(pending, input.signal, false);
        }

        const selected: PendingSwitch = {
            sessionId,
            policy: input.policy,
            source: input.source,
            target,
            noticeOccurrenceId: 'kind' in target || input.announceAccountSwitch === false ? null
                : createNoticeOccurrenceId(input.requestIdentity, target),
            runnerHold: input.runnerHold,
            waitingForRunBoundary: input.waitForRunBoundary !== undefined,
            runSwitch: input.runSwitch,
            executionCancellation: new AbortController(),
            requests: [],
            settled: false,
            executing: false,
            effectApplied: false,
            selectedResult: undefined,
            admissionTail: Promise.resolve(),
        };
        pendingBySessionId.set(sessionId, selected);
        if ('onDeferred' in input.runSwitch && typeof input.runSwitch.onDeferred === 'function') input.runSwitch.onDeferred();
        const result = joinPending(selected, input.signal, true);
        if (input.runnerHold) {
            void runWithRunnerHold(selected, input.runnerHold);
        }
        if (input.waitForRunBoundary) {
            const signal = selected.executionCancellation.signal;
            void input.waitForRunBoundary(signal).then(() => {
                if (signal.aborted) return;
                selected.waitingForRunBoundary = false;
                if (shouldRunImmediately(input)) return applyAtBoundary(sessionId);
            }, (error) => {
                if (signal.aborted) return;
                settlePending(selected, 'reject', error);
                if (shouldRunImmediately(input)) return applyAtBoundary(sessionId);
            });
        }
        if (pending) {
            void rejectSupersededPending(pending).catch((error) => {
                settlePending(pending, 'reject', error);
            });
            // Written after the cancellation: the newest event says which account is waiting now.
            admitPendingEvent(pending, {
                type: 'connected_service_account_switch_deferral_superseded',
                policy: input.policy,
                ...input.announcedSwitch,
            });
        }
        if (!pending?.noticeOccurrenceId) {
            admitPendingEvent(selected, {
                type: 'connected_service_account_switch_deferred',
                policy: input.policy,
                awaitingBoundary: input.policy === 'defer_until_turn_boundary',
                ...input.announcedSwitch,
            });
        }
        return await result;
    };

    const runWithRunnerHold = async (pending: PendingSwitch, hold: RunnerHeldSwitch): Promise<void> => {
        try {
            const result = await hold.run({
                signal: pending.executionCancellation.signal,
                acknowledge: () => {
                    if (pending.settled || pending.executionCancellation.signal.aborted) return;
                    // The selected callback is now owned by the daemon and can outlive every waiter.
                    pending.selectedResult = pending.runnerHold?.receipt;
                    for (const request of pending.requests.splice(0)) request.resolve(pending.selectedResult);
                },
                apply: async (signal, admission) => {
                    if (pending.settled || pending.executionCancellation.signal.aborted) throw switchCancelled();
                    pending.executing = true;
                    const applied = await pending.runSwitch(signal, undefined, admission);
                    // A planned account restart settles the model with the retiring runner.
                    // If the runner remains, apply the model before releasing its input hold.
                    const model = pendingModels.get(pending.sessionId);
                    if (model && !admission.signal.aborted) {
                        await executePendingSwitch(model, 'completed_at_boundary', undefined, admission);
                    }
                    return applied;
                },
            });
            if (pending.settled) return;
            const acknowledged = pending.selectedResult !== undefined;
            pending.selectedResult = result;
            pending.effectApplied = true;
            admitCompletedSwitch(pending, 'completed_at_boundary');
            await pending.admissionTail.catch(() => undefined);
            settlePending(pending, 'resolve');
            if (acknowledged) await pending.runnerHold?.onSettledAfterAcknowledgement(result);
        } catch (error) {
            if (pending.settled) return;
            const acknowledged = pending.selectedResult !== undefined;
            settlePending(pending, 'reject', error);
            if (acknowledged) await pending.runnerHold?.onSettledAfterAcknowledgement(error);
        } finally {
            const model = pendingModels.get(pending.sessionId);
            if (model && !pendingAccounts.has(pending.sessionId) && !isTurnInFlight(pending.sessionId)) {
                await executePendingSwitch(model, 'completed_at_boundary', undefined);
            }
        }
    };

    const applyAtBoundary = (sessionId: string): void | Promise<void> => {
        const account = pendingAccounts.get(sessionId);
        // A receiving hold or an active Run still owns the account boundary.
        if (account?.runnerHold || account?.waitingForRunBoundary) return;
        const model = pendingModels.get(sessionId);
        if ((!account && !model) || account?.executing || model?.executing) return;

        const admission = Promise.withResolvers<void>();
        const apply = async (): Promise<void> => {
            // Stop ends the answer; the account and model the person chose still apply.
            if (account) await executePendingSwitch(account, 'completed_at_boundary', admission.resolve);
            // An accepted account restart settles the held model; the replacement reads saved intent.
            if (model) await executePendingSwitch(model, 'completed_at_boundary', admission.resolve);
        };
        void apply().finally(admission.resolve);
        return admission.promise;
    };

    const recordTurnLifecycleEvent = (input: Readonly<{
        sessionId: string;
        event: ConnectedServiceTurnLifecycleEvent;
        activeTurnIdWitness?: string | null;
    }>): void | Promise<void> => {
        const sessionId = String(input.sessionId ?? '').trim();
        if (!sessionId) return;
        const state = readTurnState(sessionId);
        // A terminal receipt from the outgoing runner cannot erase a foreground Stop.
        if (state.lastEvent !== 'foreground_stop_requested' || input.event === 'task_started') {
            state.lastEvent = input.event;
        }
        if (input.event === 'prompt_or_steer' || input.event === 'task_started') {
            state.inFlight = input.event === 'prompt_or_steer'
                ? input.activeTurnIdWitness !== null
                : true;
            if (input.event === 'prompt_or_steer') {
                state.hasProviderActivityThisTurn = false;
            }
            if (input.event === 'task_started') {
                state.hasProviderActivityThisTurn = true;
            }
            return;
        }
        state.inFlight = false;
        return applyAtBoundary(sessionId);
    };

    const isTurnInFlight = (sessionId: string): boolean => {
        const normalizedSessionId = String(sessionId ?? '').trim();
        if (!normalizedSessionId) return false;
        return turnStateBySessionId.get(normalizedSessionId)?.inFlight === true;
    };

    const getTurnLifecycleState = (sessionId: string): ConnectedServiceSwitchTurnLifecycleState => {
        const normalizedSessionId = String(sessionId ?? '').trim();
        if (!normalizedSessionId) {
            return {
                inFlight: false,
                lastEvent: null,
                hasProviderActivityThisTurn: false,
            };
        }
        const state = readTurnState(normalizedSessionId);
        return {
            inFlight: state.inFlight,
            lastEvent: state.lastEvent,
            hasProviderActivityThisTurn: state.hasProviderActivityThisTurn,
        };
    };

    const cancelSession = async (
        sessionId: string,
        reason: 'session_terminated' | 'session_restarting',
    ): Promise<void> => {
        const normalizedSessionId = String(sessionId ?? '').trim();
        if (!normalizedSessionId) return;
        const state = turnStateBySessionId.get(normalizedSessionId);
        if (state && (reason === 'session_restarting' || state.lastEvent === 'foreground_stop_requested')) {
            // The runner's exit closes the turn. Its foreground Stop still governs a
            // continuation that reaches Pending as the runner exits.
            state.inFlight = false;
            state.hasProviderActivityThisTurn = false;
        } else {
            turnStateBySessionId.delete(normalizedSessionId);
        }
        // A replaced runner ends its own check; the choice then applies to the next runner.
        if (reason !== 'session_restarting') runnerProbes.get(normalizedSessionId)?.cancel();
        const account = pendingAccounts.get(normalizedSessionId);
        const model = pendingModels.get(normalizedSessionId);
        if (reason === 'session_restarting') {
            // Retirement may land inside the selected callback. Let that execution publish its
            // result before resolving joined callers; unexecuted requests remain passive.
            if (account && !account.executing) settlePending(account, 'resolve');
            if (model && !model.executing) settlePending(model, 'resolve');
            return;
        }
        await Promise.all([
            account && !(account.runnerHold && account.executing) && rejectPending(account, reason),
            model && rejectPending(model, reason),
        ]);
    };

    const keepAcknowledgedRunnerHeldSwitches = async (): Promise<void> => {
        await Promise.all([...pendingAccounts.values()].map(async pending => {
            const hold = pending.runnerHold;
            if (!hold || pending.selectedResult === undefined) return;
            // Take over settlement so the held attempt cannot publish a second outcome.
            settlePending(pending, 'resolve');
            await hold.onSettledAfterAcknowledgement(await hold.keepOnShutdown());
        }));
    };

    const cancelAll = async (reason: 'daemon_shutdown'): Promise<void> => {
        const pendingEntries = [...pendingAccounts.values(), ...pendingModels.values()];
        turnStateBySessionId.clear();
        for (const probe of runnerProbes.values()) probe.cancel();
        await Promise.all(pendingEntries.map(async (pending) => await rejectPending(pending, reason)));
    };

    return {
        requestSwitch,
        hasRunnerHeldSwitch: (sessionId: string) => pendingAccounts.get(sessionId)?.runnerHold !== undefined,
        recordTurnLifecycleEvent,
        recordForegroundStop: (sessionId) => {
            readTurnState(sessionId).lastEvent = 'foreground_stop_requested';
            for (const listener of foregroundStopListeners.get(sessionId) ?? []) listener();
        },
        subscribeForegroundStop: (sessionId, listener) => {
            const listeners = foregroundStopListeners.get(sessionId) ?? new Set<() => void>();
            listeners.add(listener);
            foregroundStopListeners.set(sessionId, listeners);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) foregroundStopListeners.delete(sessionId);
            };
        },
        clearForegroundStop: (sessionId) => {
            const state = turnStateBySessionId.get(sessionId);
            if (state?.lastEvent === 'foreground_stop_requested') state.lastEvent = null;
        },
        hasForegroundStop: (sessionId) => turnStateBySessionId.get(sessionId)?.lastEvent === 'foreground_stop_requested',
        isTurnInFlight,
        getTurnLifecycleState,
        cancelSession,
        keepAcknowledgedRunnerHeldSwitches,
        cancelAll,
    };
}
