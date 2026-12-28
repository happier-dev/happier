import { setImmediate } from 'node:timers/promises';
import { STEER_REQUIRES_OWN_TURN } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';
import type {
    AgentSessionConversationRollbackControl,
    AgentSessionRuntime,
    AgentSessionRuntimeContext,
    AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { createNativeAgentSessionOperations, type NativeAgentSessionInteractionLifecycle } from './nativeSessionOperations';

type RuntimeEvent = AgentSessionRuntimeEvent extends infer Event
    ? Event extends AgentSessionRuntimeEvent
        ? Omit<Event, 'sessionId' | 'sequence' | 'emittedAtMs'>
        : never
    : never;

function createSession({
    rollback,
    publishRollbackRanges,
}: Pick<NativeAgentSessionInteractionLifecycle, 'publishRollbackRanges'> & {
    rollback?: AgentSessionConversationRollbackControl['rollback'];
} = {}) {
    const scope = new AbortController();
    const effects: string[] = [];
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    let lastMessageSeq = 0;
    const emit = (event: RuntimeEvent) => listener?.({
        ...event, sessionId: 'session', sequence: ++sequence, emittedAtMs: sequence,
    });
    const send = vi.fn<AgentSessionRuntime['send']>(async ({ inputIds, delivery }) => {
        emit({ kind: 'input-accepted', inputIds, delivery });
        if (delivery.kind === 'newTurn') {
            effects.push(`send:${delivery.turnId}`);
            lastMessageSeq += 2;
            emit({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
        }
        return { status: 'admitted' };
    });
    const { operations } = createNativeAgentSessionOperations({
        host: {
            logger: { debug() {}, warn() {}, infoFile() {} },
            classifyRuntimeIssue: () => { throw new Error('Unexpected runtime failure'); },
        },
        session: {
            conversationRollback: {
                supportedModes: ['conversation_only'],
                rollback: rollback ?? (async () => ({ status: 'applied' })),
                async reconcile() { return { status: 'notApplied' }; },
            },
            send,
            inFlightSteerSupported: true,
            watch(handler) {
                listener = handler;
                emit({ kind: 'provider-session-id', providerSessionId: 'provider-session' });
                return { dispose() { listener = undefined; } };
            },
            dispose() {},
        },
        expectedSessionId: 'session',
        abortSessionScope: () => scope.abort(),
        directFacets: {
            // The provider fixture exercises only the scope, session identity and work-state source.
            context: {
                signal: scope.signal,
                session: { id: 'session', services: {} },
                workState: { publisher() { return {}; } },
            } as AgentSessionRuntimeContext,
            cwd: '/repo',
            connectedAccounts: [],
            capabilities: {
                open: ['create'], delivery: ['newTurn', 'steer'], cancel: false,
                goals: { active: { set: { fields: ['objective'] } }, source: 'goals' },
            },
            goals: {
                async get() { return { status: 'unchanged', revision: 'goal' }; },
                async set() {
                    effects.push('goal');
                    return { status: 'applied', revision: 'goal' };
                },
                async clear() { return { status: 'unchanged', revision: 'goal' }; },
            },
            cancellation: { declared: false },
            configuration: { declared: false },
            compaction: { capability: null },
        },
        interactionLifecycle: {
            getLastObservedMessageSeq: () => lastMessageSeq,
            onTurnTerminal() {},
            publishRollbackRanges: publishRollbackRanges ?? (async () => {}),
            onRollbackApplied: ({ turnId }) => { effects.push(`mark:${turnId}`); },
        },
    });
    const unsubscribe = operations.subscribeRuntimeEvents(() => {});
    return {
        operations, send, effects,
        openTurn: (turn: number) => operations.sendTurnPrompt(`Message ${turn}`, {
            localId: `input-${turn}`, turnId: `turn-${turn}`, userMessageSeq: turn * 2 - 1,
        }),
        async completeTurn(turn: number) {
            emit({ kind: 'turn-complete', turnId: `turn-${turn}` });
            await operations.waitForTurnCompletion();
        },
        rewind: (turn: number) => operations.rollbackConversation!({
            v: 1, target: { type: 'before_user_message', userMessageSeq: turn * 2 - 1 },
        }),
        async close() {
            unsubscribe();
            await operations.resetOrDisposeRuntime();
        },
    };
}

async function completeTwoTurns(session: ReturnType<typeof createSession>) {
    await session.openTurn(1);
    await session.completeTurn(1);
    await session.openTurn(2);
    await session.completeTurn(2);
}

function holdPublication() {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const publishRollbackRanges = vi.fn<NonNullable<NativeAgentSessionInteractionLifecycle['publishRollbackRanges']>>(async () => {
        entered.resolve();
        await release.promise;
    });
    return { entered: entered.promise, release: release.resolve, publishRollbackRanges };
}

describe('native conversation rewind dispatch', () => {
    it('marks only the selected turn when the next prompt arrives during publication', async () => {
        const publication = holdPublication();
        const session = createSession(publication);
        try {
            await completeTwoTurns(session);
            const rewind = session.rewind(2);
            await publication.entered;
            const third = session.openTurn(3);
            // Give an unblocked send a chance to deliver its provider events before Home replies.
            await setImmediate();
            publication.release();
            await expect(rewind).resolves.toMatchObject({ ok: true });
            await third;
            await session.completeTurn(3);
            expect(session.effects).toEqual(['send:turn-1', 'send:turn-2', 'mark:turn-2', 'send:turn-3']);
            expect(publication.publishRollbackRanges).toHaveBeenCalledWith([
                expect.objectContaining({ startSeqInclusive: 3, endSeqInclusive: 4 }),
            ]);
        } finally {
            publication.release();
            await session.close();
        }
    });

    it('refuses rewind while a dispatched turn is running', async () => {
        const session = createSession();
        try {
            await completeTwoTurns(session);
            await session.openTurn(3);
            await expect(session.rewind(2)).resolves.toMatchObject({
                ok: false, errorCode: 'native_conversation_rollback_not_idle',
                errorMessage: 'Native Agent conversation rollback requires a live idle session.',
            });
            await session.completeTurn(3);
        } finally {
            await session.close();
        }
    });

    it('refuses a second rewind to the same turn after the first removes it', async () => {
        const publication = holdPublication();
        const session = createSession(publication);
        try {
            await completeTwoTurns(session);
            const first = session.rewind(2);
            await publication.entered;
            const second = session.rewind(2);
            publication.release();
            expect(await Promise.allSettled([first, second])).toEqual([
                { status: 'fulfilled', value: expect.objectContaining({ ok: true }) },
                { status: 'fulfilled', value: {
                    ok: false, errorCode: 'native_conversation_rollback_target_unavailable',
                    errorMessage: 'Native Agent conversation rollback target is unavailable.',
                } },
            ]);
        } finally {
            publication.release();
            await session.close();
        }
    });

    it('applies a Goal after Rewind and refuses steer without a running turn', async () => {
        const publication = holdPublication();
        const session = createSession(publication);
        try {
            await completeTwoTurns(session);
            const rewind = session.rewind(2);
            await publication.entered;
            const goal = session.operations.setGoal!('Finish the draft');
            await expect(session.operations.steerInFlightTurn!('Add an example', { localId: 'steer' }))
                .rejects.toThrow(STEER_REQUIRES_OWN_TURN);
            await setImmediate();
            publication.release();
            await expect(rewind).resolves.toMatchObject({ ok: true });
            await expect(goal).resolves.toMatchObject({ status: 'applied' });
            expect(session.effects).toEqual(['send:turn-1', 'send:turn-2', 'mark:turn-2', 'goal']);
            expect(session.send).toHaveBeenCalledTimes(2);
        } finally {
            publication.release();
            await session.close();
        }
    });

    it('lets Stop withdraw waiting input and close end a hanging provider rewind', async () => {
        const entered = Promise.withResolvers<void>();
        const session = createSession({
            rollback: async (_request, { signal } = {}) => {
                entered.resolve();
                await new Promise<never>((_, reject) => {
                    signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
                });
                throw new Error('Expected the provider rollback to be aborted');
            },
        });
        try {
            await completeTwoTurns(session);
            const rewind = session.rewind(2).catch((error: unknown) => error);
            await entered.promise;
            const third = session.openTurn(3).catch((error: unknown) => error);
            await expect(session.operations.cancelTurnById('turn-3')).resolves.toBe('requested');
            await session.close();
            expect(await rewind).toMatchObject({ name: 'AbortError' });
            expect(await third).toMatchObject({ name: 'AbortError' });
            expect(session.effects).toEqual(['send:turn-1', 'send:turn-2']);
        } finally {
            await session.close();
        }
    });
});
