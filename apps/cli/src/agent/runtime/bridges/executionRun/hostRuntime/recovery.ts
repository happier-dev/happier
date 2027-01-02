import { randomUUID } from 'node:crypto';
import { readConnectedServiceRuntimeFailureFromDiagnostic } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import type {
    AgentExecutionRunConversationEventV1,
    AgentSessionOpenRequest,
    AgentSessionRuntime,
    AgentSessionRuntimeEvent,
    AgentSessionSendRequest,
    AgentLaunchEnvironment,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { readAgentSessionProviderIdentityConflict } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';
import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isTemporaryThrottleRecoveryFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { ExecutionRunHostRuntimeEvent } from '../executionRunHostRuntime';
import { logger } from '@/ui/logger';
import { readExecutionRunProviderRefusal } from '../errors';

type FailedTurn = Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>;
type TerminalTurn = Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>;
type RecoveryPreparation = NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']>;
type RecoveryWaiting = Extract<ExecutionRunHostRuntimeEvent, { kind: 'recovery-waiting' }>;
export type RecoveryProgress = RecoveryWaiting | Extract<ExecutionRunHostRuntimeEvent, { kind: 'recovery-wait-ended' | 'recovery-released' }>;

export function canReplayFirstInputWithoutIdentity(diagnostic: FailedTurn['diagnostic']): boolean {
    const failure = readConnectedServiceRuntimeFailureFromDiagnostic(diagnostic);
    return failure?.kind === 'usage_limit' && failure.quotaScope === 'account' && failure.resetsAtMs !== null;
}

export function recordsNativeConversationWork(event: AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1): boolean {
    return event.kind === 'message-delta' || event.kind === 'tool-call' || event.kind === 'tool-progress'
        || event.kind === 'tool-result' || event.kind === 'file-edit' || event.kind === 'turn-complete'
        || (event.kind === 'transcript-message-committed' && event.role !== 'user');
}

export function projectNativeRecoveryRefusal(error: unknown): FailedTurn['diagnostic'] | undefined {
    if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') return undefined;
    const failureCause = readSessionRuntimeFailureCause(error);
    const providerError = readExecutionRunProviderRefusal(error);
    return {
        code: failureCause?.code ?? error.code,
        message: error.message,
        severity: 'error',
        ...(failureCause || providerError ? { details: {
            ...(failureCause ? { failureCause } : {}), ...(providerError ? { providerError } : {}),
        } } : {}),
    };
}

export class NativeRuntimeRecoveryAttempt extends AbortController {
    readonly continuationInputId = `runtime-continuation:${randomUUID()}`;
    private waiting: RecoveryWaiting | null = null;
    private settled: Promise<void> = Promise.resolve();

    start(effect: () => Promise<void>): Promise<void> {
        this.settled = Promise.resolve().then(effect);
        return this.settled;
    }

    afterSettled(effect: () => void): void {
        void this.settled.then(effect, effect);
    }

    readWaiting(): RecoveryWaiting | null {
        return this.signal.aborted ? null : this.waiting;
    }

    beginWaiting(event: RecoveryWaiting): void {
        this.waiting = event;
    }

    endWaiting(publish?: (event: RecoveryProgress) => void): void {
        const waiting = this.waiting;
        this.waiting = null;
        if (waiting) publish?.({ kind: 'recovery-wait-ended', turnId: waiting.turnId });
    }
}

/** Scope adapters retain identity/event correlation; the recovery effect order is shared. */
export async function continueNativeRuntimeAfterFailure(params: Readonly<{
    input: Parameters<RecoveryPreparation>[0];
    prepare: RecoveryPreparation;
    turnId: string;
    originalText: string;
    reachedAgent: boolean;
    attempt: NativeRuntimeRecoveryAttempt;
    onRecoveryProgress(event: RecoveryProgress): void;
    retireNative(): Promise<void>;
    resumeNative(environment: AgentLaunchEnvironment | undefined): Promise<void>;
    sendContinuation(input: string): Promise<void>;
}>, canContinue = true): Promise<boolean> {
    const { signal } = params.input;
    try {
        const result = await params.prepare({
            ...params.input,
            onRecoveryWaiting(recovery) {
                if (signal.aborted) return;
                const kind = readConnectedServiceRuntimeFailureFromDiagnostic(params.input.diagnostic)?.kind;
                const reason = kind === 'capacity' || kind === 'rate_limit' || kind === 'usage_limit' || kind === 'temporary_throttle'
                    ? kind : isTemporaryThrottleRecoveryFingerprint(recovery.issueFingerprint) ? 'temporary_throttle' : 'usage_limit';
                const event = {
                    kind: 'recovery-waiting', turnId: params.turnId, recovery, reason,
                    providerSessionId: params.input.providerSessionId,
                    interruptedInput: {
                        continuationInputId: params.attempt.continuationInputId,
                        turnId: params.turnId, text: params.originalText, reachedAgent: params.reachedAgent,
                    },
                } as const;
                params.attempt.beginWaiting(event);
                params.onRecoveryProgress(event);
            },
        });
        signal.throwIfAborted();
        if (!canContinue || result.status !== 'continue') return false;
        if (params.attempt.readWaiting()) {
            const writes: Promise<void>[] = [];
            params.onRecoveryProgress({ kind: 'recovery-released', turnId: params.turnId,
                checkpoint: write => { writes.push(write); },
            });
            await Promise.all(writes);
            signal.throwIfAborted();
        }
        await params.retireNative();
        signal.throwIfAborted();
        const environment = await result.prepareResume();
        // Even after Stop: resumeNative keeps the prepared sign-in for the next message, then stops itself.
        await params.resumeNative(environment);
        signal.throwIfAborted();
        result.onResumed?.();
        await params.sendContinuation(result.input);
        return true;
    } finally {
        params.attempt.endWaiting(params.onRecoveryProgress);
    }
}

/**
 * One native conversation carrier for finite and retained Runs. Policy, waits,
 * credential selection and continuation text belong to the daemon recovery
 * owner; this carrier retains the native conversation and the caller's turn.
 */
export function createRecoveringAgentSessionRuntime(params: Readonly<{
    session: AgentSessionRuntime;
    request: AgentSessionOpenRequest;
    openSession(request: AgentSessionOpenRequest): Promise<AgentSessionRuntime>;
    recover: NonNullable<CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery']>;
    onTurnCompleted?: () => Promise<void>;
    onRecoveryProgress?: (event: RecoveryProgress) => void;
    signal: AbortSignal;
}>, send: (session: AgentSessionRuntime, ...args: Parameters<AgentSessionRuntime['send']>) => ReturnType<AgentSessionRuntime['send']> =
    (session, ...args) => session.send(...args),
    supportsResume = true,
): AgentSessionRuntime & Readonly<{
    readRecoveryWaiting(): RecoveryWaiting | null;
    retainOriginalTextForNextSend(text: string): void;
}> {
    let session = params.session;
    let request = params.request;
    let providerSessionId = request.kind === 'resume' ? request.providerSessionId : null;
    let subscription: ReturnType<AgentSessionRuntime['watch']> | null = null;
    let admittedSource: AgentSessionRuntime | null = null;
    let activeInput: AgentSessionSendRequest | null = null;
    let activeOriginalText: string | null = null;
    let originalTextForNextSend: string | undefined;
    let hasNativeWork = false;
    let activeInputReachedAgent = false;
    let nativeTurnId: string | null = null;
    let outwardAgentTurnId: string | undefined;
    let nativeInputIds: readonly string[] = [];
    let continuing = false;
    let recovery: NativeRuntimeRecoveryAttempt | null = null;
    let identityFailure: FailedTurn['diagnostic'] | null = null;
    let sequence = 0;
    let disposed = false;
    const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
    const initialEvents: AgentSessionRuntimeEvent[] = [];
    let watched = false;

    const publish = (event: AgentSessionRuntimeEvent): void => {
        if (disposed) return;
        const published = { ...event, sequence: ++sequence };
        if (!watched) initialEvents.push(published);
        for (const listener of listeners) listener(published);
    };
    const project = (event: AgentSessionRuntimeEvent): AgentSessionRuntimeEvent => {
        if (activeInput && 'turnId' in event && event.turnId === nativeTurnId) {
            const projected = { ...event, turnId: activeInput.delivery.turnId };
            if ('agentTurnId' in projected && typeof projected.agentTurnId === 'string') {
                if (!continuing && projected.kind === 'turn-agent-id-observed') {
                    outwardAgentTurnId = projected.agentTurnId;
                }
                outwardAgentTurnId ??= projected.agentTurnId;
                if (continuing) projected.agentTurnId = outwardAgentTurnId;
            }
            return projected;
        }
        if (activeInput && event.kind === 'input-accepted' && event.delivery.turnId === nativeTurnId) {
            return { ...event, delivery: { ...event.delivery, turnId: activeInput.delivery.turnId } };
        }
        return event;
    };
    const settle = async (event: TerminalTurn): Promise<void> => {
        const projected = project(event);
        activeInput = null;
        activeOriginalText = null;
        nativeInputIds = [];
        continuing = false;
        if (event.kind === 'turn-complete') await params.onTurnCompleted?.().catch(() => undefined);
        publish(projected);
    };

    const settleRecoveryInterruption = (event: Exclude<TerminalTurn, { kind: 'turn-complete' }>): void => {
        void settle(event);
        if (!admittedSource) {
            publish({ kind: 'runtime-ended', cause: 'processExited', retryable: true, sequence: 0,
                sessionId: request.sessionId, emittedAtMs: Date.now() });
        }
    };

    const recover = async (failure: FailedTurn, attempt: NativeRuntimeRecoveryAttempt, nativeIdentity: string | null,
        canContinue: boolean): Promise<void> => {
        const interrupted = activeInput;
        if (!interrupted) return;
        const signal = AbortSignal.any([params.signal, attempt.signal]);
        try {
            const recovered = await continueNativeRuntimeAfterFailure({
                input: {
                    diagnostic: failure.diagnostic,
                    providerSessionId: nativeIdentity,
                    interruptedOriginId: failure.turnId,
                    signal,
                },
                prepare: canContinue ? params.recover : input => params.recover(input, 'provider_refusal_only'),
                turnId: interrupted.delivery.turnId,
                originalText: activeOriginalText ?? interrupted.input.text,
                reachedAgent: nativeIdentity !== null && activeInputReachedAgent,
                attempt,
                onRecoveryProgress(event) {
                    if (event.kind === 'recovery-waiting') {
                        logger.infoFile('[NativeAgentSession] Recovery phase', {
                            phase: 'recovery_waiting', turnId: event.turnId,
                            nativeFailureAtMs: failure.emittedAtMs, armedAtMs: event.recovery.armedAtMs,
                        });
                    }
                    params.onRecoveryProgress?.(event);
                },
                async retireNative() {
                    // Release the native writer before rematerializing account state.
                    admittedSource = null;
                    subscription?.dispose();
                    subscription = null;
                    await session.dispose('runtime_recovery');
                },
                async resumeNative(launchEnvironment) {
                    signal.throwIfAborted();
                    const reopenedRequest: AgentSessionOpenRequest = {
                        ...(nativeIdentity === null ? request : { ...request, kind: 'resume', providerSessionId: nativeIdentity }),
                        ...(launchEnvironment ? { launchEnvironment } : {}),
                    };
                    const resumed = await params.openSession(reopenedRequest);
                    if (signal.aborted || disposed || recovery !== attempt) {
                        await resumed.dispose('runtime_recovery');
                        return;
                    }
                    request = reopenedRequest;
                    session = resumed;
                    identityFailure = null;
                    const conflict = bind(session, nativeIdentity ?? undefined);
                    if (conflict) throw Object.assign(new Error(conflict.code), { code: conflict.code });
                },
                async sendContinuation(input) {
                    nativeTurnId = `${interrupted.delivery.turnId}:${attempt.continuationInputId}`;
                    nativeInputIds = [attempt.continuationInputId];
                    continuing = true;
                    const sent = await send(session, {
                        input: nativeIdentity === null ? interrupted.input : { text: input },
                        inputIds: [nativeInputIds[0]!],
                        delivery: { kind: 'newTurn', turnId: nativeTurnId },
                        ...(interrupted.causalPermissionAuthority ? { causalPermissionAuthority: interrupted.causalPermissionAuthority } : {}),
                    }, { signal });
                    if (recovery === attempt) recovery = null;
                    if (sent.status !== 'admitted' && !signal.aborted && activeInput === interrupted && recovery === null) {
                        settle({ ...failure, diagnostic: sent.diagnostic });
                    }
                },
            }, canContinue);
            if (!recovered && recovery === attempt && activeInput === interrupted) {
                recovery = null;
                settle(failure);
            }
        } catch (error) {
            if (disposed || attempt.signal.aborted || (recovery !== null && recovery !== attempt) || activeInput !== interrupted) return;
            recovery = null;
            const diagnostic = projectNativeRecoveryRefusal(error) ?? failure.diagnostic;
            settleRecoveryInterruption({ ...failure, diagnostic });
        }
    };

    function bind(source: AgentSessionRuntime, expectedProviderSessionId?: string): FailedTurn['diagnostic'] | null {
        admittedSource = source;
        // Resume admission concerns this source's first identity, not the
        // identity retained from the runtime it replaces.
        let observedProviderSessionId: string | null = null;
        subscription = source.watch(event => {
            if (disposed || admittedSource !== source) return;
            if (event.kind === 'provider-session-id') {
                const conflict = readAgentSessionProviderIdentityConflict({
                    expectedProviderSessionId,
                    providerSessionId: observedProviderSessionId,
                    event,
                });
                if (conflict) {
                    identityFailure = conflict;
                    admittedSource = null;
                    recovery?.abort(new Error(conflict.code));
                    recovery = null;
                    if (activeInput && nativeTurnId) void settle({
                        kind: 'turn-failed', turnId: nativeTurnId, sequence: event.sequence,
                        sessionId: event.sessionId, emittedAtMs: event.emittedAtMs, diagnostic: conflict,
                    });
                    return;
                }
                observedProviderSessionId = providerSessionId = event.providerSessionId;
            }
            if (recovery && event.kind === 'runtime-ended') {
                recovery.afterSettled(() => {
                    if (admittedSource === source) publish(event);
                });
                return;
            }
            const correlatedInput = 'inputIds' in event && event.inputIds.length === nativeInputIds.length
                && event.inputIds.every(id => nativeInputIds.includes(id));
            if (continuing && recovery && !nativeInputIds.includes(recovery.continuationInputId)
                && (correlatedInput || ('turnId' in event && event.turnId === nativeTurnId))) return;
            if (correlatedInput && (event.kind === 'input-rejected' || event.kind === 'input-custody-unknown' || event.kind === 'input-delivery-failed')) {
                recovery?.abort(new Error('Native input admission failed'));
                recovery = null;
                if (continuing) {
                    void settle({ kind: 'turn-failed', turnId: nativeTurnId!, sequence: event.sequence,
                        sessionId: event.sessionId, emittedAtMs: event.emittedAtMs,
                        diagnostic: event.kind === 'input-rejected' ? event.diagnostic : event.issue });
                } else {
                    // Custody outcomes stay authoritative even if the provider
                    // subsequently emits a failure for this unaccepted turn.
                    activeInput = null;
                    nativeInputIds = [];
                    publish(event);
                }
                return;
            }
            if (continuing && event.kind === 'input-accepted' && correlatedInput) {
                const accepted = recovery;
                recovery = null;
                accepted?.endWaiting(params.onRecoveryProgress);
                return;
            }
            if (event.kind === 'input-accepted' && correlatedInput) activeInputReachedAgent = true;
            if (continuing && event.kind === 'turn-start' && event.turnId === nativeTurnId) return;
            if (event.kind === 'turn-failed' && !activeInput && event.turnId === nativeTurnId) return;
            if (recordsNativeConversationWork(event)) hasNativeWork = true;
            if (event.kind === 'turn-failed' && event.turnId === nativeTurnId && activeInput) {
                if (recovery && !nativeInputIds.includes(recovery.continuationInputId)) return;
                const nativeIdentity = providerSessionId;
                // Prompt admission is separate from the provider doing work on it.
                const canContinue = supportsResume && (nativeIdentity !== null
                    || (request.kind === 'create' && !hasNativeWork && canReplayFirstInputWithoutIdentity(event.diagnostic)));
                const previous = recovery;
                const attempt = new NativeRuntimeRecoveryAttempt();
                recovery = attempt;
                previous?.endWaiting(params.onRecoveryProgress);
                previous?.abort(new Error('Native continuation failed'));
                void attempt.start(() => recover(event, attempt, nativeIdentity, canContinue));
                return;
            }
            if ((event.kind === 'turn-complete' || event.kind === 'turn-cancelled') && event.turnId === nativeTurnId) {
                settle(event);
                return;
            }
            publish(project(event));
        });
        if (identityFailure) {
            subscription.dispose();
            subscription = null;
        }
        return identityFailure;
    }
    bind(session, request.kind === 'resume' ? request.providerSessionId : undefined);

    return Object.freeze({
        readRecoveryWaiting: () => recovery?.readWaiting() ?? null,
        // Called synchronously by the host just before it sends the enriched input.
        retainOriginalTextForNextSend(text: string) { originalTextForNextSend = text; },
        get runtimeDescriptorV1() { return session.runtimeDescriptorV1; },
        get runtimeCapabilities() { return session.runtimeCapabilities; },
        get nativeGoalControlsSupported() { return session.nativeGoalControlsSupported; },
        get skillsDelivered() { return session.skillsDelivered; },
        get conversationRollback() { return session.conversationRollback; },
        get runtimeAuth() { return session.runtimeAuth; },
        ...(params.session.refreshSkills ? { refreshSkills: (...args: Parameters<NonNullable<AgentSessionRuntime['refreshSkills']>>) => session.refreshSkills!(...args) } : {}),
        ...(params.session.prepareTerminalPresentation ? { prepareTerminalPresentation: (...args: Parameters<NonNullable<AgentSessionRuntime['prepareTerminalPresentation']>>) => session.prepareTerminalPresentation!(...args) } : {}),
        ...(params.session.observeSourceTranscript ? { observeSourceTranscript: (...args: Parameters<NonNullable<AgentSessionRuntime['observeSourceTranscript']>>) => session.observeSourceTranscript!(...args) } : {}),
        ...(params.session.connectedServiceApplicationSettled ? { connectedServiceApplicationSettled: (...args: Parameters<NonNullable<AgentSessionRuntime['connectedServiceApplicationSettled']>>) => session.connectedServiceApplicationSettled!(...args) } : {}),
        ...(params.session.compact ? { compact: (...args: Parameters<NonNullable<AgentSessionRuntime['compact']>>) => session.compact!(...args) } : {}),
        ...(params.session.updateConfiguration ? {
            async updateConfiguration(update: Parameters<NonNullable<AgentSessionRuntime['updateConfiguration']>>[0], options?: Parameters<NonNullable<AgentSessionRuntime['updateConfiguration']>>[1]) {
                const result = await session.updateConfiguration!(update, options);
                if (result.status === 'applied') {
                    request = { ...request, configuration: update };
                }
                return result;
            },
        } : {}),
        async send(input: AgentSessionSendRequest, options?: Parameters<AgentSessionRuntime['send']>[1]) {
            const originalText = originalTextForNextSend;
            originalTextForNextSend = undefined;
            params.signal.throwIfAborted();
            if (identityFailure) return { status: 'rejected' as const, diagnostic: identityFailure, retryable: false };
            if (input.delivery.kind === 'steer') {
                const turnId = activeInput?.delivery.turnId === input.delivery.turnId ? nativeTurnId : null;
                return await send(session, turnId ? { ...input, delivery: { ...input.delivery, turnId } } : input, options);
            }
            activeInput = input;
            activeOriginalText = originalText ?? null;
            activeInputReachedAgent = false;
            outwardAgentTurnId = undefined;
            nativeTurnId = input.delivery.turnId;
            nativeInputIds = input.inputIds;
            continuing = false;
            return await send(session, input, options);
        },
        ...(params.session.cancel ? {
            async cancel(input: Parameters<NonNullable<AgentSessionRuntime['cancel']>>[0], options?: Parameters<NonNullable<AgentSessionRuntime['cancel']>>[1]) {
                if (recovery && activeInput?.delivery.turnId === input.turnId) {
                    const attempt = recovery;
                    recovery = null;
                    attempt.abort(new Error('Execution Run recovery cancelled'));
                    const emittedAtMs = Date.now();
                    settleRecoveryInterruption({ kind: 'turn-cancelled', turnId: nativeTurnId!, cause: input.reason === 'user' ? 'user' : 'hostShutdown', sequence: 0, sessionId: request.sessionId, emittedAtMs });
                    return { status: 'requested' as const, turnId: input.turnId };
                }
                const turnId = activeInput?.delivery.turnId === input.turnId ? nativeTurnId! : input.turnId;
                const result = await session.cancel!({ ...input, turnId }, options);
                return result.status === 'requested' && result.turnId === turnId ? { ...result, turnId: input.turnId } : result;
            },
        } : {}),
        watch(listener: (event: AgentSessionRuntimeEvent) => void) {
            if (!watched) {
                watched = true;
                for (const event of initialEvents.splice(0)) listener(event);
            }
            listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        },
        async dispose(reason?: Parameters<AgentSessionRuntime['dispose']>[0]) {
            if (disposed) return;
            disposed = true;
            recovery?.abort(new Error('Execution Run recovery disposed'));
            recovery = null;
            admittedSource = null;
            subscription?.dispose();
            listeners.clear();
            initialEvents.length = 0;
            await session.dispose(reason);
        },
    });
}
