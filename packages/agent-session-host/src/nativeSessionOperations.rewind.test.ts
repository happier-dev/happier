import { setImmediate } from 'node:timers/promises';
import { STEER_REQUIRES_OWN_TURN } from '@happier-dev/protocol';
import { findSessionRollbackRange, type SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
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
    onTurnTerminal = () => {},
}: Pick<NativeAgentSessionInteractionLifecycle, 'publishRollbackRanges'> & Partial<Pick<NativeAgentSessionInteractionLifecycle, 'onTurnTerminal'>> & {
    rollback?: AgentSessionConversationRollbackControl['rollback'];
} = {}) {
    const scope = new AbortController();
    const effects: string[] = [];
    let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const rows: { seq: number; text: string }[] = [];
    const promptSeqs = new Map<number, number>();
    const turnEnds = new Map<string, number>();
    const ranges: SessionRollbackRangeV1[] = [];
    const materialize = (turn: number) => {
        const existing = promptSeqs.get(turn);
        if (existing !== undefined) return existing;
        const seq = rows.length + 1;
        rows.push({ seq, text: `Message ${turn}` });
        promptSeqs.set(turn, seq);
        return seq;
    };
    const emit = (event: RuntimeEvent) => listener?.({
        ...event, sessionId: 'session', sequence: ++sequence, emittedAtMs: sequence,
    });
    const send = vi.fn<AgentSessionRuntime['send']>(async ({ inputIds, delivery }) => {
        emit({ kind: 'input-accepted', inputIds, delivery });
        if (delivery.kind === 'newTurn') {
            effects.push(`send:${delivery.turnId}`);
            emit({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
        }
        return { status: 'admitted' };
    });
    const interactionLifecycle = {
        async readRollbackTurnEndSeq(turnIds: readonly string[]) {
            return Math.max(...turnIds.map(turnId => turnEnds.get(turnId) ?? -1));
        },
        onTurnTerminal,
        async publishRollbackRanges(nextRanges: readonly SessionRollbackRangeV1[]) {
            const result = await publishRollbackRanges?.(nextRanges);
            if (result !== 'not_kept') ranges.push(...nextRanges);
            return result;
        },
        onRollbackApplied: ({ turnId }: { turnId: string }) => { effects.push(`mark:${turnId}`); },
    };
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
        interactionLifecycle,
    });
    const unsubscribe = operations.subscribeRuntimeEvents(() => {});
    return {
        operations, send, effects,
        materialize,
        visibleHistory: () => rows
            .filter(row => !findSessionRollbackRange(row.seq, ranges)).map(row => row.text),
        openTurn(turn: number) {
            return operations.sendTurnPrompt(`Message ${turn}`, {
                localId: `input-${turn}`, turnId: `turn-${turn}`, userMessageSeq: materialize(turn),
            });
        },
        completeTurn(turn: number, commitAnswer: (commit: () => void) => void = commit => commit()) {
            const seq = rows.length + 1;
            rows.push({ seq, text: `Answer ${turn}` });
            commitAnswer(() => { turnEnds.set(`turn-${turn}`, seq); });
            emit({ kind: 'turn-complete', turnId: `turn-${turn}` });
            return operations.waitForTurnCompletion();
        },
        finishWithoutAnswer(turn: number, terminal: 'cancelled' | 'failed' | 'completed') {
            const turnId = `turn-${turn}`;
            if (terminal === 'cancelled') emit({ kind: 'turn-cancelled', turnId, cause: 'unknown' });
            else if (terminal === 'completed') emit({ kind: 'turn-complete', turnId });
            else emit({ kind: 'turn-failed', turnId, diagnostic: { code: 'fixture_failure', severity: 'error' } });
        },
        rewind: (turn: number) => operations.rollbackConversation!({
            v: 1, target: { type: 'before_user_message', userMessageSeq: promptSeqs.get(turn)! },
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
    it.each([
        { lastFinished: 2, waiting: [3] },
        { lastFinished: 3, waiting: [4, 5] },
    ])('keeps waiting prompts after rewinding from turn $lastFinished to turn 2', async ({ lastFinished, waiting }) => {
        const publication = holdPublication();
        const session = createSession(publication);
        try {
            for (let turn = 1; turn <= lastFinished; turn++) {
                await session.openTurn(turn);
                await session.completeTurn(turn);
            }
            for (const turn of waiting) session.materialize(turn);
            const rewind = session.rewind(2);
            await publication.entered;
            const firstWaiting = session.openTurn(waiting[0]);
            publication.release();
            await expect(rewind).resolves.toMatchObject({ ok: true });
            await firstWaiting;
            await session.completeTurn(waiting[0]);
            for (const turn of waiting.slice(1)) {
                await session.openTurn(turn);
                await session.completeTurn(turn);
            }
            expect(session.visibleHistory()).toEqual([
                'Message 1', 'Answer 1',
                ...waiting.map(turn => `Message ${turn}`),
                ...waiting.map(turn => `Answer ${turn}`),
            ]);
        } finally {
            publication.release();
            await session.close();
        }
    });

    it.each(['cancelled', 'failed', 'completed'] as const)('hides the %s turn with no answer without hiding waiting input', async terminal => {
        const session = createSession();
        try {
            await session.openTurn(1);
            await session.completeTurn(1);
            await session.openTurn(2);
            session.finishWithoutAnswer(2, terminal);
            session.materialize(3);
            const result = await session.rewind(2);
            expect(result).toMatchObject({ ok: true });
            expect(result).not.toHaveProperty('rangePublicationFailure');
            expect(session.visibleHistory()).toEqual(['Message 1', 'Answer 1', 'Message 3']);
        } finally {
            await session.close();
        }
    });

    it('includes an answer when Rewind is admitted before its terminal publication settles', async () => {
        const terminal = Promise.withResolvers<void>();
        const anchorReadReady = Promise.withResolvers<void>();
        const home = Promise.withResolvers<void>();
        const session = createSession({ onTurnTerminal: (event) => {
            if (event.turnId === 'turn-2') return terminal.promise;
        } });
        session.operations.setOnRollbackBoundary?.(null, () => {
            anchorReadReady.resolve();
            return home.promise;
        });
        try {
            await session.openTurn(1);
            await session.completeTurn(1);
            await session.openTurn(2);
            let commitAnswer = () => {};
            const completion = session.completeTurn(2, commit => { commitAnswer = commit; });
            session.materialize(3);
            const rewind = session.rewind(2);
            await setImmediate();
            terminal.resolve();
            await anchorReadReady.promise;
            commitAnswer();
            home.resolve();
            await completion;
            await expect(rewind).resolves.not.toHaveProperty('rangePublicationFailure');
            expect(session.visibleHistory()).toEqual(['Message 1', 'Answer 1', 'Message 3']);
        } finally {
            terminal.resolve();
            home.resolve();
            await session.close();
        }
    });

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
            expect(session.visibleHistory()).toEqual([
                'Message 1', 'Answer 1', 'Message 2', 'Answer 2', 'Message 3', 'Answer 3',
            ]);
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

    it.each([
        { preserveWaitingWork: false, waitingWork: 'withdraws' },
        { preserveWaitingWork: true, waitingWork: 'keeps' },
    ])('$waitingWork a waiting prompt and Goal when stopping by turn ID', async ({ preserveWaitingWork }) => {
        const session = createSession();
        try {
            await session.openTurn(1);
            const waitingGoal = Promise.withResolvers<void>();
            const goal = session.operations.setGoal!('Finish the draft', { onWaitsForTurn: waitingGoal.resolve });
            await waitingGoal.promise;
            const prompt = session.openTurn(2);
            const waiting = Promise.allSettled([goal, prompt]);

            const stopped = preserveWaitingWork
                ? session.operations.cancelTurnById('turn-1', undefined, { preserveWaitingWork: true })
                : session.operations.cancelTurnById('turn-1');
            await expect(stopped).resolves.toBe('requested');
            session.finishWithoutAnswer(1, 'cancelled');

            if (preserveWaitingWork) {
                expect(await waiting).toEqual([
                    { status: 'fulfilled', value: { status: 'applied', revision: 'goal' } },
                    { status: 'fulfilled', value: undefined },
                ]);
                expect(session.effects).toEqual(['send:turn-1', 'goal', 'send:turn-2']);
            } else {
                expect(await waiting).toMatchObject([
                    { status: 'fulfilled', value: { ok: false, errorCode: 'native_goal_turn_stopped' } },
                    { status: 'rejected', reason: { name: 'AbortError' } },
                ]);
                expect(session.effects).toEqual(['send:turn-1']);
            }
        } finally {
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
