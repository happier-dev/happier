import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import {
    publishAgentSessionInputCustody,
    type AgentSessionRuntime,
    type AgentSessionRuntimeContext,
    type AgentSessionRuntimeEvent,
    type AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it, vi } from 'vitest';

it('holds the wait for the dispatched turn or the autonomous turn that preempted it', async () => {
    const posted: string[] = [];
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    let uncertain: AgentSessionSendRequest | undefined;
    type FixtureEvent = AgentSessionRuntimeEvent extends infer Event
        ? Event extends AgentSessionRuntimeEvent ? Omit<Event, 'sessionId' | 'sequence' | 'emittedAtMs'> : never
        : never;
    const emit = (event: FixtureEvent) => observe?.({
        ...event, sessionId: 'session', sequence: ++sequence, emittedAtMs: Date.now(),
    });
    const diagnostic = { code: 'fixture_receipt_lost', severity: 'error' } as const;
    const session: AgentSessionRuntime = {
        runtimeDescriptorV1: { v: 1, agentId: 'fixture', agent: { source: 'cloud' } },
        watch(listener) {
            observe = listener;
            return { dispose() { observe = undefined; } };
        },
        dispose() {},
        async send(input) {
            posted.push(input.input.text);
            if (input.input.text === 'unknown') {
                uncertain = input;
                publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic }, emit);
            } else if (input.input.text === 'refused' || input.input.text === 'goal won dispatch') {
                if (input.input.text === 'goal won dispatch') {
                    emit({ kind: 'turn-start', startedBy: 'provider', turnId: 'native-goal' });
                }
                publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
                return { status: 'rejected', diagnostic, retryable: false };
            } else {
                publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
            }
            return { status: 'admitted' };
        },
    };
    const { operations: runtime } = createNativeAgentSessionOperations({
        host: {
            logger: { debug() {}, warn() {}, infoFile() {} },
            classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); },
        },
        session,
        expectedSessionId: 'session',
        directFacets: {
            context: { session: { services: {} }, signal: new AbortController().signal } as AgentSessionRuntimeContext,
            cwd: '/', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        },
    });
    const outcomes = vi.fn();
    runtime.setOnPromptDeliveryOutcome?.(outcomes);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.subscribeRuntimeEvents(event => events.push(event));
    try {
        await expect(runtime.sendTurnPrompt('refused', { localId: 'a', turnId: 'a' })).rejects.toThrow();
        await expect(runtime.waitForTurnCompletion()).resolves.toBeUndefined();

        await runtime.sendTurnPrompt('unknown', { localId: 'b', turnId: 'b' });
        expect(outcomes).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'input-custody-unknown', localId: 'b' }));
        expect(posted).toEqual(['refused', 'unknown']);
        // The adapter and its event delivery both finished. No later event is needed to release this wait.
        await expect(Promise.race([
            runtime.waitForTurnCompletion().then(() => 'settled'),
            Promise.resolve().then(() => 'still waiting'),
        ])).resolves.toBe('settled');

        await expect(runtime.sendTurnPrompt('unknown', { localId: 'b', turnId: 'b' })).rejects.toThrow();
        await runtime.sendTurnPrompt('next', { localId: 'c', turnId: 'c' });
        const nextDone = vi.fn();
        const completion = runtime.waitForTurnCompletion().then(nextDone);
        if (!uncertain) throw new Error('Missing uncertain input at the adapter boundary');
        publishAgentSessionInputCustody(uncertain, { kind: 'accepted' }, emit);
        emit({ kind: 'turn-start', startedBy: 'host', turnId: 'b' });
        emit({ kind: 'transcript-message-committed', turnId: 'b', role: 'assistant', text: 'Late answer', messageId: 'vendor-b' });
        emit({ kind: 'turn-complete', turnId: 'b' });
        expect(events).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'turn-start', turnId: 'b', startingInputId: 'b' }),
            expect.objectContaining({ kind: 'transcript-message-committed', turnId: 'b', text: 'Late answer' }),
        ]));
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(nextDone).not.toHaveBeenCalled();
        emit({ kind: 'turn-start', startedBy: 'host', turnId: 'c' });
        emit({ kind: 'turn-complete', turnId: 'c' });
        await completion;
        expect(posted).toEqual(['refused', 'unknown', 'next']);

        await expect(runtime.sendTurnPrompt('goal won dispatch', { localId: 'd', turnId: 'd' })).rejects.toThrow();
        const goalDone = vi.fn();
        const goalCompletion = runtime.waitForTurnCompletion().then(goalDone, () => undefined);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(goalDone).not.toHaveBeenCalled();
        emit({ kind: 'turn-complete', turnId: 'native-goal' });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(goalDone).toHaveBeenCalledOnce();
        await goalCompletion;
    } finally {
        await runtime.resetOrDisposeRuntime('runtime_recovery');
    }
});

it('publishes the confirmed cancellation before the source Session can hand over', async () => {
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const eventBase = { sessionId: 'session', turnId: 'running-turn' };
    const interactionClosed = Promise.withResolvers<void>();
    const { operations: runtime } = createNativeAgentSessionOperations({
        host: {
            logger: { debug() {}, warn() {}, infoFile() {} },
            classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); },
        },
        session: {
            watch(listener) {
                observe = listener;
                return { dispose() { observe = undefined; } };
            },
            async send() { return { status: 'admitted' }; },
            dispose() {
                observe?.({ ...eventBase, sequence: 2, emittedAtMs: 2, kind: 'turn-cancelled', cause: 'hostShutdown' });
                observe?.({ ...eventBase, sequence: 3, emittedAtMs: 3, kind: 'turn-cancelled', cause: 'hostShutdown' });
                observe?.({ ...eventBase, sequence: 4, emittedAtMs: 4, kind: 'turn-start', turnId: 'late-turn', startedBy: 'provider' });
            },
        },
        expectedSessionId: eventBase.sessionId,
        conversation: {
            signal: new AbortController().signal,
            delivery: ['newTurn'],
            cancellation: { declared: false },
        },
        interactionLifecycle: { onTurnTerminal: () => interactionClosed.promise },
    });
    const events: Array<[string, string]> = [];
    runtime.subscribeRuntimeEvents(event => {
        if (event.kind === 'turn-start' || event.kind === 'turn-cancelled') {
            events.push([event.kind, event.turnId]);
        }
    });
    observe?.({ ...eventBase, sequence: 1, emittedAtMs: 1, kind: 'turn-start', startedBy: 'provider' });
    try {
        await runtime.resetOrDisposeRuntime('host_shutdown');
        expect(events).toEqual([['turn-start', 'running-turn'], ['turn-cancelled', 'running-turn']]);
    } finally {
        interactionClosed.resolve();
    }
});

it('publishes the observed end of background work during Session Stop while discarding retiring active snapshots', async () => {
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const interactionClosed = Promise.withResolvers<void>();
    let sequence = 0;
    const envelope = () => ({ sessionId: 'session', sequence: ++sequence, emittedAtMs: sequence });
    const sendActivity = (state: 'active' | 'idle', activeCount: number) => {
        observe?.({ ...envelope(), kind: 'runtime-activity-snapshot', state, activeCount });
    };
    const { operations: runtime } = createNativeAgentSessionOperations({
        host: {
            logger: { debug() {}, warn() {}, infoFile() {} },
            classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); },
        },
        session: {
            watch(listener) {
                observe = listener;
                return { dispose() {} };
            },
            async send() { return { status: 'admitted' }; },
            async dispose() {
                sendActivity('active', 3);
                sendActivity('idle', 0);
                interactionClosed.resolve();
                await new Promise<void>(resolve => setImmediate(resolve));
            },
        },
        expectedSessionId: 'session',
        conversation: {
            signal: new AbortController().signal,
            delivery: ['newTurn'],
            cancellation: { declared: false },
        },
        interactionLifecycle: { onTurnTerminal: () => interactionClosed.promise },
    });
    const activity: number[] = [];
    runtime.subscribeRuntimeEvents(event => {
        if (event.kind === 'runtime-activity-snapshot') activity.push(event.activeCount);
    });
    sendActivity('active', 1);
    observe?.({ ...envelope(), kind: 'turn-start', turnId: 'turn', startedBy: 'provider' });
    observe?.({ ...envelope(), kind: 'turn-complete', turnId: 'turn' });
    sendActivity('active', 2);
    await runtime.resetOrDisposeRuntime('session_closed');
    sendActivity('active', 4);
    expect(activity).toEqual([1, 2, 0]);
});

it.each(['reads', 'never reads because of Stop'] as const)('settles a message written into a turn that ended before the Agent %s it', async (what) => {
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const emit = (event: Readonly<Record<string, unknown>>) => observe?.({
        ...event, sessionId: 'session', sequence: ++sequence, emittedAtMs: Date.now(),
    } as AgentSessionRuntimeEvent);
    let settle!: () => void;
    const diagnostic = { code: 'input_stopped_before_read', severity: 'error' } as const;
    const { operations: runtime } = createNativeAgentSessionOperations({
        host: {
            logger: { debug() {}, warn() {}, infoFile() {} },
            classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); },
        },
        session: {
            watch(listener) {
                observe = listener;
                return { dispose() { observe = undefined; } };
            },
            dispose() {},
            async send(input) {
                if (input.delivery.kind === 'steer') await new Promise<void>(resolve => { settle = resolve; });
                if (input.delivery.kind === 'steer' && what !== 'reads') {
                    publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
                    return { status: 'rejected', diagnostic, retryable: false };
                }
                publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
                if (input.delivery.kind === 'newTurn') emit({ kind: 'turn-start', startedBy: 'host', turnId: input.delivery.turnId });
                return { status: 'admitted' };
            },
        } satisfies AgentSessionRuntime,
        expectedSessionId: 'session',
        directFacets: {
            context: { session: { services: {} }, signal: new AbortController().signal } as AgentSessionRuntimeContext,
            cwd: '/', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: false },
            cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        },
    });
    const outcomes = vi.fn();
    runtime.setOnPromptDeliveryOutcome?.(outcomes);
    try {
        await runtime.sendTurnPrompt('work', { localId: 'work', turnId: 'work' });
        const steered = runtime.steerInFlightTurn('also this', { localId: 'steer' }).then(() => 'sent', (error: unknown) => error);
        emit({ kind: 'turn-complete', turnId: 'work' });
        emit({ kind: 'turn-start', startedBy: 'provider', turnId: 'own' });
        if (what !== 'reads') emit({ kind: 'turn-cancelled', turnId: 'own' });
        settle();
        await expect(steered).resolves.toEqual(what === 'reads' ? 'sent' : expect.objectContaining({ rejection: expect.objectContaining({ diagnostic }) }));
        expect(outcomes).toHaveBeenLastCalledWith(expect.objectContaining(what === 'reads'
            ? { type: 'input-accepted', localId: 'steer', delivery: { kind: 'steer', turnId: 'work' } }
            : { type: 'input-rejected', localId: 'steer', retryable: false, diagnostic }));
    } finally {
        await runtime.resetOrDisposeRuntime('runtime_recovery');
    }
});

it.each(['the Agent', 'Happier'] as const)('sends a message as the next turn when %s finds its turn already over', async (who) => {
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const emit = (event: Readonly<Record<string, unknown>>) => observe?.({
        ...event, sessionId: 'session', sequence: ++sequence, emittedAtMs: Date.now(),
    } as AgentSessionRuntimeEvent);
    const diagnostic = { code: 'native_steer_requires_turn_admission', severity: 'warning' } as const;
    const { operations: runtime } = createNativeAgentSessionOperations({
        host: {
            logger: { debug() {}, warn() {}, infoFile() {} },
            classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); },
        },
        session: {
            watch(listener) {
                observe = listener;
                return { dispose() { observe = undefined; } };
            },
            dispose() {},
            async send(input) {
                if (input.delivery.kind === 'steer') return { status: 'rejected', diagnostic, retryable: true };
                publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
                emit({ kind: 'turn-start', startedBy: 'host', turnId: input.delivery.turnId });
                return { status: 'admitted' };
            },
        } satisfies AgentSessionRuntime,
        expectedSessionId: 'session',
        directFacets: {
            context: { session: { services: {} }, signal: new AbortController().signal } as AgentSessionRuntimeContext,
            cwd: '/', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: false },
            cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        },
    });
    const outcomes: string[] = [];
    runtime.setOnPromptDeliveryOutcome?.(outcome => {
        if ('localId' in outcome && outcome.localId === 'late') outcomes.push(outcome.type);
    });
    try {
        await runtime.sendTurnPrompt('work', { localId: 'work', turnId: 'work' });
        if (who === 'Happier') emit({ kind: 'turn-complete', turnId: 'work' });
        await expect(runtime.steerInFlightTurn('one more thing', { localId: 'late' })).rejects.toMatchObject({
            rejection: { inputIds: ['late'], diagnostic, retryable: true } });
        expect(outcomes).toEqual([]);
        if (who === 'the Agent') emit({ kind: 'turn-complete', turnId: 'work' });
        await runtime.waitForTurnCompletion();
        await runtime.sendTurnPrompt('one more thing', { localId: 'late', turnId: 'late' });
        expect(outcomes).toEqual(['input-accepted']);
    } finally {
        await runtime.resetOrDisposeRuntime('runtime_recovery');
    }
});
