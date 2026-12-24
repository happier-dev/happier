import { expect, it, vi } from 'vitest';

import { cloudProviderConformance } from '../../../../../../../packages/plugin-sdk/src/testing/cloudProviderConformance.js';

import { createCloudTranscriptObservation } from './cloudTranscriptObservation';
import { projectRuntimeTranscriptEvent, type RuntimeTranscriptProjectionSession } from './projectRuntimeTranscriptEvent';

it.each(['turn-complete', 'turn-failed'] as const)('holds the cursor and correlated %s until the whole replay is durable', async (kind) => {
    const delivered: string[] = [];
    let deliveryReady = false;
    const session: RuntimeTranscriptProjectionSession = {
        sessionId: 'host-session',
        enqueueAgentMessageCommitted: async (_provider, body, options) => {
            if (body.type !== 'message') throw new Error('Expected assistant text');
            if (body.message === 'second' && !deliveryReady) return { persisted: false, delivered: false };
            delivered.push(options.localId);
            return { persisted: true, delivered: true, committedSequence: delivered.length };
        },
    };
    const identity = { turnId: 'host-turn', sessionId: session.sessionId, sequence: 3, emittedAtMs: 1 };
    const terminalTurn = kind === 'turn-failed'
        ? { ...identity, kind, diagnostic: { code: 'vendor_turn_failed', severity: 'error' as const } }
        : { ...identity, kind };
    const observeTerminalTurn = vi.fn(() => {
        expect(delivered).toHaveLength(2);
    });
    const readCloudTranscript = vi.fn(async ({ after }: { after: string | null }) => ({
        status: 'replay' as const,
        events: after ? [] : ['first', 'second'].map((text, index) => ({
            kind: 'transcript-message-committed' as const, role: 'assistant' as const, sequence: index + 1,
            sessionId: session.sessionId, messageId: text, text, emittedAtMs: 1,
        })),
        nextCursor: 'provider-receipt',
        ...(after ? {} : { terminalTurn }),
    }));
    const lifetime = new AbortController();
    const { observe } = createCloudTranscriptObservation({
        session, provider: 'declarative-cloud', readCloudTranscript, lifetime: lifetime.signal, observeTerminalTurn,
    });

    await expect(observe()).resolves.toMatchObject({ status: 'unavailable' });
    expect(delivered).toHaveLength(1);
    expect(observeTerminalTurn).not.toHaveBeenCalled();
    deliveryReady = true;
    await expect(observe()).resolves.toEqual({ status: 'observed' });
    expect(new Set(delivered).size).toBe(2);
    expect(delivered).toHaveLength(2);
    await expect(observe()).resolves.toEqual({ status: 'observed' });
    cloudProviderConformance.cursorAfterPersistence(readCloudTranscript.mock.calls.map(([request]) => request.after), 'provider-receipt');
    expect(observeTerminalTurn).toHaveBeenCalledExactlyOnceWith(terminalTurn);
});

it('keeps the existing live tool rows when replay has the same vendor IDs without the host Turn', async () => {
    const delivered: string[] = [];
    const session: RuntimeTranscriptProjectionSession = {
        sessionId: 'host-session',
        enqueueAgentMessageCommitted: async (_provider, _body, options) => {
            delivered.push(options.localId);
            return { persisted: true, delivered: true, committedSequence: delivered.length };
        },
    };
    const identity = { sessionId: session.sessionId, toolCallId: 'vendor-tool', emittedAtMs: 1 };
    const events = [
        { ...identity, kind: 'tool-call', sequence: 1, toolName: 'Read', input: { path: 'package.json' } },
        { ...identity, kind: 'tool-result', sequence: 2, output: 'finished' },
    ] as const;
    const provider = 'declarative-cloud';
    const { observe } = createCloudTranscriptObservation({
        session, provider, lifetime: new AbortController().signal,
        readCloudTranscript: async () => ({ status: 'replay', events, nextCursor: 'vendor-cursor' }),
        observeTerminalTurn: () => { throw new Error('Tool replay has no terminal Turn'); },
    });

    for (const event of events) {
        await expect(projectRuntimeTranscriptEvent({ session, provider, event: { ...event, turnId: 'host-turn' } }))
            .resolves.toMatchObject({ projected: true });
    }
    expect(new Set(delivered).size).toBe(2);
    await expect(observe()).resolves.toEqual({ status: 'observed' });
    expect(delivered).toHaveLength(2);
});

it('reads a running Turn by itself, less often while nothing new comes, until the Turn ends', async () => {
    vi.useFakeTimers();
    try {
        const session: RuntimeTranscriptProjectionSession = {
            sessionId: 'host-session',
            enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true, committedSequence: 1 }),
        };
        const startedAt = Date.now();
        const readAtSeconds: number[] = [];
        const said: string[] = [];
        let signedIn = true;
        const { observe, followTurn } = createCloudTranscriptObservation({
            session, provider: 'declarative-cloud', lifetime: new AbortController().signal, observeTerminalTurn: () => {},
            // Like Factory: no cursor while everything fits one page, so every reading repeats what is known.
            readCloudTranscript: async () => {
                readAtSeconds.push((Date.now() - startedAt) / 1000);
                return signedIn ? { status: 'replay', nextCursor: null, events: said.map((messageId, index) => ({
                    kind: 'transcript-message-committed', role: 'assistant', sequence: index + 1, sessionId: session.sessionId,
                    messageId, text: messageId, emittedAtMs: 1,
                })) }
                    : { status: 'unavailable', diagnostic: { code: 'credential_unavailable', severity: 'error' } };
            },
        });
        const turn = new AbortController();
        const following = followTurn(10_000, turn.signal, () => {});
        await vi.advanceTimersByTimeAsync(200_000);
        // 10 s, then 20 and 40 s without news, then at most a minute.
        expect(readAtSeconds.splice(0)).toEqual([10, 30, 70, 130, 190]);
        said.push('answer');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(readAtSeconds.splice(0)).toEqual([250, 260]);
        // Somebody opens the Session: read at once, and the pace starts anew.
        await observe();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(readAtSeconds.splice(0)).toEqual([260, 270]);
        // Without a sign-in nothing is read until a person looks again.
        signedIn = false;
        await vi.advanceTimersByTimeAsync(600_000);
        expect(readAtSeconds.splice(0)).toEqual([290]);
        signedIn = true;
        await observe();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(readAtSeconds.splice(0)).toEqual([870, 880]);
        turn.abort();
        await following;
        await vi.advanceTimersByTimeAsync(600_000);
        expect(readAtSeconds).toEqual([]);
    } finally {
        vi.useRealTimers();
    }
});

/** Sessions of one process, each following its own Turn on the same vendor account. */
function followOnOneAccount(count: number, spacingMs: number | undefined, answer: (session: number) => { retryAfterMs: number | null } | null) {
    const startedAt = Date.now();
    const readings: Array<{ session: number; atSeconds: number }> = [];
    const turn = new AbortController();
    const accountKey = `account-${Math.random()}`;
    const looks = Array.from({ length: count }, (_, session) => {
        const { observe, followTurn } = createCloudTranscriptObservation({
            session: { sessionId: `session-${session}`, enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true, committedSequence: 1 }) },
            provider: 'declarative-cloud', accountKey, lifetime: turn.signal, observeTerminalTurn: () => {},
            readCloudTranscript: async () => {
                readings.push({ session, atSeconds: (Date.now() - startedAt) / 1000 });
                const limited = answer(session);
                return limited ? { status: 'unavailable', diagnostic: { code: 'vendor_limit', severity: 'error' }, ...limited }
                    : { status: 'replay', nextCursor: null, events: [{ kind: 'transcript-message-committed', role: 'assistant', sequence: 1,
                        sessionId: `session-${session}`, messageId: `news-${readings.length}`, text: 'news', emittedAtMs: 1 }] };
            },
        });
        void followTurn(5_000, turn.signal, () => {}, spacingMs);
        return observe;
    });
    return { readings, looks, stop: () => turn.abort() };
}

it('keeps twenty Sessions on one vendor account under the vendor\'s documented number a minute', async () => {
    vi.useFakeTimers();
    try {
        const { readings, stop } = followOnOneAccount(20, 1_800, () => null);
        await vi.advanceTimersByTimeAsync(300_000);
        stop();
        for (let from = 0; from < 300; from += 1) {
            expect(readings.filter(({ atSeconds }) => atSeconds >= from && atSeconds < from + 60).length).toBeLessThanOrEqual(34);
        }
        // Everybody gets a turn: the first round is through after 5 s and nineteen gaps.
        expect(new Set(readings.filter(({ atSeconds }) => atSeconds <= 5 + 19 * 1.8 + 0.1).map(({ session }) => session)).size).toBe(20);
    } finally {
        vi.useRealTimers();
    }
});

it('holds every Session on one vendor account for as long as the vendor asks, also when somebody looks', async () => {
    vi.useFakeTimers();
    try {
        let limited = true;
        const { readings, looks, stop } = followOnOneAccount(3, undefined, session => limited && session === 0 ? { retryAfterMs: 120_000 } : null);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(readings.splice(0)).toHaveLength(1);
        limited = false;
        await expect(looks[1]!()).resolves.toEqual({ status: 'unavailable', code: 'vendor_limit' });
        await vi.advanceTimersByTimeAsync(119_000);
        expect(readings).toEqual([]);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(new Set(readings.splice(0).map(({ session }) => session)).size).toBe(3);
        stop();
    } finally {
        vi.useRealTimers();
    }
});
