import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { expect, it, vi } from 'vitest';
import type {
    AgentExecutionRunConversationEventV1,
    AgentExecutionRunConversationRuntimeV1,
    AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { createNativeAgentExecutionRunHostRuntime } from './nativeAgentExecutionRun';
import { readExecutionRunErrorCode } from './errors';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';

function createRetainedHost(
    provideConversation: () => AgentExecutionRunConversationRuntimeV1,
    recover?: CreateCliExecutionRunBackendParams['prepareRuntimeFailureRecovery'],
) {
    return createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(provideConversation) } },
        openRun: provideConversation,
        lease: { pluginId: 'fixture.native', pluginVersion: '1.0.0', agentId: 'fixture.native/default',
            localAgentId: 'default', occurrenceId: 'interaction-fixture', isCurrent: () => true },
        options: { cwd: '/repo', runId: 'native-interaction', scope: 'detached', backendId: 'fixture.native/default',
            permissionMode: 'read_only', start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
            prepareRuntimeFailureRecovery: recover },
        retainedSessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true },
        supportsResume: recover !== undefined,
    });
}

it('offers only the steering modes supported by the live detached Agent', async () => {
    let steer = false;
    let emit!: (event: AgentExecutionRunConversationEventV1) => void;
    const runtime: AgentExecutionRunConversationRuntimeV1 & { inFlightSteerSupported: boolean } = {
        get inFlightSteerSupported() { return steer; },
        watch(listener) { emit = listener; return { dispose() {} }; },
        async send(input) {
            emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
            return { status: 'admitted' };
        },
        dispose() {},
    };
    const host = createRetainedHost(() => runtime);
    try {
        await host.provisionRuntime({ initialPrompt: 'start working' });
        expect(host.interaction?.capabilities.delivery).toEqual(['newTurn']);
        expect(host.steerInput).toBeUndefined();
        steer = true;
        expect(host.interaction?.capabilities.delivery).toEqual(['newTurn', 'steer']);
        expect(host.steerInput).toBeTypeOf('function');
    } finally {
        await host.dispose();
    }
});

it('replays the current recovery wait to a detached Run subscriber that joins during it', async () => {
    let emit!: (event: AgentExecutionRunConversationEventV1) => void;
    let turnId!: string;
    const preparation = Promise.withResolvers<{ status: 'failed' }>();
    const host = createRetainedHost(() => ({
        watch(listener) { emit = listener; return { dispose() {} }; },
        async send(input) {
            turnId = input.delivery.turnId;
            emit({ kind: 'provider-session-id', providerSessionId: 'native-session' });
            emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            emit({ kind: 'turn-start', turnId, startedBy: 'host' });
            return { status: 'admitted' };
        },
        dispose() {},
    }), async ({ onRecoveryWaiting }) => {
        onRecoveryWaiting?.({
            v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:claude:turn:1:5000',
            armedAtMs: 1, resetAtMs: 5000, nextCheckAtMs: 5000, attemptCount: 0, maxAttempts: 3, lastProbeError: null,
            selectedAuth: { kind: 'group', serviceId: 'claude', groupId: 'pool', profileId: 'fallback' },
        });
        return await preparation.promise;
    });
    try {
        await host.provisionRuntime({ initialPrompt: 'continue after a wait' });
        const recoveryWaiting = Promise.withResolvers<unknown>();
        host.subscribeRuntimeEvents!(event => {
            if (event.kind === 'recovery-waiting') recoveryWaiting.resolve(event);
        });
        const completion = host.waitForTurnCompletion!().catch(readExecutionRunErrorCode);
        emit({ kind: 'turn-failed', turnId, diagnostic: { code: 'usage_limit', severity: 'error' } });
        const waiting = await Promise.race([
            recoveryWaiting.promise,
            completion.then(() => { throw new Error('The turn ended before recovery entered its wait'); }),
        ]);
        expect(waiting).toMatchObject({ kind: 'recovery-waiting' });
        const late = vi.fn();
        host.subscribeRuntimeEvents!(late);
        expect(late).toHaveBeenCalledExactlyOnceWith(waiting);
        preparation.resolve({ status: 'failed' });
        await completion;
        const after = vi.fn();
        host.subscribeRuntimeEvents!(after);
        expect(after).not.toHaveBeenCalled();
    } finally {
        preparation.resolve({ status: 'failed' });
        await host.dispose();
    }
});

it('keeps the wait until the replacement conversation accepts the continuation', async () => {
    let emit!: (event: AgentExecutionRunConversationEventV1) => void;
    let turnId!: string;
    let opens = 0;
    const sent = Promise.withResolvers<AgentSessionSendRequest>();
    const accepted = Promise.withResolvers<void>();
    const waitEnded = vi.fn();
    const host = createRetainedHost(() => {
        const replacement = ++opens === 2;
        return {
            watch(listener) { emit = listener; return { dispose() {} }; },
            async send(input) {
                if (replacement) {
                    sent.resolve(input);
                    await accepted.promise;
                }
                turnId = input.delivery.turnId;
                emit({ kind: 'provider-session-id', providerSessionId: 'native-session' });
                emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                emit({ kind: 'turn-start', turnId, startedBy: 'host' });
                return { status: 'admitted' };
            },
            dispose() {},
        };
    }, async ({ onRecoveryWaiting }) => {
        onRecoveryWaiting?.({
            v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:claude:turn:1:5000',
            armedAtMs: 1, resetAtMs: 5000, nextCheckAtMs: 5000, attemptCount: 0, maxAttempts: 3, lastProbeError: null,
            selectedAuth: { kind: 'profile', serviceId: 'claude', profileId: 'account' },
        });
        return { status: 'continue', input: 'Continue the same turn', prepareResume: async () => undefined };
    });
    try {
        await host.provisionRuntime({ initialPrompt: 'continue after a wait' });
        host.subscribeRuntimeEvents!(event => {
            if (event.kind === 'recovery-wait-ended') waitEnded(event);
        });
        const completion = host.waitForTurnCompletion!();
        void completion.catch(() => undefined);
        emit({ kind: 'turn-failed', turnId, diagnostic: { code: 'usage_limit', severity: 'error' } });
        expect((await sent.promise).input.text).toBe('Continue the same turn');
        expect(waitEnded).not.toHaveBeenCalled();
        const late = vi.fn();
        host.subscribeRuntimeEvents!(late);
        expect(late).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'recovery-waiting' }));
        accepted.resolve();
        await vi.waitFor(() => expect(waitEnded).toHaveBeenCalledTimes(1));
        emit({ kind: 'turn-complete', turnId });
        await completion;
    } finally {
        accepted.resolve();
        await host.dispose();
    }
});

it('settles the cancelled detached input, then ignores its late terminal while waiting for the next input', async () => {
    let emit!: (event: AgentExecutionRunConversationEventV1) => void;
    const sends: AgentSessionSendRequest[] = [];
    const cancel = vi.fn<NonNullable<AgentExecutionRunConversationRuntimeV1['cancel']>>(async () => ({ status: 'requested' }));
    const host = createRetainedHost(() => ({
        watch(listener) { emit = listener; return { dispose() {} }; },
        async send(input) {
            sends.push(input);
            emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
            return { status: 'admitted' };
        },
        cancel,
        dispose() {},
    }));
    try {
        await host.provisionRuntime({ initialPrompt: 'interrupt me' });
        const firstTurn = sends[0]!.delivery.turnId;
        const cancelled = vi.fn();
        const first = host.waitForTurnCompletion!().then(cancelled, cancelled);
        await host.cancel('native-interaction');
        expect(cancel).toHaveBeenCalledExactlyOnceWith({ turnId: firstTurn, reason: 'user' }, { signal: expect.any(AbortSignal) });
        expect(cancelled).not.toHaveBeenCalled();
        emit({ kind: 'turn-cancelled', turnId: firstTurn, cause: 'user' });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(cancelled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'AbortError' }));
        await first;

        await host.deliverInput('native-interaction', { text: 'continue' }, { localId: 'second' });
        const completed = vi.fn();
        const second = host.waitForTurnCompletion!().then(completed, completed);
        emit({ kind: 'turn-complete', turnId: firstTurn });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(completed).not.toHaveBeenCalled();
        emit({ kind: 'turn-complete', turnId: sends[1]!.delivery.turnId });
        await expect(host.waitForTurnCompletion!()).resolves.toBeUndefined();
        await second;

        await host.deliverInput('native-interaction', { text: 'observe exit' }, { localId: 'third' });
        const ended = host.waitForTurnCompletion!();
        emit({ kind: 'runtime-ended', cause: 'processExited', retryable: false,
            diagnostic: { code: 'native_process_exited', severity: 'error' } });
        await expect(ended).rejects.toMatchObject({ executionRunErrorCode: 'native_process_exited' });
        expect(sends.map(send => send.input.text)).toEqual(['interrupt me', 'continue', 'observe exit']);
    } finally {
        await host.dispose();
    }
});

it('stops a turn the Agent started itself, which no input names', async () => {
    let emit!: (event: AgentExecutionRunConversationEventV1) => void;
    const cancel = vi.fn<NonNullable<AgentExecutionRunConversationRuntimeV1['cancel']>>(async () => ({ status: 'requested' }));
    const host = createRetainedHost(() => ({
        watch(listener) { emit = listener; return { dispose() {} }; },
        async send(input) {
            emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
            emit({ kind: 'turn-complete', turnId: input.delivery.turnId });
            return { status: 'admitted' };
        },
        cancel,
        dispose() {},
    }));
    try {
        await host.provisionRuntime({ initialPrompt: 'start a command' });
        await host.waitForTurnCompletion!();
        await host.cancel('native-interaction');
        expect(cancel).not.toHaveBeenCalled();
        emit({ kind: 'turn-start', turnId: 'own-turn', startedBy: 'provider' });
        await host.cancel('native-interaction');
        expect(cancel).toHaveBeenCalledExactlyOnceWith({ turnId: 'own-turn', reason: 'user' }, { signal: expect.any(AbortSignal) });
    } finally {
        await host.dispose();
    }
});

it('keeps the initial input refusal when native cleanup also fails', async () => {
    const dispose = vi.fn(async () => { throw new Error('cleanup failed'); });
    const host = createRetainedHost(() => ({
        watch() { return { dispose() {} }; },
        async send() { return { status: 'rejected', diagnostic: { code: 'native_input_refused', severity: 'error' } }; },
        dispose,
    }));
    try {
        const code = await host.provisionRuntime({ initialPrompt: 'refuse me' }).then(() => null, readExecutionRunErrorCode);
        expect(code).toBe('native_input_refused');
        expect(dispose).toHaveBeenCalledOnce();
    } finally {
        await host.dispose();
    }
});
