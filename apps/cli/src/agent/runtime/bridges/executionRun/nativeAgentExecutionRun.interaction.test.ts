import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { expect, it, vi } from 'vitest';
import type {
    AgentExecutionRunConversationEventV1,
    AgentExecutionRunConversationRuntimeV1,
    AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { createNativeAgentExecutionRunHostRuntime } from './nativeAgentExecutionRun';
import { readExecutionRunErrorCode } from './errors';

function createRetainedHost(provideConversation: () => AgentExecutionRunConversationRuntimeV1) {
    return createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: createFixtureConversationOpener(provideConversation) } },
        openRun: provideConversation,
        lease: { pluginId: 'fixture.native', pluginVersion: '1.0.0', agentId: 'fixture.native/default',
            localAgentId: 'default', occurrenceId: 'interaction-fixture', isCurrent: () => true },
        options: { cwd: '/repo', runId: 'native-interaction', scope: 'detached', backendId: 'fixture.native/default',
            permissionMode: 'read_only', start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
        supportsResume: false,
    });
}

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
