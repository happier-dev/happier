import { describe, expect, it, vi } from 'vitest';
import { createAgentSessionTurnInvariant } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';
import type { AgentSessionRuntime, AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { createExecutionRunDiagnosticError, projectExecutionRunError } from '../errors';
import { ExecutionRunConnectedServicesError } from '../runtime/connectedServicesEnv';
import { createRecoveringAgentSessionRuntime } from './recovery';

type NativeEvent = AgentSessionRuntimeEvent extends infer E
    ? E extends AgentSessionRuntimeEvent ? Omit<E, 'sessionId' | 'sequence' | 'emittedAtMs'> : never : never;

function providerBoundary() {
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const emit = (event: NativeEvent) => listener?.({
        ...event, sessionId: 'run', sequence: ++sequence, emittedAtMs: sequence,
    });
    const send = vi.fn(async (_input: AgentSessionSendRequest) => ({ status: 'admitted' as const }));
    const cancel = vi.fn<NonNullable<AgentSessionRuntime['cancel']>>(async ({ turnId }) => {
        emit({ kind: 'turn-cancelled', turnId, cause: 'user' });
        return { status: 'requested', turnId };
    });
    const session: AgentSessionRuntime = {
        send, cancel,
        watch(next) {
            listener = next;
            emit({ kind: 'provider-session-id', providerSessionId: 'same-conversation' });
            return { dispose() { listener = undefined; } };
        },
        async dispose() {},
    };
    return { session, emit, send, cancel };
}

describe('Run recovery turn identity', () => {
    it('sends one continuation to a third account when the second fails before acceptance', async () => {
        const [first, second, third] = [providerBoundary(), providerBoundary(), providerBoundary()] as const;
        const replacements = [second.session, third.session];
        const pending = Promise.withResolvers<void>();
        const sentToSecond = Promise.withResolvers<AgentSessionSendRequest>();
        second.send.mockImplementationOnce(async input => {
            sentToSecond.resolve(input);
            await pending.promise;
            return { status: 'admitted' };
        });
        const waitEnded = vi.fn();
        const runtime = createRecoveringAgentSessionRuntime({
            session: first.session,
            openSession: async () => replacements.shift()!,
            request: { kind: 'create', sessionId: 'run', cwd: '/repo' },
            signal: new AbortController().signal,
            onRecoveryProgress(event) { if (event.kind === 'recovery-wait-ended') waitEnded(); },
            async recover({ onRecoveryWaiting }) {
                if (replacements.length === 2) onRecoveryWaiting?.({
                    v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:claude:turn:1:5000',
                    armedAtMs: 1, resetAtMs: 5000, nextCheckAtMs: 5000, attemptCount: 0, maxAttempts: 3, lastProbeError: null,
                    selectedAuth: { kind: 'group', serviceId: 'claude', groupId: 'pool', profileId: 'account-a' },
                });
                return { status: 'continue', input: 'Continue', prepareResume: async () => undefined };
            },
        });
        const failed = vi.fn();
        runtime.watch(event => { if (event.kind === 'turn-failed') failed(event); });
        try {
            const delivery = { kind: 'newTurn', turnId: 'outer' } as const;
            const failure = { kind: 'turn-failed', diagnostic: { code: 'usage_limit', severity: 'error' } } as const;
            await runtime.send({ input: { text: 'Start' }, inputIds: ['initial'], delivery });
            first.emit({ kind: 'input-accepted', inputIds: ['initial'], delivery });
            first.emit({ kind: 'turn-start', turnId: 'outer', startedBy: 'host' });
            first.emit({ ...failure, turnId: 'outer' });
            const secondInput = await sentToSecond.promise;
            expect(waitEnded).not.toHaveBeenCalled();
            second.emit({ ...failure, turnId: secondInput.delivery.turnId });
            expect(failed).not.toHaveBeenCalled();
            second.emit({ ...failure, turnId: secondInput.delivery.turnId });
            await vi.waitFor(() => expect(third.send).toHaveBeenCalledTimes(1));
            expect(third.send.mock.calls[0]?.[0].input.text).toBe('Continue');
            pending.resolve();
            await pending.promise;
            expect(waitEnded).toHaveBeenCalledTimes(1);
            expect(failed).not.toHaveBeenCalled();
        } finally {
            pending.resolve();
            await runtime.dispose();
        }
    });

    it('reports the materializer’s usage limit and reset for a refused continuation', async () => {
        const first = providerBoundary();
        const failureCause = { code: 'usage_limit', phase: 'client_start', failureReason: 'usage_limit',
            resetAtMs: 120_000 } as const;
        const runtime = createRecoveringAgentSessionRuntime({
            session: first.session,
            openSession: async () => { throw new Error('Materialization did not open the provider'); },
            request: { kind: 'create', sessionId: 'run', cwd: '/repo' },
            recover: async () => ({ status: 'continue', input: 'Continue', async prepareResume() {
                throw new ExecutionRunConnectedServicesError('Pool exhausted', 'no_eligible_member', undefined, failureCause);
            } }),
            signal: new AbortController().signal,
        });
        const failed = Promise.withResolvers<Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>>();
        runtime.watch(event => { if (event.kind === 'turn-failed') failed.resolve(event); });
        try {
            await runtime.send({ input: { text: 'Start' }, inputIds: ['initial'], delivery: { kind: 'newTurn', turnId: 'outer' } });
            first.emit({ kind: 'turn-start', turnId: 'outer', startedBy: 'host' });
            first.emit({ kind: 'turn-failed', turnId: 'outer', diagnostic: { code: 'usage_limit', severity: 'error' } });
            const event = await failed.promise;
            const report = projectExecutionRunError(createExecutionRunDiagnosticError(event.diagnostic, event.emittedAtMs, 'claude'));
            expect(report).toMatchObject({ code: 'usage_limit', runtimeIssueV1: { failureCause } });
        } finally {
            await runtime.dispose();
        }
    });

    it('does not open a second Gemini process when Stop wins during resume preparation', async () => {
        const first = providerBoundary();
        const resumed = providerBoundary();
        const openSession = vi.fn(async () => resumed.session);
        const preparationReached = Promise.withResolvers<void>();
        const releasePreparation = Promise.withResolvers<void>();
        const runtime = createRecoveringAgentSessionRuntime({
            session: first.session, openSession,
            request: { kind: 'create', sessionId: 'run', cwd: '/repo' },
            recover: async () => ({ status: 'continue', input: 'Continue', async prepareResume() {
                preparationReached.resolve();
                await releasePreparation.promise;
                return { values: { GEMINI_CLI_HOME: '/admitted-home' }, unset: [] };
            } }),
            signal: new AbortController().signal,
        });
        const events: AgentSessionRuntimeEvent[] = [];
        runtime.watch(event => events.push(event));
        try {
            await runtime.send({ input: { text: 'Start' }, inputIds: ['initial'], delivery: { kind: 'newTurn', turnId: 'outer' } });
            first.emit({ kind: 'turn-start', turnId: 'outer', startedBy: 'host' });
            first.emit({ kind: 'turn-failed', turnId: 'outer', diagnostic: { code: 'usage_limit', severity: 'error' } });
            await preparationReached.promise;
            await expect(runtime.cancel!({ turnId: 'outer', reason: 'user' })).resolves.toEqual({ status: 'requested', turnId: 'outer' });
            releasePreparation.resolve();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(events.filter(event => event.kind === 'turn-cancelled')).toEqual([expect.objectContaining({ turnId: 'outer' })]);
            expect(events.slice(-2)).toEqual([
                expect.objectContaining({ kind: 'turn-cancelled', turnId: 'outer' }),
                expect.objectContaining({ kind: 'runtime-ended', retryable: true }),
            ]);
            expect(openSession).not.toHaveBeenCalled();
            expect(resumed.send).not.toHaveBeenCalled();
        } finally {
            releasePreparation.resolve();
            await runtime.dispose();
        }
    });

    it.each([
        { liveReplacement: undefined, observeResumedId: true, expectedId: 'native-first' },
        { liveReplacement: 'native-rebound', observeResumedId: false, expectedId: 'native-rebound' },
    ])('settles the recovered host turn with its latest ID $expectedId', async ({ liveReplacement, observeResumedId, expectedId }) => {
        const first = providerBoundary();
        const resumed = providerBoundary();
        const runtime = createRecoveringAgentSessionRuntime({
            session: first.session,
            openSession: async () => resumed.session,
            request: { kind: 'create', sessionId: 'run', cwd: '/repo' },
            recover: async () => ({ status: 'continue', input: 'Continue', prepareResume: async () => undefined }),
            signal: new AbortController().signal,
        });
        const host = createAgentSessionTurnInvariant({ sessionId: 'run' });
        const completed = Promise.withResolvers<ReturnType<typeof host.observe>>();
        runtime.watch(event => {
            const observation = host.observe(event);
            if (event.kind === 'turn-complete') completed.resolve(observation);
        });
        try {
            const delivery = { kind: 'newTurn', turnId: 'outer' } as const;
            await runtime.send({ input: { text: 'Start' }, inputIds: ['initial'], delivery });
            first.emit({ kind: 'input-accepted', inputIds: ['initial'], delivery });
            first.emit({ kind: 'turn-start', turnId: 'outer', startedBy: 'host', agentTurnId: 'native-first' });
            if (liveReplacement) first.emit({ kind: 'turn-agent-id-observed', turnId: 'outer', agentTurnId: liveReplacement });
            expect(host.read().activeTurnId).toBe('outer');
            first.emit({ kind: 'turn-failed', turnId: 'outer', diagnostic: { code: 'usage_limit', severity: 'error' } });
            await vi.waitFor(() => expect(resumed.send).toHaveBeenCalledOnce());
            const { turnId } = resumed.send.mock.calls[0]![0].delivery;
            resumed.emit({ kind: 'turn-start', turnId, startedBy: 'host', agentTurnId: 'native-next' });
            if (observeResumedId) resumed.emit({ kind: 'turn-agent-id-observed', turnId, agentTurnId: 'native-next' });
            resumed.emit({ kind: 'turn-complete', turnId, agentTurnId: 'native-next' });
            await expect(completed.promise).resolves.toMatchObject({
                status: 'accepted',
                event: { turnId: 'outer', agentTurnId: expectedId },
            });
            expect(host.read().activeTurnId).toBeNull();
        } finally {
            await runtime.dispose();
        }
    });

    it.each(['turn-complete', 'turn-cancelled'] as const)('steers the continuation and projects %s onto the original turn', async terminal => {
        const first = providerBoundary();
        const resumed = providerBoundary();
        const openSession = vi.fn(async () => resumed.session);
        const runtime = createRecoveringAgentSessionRuntime({
            session: first.session, openSession,
            request: { kind: 'create', sessionId: 'run', cwd: '/repo' },
            recover: async () => ({ status: 'continue', input: 'Continue', prepareResume: async () => undefined }),
            signal: new AbortController().signal,
        });
        const events: AgentSessionRuntimeEvent[] = [];
        runtime.watch(event => events.push(event));
        try {
            await runtime.send({ input: { text: 'Start' }, inputIds: ['initial'], delivery: { kind: 'newTurn', turnId: 'outer' } });
            first.emit({ kind: 'turn-start', turnId: 'outer', startedBy: 'host' });
            first.emit({ kind: 'turn-failed', turnId: 'outer', diagnostic: { code: 'usage_limit', severity: 'error' } });
            await vi.waitFor(() => expect(resumed.send).toHaveBeenCalledOnce());
            const continuation = resumed.send.mock.calls[0]![0];
            const nativeTurnId = continuation.delivery.turnId;
            expect(nativeTurnId).not.toBe('outer');
            resumed.emit({ kind: 'turn-start', turnId: nativeTurnId, startedBy: 'host' });
            await runtime.send({ input: { text: 'Clarify' }, inputIds: ['steer-input'], delivery: { kind: 'steer', turnId: 'outer' } });
            expect(resumed.send.mock.calls[1]?.[0]).toMatchObject({
                inputIds: ['steer-input'], delivery: { kind: 'steer', turnId: nativeTurnId },
            });
            if (terminal === 'turn-cancelled') {
                await expect(runtime.cancel!({ turnId: 'outer', reason: 'user' })).resolves.toMatchObject({
                    status: 'requested', turnId: 'outer',
                });
                expect(resumed.cancel).toHaveBeenCalledWith({ turnId: nativeTurnId, reason: 'user' }, undefined);
            } else {
                resumed.emit({ kind: 'turn-complete', turnId: nativeTurnId });
            }
            await vi.waitFor(() => expect(events.filter(event => event.kind === terminal)).toEqual([
                expect.objectContaining({ turnId: 'outer' }),
            ]));
            expect(openSession).toHaveBeenCalledOnce();
            expect(events.filter(event => event.kind === 'turn-start')).toEqual([expect.objectContaining({ turnId: 'outer' })]);
        } finally {
            await runtime.dispose();
        }
    });
});
